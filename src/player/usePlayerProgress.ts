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
 * Reports playback progress on user-initiated play/pause transitions, confirmed
 * post-seek presentations, playback end, and a 10s heartbeat.
 *
 * Buffering oscillations (`waiting` <-> `playing`) never trigger progress RPCs,
 * and every report is gated on confirmed video frame presentation so Suyori
 * never persists phantom resume positions for unseen video.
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
  const lastReportedFramesRef = useRef(-1);
  const lastReportedPausedRef = useRef<boolean | null>(null);

  const report = useCallback(
    (
      paused: boolean,
      options?: { requireFrameAdvance?: boolean; dedupeSameFrame?: boolean },
    ): boolean => {
      if (
        !activeSessionId ||
        !isCurrentSession(activeSessionId) ||
        !canonicalMediaId ||
        !profileId ||
        !engine.ready
      ) {
        return false;
      }
      const dur = engine.duration;
      if (!Number.isFinite(dur) || dur <= 0) return false;

      const presentation = engine.presentation;
      if (
        !presentation.hasPresented ||
        presentation.presentedTimeSeconds === null ||
        !Number.isFinite(presentation.presentedTimeSeconds)
      ) {
        return false;
      }

      if (
        options?.requireFrameAdvance &&
        presentation.requiresFrameAdvance &&
        presentation.framesPresented <= lastReportedFramesRef.current
      ) {
        return false;
      }

      if (
        options?.dedupeSameFrame &&
        presentation.requiresFrameAdvance &&
        presentation.framesPresented === lastReportedFramesRef.current &&
        lastReportedPausedRef.current === paused
      ) {
        return false;
      }

      lastReportedFramesRef.current = presentation.framesPresented;
      lastReportedPausedRef.current = paused;
      onProgress?.({
        profileId,
        canonicalMediaId,
        canonicalEpisodeId,
        positionSeconds: presentation.presentedTimeSeconds,
        durationSeconds: dur,
        paused,
        playbackSessionId: activeSessionId,
        idempotencyKey: makeIdempotencyKey("progress"),
        recordedAt: new Date().toISOString(),
      });
      return true;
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
    lastReportedFramesRef.current = -1;
    lastReportedPausedRef.current = null;
    if (!activeSessionId) return;
    let prevPaused = engine.paused;
    let hasReportedStart = false;

    const unsubState = engine.on("statechange", (state) => {
      // Distinguish user-initiated play/pause transitions (`paused` toggling)
      // from buffering bounces (`waiting` <-> `playing` while `paused === false`).
      if (state.paused && !prevPaused && !state.ended) {
        reportRef.current(true);
      } else if (
        !state.paused &&
        !state.ended &&
        state.playing &&
        !state.buffering &&
        (prevPaused || !hasReportedStart)
      ) {
        if (reportRef.current(false)) {
          hasReportedStart = true;
        }
      }
      prevPaused = state.paused;
    });

    const unsubPresentation = engine.on("presentation", (presentation) => {
      if (
        !hasReportedStart &&
        presentation.hasPresented &&
        !engine.paused &&
        !engine.ended &&
        !engine.buffering
      ) {
        if (reportRef.current(false)) {
          hasReportedStart = true;
          prevPaused = false;
        }
      }
    });

    const unsubSeeked = engine.on("seeked", ({ paused, ended }) => {
      if (!ended) {
        if (reportRef.current(paused, { dedupeSameFrame: true }) && !paused) {
          hasReportedStart = true;
        }
      }
    });

    const timer = window.setInterval(() => {
      if (!engine.paused && !engine.ended && !engine.buffering) {
        if (reportRef.current(false, { requireFrameAdvance: true })) {
          hasReportedStart = true;
        }
      }
    }, PROGRESS_HEARTBEAT_MS);

    return () => {
      unsubState();
      unsubPresentation();
      unsubSeeked();
      window.clearInterval(timer);
    };
  }, [activeSessionId, engine]);

  return { reportProgress: report };
}
