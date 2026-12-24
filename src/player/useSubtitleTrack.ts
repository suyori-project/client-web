import { useEffect, useMemo, useState } from "react";
import type { SuyoriConnectClient } from "../api/connectClient.ts";
import type { SubtitleTrack } from "../api/types.ts";
import { mountAss, type AssRenderTarget } from "./assRenderer.ts";
import type { PlaybackEngine } from "./engine/types.ts";
import { EmbeddedTrack } from "./matroska/embedded.ts";
import { EmbeddedPgsTrack, EmbeddedTextTrack } from "./matroska/extras.ts";
import { fetchMediaAsset, readAssetBytes } from "./mediaAssets.ts";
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
  engine: PlaybackEngine,
  currentTime: number,
  sharedFontUrls?: string[],
  options?: {
    preferPlainText?: boolean;
    delaySeconds?: number;
  },
): UseSubtitleTrackResult {
  const preferPlainText = options?.preferPlainText ?? false;
  const delaySeconds = options?.delaySeconds ?? 0;
  const [subtitleBlobUrl, setSubtitleBlobUrl] = useState<string | null>(null);
  const [subtitleCues, setSubtitleCues] = useState<SubtitleCue[]>([]);
  const [nativeActiveCue, setNativeActiveCue] = useState<string>("");
  const [subtitleError, setSubtitleError] = useState<string | null>(null);
  const [assActive, setAssActive] = useState(false);
  const [pgsActive, setPgsActive] = useState(false);

  // Render embedded PGS bitmap subtitles directly to a transparent canvas overlay.
  useEffect(() => {
    setPgsActive(false);
    if (!(selectedTrack instanceof EmbeddedPgsTrack)) return;

    const canvas = document.createElement("canvas");
    canvas.dataset.testid = "pgs-overlay";
    canvas.className = "ass-overlay";
    canvas.setAttribute("aria-hidden", "true");
    const unmountCanvas = engine.mountOverlayCanvas(canvas);
    setPgsActive(true);

    const draw = (timeSec: number) => {
      const displaySet = selectedTrack.getDisplaySetAt(
        Math.max(0, timeSec - delaySeconds),
      );
      renderPgsDisplaySet(canvas, displaySet);
    };

    draw(engine.currentTime);
    const unsubTrack = selectedTrack.subscribe(() => draw(engine.currentTime));
    const unsubTime = engine.on("timeupdate", ({ currentTime: sec }) =>
      draw(sec),
    );
    const unsubSeek = engine.on("seeked", ({ currentTime: sec }) => draw(sec));

    return () => {
      unsubTrack();
      unsubTime();
      unsubSeek();
      unmountCanvas();
      setPgsActive(false);
    };
  }, [selectedTrack, engine, delaySeconds]);

  useEffect(() => {
    setNativeActiveCue("");
    setSubtitleError(null);
    setSubtitleBlobUrl(null);
    setSubtitleCues([]);
    setAssActive(false);
    if (
      !selectedTrack ||
      selectedTrack instanceof EmbeddedPgsTrack ||
      !profileId
    ) {
      return;
    }

    const controller = new AbortController();
    const { signal } = controller;
    let createdBlobUrl: string | null = null;
    let unsubscribe: (() => void) | undefined;
    let refreshTimer: number | undefined;

    const assTarget: AssRenderTarget = {
      mountOverlayCanvas: (canvas) => engine.mountOverlayCanvas(canvas),
      getTimeSeconds: () => engine.currentTime,
      getVideoSize: () => engine.videoSize,
      subscribeTime: (cb) => engine.on("timeupdate", () => cb()),
      subscribeSeeked: (cb) => engine.on("seeked", () => cb()),
      getNativeVideoElement: () => engine.getNativeVideoElement?.() ?? null,
    };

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
        await mountAss(assTarget, rawText, fonts, signal, fallback, embedded, {
          delaySeconds,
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
    engine,
    preferPlainText,
    delaySeconds,
  ]);

  useEffect(() => {
    if (!subtitleBlobUrl || engine.kind !== "html5") return;
    return engine.subscribeNativeTextCues(setNativeActiveCue);
  }, [subtitleBlobUrl, engine]);

  const displayedCue = useMemo(() => {
    if (!selectedTrack || pgsActive) return "";
    if (engine.kind === "html5" && delaySeconds === 0 && nativeActiveCue) {
      return nativeActiveCue;
    }
    return findActiveCueText(
      subtitleCues,
      Math.max(0, currentTime - delaySeconds),
    );
  }, [
    selectedTrack,
    pgsActive,
    engine.kind,
    nativeActiveCue,
    subtitleCues,
    currentTime,
    delaySeconds,
  ]);

  return { subtitleBlobUrl, displayedCue, subtitleError, assActive, pgsActive };
}
