import { useCallback, useEffect, useState } from "react";
import type { BrowserAudioTrack } from "../../components/player/TrackPickerPopover.tsx";
import type { WebGpuStats } from "../webgpu/types.ts";
import {
  EMPTY_RECOVERY_DIAGNOSTICS,
  type PlaybackRecoveryDiagnostics,
} from "./types.ts";
import type { UnifiedPlaybackEngine } from "./UnifiedPlaybackEngine.ts";

export interface EngineUiState {
  currentTime: number;
  duration: number;
  bufferedEnd: number;
  playing: boolean;
  paused: boolean;
  ready: boolean;
  buffering: boolean;
  needsUserGesture: boolean;
  volume: number;
  muted: boolean;
  playbackRate: number;
  audioTracks: BrowserAudioTrack[];
  stats: WebGpuStats | null;
  route: string | null;
  diagnostics: PlaybackRecoveryDiagnostics;
  resetTiming: () => void;
  setVolume: (volume: number) => void;
  toggleMute: () => void;
  setPlaybackRate: (rate: number) => void;
}

/**
 * Subscribes React UI state to a UnifiedPlaybackEngine instance without
 * exposing any underlying media elements.
 */
export function useEngineState(engine: UnifiedPlaybackEngine): EngineUiState {
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [paused, setPaused] = useState(false);
  const [ready, setReady] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [needsUserGesture, setNeedsUserGesture] = useState(false);
  const [volume, setVolumeState] = useState(1);
  const [muted, setMutedState] = useState(false);
  const [playbackRate, setPlaybackRateState] = useState(1);
  const [audioTracks, setAudioTracks] = useState<BrowserAudioTrack[]>([]);
  const [stats, setStats] = useState<WebGpuStats | null>(null);
  const [route, setRoute] = useState<string | null>(null);
  const [diagnostics, setDiagnostics] = useState<PlaybackRecoveryDiagnostics>({
    ...EMPTY_RECOVERY_DIAGNOSTICS,
  });

  useEffect(() => {
    const unsubs = [
      engine.on("timeupdate", ({ currentTime: t, bufferedEnd: b }) => {
        setCurrentTime(t);
        setBufferedEnd(b);
      }),
      engine.on("durationchange", ({ duration: d }) => {
        setDuration(d);
      }),
      engine.on("statechange", (state) => {
        setPlaying(state.playing);
        setPaused(state.paused);
        setReady(state.ready);
        setBuffering(state.buffering);
        setNeedsUserGesture(state.needsUserGesture);
      }),
      engine.on("ratechange", ({ playbackRate: r }) => {
        setPlaybackRateState(r);
      }),
      engine.on("seeked", ({ currentTime: t }) => {
        setCurrentTime(t);
      }),
      engine.on("ended", () => {
        setPlaying(false);
      }),
      engine.on("trackschange", ({ audioTracks: tracks }) => {
        setAudioTracks([...tracks]);
      }),
      engine.on(
        "statschange",
        ({ stats: nextStats, route: nextRoute, diagnostics: nextDiag }) => {
          setStats(nextStats);
          setRoute(nextRoute);
          setDiagnostics(nextDiag);
        },
      ),
    ];
    return () => {
      for (const unsub of unsubs) unsub();
    };
  }, [engine]);

  const resetTiming = useCallback(() => {
    setDuration(0);
    setCurrentTime(0);
    setBufferedEnd(0);
    setReady(false);
    setNeedsUserGesture(false);
    setAudioTracks([]);
    setStats(null);
    setRoute(null);
    setDiagnostics(engine.diagnostics);
  }, [engine]);

  const setVolume = useCallback(
    (next: number) => {
      const clamped = Math.min(1, Math.max(0, next));
      setVolumeState(clamped);
      setMutedState(clamped === 0);
      engine.setVolume(clamped);
    },
    [engine],
  );

  const toggleMute = useCallback(() => {
    setMutedState((prev) => {
      const next = !prev;
      engine.setMuted(next);
      return next;
    });
  }, [engine]);

  const setPlaybackRate = useCallback(
    (rate: number) => {
      setPlaybackRateState(rate);
      engine.setPlaybackRate(rate);
    },
    [engine],
  );

  return {
    currentTime,
    duration,
    bufferedEnd,
    playing,
    paused,
    ready,
    buffering,
    needsUserGesture,
    volume,
    muted,
    playbackRate,
    audioTracks,
    stats,
    route,
    diagnostics,
    resetTiming,
    setVolume,
    toggleMute,
    setPlaybackRate,
  };
}
