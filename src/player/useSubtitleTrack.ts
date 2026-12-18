import { useEffect, useMemo, useState, type RefObject } from "react";
import type { SuyoriConnectClient } from "../api/connectClient.ts";
import type { SubtitleTrack } from "../api/types.ts";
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

/**
 * Fetches the active subtitle track via `PlaybackService/FetchSubtitle`, converts
 * SRT/ASS/VTT payloads to a WebVTT Blob URL (revoking on change/unmount), activates
 * the mounted `<track>` on `<video>`, and exposes the current active cue text.
 */
export function useSubtitleTrack(
  client: SuyoriConnectClient,
  profileId: string,
  selectedTrack: SubtitleTrack | undefined,
  videoRef: RefObject<HTMLVideoElement | null>,
  currentTime: number,
): UseSubtitleTrackResult {
  const [subtitleBlobUrl, setSubtitleBlobUrl] = useState<string | null>(null);
  const [subtitleCues, setSubtitleCues] = useState<SubtitleCue[]>([]);
  const [nativeActiveCue, setNativeActiveCue] = useState<string>("");
  const [subtitleError, setSubtitleError] = useState<string | null>(null);

  useEffect(() => {
    setNativeActiveCue("");
    setSubtitleError(null);

    if (!selectedTrack || !profileId) {
      setSubtitleBlobUrl(null);
      setSubtitleCues([]);
      return;
    }

    const controller = new AbortController();
    let createdBlobUrl: string | null = null;

    client.playback
      .fetchSubtitle(
        {
          profileId,
          sourcePluginId: selectedTrack.sourcePluginId ?? "",
          trackId: selectedTrack.trackId,
        },
        controller.signal,
      )
      .then((res) => {
        if (controller.signal.aborted) return;
        const rawText = decodeSubtitlePayload(res.payload ?? "");
        const vtt = normalizeToWebVtt(
          rawText,
          res.format || selectedTrack.format,
          res.contentType,
        );
        const blob = new Blob([vtt], { type: "text/vtt;charset=utf-8" });
        createdBlobUrl = URL.createObjectURL(blob);
        setSubtitleCues(parseWebVttCues(vtt));
        setSubtitleBlobUrl(createdBlobUrl);
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setSubtitleBlobUrl(null);
          setSubtitleCues([]);
          setSubtitleError(
            err instanceof Error
              ? err.message
              : "Unable to load selected subtitle track.",
          );
        }
      });

    return () => {
      controller.abort();
      if (createdBlobUrl) {
        URL.revokeObjectURL(createdBlobUrl);
      }
    };
  }, [client, profileId, selectedTrack]);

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
