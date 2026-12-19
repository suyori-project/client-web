import { useEffect, useMemo, useState, type RefObject } from "react";
import type { SuyoriConnectClient } from "../api/connectClient.ts";
import type { SubtitleTrack } from "../api/types.ts";
import { fetchMediaAsset, mountAss, readAssetBytes } from "./assRenderer.ts";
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
}

/** Styled tracks use libass. Native WebVTT handles WebVTT, converted
 * SRT, and a readable fallback when the worker cannot start. */
export function useSubtitleTrack(
  client: SuyoriConnectClient,
  profileId: string,
  selectedTrack: SubtitleTrack | undefined,
  videoRef: RefObject<HTMLVideoElement | null>,
  currentTime: number,
  sharedFontUrls?: string[],
): UseSubtitleTrackResult {
  const [subtitleBlobUrl, setSubtitleBlobUrl] = useState<string | null>(null);
  const [subtitleCues, setSubtitleCues] = useState<SubtitleCue[]>([]);
  const [nativeActiveCue, setNativeActiveCue] = useState<string>("");
  const [subtitleError, setSubtitleError] = useState<string | null>(null);

  useEffect(() => {
    setNativeActiveCue("");
    setSubtitleError(null);
    setSubtitleBlobUrl(null);
    setSubtitleCues([]);
    const video = videoRef.current;
    if (!selectedTrack || !profileId || !video) return;

    const controller = new AbortController();
    const { signal } = controller;
    let createdBlobUrl: string | null = null;
    const load = async (track: SubtitleTrack) => {
      const res = track.url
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
        if (signal.aborted || createdBlobUrl) return;
        const vtt = normalizeToWebVtt(rawText, format, res.contentType);
        const blob = new Blob([vtt], { type: "text/vtt;charset=utf-8" });
        createdBlobUrl = URL.createObjectURL(blob);
        setSubtitleCues(parseWebVttCues(vtt));
        setSubtitleBlobUrl(createdBlobUrl);
      };
      if (
        format === "ass" ||
        format === "ssa" ||
        /^\[Script Info\]/im.test(rawText)
      ) {
        const fallback = () => {
          if (signal.aborted) return;
          setSubtitleError("Styled subtitles unavailable. Showing plain text.");
          native();
        };
        const fonts = [...(track.fontUrls ?? []), ...(sharedFontUrls ?? [])];
        await mountAss(video, rawText, fonts, signal, fallback).catch(fallback);
      } else {
        native();
      }
    };

    void load(selectedTrack).catch(() => {
      if (!signal.aborted)
        setSubtitleError("Unable to load the selected subtitle track.");
    });
    return () => {
      controller.abort();
      if (createdBlobUrl) URL.revokeObjectURL(createdBlobUrl);
    };
  }, [client, profileId, selectedTrack, sharedFontUrls, videoRef]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !subtitleBlobUrl) return;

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
          track.mode = "showing";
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
  }, [subtitleBlobUrl, videoRef]);

  const displayedCue = useMemo(() => {
    if (!selectedTrack) return "";
    if (nativeActiveCue) return nativeActiveCue;
    return findActiveCueText(subtitleCues, currentTime);
  }, [selectedTrack, nativeActiveCue, subtitleCues, currentTime]);

  return { subtitleBlobUrl, displayedCue, subtitleError };
}
