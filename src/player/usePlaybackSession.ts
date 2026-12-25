import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { SuyoriConnectClient } from "../api/connectClient.ts";
import type {
  CacheProgress,
  PlaybackFailureReason,
  ResolvePlaybackResponse,
  SubtitleTrack,
} from "../api/types.ts";
import { probeBrowserCapabilities, type RendererMode } from "./capabilities.ts";
import type { PlaybackSnapshot } from "./engine/types.ts";
import type { UnifiedPlaybackEngine } from "./engine/UnifiedPlaybackEngine.ts";
import {
  pickMatchingSubtitleId,
  preparePlaybackStream,
} from "./sessionCommit.ts";
import { isMatroska } from "./sessionHelpers.ts";
import { sanitizeMediaErrorMessage } from "./videoError.ts";

const MAX_AUTO_FAILOVERS = 3;
export const BACKGROUND_PAUSED_SUSPEND_MS = 75_000;

export interface CommittedPlaybackSource {
  playback: ResolvePlaybackResponse;
  demuxed: boolean;
  engineMode: RendererMode;
  loadId: number;
  initialState: PlaybackSnapshot;
}

interface PlaybackTarget {
  profileId: string;
  canonicalMediaId: string;
  canonicalEpisodeId?: string;
  initialOptionId?: string;
  initialAcquireUncached?: boolean;
  launchId?: number;
  startFromBeginning?: boolean;
  resumePositionSeconds?: number;
  mediaReady: boolean;
  engine: UnifiedPlaybackEngine;
  activeSubtitleTrackRef: { current: SubtitleTrack | null };
  onFailover?: (message: string) => void;
  onBeforeSuspend?: () => void;
}

interface Lease {
  sessionId?: string;
  acquisitionSessionId?: string;
  preferredOptionId?: string;
  acquireUncached?: boolean;
  controller: AbortController;
  playback?: ResolvePlaybackResponse;
  rawPlayback?: ResolvePlaybackResponse;
  demuxed?: boolean;
  engineMode?: RendererMode;
  failed?: boolean;
}

interface Controls {
  select: (
    id: string,
    acquireUncached?: boolean,
    startFromZero?: boolean,
  ) => void;
  recover: () => boolean;
  fallbackFromWebGpu: (reason: string, snapshot: PlaybackSnapshot) => void;
  failover: (reason: PlaybackFailureReason) => Promise<boolean>;
  isCurrent: (sessionId: string) => boolean;
  stop: () => Promise<void>;
  cancelAcquisition: () => void;
  finish: (action: "Replay" | "Retry") => void;
  replay: () => void;
}

/** Keep the active source while negotiating a replacement. A request owns its
 * server session and its browser resources until it is superseded or stopped. */
export function usePlaybackSession(
  client: SuyoriConnectClient,
  {
    profileId,
    canonicalMediaId,
    canonicalEpisodeId,
    initialOptionId,
    initialAcquireUncached = false,
    launchId = 0,
    startFromBeginning = false,
    resumePositionSeconds,
    mediaReady,
    engine,
    activeSubtitleTrackRef,
    onFailover,
    onBeforeSuspend,
  }: PlaybackTarget,
) {
  const [source, setSource] = useState<CommittedPlaybackSource | null>(null);
  const [selectedSubtitleId, setSelectedSubtitleId] = useState("");
  const [restart, setRestart] = useState<"Replay" | "Resume" | "Retry" | null>(
    null,
  );
  const [cacheProgress, setCacheProgress] = useState<CacheProgress | null>(
    null,
  );
  const [loading, setLoading] = useState(
    () => Boolean(mediaReady && profileId && canonicalMediaId),
  );
  const [error, setError] = useState<string | null>(null);
  const [hdrDisplaySupported, setHdrDisplaySupported] = useState(false);
  const controls = useRef<Controls | null>(null);
  const switchingCountRef = useRef(0);
  const onFailoverRef = useRef(onFailover);
  onFailoverRef.current = onFailover;
  const onBeforeSuspendRef = useRef(onBeforeSuspend);
  onBeforeSuspendRef.current = onBeforeSuspend;

  const latestStartZeroRef = useRef(startFromBeginning);
  latestStartZeroRef.current = startFromBeginning;
  const latestResumeRef = useRef(resumePositionSeconds);
  latestResumeRef.current = resumePositionSeconds;
  const loadSeqRef = useRef(0);

  useEffect(() => {
    setError(null);
    setRestart(null);
    setSource(null);
    setSelectedSubtitleId("");
    setCacheProgress(null);
    if (!mediaReady || !profileId || !canonicalMediaId) {
      setLoading(false);
      return;
    }

    let active: Lease | undefined;
    let pending: Lease | undefined;
    let pollTimer: number | undefined;
    let bgSuspendTimer: number | undefined;
    let demuxFailed = false;
    let webgpuFailed = false;
    let failoverCount = 0;
    const excludedOptions = new Set<string>();

    const initialStartSeconds = latestStartZeroRef.current
      ? 0
      : latestResumeRef.current && latestResumeRef.current > 10
        ? latestResumeRef.current
        : 0;
    let pendingResume: PlaybackSnapshot | null = {
      time: initialStartSeconds,
      paused: false,
      rate: engine.playbackRate || 1,
      volume: engine.volume,
      muted: engine.muted,
    };

    const clearPoll = () => {
      if (pollTimer !== undefined) {
        window.clearTimeout(pollTimer);
        pollTimer = undefined;
      }
    };

    const clearBgSuspendTimer = () => {
      if (bgSuspendTimer !== undefined) {
        window.clearTimeout(bgSuspendTimer);
        bgSuspendTimer = undefined;
      }
    };

    const buildDefaultStart = (): PlaybackSnapshot => ({
      time: 0,
      paused: false,
      rate: engine.playbackRate || 1,
      volume: engine.volume,
      muted: engine.muted,
    });

    const consumeResume = (): PlaybackSnapshot => {
      const snap = pendingResume ?? buildDefaultStart();
      pendingResume = null;
      return snap;
    };

    async function release(lease?: Lease) {
      if (!lease) return;
      lease.controller.abort();
      const playbackSessionId = lease.sessionId ?? lease.acquisitionSessionId;
      lease.sessionId = undefined;
      lease.acquisitionSessionId = undefined;
      if (!playbackSessionId) return;
      await client.playback
        .stopPlaybackSession({ profileId, playbackSessionId })
        .catch(() => {});
    }

    async function releaseAll() {
      clearPoll();
      clearBgSuspendTimer();
      const requested = pending;
      const previous = active;
      pending = active = undefined;
      setCacheProgress(null);
      await Promise.all([release(requested), release(previous)]);
    }

    function stop() {
      const stopping = releaseAll();
      engine.pause();
      setSource(null);
      setLoading(false);
      setRestart(null);
      return stopping;
    }

    let lastOption: string | undefined;
    let lastAcquireUncached = false;

    function cancelAcquisition() {
      clearPoll();
      const requested = pending;
      pending = undefined;
      setCacheProgress(null);
      setLoading(false);
      if (!active) {
        lastOption = requested?.preferredOptionId;
        lastAcquireUncached = Boolean(requested?.acquireUncached);
        setRestart("Retry");
      }
      void release(requested);
    }

    function finish(action: "Replay" | "Retry") {
      if (!active) return;
      const snap = engine.captureSnapshot();
      lastOption = active.playback?.selectedOptionId;
      lastAcquireUncached = false;
      pendingResume = { ...snap, time: 0, paused: false };
      void release(active);
      active = undefined;
      setSource(null);
      setRestart(action);
    }

    function suspend() {
      if (!active && !pending) return;
      clearBgSuspendTimer();
      onBeforeSuspendRef.current?.();
      const snap = engine.captureSnapshot();
      lastOption = active?.playback?.selectedOptionId;
      lastAcquireUncached = false;
      pendingResume = { ...snap, paused: false };
      void stop();
      setRestart("Resume");
    }

    function syncBackgroundSuspendTimer() {
      const hidden =
        typeof document !== "undefined" &&
        document.visibilityState === "hidden";
      if (hidden && engine.paused && (active || pending)) {
        if (bgSuspendTimer === undefined) {
          bgSuspendTimer = window.setTimeout(() => {
            bgSuspendTimer = undefined;
            if (
              typeof document !== "undefined" &&
              document.visibilityState === "hidden" &&
              engine.paused &&
              (active || pending)
            ) {
              suspend();
            }
          }, BACKGROUND_PAUSED_SUSPEND_MS);
        }
      } else {
        clearBgSuspendTimer();
      }
    }

    function recover() {
      if (!active?.demuxed) return false;
      if (demuxFailed) return Boolean(pending);
      demuxFailed = true;
      active.failed = true;
      pendingResume ??= engine.captureSnapshot();
      if (!pending) void resolve(active.playback?.selectedOptionId);
      void release(active);
      return true;
    }

    /**
     * Seamless fallback from WebGPU-Player to HTML5/MSE without retry loops.
     * Preserves exact playback position, paused state, rate, and audio/subtitle tracks.
     */
    function fallbackFromWebGpu(_reason: string, snapshot: PlaybackSnapshot) {
      const current = active;
      if (!current || current.engineMode !== "webgpu") return;
      if (webgpuFailed) return;
      webgpuFailed = true;
      pendingResume = {
        ...snapshot,
        time: Math.max(0, snapshot.time),
      };
      const raw = current.rawPlayback ?? current.playback;
      const stream = raw?.primaryStream;
      if (raw && stream && !isMatroska(stream.container)) {
        const initialState = consumeResume();
        current.engineMode = "html5";
        current.demuxed = false;
        setSource({
          playback: raw,
          demuxed: false,
          engineMode: "html5",
          loadId: ++loadSeqRef.current,
          initialState,
        });
        return;
      }
      if (raw && stream && isMatroska(stream.container)) {
        switchingCountRef.current += 1;
        void preparePlaybackStream(
          raw,
          (s, sig, onErr) => engine.prepareMseMatroska(s, sig, onErr),
          demuxFailed,
          current.controller.signal,
          () => {
            if (active === current) recover();
          },
          { webgpuDisabled: true },
        )
          .then((prepared) => {
            if (current.controller.signal.aborted || active !== current) return;
            const initialState = consumeResume();
            current.engineMode = "html5";
            current.demuxed = prepared.demuxed;
            current.playback = prepared.playback;
            flushSync(() => {
              setSource({
                playback: prepared.playback,
                demuxed: prepared.demuxed,
                engineMode: "html5",
                loadId: ++loadSeqRef.current,
                initialState,
              });
            });
          })
          .catch(() => {
            if (!current.controller.signal.aborted && active === current) {
              void resolve(current.playback?.selectedOptionId);
            }
          })
          .finally(() => {
            switchingCountRef.current = Math.max(0, switchingCountRef.current - 1);
          });
        return;
      }
      void resolve(current.playback?.selectedOptionId);
    }

    async function commitPlayback(
      lease: Lease,
      raw: ResolvePlaybackResponse,
      preferredOptionId: string | undefined,
      signal: AbortSignal,
    ): Promise<boolean> {
      let prepared;
      try {
        prepared = await preparePlaybackStream(
          raw,
          (s, sig, onErr) => engine.prepareMseMatroska(s, sig, onErr),
          demuxFailed,
          signal,
          () => {
            if (active === lease) recover();
          },
          { webgpuDisabled: webgpuFailed },
        );
      } catch (err) {
        if (
          !signal.aborted &&
          isMatroska(raw.primaryStream?.container) &&
          !demuxFailed
        ) {
          demuxFailed = true;
          void resolve(preferredOptionId ?? raw.selectedOptionId);
          return false;
        }
        throw err;
      }

      const previous = active;
      if (previous && !pendingResume) {
        pendingResume = engine.captureSnapshot();
      }
      const initialState = consumeResume();
      const previousSubTrack = activeSubtitleTrackRef.current;

      lease.demuxed = prepared.demuxed;
      lease.engineMode = prepared.engineMode;
      lease.playback = prepared.playback;
      lease.rawPlayback = raw;
      active = lease;
      setCacheProgress(null);

      const loadId = ++loadSeqRef.current;
      const show = () => {
        setRestart(null);
        setSource({
          playback: prepared.playback,
          demuxed: prepared.demuxed,
          engineMode: prepared.engineMode,
          loadId,
          initialState,
        });
        setSelectedSubtitleId((id) =>
          pickMatchingSubtitleId(
            id,
            previous?.playback,
            prepared.playback,
            previousSubTrack,
          ),
        );
      };
      if (lease.demuxed) flushSync(show);
      else show();
      void release(previous);
      return true;
    }

    async function failover(reason: PlaybackFailureReason): Promise<boolean> {
      const current = active;
      if (!current?.sessionId || failoverCount >= MAX_AUTO_FAILOVERS)
        return false;
      if (current.playback?.selectedOptionId) {
        excludedOptions.add(current.playback.selectedOptionId);
      }
      pendingResume = engine.captureSnapshot();
      failoverCount += 1;
      const lease: Lease = {
        controller: new AbortController(),
      };
      pending = lease;
      const { signal } = lease.controller;
      switchingCountRef.current += 1;
      try {
        const res = await client.playback.reportPlaybackFailure(
          {
            profileId,
            playbackSessionId: current.sessionId,
            reason,
            excludeOptionIds: [...excludedOptions],
          },
          signal,
        );
        signal.throwIfAborted();
        const next = res.playback;
        if (!next?.primaryStream?.streamUrl) return false;
        lease.sessionId = next.primaryStream.sessionId;
        const ok = await commitPlayback(lease, next, undefined, signal);
        if (ok) onFailoverRef.current?.("Switched stream");
        return ok;
      } catch {
        if (!signal.aborted && active !== lease) void release(lease);
        return false;
      } finally {
        switchingCountRef.current = Math.max(0, switchingCountRef.current - 1);
        if (pending === lease) pending = undefined;
      }
    }

    async function resolve(
      preferredOptionId?: string,
      acquireUncached = false,
      acquisitionSessionId?: string,
    ) {
      clearPoll();
      if (!acquisitionSessionId) void release(pending);
      const lease: Lease = {
        controller: new AbortController(),
        acquisitionSessionId,
        preferredOptionId,
        acquireUncached,
      };
      pending = lease;
      const { signal } = lease.controller;
      const replacingActive = Boolean(active);
      if (replacingActive) switchingCountRef.current += 1;
      setRestart(null);
      setLoading(true);
      setError(null);
      try {
        const { capabilities, diagnostics } = await probeBrowserCapabilities(
          webgpuFailed ? { webgpuSupported: false } : undefined,
        );
        signal.throwIfAborted();
        setHdrDisplaySupported(diagnostics.hdrDisplaySupported);
        if (demuxFailed) {
          capabilities.directContainers = capabilities.directContainers.filter(
            (c) => !isMatroska(c),
          );
        }
        const result = await client.playback.resolvePlayback(
          {
            profileId,
            canonicalMediaId,
            canonicalEpisodeId,
            client: capabilities,
            preferredOptionId,
            acquireUncached: acquireUncached || undefined,
            acquisitionSessionId,
          },
          signal,
        );
        lease.sessionId = result.primaryStream?.sessionId;
        lease.acquisitionSessionId = result.acquisitionSessionId;
        signal.throwIfAborted();

        const progressState = result.cacheProgress?.state;
        if (
          !result.primaryStream?.streamUrl &&
          result.acquisitionSessionId &&
          (progressState === "CACHE_STATE_QUEUED" ||
            progressState === "CACHE_STATE_CACHING")
        ) {
          setCacheProgress(result.cacheProgress ?? null);
          const delayMs = Math.max(
            1000,
            (result.cacheProgress?.retryAfterSeconds ?? 2) * 1000,
          );
          pollTimer = window.setTimeout(() => {
            if (!signal.aborted) {
              void resolve(
                preferredOptionId,
                true,
                result.acquisitionSessionId,
              );
            }
          }, delayMs);
          return;
        }
        await commitPlayback(lease, result, preferredOptionId, signal);
      } catch (err) {
        if (!signal.aborted) {
          const detail =
            err instanceof Error && sanitizeMediaErrorMessage(err.message);
          setError(detail || "Unable to resolve playback stream.");
          setCacheProgress(null);
          if (active && active !== lease) pendingResume = null;
          if (active?.failed) {
            finish("Retry");
          } else if (!active) {
            lastOption = preferredOptionId;
            lastAcquireUncached = acquireUncached;
            setRestart("Retry");
          }
        }
      } finally {
        if (replacingActive) {
          switchingCountRef.current = Math.max(0, switchingCountRef.current - 1);
        }
        if (active !== lease && !(pending === lease && pollTimer !== undefined))
          void release(lease);
        if (pending === lease && pollTimer === undefined) {
          pending = undefined;
          setLoading(false);
        }
      }
    }

    controls.current = {
      select: (id, acquire = false, startFromZero = false) => {
        webgpuFailed = false;
        const snap = engine.captureSnapshot();
        pendingResume = startFromZero ? { ...snap, time: 0 } : snap;
        void resolve(id, acquire);
      },
      recover,
      fallbackFromWebGpu,
      failover,
      isCurrent: (sessionId) => active?.sessionId === sessionId,
      stop,
      cancelAcquisition,
      finish,
      replay: () => {
        if (active || pending) return;
        failoverCount = 0;
        webgpuFailed = false;
        excludedOptions.clear();
        void resolve(lastOption, lastAcquireUncached);
      },
    };
    window.addEventListener("pagehide", suspend);
    document.addEventListener("visibilitychange", syncBackgroundSuspendTimer);
    const unsubBgState = engine.on("statechange", syncBackgroundSuspendTimer);
    void resolve(initialOptionId, initialAcquireUncached);
    return () => {
      window.removeEventListener("pagehide", suspend);
      document.removeEventListener(
        "visibilitychange",
        syncBackgroundSuspendTimer,
      );
      unsubBgState();
      clearBgSuspendTimer();
      controls.current = null;
      void releaseAll();
    };
  }, [
    client,
    profileId,
    canonicalMediaId,
    canonicalEpisodeId,
    initialOptionId,
    initialAcquireUncached,
    launchId,
    mediaReady,
    engine,
    activeSubtitleTrackRef,
  ]);

  const isCurrent = useCallback(
    (id: string) => controls.current?.isCurrent(id) ?? false,
    [],
  );
  const stop = useCallback(
    () => controls.current?.stop() ?? Promise.resolve(),
    [],
  );
  const finish = useCallback(
    (action: "Replay" | "Retry") => controls.current?.finish(action),
    [],
  );
  const fallbackFromWebGpu = useCallback(
    (reason: string, snapshot: PlaybackSnapshot) =>
      controls.current?.fallbackFromWebGpu(reason, snapshot),
    [],
  );

  const isSwitching = useCallback(() => switchingCountRef.current > 0, []);

  return {
    isCurrent,
    isSwitching,
    stop,
    cancelAcquisition: () => controls.current?.cancelAcquisition(),
    finish,
    restart,
    replay: () => controls.current?.replay(),
    source,
    playback: source?.playback ?? null,
    engineMode: source?.engineMode ?? "html5",
    hdrDisplaySupported,
    selectedSubtitleId,
    setSelectedSubtitleId,
    cacheProgress,
    loading,
    error,
    demuxed: source?.demuxed ?? false,
    selectVersion: (
      id: string,
      acquireUncached = false,
      startFromZero = false,
    ) => controls.current?.select(id, acquireUncached, startFromZero),
    recoverVideoError: () => controls.current?.recover() ?? false,
    fallbackFromWebGpu,
    failoverStream: (reason: PlaybackFailureReason) =>
      controls.current?.failover(reason) ?? Promise.resolve(false),
  };
}
