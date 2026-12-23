import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import type { SuyoriConnectClient } from "../api/connectClient.ts";
import type {
  CacheProgress,
  PlaybackFailureReason,
  ResolvePlaybackResponse,
} from "../api/types.ts";
import { probeBrowserCapabilities, type RendererMode } from "./capabilities.ts";
import {
  pickMatchingSubtitleId,
  preparePlaybackStream,
} from "./sessionCommit.ts";
import { isMatroska } from "./sessionHelpers.ts";
import { sanitizeMediaErrorMessage } from "./videoError.ts";

const MAX_AUTO_FAILOVERS = 3;

interface PlaybackTarget {
  profileId: string;
  canonicalMediaId: string;
  canonicalEpisodeId?: string;
  initialOptionId?: string;
  initialAcquireUncached?: boolean;
  mediaReady: boolean;
  videoRef: RefObject<HTMLVideoElement | null>;
  onFailover?: (message: string) => void;
}

interface Lease {
  sessionId?: string;
  acquisitionSessionId?: string;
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
  fallbackFromWebGpu: (reason: string, atSeconds: number) => void;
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
    mediaReady,
    videoRef,
    onFailover,
  }: PlaybackTarget,
) {
  const [source, setSource] = useState<{
    playback: ResolvePlaybackResponse;
    demuxed: boolean;
    engineMode: RendererMode;
  } | null>(null);
  const [selectedSubtitleId, setSelectedSubtitleId] = useState("");
  const [restart, setRestart] = useState<"Replay" | "Resume" | "Retry" | null>(
    null,
  );
  const [cacheProgress, setCacheProgress] = useState<CacheProgress | null>(
    null,
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hdrDisplaySupported, setHdrDisplaySupported] = useState(false);
  const controls = useRef<Controls | null>(null);
  const onFailoverRef = useRef(onFailover);
  onFailoverRef.current = onFailover;
  const resume = useRef<{
    time: number;
    playing: boolean;
    rate: number;
  } | null>(null);

  useEffect(() => {
    setError(null);
    setRestart(null);
    setSource(null);
    setSelectedSubtitleId("");
    setCacheProgress(null);
    resume.current = null;
    if (!mediaReady || !profileId || !canonicalMediaId) {
      setLoading(false);
      return;
    }

    let active: Lease | undefined;
    let pending: Lease | undefined;
    let pollTimer: number | undefined;
    let demuxFailed = false;
    let webgpuFailed = false;
    let failoverCount = 0;
    const excludedOptions = new Set<string>();

    const clearPoll = () => {
      if (pollTimer !== undefined) {
        window.clearTimeout(pollTimer);
        pollTimer = undefined;
      }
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
      const requested = pending;
      const previous = active;
      pending = active = undefined;
      setCacheProgress(null);
      await Promise.all([release(requested), release(previous)]);
    }

    function stop() {
      const stopping = releaseAll();
      videoRef.current?.pause();
      setSource(null);
      setLoading(false);
      setRestart(null);
      return stopping;
    }

    function cancelAcquisition() {
      clearPoll();
      const requested = pending;
      pending = undefined;
      setCacheProgress(null);
      setLoading(false);
      void release(requested);
    }

    let lastOption: string | undefined;
    function finish(action: "Replay" | "Retry") {
      if (!active) return;
      lastOption = active.playback?.selectedOptionId;
      resume.current = {
        time: 0,
        playing: true,
        rate: videoRef.current?.playbackRate ?? 1,
      };
      void release(active);
      active = undefined;
      setSource(null);
      setRestart(action);
    }

    function suspend() {
      if (!active && !pending) return;
      const video = videoRef.current;
      lastOption = active?.playback?.selectedOptionId;
      resume.current = {
        time: video?.currentTime ?? 0,
        playing: true,
        rate: video?.playbackRate ?? 1,
      };
      void stop();
      setRestart("Resume");
    }

    function recover() {
      if (!active?.demuxed) return false;
      if (demuxFailed) return Boolean(pending);
      demuxFailed = true;
      active.failed = true;
      if (!pending) void resolve(active.playback?.selectedOptionId);
      void release(active);
      return true;
    }

    /**
     * Seamless fallback from WebGPU-Player to HTML5/MSE without retry loops.
     * Preserves playback position and tries local HTML5/MSE playback first;
     * if the current stream requires server renegotiation (e.g. unsupported
     * container/codec for HTML5), re-resolves with HTML5-only capabilities.
     */
    function fallbackFromWebGpu(_reason: string, atSeconds: number) {
      const current = active;
      if (!current || current.engineMode !== "webgpu") return;
      if (webgpuFailed) return;
      webgpuFailed = true;
      resume.current = {
        time: Math.max(0, atSeconds),
        playing: true,
        rate: videoRef.current?.playbackRate ?? 1,
      };
      const raw = current.rawPlayback ?? current.playback;
      const stream = raw?.primaryStream;
      if (raw && stream && !isMatroska(stream.container)) {
        // Direct-playable container (MP4/WebM): switch cleanly to native HTML5
        // on the same session without re-negotiating with Core.
        current.engineMode = "html5";
        current.demuxed = false;
        setSource({ playback: raw, demuxed: false, engineMode: "html5" });
        return;
      }
      // For Matroska or streams requiring HTML5 capability negotiation, try
      // local MSE Matroska first or re-resolve with HTML5-only capabilities.
      if (raw && stream && isMatroska(stream.container)) {
        const video = videoRef.current;
        void preparePlaybackStream(
          raw,
          video,
          demuxFailed,
          current.controller.signal,
          () => {
            if (active === current) recover();
          },
          { webgpuDisabled: true },
        )
          .then((prepared) => {
            if (current.controller.signal.aborted || active !== current) return;
            current.engineMode = "html5";
            current.demuxed = prepared.demuxed;
            current.playback = prepared.playback;
            flushSync(() => {
              setSource({
                playback: prepared.playback,
                demuxed: prepared.demuxed,
                engineMode: "html5",
              });
            });
          })
          .catch(() => {
            if (!current.controller.signal.aborted && active === current) {
              void resolve(current.playback?.selectedOptionId);
            }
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
      const video = videoRef.current;
      let prepared;
      try {
        prepared = await preparePlaybackStream(
          raw,
          video,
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
      if (previous && video && previous.engineMode === "html5") {
        resume.current ??= {
          time: video.currentTime,
          playing: !video.paused && !video.ended,
          rate: video.playbackRate,
        };
      }
      lease.demuxed = prepared.demuxed;
      lease.engineMode = prepared.engineMode;
      lease.playback = prepared.playback;
      lease.rawPlayback = raw;
      active = lease;
      setCacheProgress(null);
      const show = () => {
        setRestart(null);
        setSource({
          playback: prepared.playback,
          demuxed: prepared.demuxed,
          engineMode: prepared.engineMode,
        });
        setSelectedSubtitleId((id) =>
          pickMatchingSubtitleId(id, previous?.playback, prepared.playback),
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
      failoverCount += 1;
      const lease: Lease = { controller: new AbortController() };
      pending = lease;
      const { signal } = lease.controller;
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
      const lease: Lease = { controller: new AbortController() };
      pending = lease;
      const { signal } = lease.controller;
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
          if (active !== lease) resume.current = null;
          if (active?.failed) finish("Retry");
        }
      } finally {
        if (active !== lease && !lease.acquisitionSessionId)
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
        if (startFromZero) {
          const video = videoRef.current;
          resume.current = {
            time: 0,
            playing: Boolean(video && !video.paused && !video.ended),
            rate: video?.playbackRate ?? 1,
          };
        }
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
        void resolve(lastOption);
      },
    };
    window.addEventListener("pagehide", suspend);
    void resolve(initialOptionId, initialAcquireUncached);
    return () => {
      window.removeEventListener("pagehide", suspend);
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
    mediaReady,
    videoRef,
  ]);

  function resumePlayback(video: HTMLVideoElement) {
    if (!resume.current || !video.duration) return;
    const { time, playing, rate } = resume.current;
    resume.current = null;
    video.currentTime = Math.min(time, video.duration);
    video.playbackRate = rate;
    if (playing) void video.play().catch(() => {});
  }

  const isCurrent = useCallback(
    (id: string) => controls.current?.isCurrent(id) ?? false,
    [],
  );
  const stop = useCallback(
    () => controls.current?.stop() ?? Promise.resolve(),
    [],
  );

  return {
    isCurrent,
    stop,
    cancelAcquisition: () => controls.current?.cancelAcquisition(),
    finish: (action: "Replay" | "Retry") => controls.current?.finish(action),
    restart,
    replay: () => controls.current?.replay(),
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
    fallbackFromWebGpu: (reason: string, atSeconds: number) =>
      controls.current?.fallbackFromWebGpu(reason, atSeconds),
    failoverStream: (reason: PlaybackFailureReason) =>
      controls.current?.failover(reason) ?? Promise.resolve(false),
    resumePlayback,
  };
}
