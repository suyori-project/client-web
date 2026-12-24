import type { BrowserAudioTrack } from "../../components/player/TrackPickerPopover.tsx";
import type { RendererMode } from "../capabilities.ts";
import type { ShaderPresetId, WebGpuStats } from "../webgpu/types.ts";

export interface PlaybackEngineState {
  playing: boolean;
  paused: boolean;
  ended: boolean;
  ready: boolean;
  buffering: boolean;
}

export interface AudioTrackPreference {
  id?: string;
  language?: string;
  label?: string;
}

export interface PlaybackSnapshot {
  time: number;
  paused: boolean;
  rate: number;
  volume: number;
  muted: boolean;
  audioTrack?: AudioTrackPreference;
}

export interface EngineLoadRequest {
  streamUrl: string;
  container?: string;
  sizeBytes?: number;
  startSeconds: number;
  paused: boolean;
  playbackRate: number;
  volume: number;
  muted: boolean;
  preferredAudioTrack?: AudioTrackPreference;
  shaderPreset: ShaderPresetId;
  hdrOutput: boolean;
  hdrDisplaySupported: boolean;
}

export interface PlaybackEngineError {
  message: string;
  mediaError?: MediaError | null;
  recoverable?: boolean;
}

export interface PlaybackEngineEventMap {
  timeupdate: { currentTime: number; bufferedEnd: number };
  statechange: PlaybackEngineState;
  durationchange: { duration: number };
  ratechange: { playbackRate: number };
  seeking: { currentTime: number };
  seeked: { currentTime: number; paused: boolean; ended: boolean };
  ended: undefined;
  trackschange: { audioTracks: readonly BrowserAudioTrack[] };
  statschange: { stats: WebGpuStats | null; route: string | null };
  error: PlaybackEngineError;
}

export type PlaybackEngineEventName = keyof PlaybackEngineEventMap;

/**
 * Shared playback engine contract unifying WebGPU-Player and HTML5/MSE playback.
 * All player features (controls, hotkeys, skip segments, subtitles, Watch Together,
 * progress reporting, and session transitions) interact strictly through this interface.
 */
export interface PlaybackEngine {
  readonly kind: RendererMode;
  readonly currentTime: number;
  readonly duration: number;
  readonly bufferedEnd: number;
  readonly playing: boolean;
  readonly paused: boolean;
  readonly ended: boolean;
  readonly ready: boolean;
  readonly buffering: boolean;
  readonly playbackRate: number;
  readonly volume: number;
  readonly muted: boolean;
  readonly audioTracks: readonly BrowserAudioTrack[];
  readonly stats: WebGpuStats | null;
  readonly route: string | null;
  readonly videoSize: { width: number; height: number };

  play(): Promise<void>;
  pause(): void;
  togglePlay(): void;
  seek(seconds: number): void;
  setPlaybackRate(rate: number): void;
  setVolume(volume: number): void;
  setMuted(muted: boolean): void;
  selectAudioTrack(id: string): void;
  togglePip(): Promise<void>;
  captureSnapshot(): PlaybackSnapshot;

  on<K extends PlaybackEngineEventName>(
    event: K,
    listener: (payload: PlaybackEngineEventMap[K]) => void,
  ): () => void;

  /** Mounts a subtitle overlay canvas (ASS/PGS) onto the active video surface. */
  mountOverlayCanvas(canvas: HTMLCanvasElement): () => void;
  /** Subscribes to native <track> text cue updates (HTML5 engine only). */
  subscribeNativeTextCues(listener: (cueText: string) => void): () => void;
  /** Optional native video element accessor used only by JASSUB in HTML5 mode. */
  getNativeVideoElement?(): HTMLVideoElement | null;

  destroy(): void;
}

function norm(value?: string): string {
  return (value ?? "").trim().toLowerCase();
}

/**
 * Picks the best matching audio track across version switches or engine fallbacks:
 * prefers exact language + label, then language, then track id.
 */
export function matchAudioTrack(
  tracks: readonly BrowserAudioTrack[],
  preferred?: AudioTrackPreference,
): BrowserAudioTrack | undefined {
  if (!preferred || tracks.length === 0) return undefined;
  const lang = norm(preferred.language);
  const label = norm(preferred.label);
  const id = preferred.id;

  if (lang && label) {
    const exact = tracks.find(
      (t) => norm(t.language) === lang && norm(t.label) === label,
    );
    if (exact) return exact;
  }
  if (lang) {
    const byLang = tracks.find((t) => norm(t.language) === lang);
    if (byLang) return byLang;
  }
  if (label) {
    const byLabel = tracks.find((t) => norm(t.label) === label);
    if (byLabel) return byLabel;
  }
  if (id) {
    return tracks.find((t) => t.id === id);
  }
  return undefined;
}

export function activeAudioTrackPreference(
  tracks: readonly BrowserAudioTrack[],
): AudioTrackPreference | undefined {
  const active = tracks.find((t) => t.enabled);
  if (!active) return undefined;
  return {
    id: active.id,
    language: active.language || undefined,
    label: active.label || undefined,
  };
}
