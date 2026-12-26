import { useCallback, useEffect, useRef } from "react";
import {
  makeIdempotencyKey,
  type SuyoriConnectClient,
} from "../api/connectClient.ts";
import type { ReportPlaybackProgressRequest } from "../api/types.ts";
import type { PlaybackEngine } from "./engine/types.ts";

const PROGRESS_HEARTBEAT_MS = 10_000;
export const AUTO_WATCH_COMPLETION_THRESHOLD = 0.85;

interface PresentationSnapshot {
  positionSeconds: number;
  durationSeconds: number;
  framesPresented: number;
  requiresFrameAdvance: boolean;
}

interface UsePlayerProgressOptions {
  client?: SuyoriConnectClient;
  engine: PlaybackEngine;
  profileId: string;
  canonicalMediaId: string;
  canonicalEpisodeId?: string;
  activeSessionId: string;
  isCurrentSession: (sessionId: string) => boolean;
  onProgress?: (event: ReportPlaybackProgressRequest) => void;
}

function readLiveSnapshot(eng: PlaybackEngine): PresentationSnapshot | null {
  if (!eng.ready) return null;
  const dur = eng.duration;
  if (!Number.isFinite(dur) || dur <= 0) return null;
  const presentation = eng.presentation;
  if (
    !presentation.hasPresented ||
    presentation.presentedTimeSeconds === null ||
    !Number.isFinite(presentation.presentedTimeSeconds)
  ) {
    return null;
  }
  return {
    positionSeconds: presentation.presentedTimeSeconds,
    durationSeconds: dur,
    framesPresented: presentation.framesPresented,
    requiresFrameAdvance: presentation.requiresFrameAdvance,
  };
}

/**
 * Reports playback progress on user-initiated play/pause transitions, confirmed
 * post-seek presentations, immediate 85% auto-watch completion crossing,
 * playback end, in-app navigation unmount, and a 10s heartbeat.
 *
 * Buffering oscillations (`waiting` <-> `playing`) never trigger progress RPCs,
 * and every report is gated on confirmed video frame presentation so Suyori
 * never persists phantom resume positions for unseen video.
 */
export function usePlayerProgress({
  client,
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
  const lastReportedPositionRef = useRef<number | null>(null);
  const hasReportedCompletionRef = useRef(false);
  const keepaliveFlushedSessionRef = useRef("");

  const clientRef = useRef(client);
  clientRef.current = client;
  const onProgressRef = useRef(onProgress);
  onProgressRef.current = onProgress;
  const isCurrentSessionRef = useRef(isCurrentSession);
  isCurrentSessionRef.current = isCurrentSession;

  const buildPayloadFromSnapshot = useCallback(
    (
      target: {
        profileId: string;
        canonicalMediaId: string;
        canonicalEpisodeId?: string;
        sessionId: string;
      },
      snap: PresentationSnapshot | null,
      paused: boolean,
      options?: { requireFrameAdvance?: boolean; dedupeSameFrame?: boolean },
    ): ReportPlaybackProgressRequest | null => {
      if (
        !snap ||
        !target.sessionId ||
        !target.canonicalMediaId ||
        !target.profileId
      ) {
        return null;
      }

      if (
        options?.requireFrameAdvance &&
        snap.requiresFrameAdvance &&
        snap.framesPresented <= lastReportedFramesRef.current
      ) {
        return null;
      }

      if (
        options?.dedupeSameFrame &&
        lastReportedPausedRef.current === paused &&
        snap.framesPresented === lastReportedFramesRef.current &&
        (snap.requiresFrameAdvance ||
          lastReportedPositionRef.current === snap.positionSeconds)
      ) {
        return null;
      }

      lastReportedFramesRef.current = snap.framesPresented;
      lastReportedPausedRef.current = paused;
      lastReportedPositionRef.current = snap.positionSeconds;
      return {
        profileId: target.profileId,
        canonicalMediaId: target.canonicalMediaId,
        canonicalEpisodeId: target.canonicalEpisodeId,
        positionSeconds: snap.positionSeconds,
        durationSeconds: snap.durationSeconds,
        paused,
        playbackSessionId: target.sessionId,
        idempotencyKey: makeIdempotencyKey("progress"),
        recordedAt: new Date().toISOString(),
      };
    },
    [],
  );

  const report = useCallback(
    (
      paused: boolean,
      options?: { requireFrameAdvance?: boolean; dedupeSameFrame?: boolean },
    ): boolean => {
      if (!activeSessionId || !isCurrentSession(activeSessionId)) return false;
      const payload = buildPayloadFromSnapshot(
        {
          profileId,
          canonicalMediaId,
          canonicalEpisodeId,
          sessionId: activeSessionId,
        },
        readLiveSnapshot(engine),
        paused,
        options,
      );
      if (!payload) return false;
      if (
        payload.durationSeconds > 0 &&
        payload.positionSeconds / payload.durationSeconds >=
          AUTO_WATCH_COMPLETION_THRESHOLD
      ) {
        hasReportedCompletionRef.current = true;
      }
      onProgress?.(payload);
      return true;
    },
    [
      activeSessionId,
      isCurrentSession,
      profileId,
      canonicalMediaId,
      canonicalEpisodeId,
      engine,
      buildPayloadFromSnapshot,
      onProgress,
    ],
  );

  const reportKeepalive = useCallback((): boolean => {
    if (!client || !activeSessionId || !isCurrentSession(activeSessionId)) {
      return false;
    }
    if (keepaliveFlushedSessionRef.current === activeSessionId) return false;
    const payload = buildPayloadFromSnapshot(
      {
        profileId,
        canonicalMediaId,
        canonicalEpisodeId,
        sessionId: activeSessionId,
      },
      readLiveSnapshot(engine),
      true,
      { dedupeSameFrame: true },
    );
    if (!payload) return false;
    keepaliveFlushedSessionRef.current = activeSessionId;
    void client.playback
      .reportPlaybackProgressKeepalive(payload)
      .catch(() => {});
    return true;
  }, [
    client,
    activeSessionId,
    isCurrentSession,
    profileId,
    canonicalMediaId,
    canonicalEpisodeId,
    engine,
    buildPayloadFromSnapshot,
  ]);

  const reportRef = useRef(report);
  reportRef.current = report;

  useEffect(() => {
    lastReportedFramesRef.current = -1;
    lastReportedPausedRef.current = null;
    lastReportedPositionRef.current = null;
    hasReportedCompletionRef.current = false;
    keepaliveFlushedSessionRef.current = "";
    if (!activeSessionId) return;

    const target = {
      profileId,
      canonicalMediaId,
      canonicalEpisodeId,
      sessionId: activeSessionId,
    };
    let prevPaused = engine.paused;
    let hasReportedStart = false;
    let sessionWasCurrent = isCurrentSessionRef.current(activeSessionId);
    let lastPresented: PresentationSnapshot | null = readLiveSnapshot(engine);

    const captureSnapshot = () => {
      if (isCurrentSessionRef.current(activeSessionId)) {
        sessionWasCurrent = true;
      }
      const live = readLiveSnapshot(engine);
      if (live) lastPresented = live;
      return live;
    };

    const unsubState = engine.on("statechange", (state) => {
      captureSnapshot();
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
      captureSnapshot();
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

    const unsubTimeUpdate = engine.on("timeupdate", () => {
      const live = captureSnapshot();
      if (hasReportedCompletionRef.current || engine.ended || !live) return;
      if (
        live.durationSeconds > 0 &&
        live.positionSeconds / live.durationSeconds >=
          AUTO_WATCH_COMPLETION_THRESHOLD
      ) {
        if (reportRef.current(engine.paused)) {
          hasReportedCompletionRef.current = true;
          if (!engine.paused) hasReportedStart = true;
        }
      }
    });

    const unsubSeeked = engine.on("seeked", ({ paused, ended }) => {
      captureSnapshot();
      if (!ended) {
        if (reportRef.current(paused, { dedupeSameFrame: true }) && !paused) {
          hasReportedStart = true;
        }
      }
    });

    const timer = window.setInterval(() => {
      captureSnapshot();
      if (!engine.paused && !engine.ended && !engine.buffering) {
        if (reportRef.current(false, { requireFrameAdvance: true })) {
          hasReportedStart = true;
        }
      }
    }, PROGRESS_HEARTBEAT_MS);

    return () => {
      unsubState();
      unsubPresentation();
      unsubTimeUpdate();
      unsubSeeked();
      window.clearInterval(timer);

      if (
        !sessionWasCurrent ||
        keepaliveFlushedSessionRef.current === target.sessionId
      ) {
        return;
      }

      const snap = readLiveSnapshot(engine) ?? lastPresented;
      const payload = buildPayloadFromSnapshot(target, snap, true, {
        dedupeSameFrame: true,
      });
      if (!payload) return;

      const hidden =
        typeof document !== "undefined" &&
        document.visibilityState === "hidden";
      if (!hidden) {
        onProgressRef.current?.(payload);
      } else if (clientRef.current) {
        keepaliveFlushedSessionRef.current = target.sessionId;
        void clientRef.current.playback
          .reportPlaybackProgressKeepalive(payload)
          .catch(() => {});
      }
    };
  }, [
    activeSessionId,
    engine,
    profileId,
    canonicalMediaId,
    canonicalEpisodeId,
    buildPayloadFromSnapshot,
  ]);

  return { reportProgress: report, reportKeepaliveProgress: reportKeepalive };
}
