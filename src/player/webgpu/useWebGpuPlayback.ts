import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { ChapterMark, SubtitleTrack } from "../../api/types.ts";
import type { BrowserAudioTrack } from "../../components/player/TrackPickerPopover.tsx";
import {
  feedMatroskaSubtitleBlocks,
  readMatroskaExtras,
  type MatroskaExtras,
} from "../matroska/extras.ts";
import { isMatroska } from "../sessionHelpers.ts";
import { loadShaderPassSources, loadWebGpuEngine } from "./loader.ts";
import type {
  ShaderPresetId,
  WebGpuAudioTrack,
  WebGpuEmbeddedPlayer,
  WebGpuPlayerState,
  WebGpuStats,
} from "./types.ts";

export interface UseWebGpuPlaybackOptions {
  enabled: boolean;
  streamUrl?: string;
  container?: string;
  sizeBytes?: number;
  startSeconds: number;
  volume: number;
  muted: boolean;
  playbackRate: number;
  shaderPreset: ShaderPresetId;
  hdrOutput: boolean;
  showStats: boolean;
  stageRef: RefObject<HTMLDivElement | null>;
  videoRef: RefObject<HTMLVideoElement | null>;
  onFallback: (reason: string, atSeconds: number) => void;
  onStateChange: (state: WebGpuPlayerState) => void;
  onTimeUpdate: (seconds: number) => void;
  onDurationChange: (seconds: number) => void;
  onEnded: () => void;
  onExtrasLoaded: (extras: {
    subtitles: SubtitleTrack[];
    chapters: ChapterMark[];
  }) => void;
}

export interface WebGpuPlaybackHandle {
  active: boolean;
  route: string | null;
  audioTracks: BrowserAudioTrack[];
  stats: WebGpuStats | null;
  shaderLoading: boolean;
  play: () => void;
  pause: () => void;
  togglePlay: () => void;
  seek: (seconds: number) => void;
  setVolume: (volume: number) => void;
  setMuted: (muted: boolean) => void;
  setRate: (rate: number) => void;
  selectAudioTrack: (id: string) => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  getVideoSize: () => { width: number; height: number };
  isPaused: () => boolean;
  subscribeTime: (listener: (seconds: number) => void) => () => void;
}

function formatAudioTrackLabel(track: WebGpuAudioTrack, index: number): string {
  const parts: string[] = [];
  if (track.title) parts.push(track.title);
  else if (track.language) parts.push(track.language.toUpperCase());
  else parts.push(`Audio ${index + 1}`);
  const meta: string[] = [];
  if (track.codec) meta.push(track.codec.toUpperCase());
  if (track.channels) {
    meta.push(
      track.channels === 6
        ? "5.1"
        : track.channels === 8
          ? "7.1"
          : `${track.channels}ch`,
    );
  }
  return meta.length ? `${parts.join(" ")} (${meta.join(" · ")})` : parts[0]!;
}

function mapAudioTracks(
  tracks: readonly WebGpuAudioTrack[],
  activeOrdinal: number | null,
): BrowserAudioTrack[] {
  return tracks.map((track, idx) => ({
    id: String(track.ordinal),
    label: formatAudioTrackLabel(track, idx),
    language: track.language ?? "",
    enabled: track.ordinal === activeOrdinal,
  }));
}

export function useWebGpuPlayback({
  enabled,
  streamUrl,
  container,
  sizeBytes,
  startSeconds,
  volume,
  muted,
  playbackRate,
  shaderPreset,
  hdrOutput,
  showStats,
  stageRef,
  videoRef,
  onFallback,
  onStateChange,
  onTimeUpdate,
  onDurationChange,
  onEnded,
  onExtrasLoaded,
}: UseWebGpuPlaybackOptions): WebGpuPlaybackHandle {
  const playerRef = useRef<WebGpuEmbeddedPlayer | null>(null);
  const extrasRef = useRef<MatroskaExtras | null>(null);
  const stateRef = useRef<WebGpuPlayerState>("loading");
  const timeRef = useRef(0);
  const durationRef = useRef(0);
  const sizeRef = useRef({ width: 1920, height: 1080 });
  const timeListenersRef = useRef(new Set<(seconds: number) => void>());

  const [active, setActive] = useState(false);
  const [route, setRoute] = useState<string | null>(null);
  const [audioTracks, setAudioTracks] = useState<BrowserAudioTrack[]>([]);
  const [stats, setStats] = useState<WebGpuStats | null>(null);
  const [shaderLoading, setShaderLoading] = useState(false);

  const callbacksRef = useRef({
    onFallback,
    onStateChange,
    onTimeUpdate,
    onDurationChange,
    onEnded,
    onExtrasLoaded,
  });
  callbacksRef.current = {
    onFallback,
    onStateChange,
    onTimeUpdate,
    onDurationChange,
    onEnded,
    onExtrasLoaded,
  };

  const initialOptionsRef = useRef({
    startSeconds,
    volume,
    muted,
    playbackRate,
    shaderPreset,
    hdrOutput,
  });
  initialOptionsRef.current = {
    startSeconds,
    volume,
    muted,
    playbackRate,
    shaderPreset,
    hdrOutput,
  };

  useEffect(() => {
    setActive(false);
    setRoute(null);
    setAudioTracks([]);
    setStats(null);
    extrasRef.current = null;
    timeRef.current = 0;
    durationRef.current = 0;
    stateRef.current = "loading";

    if (!enabled || !streamUrl) return;
    const containerEl = stageRef.current;
    const videoEl = videoRef.current;
    if (!containerEl || !videoEl) return;

    const controller = new AbortController();
    const { signal } = controller;
    let instance: WebGpuEmbeddedPlayer | null = null;
    let fellBack = false;

    const triggerFallback = (reason: string, atMs: number) => {
      if (signal.aborted || fellBack) return;
      fellBack = true;
      if (instance) {
        instance.destroy();
        instance = null;
      }
      playerRef.current = null;
      setActive(false);
      setRoute(null);
      callbacksRef.current.onFallback(reason, Math.max(0, atMs / 1000));
    };

    const start = async () => {
      const mod = await loadWebGpuEngine();
      if (signal.aborted) return;
      if (!mod) {
        triggerFallback("webgpu-engine-unavailable", initialOptionsRef.current.startSeconds * 1000);
        return;
      }

      const extrasPromise = isMatroska(container)
        ? readMatroskaExtras(streamUrl, sizeBytes, signal)
        : Promise.resolve(null);

      const player = mod.createEmbeddedPlayer(
        { container: containerEl, video: videoEl },
        {
          onState(nextState) {
            if (signal.aborted) return;
            stateRef.current = nextState;
            callbacksRef.current.onStateChange(nextState);
            if (nextState === "ended") {
              callbacksRef.current.onEnded();
            }
          },
          onTime(ms) {
            if (signal.aborted) return;
            const sec = ms / 1000;
            timeRef.current = sec;
            callbacksRef.current.onTimeUpdate(sec);
            for (const listener of timeListenersRef.current) listener(sec);
          },
          onDuration(ms) {
            if (signal.aborted || ms === null || !Number.isFinite(ms)) return;
            const sec = ms / 1000;
            durationRef.current = sec;
            callbacksRef.current.onDurationChange(sec);
          },
          onFallback(reason, atMs) {
            triggerFallback(reason, atMs);
          },
          onError(message) {
            triggerFallback(message, timeRef.current * 1000);
          },
          onSubtitleBlocks(blocks) {
            if (signal.aborted) return;
            feedMatroskaSubtitleBlocks(extrasRef.current, blocks);
          },
        },
      );
      instance = player;
      playerRef.current = player;

      const opts = initialOptionsRef.current;
      const [extras, initialPasses] = await Promise.all([
        extrasPromise,
        loadShaderPassSources(opts.shaderPreset, signal).catch(() => []),
      ]);
      if (signal.aborted) {
        player.destroy();
        return;
      }
      if (extras) {
        extrasRef.current = extras;
        callbacksRef.current.onExtrasLoaded({
          subtitles: extras.subtitles,
          chapters: extras.chapters,
        });
      }

      if (initialPasses.length > 0) {
        await player.setPasses(initialPasses).catch(() => {});
      }
      if (opts.hdrOutput) {
        await player.setHDROutput(true).catch(() => {});
      }

      const resolvedUrl = new URL(streamUrl, document.baseURI).href;
      const opened = await player.open({
        url: resolvedUrl,
        startMs: Math.max(0, Math.round(opts.startSeconds * 1000)),
        paused: false,
        audioOrdinal: null,
        volume: opts.volume,
        muted: opts.muted,
        rate: opts.playbackRate,
      });
      if (signal.aborted) {
        player.destroy();
        return;
      }
      if (!opened.eligible) {
        triggerFallback(opened.reason, opts.startSeconds * 1000);
        return;
      }

      if (opened.width && opened.height) {
        sizeRef.current = { width: opened.width, height: opened.height };
        for (const listener of timeListenersRef.current) {
          listener(timeRef.current);
        }
      }
      if (opened.durationMs && Number.isFinite(opened.durationMs)) {
        const sec = opened.durationMs / 1000;
        durationRef.current = sec;
        callbacksRef.current.onDurationChange(sec);
      }
      setRoute(opened.route);
      setAudioTracks(mapAudioTracks(opened.audio, opened.audioOrdinal));
      setActive(true);
      setStats(player.stats());
    };

    void start().catch((err) => {
      const msg = err instanceof Error ? err.message : "webgpu-open-failed";
      triggerFallback(msg, initialOptionsRef.current.startSeconds * 1000);
    });

    return () => {
      controller.abort();
      if (instance) {
        instance.destroy();
        instance = null;
      }
      playerRef.current = null;
    };
  }, [enabled, streamUrl, container, sizeBytes, stageRef, videoRef]);

  // Apply lazy-loaded shader presets on demand whenever the user switches presets.
  useEffect(() => {
    const player = playerRef.current;
    if (!active || !player) return;
    const controller = new AbortController();
    setShaderLoading(shaderPreset !== "off");
    void loadShaderPassSources(shaderPreset, controller.signal)
      .then((sources) => {
        if (controller.signal.aborted) return;
        return player.setPasses(sources);
      })
      .then(() => {
        if (!controller.signal.aborted) setStats(player.stats());
      })
      .catch(() => {})
      .finally(() => {
        if (!controller.signal.aborted) setShaderLoading(false);
      });
    return () => controller.abort();
  }, [active, shaderPreset]);

  // Apply HDR output preference.
  useEffect(() => {
    const player = playerRef.current;
    if (!active || !player) return;
    void player.setHDROutput(hdrOutput).then(() => setStats(player.stats())).catch(() => {});
  }, [active, hdrOutput]);

  // Refresh live WebGPU telemetry while Stats for Nerds is open.
  useEffect(() => {
    if (!active || !showStats) return;
    const refresh = () => {
      const current = playerRef.current?.stats() ?? null;
      if (current) setStats(current);
    };
    refresh();
    const timer = window.setInterval(refresh, 500);
    return () => window.clearInterval(timer);
  }, [active, showStats]);

  const play = useCallback(() => {
    playerRef.current?.play();
  }, []);

  const pause = useCallback(() => {
    playerRef.current?.pause();
  }, []);

  const togglePlay = useCallback(() => {
    const player = playerRef.current;
    if (!player) return;
    if (stateRef.current === "playing" || stateRef.current === "waiting") {
      player.pause();
    } else {
      player.play();
    }
  }, []);

  const seek = useCallback((seconds: number) => {
    const player = playerRef.current;
    if (!player) return;
    const max = durationRef.current;
    const clamped = Math.max(0, max > 0 ? Math.min(max, seconds) : seconds);
    timeRef.current = clamped;
    player.seek(Math.round(clamped * 1000));
    callbacksRef.current.onTimeUpdate(clamped);
    for (const listener of timeListenersRef.current) listener(clamped);
  }, []);

  const setVolume = useCallback((v: number) => {
    playerRef.current?.setVolume(v);
  }, []);

  const setMuted = useCallback((m: boolean) => {
    playerRef.current?.setMuted(m);
  }, []);

  const setRate = useCallback((r: number) => {
    playerRef.current?.setRate(r);
  }, []);

  const selectAudioTrack = useCallback((id: string) => {
    const player = playerRef.current;
    const ordinal = Number(id);
    if (!player || !Number.isInteger(ordinal)) return;
    void player
      .setAudio(ordinal)
      .then((res) => {
        if (res.eligible) {
          setAudioTracks(mapAudioTracks(res.audio, res.audioOrdinal));
          setRoute(res.route);
          setStats(player.stats());
        }
      })
      .catch(() => {});
  }, []);

  const getCurrentTime = useCallback(() => timeRef.current, []);
  const getDuration = useCallback(() => durationRef.current, []);
  const getVideoSize = useCallback(() => sizeRef.current, []);
  const isPaused = useCallback(
    () => stateRef.current === "paused" || stateRef.current === "ended",
    [],
  );

  const subscribeTime = useCallback(
    (listener: (seconds: number) => void) => {
      timeListenersRef.current.add(listener);
      return () => {
        timeListenersRef.current.delete(listener);
      };
    },
    [],
  );

  return {
    active,
    route,
    audioTracks,
    stats,
    shaderLoading,
    play,
    pause,
    togglePlay,
    seek,
    setVolume,
    setMuted,
    setRate,
    selectAudioTrack,
    getCurrentTime,
    getDuration,
    getVideoSize,
    isPaused,
    subscribeTime,
  };
}
