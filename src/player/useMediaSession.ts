import { useEffect, useRef } from "react";
import type { CanonicalMedia, EpisodeMetadata } from "../api/types.ts";
import {
  episodeTitle,
  formatEpisodeCode,
  primaryTitle,
} from "../ui/mediaHelpers.ts";

export interface UseMediaSessionOptions {
  media: CanonicalMedia;
  episode?: EpisodeMetadata;
  playing: boolean;
  ready: boolean;
  currentTime: number;
  duration: number;
  playbackRate: number;
  onPlay: () => void;
  onPause: () => void;
  onSeek: (seconds: number) => void;
  onSkipBy: (deltaSeconds: number) => void;
  onNextEpisode?: () => void;
}

function getMediaSession(): MediaSession | null {
  if (typeof navigator === "undefined" || !("mediaSession" in navigator)) {
    return null;
  }
  return navigator.mediaSession ?? null;
}

function safeSetHandler(
  ms: MediaSession,
  action: MediaSessionAction,
  handler: MediaSessionActionHandler | null,
): void {
  try {
    ms.setActionHandler(action, handler);
  } catch {
    // Action unsupported in this browser.
  }
}

/**
 * Integrates Media Session metadata, transport actions, and position state
 * for OS lock-screen and hardware media key controls.
 */
export function useMediaSession({
  media,
  episode,
  playing,
  ready,
  currentTime,
  duration,
  playbackRate,
  onPlay,
  onPause,
  onSeek,
  onSkipBy,
  onNextEpisode,
}: UseMediaSessionOptions): void {
  const callbacksRef = useRef({
    onPlay,
    onPause,
    onSeek,
    onSkipBy,
    onNextEpisode,
  });
  callbacksRef.current = {
    onPlay,
    onPause,
    onSeek,
    onSkipBy,
    onNextEpisode,
  };

  useEffect(() => {
    const ms = getMediaSession();
    if (!ms || typeof MediaMetadata === "undefined") return;

    const series = primaryTitle(media);
    const epCode = episode ? formatEpisodeCode(episode) : "";
    const epName = episode ? episodeTitle(episode) : "";
    const title = episode
      ? [epCode, epName].filter(Boolean).join(" · ") || series
      : series;
    const artist = episode ? series : "Suyori";

    const artworkUrl =
      episode?.stillUrl ||
      media.metadata?.backdropUrl ||
      media.metadata?.artwork?.[0]?.url ||
      "";
    const artwork: MediaImage[] = artworkUrl ? [{ src: artworkUrl }] : [];

    try {
      ms.metadata = new MediaMetadata({
        title,
        artist,
        album: series,
        artwork,
      });
    } catch {
      // Ignore MediaMetadata construction issues in synthetic environments.
    }
  }, [media, episode]);

  useEffect(() => {
    const ms = getMediaSession();
    if (!ms) return;
    ms.playbackState = !ready ? "none" : playing ? "playing" : "paused";
  }, [playing, ready]);

  useEffect(() => {
    const ms = getMediaSession();
    if (!ms || typeof ms.setPositionState !== "function") return;
    if (!ready || !Number.isFinite(duration) || duration <= 0) return;
    const safeRate =
      Number.isFinite(playbackRate) && playbackRate > 0 ? playbackRate : 1;
    const safePos = Math.min(
      duration,
      Math.max(0, Number.isFinite(currentTime) ? currentTime : 0),
    );
    try {
      ms.setPositionState({
        duration,
        playbackRate: safeRate,
        position: safePos,
      });
    } catch {
      // Ignore invalid position state updates in older browsers.
    }
  }, [ready, currentTime, duration, playbackRate]);

  const hasNext = Boolean(onNextEpisode);
  useEffect(() => {
    const ms = getMediaSession();
    if (!ms) return;

    safeSetHandler(ms, "play", () => callbacksRef.current.onPlay());
    safeSetHandler(ms, "pause", () => callbacksRef.current.onPause());
    safeSetHandler(ms, "seekbackward", (details) => {
      const offset = details?.seekOffset ?? 10;
      callbacksRef.current.onSkipBy(-Math.abs(offset));
    });
    safeSetHandler(ms, "seekforward", (details) => {
      const offset = details?.seekOffset ?? 10;
      callbacksRef.current.onSkipBy(Math.abs(offset));
    });
    safeSetHandler(ms, "seekto", (details) => {
      if (typeof details?.seekTime === "number" && Number.isFinite(details.seekTime)) {
        callbacksRef.current.onSeek(details.seekTime);
      }
    });
    safeSetHandler(
      ms,
      "nexttrack",
      hasNext ? () => callbacksRef.current.onNextEpisode?.() : null,
    );

    return () => {
      safeSetHandler(ms, "play", null);
      safeSetHandler(ms, "pause", null);
      safeSetHandler(ms, "seekbackward", null);
      safeSetHandler(ms, "seekforward", null);
      safeSetHandler(ms, "seekto", null);
      safeSetHandler(ms, "nexttrack", null);
      ms.playbackState = "none";
      ms.metadata = null;
    };
  }, [hasNext]);
}
