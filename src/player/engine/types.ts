import type { BrowserAudioTrack } from "../../components/player/TrackPickerPopover.tsx";
import type { RendererMode } from "../capabilities.ts";
import type { ShaderPresetId, WebGpuStats } from "../webgpu/types.ts";

export interface PlaybackEngineState {
  playing: boolean;
  paused: boolean;
  ended: boolean;
  ready: boolean;
  buffering: boolean;
  needsUserGesture: boolean;
}

export interface PresentationProgress {
  /** Whether at least one real video frame has been presented in the current load. */
  hasPresented: boolean;
  /** Session-monotonic count of presented video frames (never decreases across clean reopens). */
  framesPresented: number;
  /** Last confirmed presented media timestamp in seconds, or null if none confirmed. */
  presentedTimeSeconds: number | null;
  /** Whether periodic progress heartbeats must confirm new video frame advancement. */
  requiresFrameAdvance: boolean;
}

export interface PlaybackRecoveryDiagnostics {
  /** Number of bounded WebGPU session reopens attempted for the current stream. */
  reopenAttempts: number;
  /** Reason for the last recovery reopen attempt, if any. */
  lastRecoveryReason: string | null;
  /** Outcome of the latest recovery sequence. */
  recoveryStatus: "reopening" | "recovered" | "fallback" | null;
  /** Reason WebGPU fell back to MSE/HTML5, if fallback occurred. */
  fallbackReason: string | null;
  /** Last known WebGPU route string (preserved across fallback for Stats for Nerds). */
  lastWebGpuRoute: string | null;
}

export const EMPTY_RECOVERY_DIAGNOSTICS: Readonly<PlaybackRecoveryDiagnostics> =
  Object.freeze({
    reopenAttempts: 0,
    lastRecoveryReason: null,
    recoveryStatus: null,
    fallbackReason: null,
    lastWebGpuRoute: null,
  });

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
  videoWidth?: number;
  videoHeight?: number;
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
  statschange: {
    stats: WebGpuStats | null;
    route: string | null;
    diagnostics: PlaybackRecoveryDiagnostics;
  };
  presentation: PresentationProgress;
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
  readonly needsUserGesture: boolean;
  readonly playbackRate: number;
  readonly volume: number;
  readonly muted: boolean;
  readonly audioTracks: readonly BrowserAudioTrack[];
  readonly stats: WebGpuStats | null;
  readonly route: string | null;
  readonly presentation: PresentationProgress;
  readonly diagnostics: PlaybackRecoveryDiagnostics;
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
  /** Optional high-precision presented media timestamp for frame-locked overlays. */
  getPresentedTimeSeconds?(): number | null;
  /** Optional iOS Safari native video fullscreen fallback. */
  enterNativeFullscreen?(): boolean;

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
