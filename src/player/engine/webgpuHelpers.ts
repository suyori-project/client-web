import type { BrowserAudioTrack } from "../../components/player/TrackPickerPopover.tsx";
import type { WebGpuAudioTrack, WebGpuStats } from "../webgpu/types.ts";

const BASE_SEEK_TOLERANCE_MS = 2_500;
const SMALL_SEEK_THRESHOLD_MS = 500;
const EOF_CLAMP_TOLERANCE_MS = 8_000;

export function formatWebGpuAudioTrackLabel(
  track: WebGpuAudioTrack,
  index: number,
): string {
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

export function mapWebGpuAudioTracks(
  tracks: readonly WebGpuAudioTrack[],
  activeOrdinal: number | null,
): BrowserAudioTrack[] {
  return tracks.map((track, idx) => ({
    id: String(track.ordinal),
    label: formatWebGpuAudioTrackLabel(track, idx),
    language: track.language ?? "",
    enabled: track.ordinal === activeOrdinal,
  }));
}

/**
 * Extracts the active video decoder backend from a WebGPU-Player route string
 * (e.g. "webcodecs frame-pool, audio decoded-pcm" -> "webcodecs",
 * "gpu frame-pool gpu-package, audio decoded-pcm" -> "gpu (gpu-package)").
 */
export function parseWebGpuDecoderBackend(route: string | null): string | null {
  if (!route) return null;
  const videoPart = route.split(",")[0]?.trim() ?? "";
  if (!videoPart) return null;
  const tokens = videoPart.split(/\s+/).filter(Boolean);
  const backend = tokens[0];
  if (!backend) return null;
  if (tokens.includes("gpu-package")) return `${backend} (gpu-package)`;
  return backend;
}

const WEBGPU_AUDIO_GESTURE_PATTERN =
  /audiocontext\s+resume|prewarmed\s+audiocontext|notallowederror|user\s+activation|user\s+gesture|autoplay/i;

/**
 * Identifies WebGPU startup/playback rejections caused by browser autoplay /
 * AudioContext user-activation restrictions so the engine can prompt for a tap
 * instead of permanently falling back to HTML5.
 */
export function isWebGpuAudioGestureReason(reason: string): boolean {
  return WEBGPU_AUDIO_GESTURE_PATTERN.test(reason);
}

/**
 * Returns true on coarse-pointer (mobile) browsers when autoplay with audio is
 * requested before any user activation has occurred on the document.
 */
export function needsProactiveWebGpuGesture(
  paused: boolean,
  muted: boolean,
): boolean {
  if (paused || muted) return false;
  const nav =
    typeof navigator !== "undefined"
      ? (navigator as Navigator & {
          userActivation?: { hasBeenActive?: boolean };
        })
      : undefined;
  if (nav?.userActivation?.hasBeenActive !== false) return false;
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  try {
    return window.matchMedia("(pointer: coarse)").matches;
  } catch {
    return false;
  }
}

/**
 * Presentation-aware stall watchdog for WebGPU playback.
 * Never resets on buffering oscillations (`waiting` <-> `playing`) and suspends
 * deadline accumulation while the document is hidden (background tab). Only
 * actual `framesPresented` advancement, visibility return, or explicit resets
 * (`load()`, `play()` from user pause, `seek()`, or clean reopen) re-anchor it.
 */
export class FramePresentationWatchdog {
  private lastPresentedFrames = 0;
  private lastPresentedAtMs = 0;
  private hidden = false;

  constructor(private readonly timeoutMs: number) {}

  reset(stats: WebGpuStats | null, baselineFrames?: number): void {
    this.lastPresentedFrames = baselineFrames ?? stats?.framesPresented ?? 0;
    this.lastPresentedAtMs = Date.now();
  }

  setHidden(hidden: boolean, stats: WebGpuStats | null): void {
    if (this.hidden === hidden) return;
    this.hidden = hidden;
    if (!hidden) {
      // Re-anchor cleanly when returning to a visible tab so background rAF
      // suspension never triggers a retroactive stall or rewind.
      if (stats) this.lastPresentedFrames = stats.framesPresented;
      this.lastPresentedAtMs = Date.now();
    }
  }

  /** Records real frame advancement and returns true when framesPresented increased. */
  observe(stats: WebGpuStats): boolean {
    if (stats.framesPresented > this.lastPresentedFrames) {
      this.lastPresentedFrames = stats.framesPresented;
      this.lastPresentedAtMs = Date.now();
      return true;
    }
    return false;
  }

  /**
   * Returns true when the visible pipeline expects frames and zero new frames
   * have been presented past the bounded stall deadline.
   */
  check(stats: WebGpuStats, expectingFrames: boolean): boolean {
    if (this.observe(stats)) return false;
    if (this.hidden || !expectingFrames || this.timeoutMs <= 0) return false;
    return Date.now() - this.lastPresentedAtMs >= this.timeoutMs;
  }
}

export interface PendingSeekCheckResult {
  satisfied: boolean;
  presentedSec: number | null;
}

/**
 * Tracks an in-flight WebGPU seek until a real post-seek video frame is
 * presented at/near/beyond the requested target timestamp — rejecting stale
 * pre-seek frames and clock-only movement without wedging on VFR overshoots,
 * EOF clamping, or background-tab playback advancement.
 */
export class PendingSeekTracker {
  private _active = false;
  private _targetSec = 0;
  private _targetMs = 0;
  private baselineFrames = 0;
  private baselinePresentedMs: number | null = null;
  private startedAtMs = 0;
  private hidden = false;
  private wasHiddenDuringSeek = false;

  get active(): boolean { return this._active; }
  get targetSec(): number { return this._targetSec; }
  get targetMs(): number { return this._targetMs; }

  start(
    targetSec: number,
    stats: WebGpuStats | null,
    fallbackPresentedMs: number | null,
    hidden = false,
  ): void {
    this._active = true;
    this._targetSec = targetSec;
    this._targetMs = Math.round(targetSec * 1000);
    this.baselineFrames = stats?.framesPresented ?? 0;
    const baseline = stats?.presentedMs ?? fallbackPresentedMs;
    this.baselinePresentedMs =
      baseline !== null && Number.isFinite(baseline) ? baseline : null;
    this.startedAtMs = Date.now();
    this.hidden = hidden;
    this.wasHiddenDuringSeek = hidden;
  }

  rebaseAfterReopen(baselineFrames: number, hidden = false): void {
    if (!this._active) return;
    this.baselineFrames = baselineFrames;
    this.baselinePresentedMs = null;
    this.startedAtMs = Date.now();
    this.hidden = hidden;
    if (hidden) this.wasHiddenDuringSeek = true;
  }

  setHidden(hidden: boolean): void {
    if (this.hidden === hidden) return;
    this.hidden = hidden;
    if (this._active) {
      if (hidden) this.wasHiddenDuringSeek = true;
      else this.startedAtMs = Date.now();
    }
  }

  clear(): void {
    this._active = false;
    this.baselineFrames = 0;
    this.baselinePresentedMs = null;
    this.startedAtMs = 0;
    this.wasHiddenDuringSeek = false;
  }

  isSatisfied(
    stats: WebGpuStats | null,
    fallbackPresentedMs: number | null,
    playbackRate: number,
    durationSec = 0,
  ): PendingSeekCheckResult {
    if (!this._active || !stats) {
      return { satisfied: false, presentedSec: null };
    }
    if (stats.framesPresented <= this.baselineFrames) {
      return { satisfied: false, presentedSec: null };
    }
    const presentedMs = stats.presentedMs ?? fallbackPresentedMs;
    if (presentedMs === null || !Number.isFinite(presentedMs) || presentedMs < 0) {
      return { satisfied: false, presentedSec: null };
    }

    const toleranceMs = Math.max(
      BASE_SEEK_TOLERANCE_MS,
      Math.abs(playbackRate || 1) * 2_000,
    );
    const distToTarget = Math.abs(presentedMs - this._targetMs);
    const base = this.baselinePresentedMs;

    // 1. Frame landed within target tolerance (rejecting stale pre-seek frames on small seeks).
    if (distToTarget <= toleranceMs) {
      if (base !== null && Math.abs(this._targetMs - base) > SMALL_SEEK_THRESHOLD_MS) {
        const distToBaseline = Math.abs(presentedMs - base);
        if (distToTarget > SMALL_SEEK_THRESHOLD_MS && distToTarget > distToBaseline) {
          return { satisfied: false, presentedSec: null };
        }
      }
      return { satisfied: true, presentedSec: presentedMs / 1000 };
    }

    // 2. Post-seek frame advanced strictly beyond target (VFR still hold > 2.5s,
    //    catch-up frame drops after keyframe decode, or background-tab advancement).
    if (presentedMs > this._targetMs) {
      const isBackwardSeek = base !== null && this._targetMs < base;
      if (
        !isBackwardSeek ||
        this.wasHiddenDuringSeek ||
        presentedMs < base - SMALL_SEEK_THRESHOLD_MS
      ) {
        return { satisfied: true, presentedSec: presentedMs / 1000 };
      }
    }

    // 3. Container clamped near EOF (last video frame precedes target near duration).
    const durationMs = durationSec > 0 ? durationSec * 1000 : 0;
    if (
      durationMs > 0 &&
      this._targetMs >= durationMs - toleranceMs &&
      presentedMs >= Math.max(0, durationMs - EOF_CLAMP_TOLERANCE_MS) &&
      (base === null || presentedMs > base + SMALL_SEEK_THRESHOLD_MS)
    ) {
      return { satisfied: true, presentedSec: presentedMs / 1000 };
    }

    return { satisfied: false, presentedSec: null };
  }

  isTimedOut(timeoutMs: number): boolean {
    if (!this._active || this.hidden || timeoutMs <= 0) return false;
    return Date.now() - this.startedAtMs >= timeoutMs;
  }
}
