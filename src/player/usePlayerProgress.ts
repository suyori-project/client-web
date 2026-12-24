import { useCallback, useEffect, useRef } from "react";
import { makeIdempotencyKey } from "../api/connectClient.ts";
import type { ReportPlaybackProgressRequest } from "../api/types.ts";
import type { PlaybackEngine } from "./engine/types.ts";

const PROGRESS_HEARTBEAT_MS = 10_000;

interface UsePlayerProgressOptions {
  engine: PlaybackEngine;
  profileId: string;
  canonicalMediaId: string;
  canonicalEpisodeId?: string;
  activeSessionId: string;
  isCurrentSession: (sessionId: string) => boolean;
  onProgress?: (event: ReportPlaybackProgressRequest) => void;
}

/**
 * Reports playback progress on play/pause/seek/end transitions and on a 10s
 * playing heartbeat, driven strictly by PlaybackEngine events.
 */
export function usePlayerProgress({
  engine,
  profileId,
  canonicalMediaId,
  canonicalEpisodeId,
  activeSessionId,
  isCurrentSession,
  onProgress,
}: UsePlayerProgressOptions) {
  const report = useCallback(
    (paused: boolean) => {
      if (
        !activeSessionId ||
        !isCurrentSession(activeSessionId) ||
        !canonicalMediaId ||
        !profileId ||
        !engine.ready
      ) {
        return;
      }
      const dur = engine.duration;
      if (!Number.isFinite(dur) || dur <= 0) return;
      onProgress?.({
        profileId,
        canonicalMediaId,
        canonicalEpisodeId,
        positionSeconds: engine.currentTime,
        durationSeconds: dur,
        paused,
        playbackSessionId: activeSessionId,
        idempotencyKey: makeIdempotencyKey("progress"),
        recordedAt: new Date().toISOString(),
      });
    },
    [
      activeSessionId,
      isCurrentSession,
      canonicalMediaId,
      canonicalEpisodeId,
      profileId,
      engine,
      onProgress,
    ],
  );

  const reportRef = useRef(report);
  reportRef.current = report;

  useEffect(() => {
    if (!activeSessionId) return;
    let prevPlaying = engine.playing;
    let prevPaused = engine.paused;

    const unsubState = engine.on("statechange", (state) => {
      if (state.playing && !prevPlaying && !state.paused && !state.ended) {
        reportRef.current(false);
      } else if (state.paused && !prevPaused && !state.ended) {
        reportRef.current(true);
      }
      prevPlaying = state.playing;
      prevPaused = state.paused;
    });

    const unsubSeeked = engine.on("seeked", ({ paused, ended }) => {
      if (!ended) reportRef.current(paused);
    });

    const timer = window.setInterval(() => {
      if (!engine.paused && !engine.ended) {
        reportRef.current(false);
      }
    }, PROGRESS_HEARTBEAT_MS);

    return () => {
      unsubState();
      unsubSeeked();
      window.clearInterval(timer);
    };
  }, [activeSessionId, engine]);

  return { reportProgress: report };
}
