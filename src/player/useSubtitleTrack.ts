import { useEffect, useMemo, useState, type RefObject } from "react";
import type { SuyoriConnectClient } from "../api/connectClient.ts";
import type { SubtitleTrack } from "../api/types.ts";
import { fetchMediaAsset, readAssetBytes } from "./mediaAssets.ts";
import { mountAss, type ExternalAssClock } from "./assRenderer.ts";
import { EmbeddedTrack } from "./matroska/embedded.ts";
import { EmbeddedPgsTrack, EmbeddedTextTrack } from "./matroska/extras.ts";
import { renderPgsDisplaySet } from "./pgsRenderer.ts";
import {
  decodeSubtitlePayload,
  findActiveCueText,
  normalizeToWebVtt,
  parseWebVttCues,
  type SubtitleCue,
} from "./subtitles.ts";

export interface UseSubtitleTrackResult {
  subtitleBlobUrl: string | null;
  displayedCue: string;
  subtitleError: string | null;
  assActive: boolean;
  pgsActive: boolean;
}

/** Styled tracks use libass (JASSUB), bitmap tracks use the PGS canvas renderer,
 * and WebVTT/SRT tracks render via normalized cues with plain-text fallback. */
export function useSubtitleTrack(
  client: SuyoriConnectClient,
  profileId: string,
  selectedTrack: SubtitleTrack | undefined,
  videoRef: RefObject<HTMLVideoElement | null>,
  currentTime: number,
  sharedFontUrls?: string[],
  options?: {
    preferPlainText?: boolean;
    delaySeconds?: number;
    externalClock?: ExternalAssClock;
  },
): UseSubtitleTrackResult {
  const preferPlainText = options?.preferPlainText ?? false;
  const delaySeconds = options?.delaySeconds ?? 0;
  const externalClock = options?.externalClock;
  const [subtitleBlobUrl, setSubtitleBlobUrl] = useState<string | null>(null);
  const [subtitleCues, setSubtitleCues] = useState<SubtitleCue[]>([]);
  const [nativeActiveCue, setNativeActiveCue] = useState<string>("");
  const [subtitleError, setSubtitleError] = useState<string | null>(null);
  const [assActive, setAssActive] = useState(false);
  const [pgsActive, setPgsActive] = useState(false);

  // Render embedded PGS bitmap subtitles directly to a transparent canvas overlay.
  useEffect(() => {
    setPgsActive(false);
    const video = videoRef.current;
    if (!(selectedTrack instanceof EmbeddedPgsTrack) || !video) return;

    const canvas = document.createElement("canvas");
    canvas.dataset.testid = "pgs-overlay";
    canvas.className = "ass-overlay";
    canvas.setAttribute("aria-hidden", "true");
    video.insertAdjacentElement("afterend", canvas);
    setPgsActive(true);

    const draw = (timeSec: number) => {
      const displaySet = selectedTrack.getDisplaySetAt(
        Math.max(0, timeSec - delaySeconds),
      );
      renderPgsDisplaySet(canvas, displaySet);
    };

    draw(externalClock ? externalClock.getTimeSeconds() : video.currentTime);
    const unsubTrack = selectedTrack.subscribe(() =>
      draw(externalClock ? externalClock.getTimeSeconds() : video.currentTime),
    );
    const unsubClock = externalClock?.subscribeTime((sec) => draw(sec));
    const onVideoTime = () => draw(video.currentTime);
    if (!externalClock) {
      video.addEventListener("timeupdate", onVideoTime);
      video.addEventListener("seeked", onVideoTime);
    }

    return () => {
      unsubTrack();
      unsubClock?.();
      if (!externalClock) {
        video.removeEventListener("timeupdate", onVideoTime);
        video.removeEventListener("seeked", onVideoTime);
      }
      canvas.remove();
      setPgsActive(false);
    };
  }, [selectedTrack, videoRef, delaySeconds, externalClock]);

  useEffect(() => {
    setNativeActiveCue("");
    setSubtitleError(null);
    setSubtitleBlobUrl(null);
    setSubtitleCues([]);
    setAssActive(false);
    const video = videoRef.current;
    if (
      !selectedTrack ||
      selectedTrack instanceof EmbeddedPgsTrack ||
      !profileId ||
      !video
    ) {
      return;
    }

    const controller = new AbortController();
    const { signal } = controller;
    let createdBlobUrl: string | null = null;
    let unsubscribe: (() => void) | undefined;
    let refreshTimer: number | undefined;

    const load = async (track: SubtitleTrack) => {
      if (track instanceof EmbeddedTextTrack) {
        const syncText = () => {
          if (signal.aborted) return;
          if (createdBlobUrl) URL.revokeObjectURL(createdBlobUrl);
          const vtt = track.toWebVtt();
          const blob = new Blob([vtt], { type: "text/vtt;charset=utf-8" });
          createdBlobUrl = URL.createObjectURL(blob);
          setSubtitleCues(parseWebVttCues(vtt));
          setSubtitleBlobUrl(createdBlobUrl);
        };
        syncText();
        unsubscribe = track.subscribe(() => {
          window.clearTimeout(refreshTimer);
          refreshTimer = window.setTimeout(syncText, 80);
        });
        return;
      }

      const embedded = track instanceof EmbeddedTrack ? track : undefined;
      const res = embedded
        ? { payload: embedded.header, format: embedded.format }
        : track.url
          ? {
              payload: new TextDecoder().decode(
                await readAssetBytes(
                  await fetchMediaAsset(track.url, signal),
                  16 * 1024 * 1024,
                ),
              ),
              format: track.format,
            }
          : await client.playback.fetchSubtitle(
              {
                profileId,
                sourcePluginId: track.sourcePluginId ?? "",
                trackId: track.trackId,
              },
              signal,
            );
      if (signal.aborted) return;
      const rawText = decodeSubtitlePayload(res.payload ?? "");
      const format = (res.format || track.format || "").toLowerCase();
      const native = () => {
        if (signal.aborted) return;
        if (createdBlobUrl) URL.revokeObjectURL(createdBlobUrl);
        const vtt = normalizeToWebVtt(
          embedded?.toScript() ?? rawText,
          format,
          res.contentType,
        );
        const blob = new Blob([vtt], { type: "text/vtt;charset=utf-8" });
        createdBlobUrl = URL.createObjectURL(blob);
        setSubtitleCues(parseWebVttCues(vtt));
        setSubtitleBlobUrl(createdBlobUrl);
      };
      if (
        !preferPlainText &&
        (format === "ass" ||
          format === "ssa" ||
          /^\[Script Info\]/im.test(rawText))
      ) {
        const fallback = () => {
          if (signal.aborted || createdBlobUrl) return;
          setAssActive(false);
          setSubtitleError("Styled subtitles unavailable. Showing plain text.");
          native();
          unsubscribe = embedded?.subscribe(() => {
            window.clearTimeout(refreshTimer);
            refreshTimer = window.setTimeout(native, 100);
          }, false);
        };
        const fonts = [...(track.fontUrls ?? []), ...(sharedFontUrls ?? [])];
        setAssActive(true);
        await mountAss(video, rawText, fonts, signal, fallback, embedded, {
          delaySeconds,
          externalClock,
        }).catch(fallback);
      } else {
        native();
        if (embedded) {
          unsubscribe = embedded.subscribe(() => {
            window.clearTimeout(refreshTimer);
            refreshTimer = window.setTimeout(native, 100);
          }, false);
        }
      }
    };

    void load(selectedTrack).catch(() => {
      if (!signal.aborted)
        setSubtitleError("Unable to load the selected subtitle track.");
    });
    return () => {
      controller.abort();
      unsubscribe?.();
      window.clearTimeout(refreshTimer);
      if (createdBlobUrl) URL.revokeObjectURL(createdBlobUrl);
    };
  }, [
    client,
    profileId,
    selectedTrack,
    sharedFontUrls,
    videoRef,
    preferPlainText,
    delaySeconds,
    externalClock,
  ]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !subtitleBlobUrl || externalClock) return;

    const handleCueChange = (ev: Event) => {
      const textTrack = ev.target as TextTrack | null;
      const cues = textTrack?.activeCues;
      if (!cues || cues.length === 0) {
        setNativeActiveCue("");
        return;
      }
      const lines: string[] = [];
      for (let i = 0; i < cues.length; i += 1) {
        const cue = cues[i] as VTTCue | undefined;
        if (cue?.text) {
          lines.push(cue.text);
        }
      }
      setNativeActiveCue(lines.join("\n"));
    };

    const tracks = video.textTracks;
    const attached = new Set<TextTrack>();

    const activateTracks = () => {
      for (let i = 0; i < tracks.length; i += 1) {
        const track = tracks[i];
        if (!track) continue;
        if (i === 0) {
          // Keep hidden so Chromium/Firefox fire cuechange without rendering
          // a duplicate native caption bar on top of the custom cue overlay.
          track.mode = "hidden";
          if (!attached.has(track)) {
            track.addEventListener("cuechange", handleCueChange);
            attached.add(track);
          }
        } else {
          track.mode = "disabled";
        }
      }
    };

    activateTracks();
    tracks.addEventListener("addtrack", activateTracks);

    return () => {
      tracks.removeEventListener("addtrack", activateTracks);
      for (const track of attached) {
        track.removeEventListener("cuechange", handleCueChange);
        track.mode = "disabled";
      }
    };
  }, [subtitleBlobUrl, videoRef, externalClock]);

  const displayedCue = useMemo(() => {
    if (!selectedTrack || pgsActive) return "";
    if (!externalClock && delaySeconds === 0 && nativeActiveCue) {
      return nativeActiveCue;
    }
    return findActiveCueText(
      subtitleCues,
      Math.max(0, currentTime - delaySeconds),
    );
  }, [
    selectedTrack,
    pgsActive,
    externalClock,
    nativeActiveCue,
    subtitleCues,
    currentTime,
    delaySeconds,
  ]);

  return { subtitleBlobUrl, displayedCue, subtitleError, assActive, pgsActive };
}
