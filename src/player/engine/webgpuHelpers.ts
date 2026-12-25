import type { BrowserAudioTrack } from "../../components/player/TrackPickerPopover.tsx";
import type { WebGpuAudioTrack, WebGpuStats } from "../webgpu/types.ts";

const BASE_SEEK_TOLERANCE_MS = 2_500;
const SMALL_SEEK_THRESHOLD_MS = 500;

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

/**
 * Presentation-aware stall watchdog for WebGPU playback.
 * Never resets on buffering oscillations (`waiting` <-> `playing`); only actual
 * `framesPresented` advancement or explicit lifecycle resets (`load()`, `play()`
 * from user pause, start of a new `seek()`, or clean reopen) advance the anchor.
 */
export class FramePresentationWatchdog {
  private lastPresentedFrames = 0;
  private lastPresentedAtMs = 0;

  constructor(private readonly timeoutMs: number) {}

  reset(stats: WebGpuStats | null): void {
    this.lastPresentedFrames = stats?.framesPresented ?? 0;
    this.lastPresentedAtMs = Date.now();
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
   * Returns true when the pipeline expects frames (active playback, buffering
   * while unpaused, or an unresolved seek) and zero new frames have been
   * presented past the bounded stall deadline.
   */
  check(stats: WebGpuStats, expectingFrames: boolean): boolean {
    if (this.observe(stats)) return false;
    if (!expectingFrames || this.timeoutMs <= 0) return false;
    return Date.now() - this.lastPresentedAtMs >= this.timeoutMs;
  }
}

export interface PendingSeekCheckResult {
  satisfied: boolean;
  presentedSec: number | null;
}

/**
 * Tracks an in-flight WebGPU seek until a real post-seek video frame is
 * presented near the requested target timestamp (rejecting stale pre-seek frames
 * and internal clock movement with zero newly presented frames).
 */
export class PendingSeekTracker {
  private _active = false;
  private _targetSec = 0;
  private _targetMs = 0;
  private baselineFrames = 0;
  private baselinePresentedMs: number | null = null;
  private startedAtMs = 0;

  get active(): boolean {
    return this._active;
  }

  get targetSec(): number {
    return this._targetSec;
  }

  get targetMs(): number {
    return this._targetMs;
  }

  start(
    targetSec: number,
    stats: WebGpuStats | null,
    fallbackPresentedMs: number | null,
  ): void {
    this._active = true;
    this._targetSec = targetSec;
    this._targetMs = Math.round(targetSec * 1000);
    this.baselineFrames = stats?.framesPresented ?? 0;
    const baseline = stats?.presentedMs ?? fallbackPresentedMs;
    this.baselinePresentedMs =
      baseline !== null && Number.isFinite(baseline) ? baseline : null;
    this.startedAtMs = Date.now();
  }

  rebaseAfterReopen(
    stats: WebGpuStats | null,
    fallbackPresentedMs: number | null,
  ): void {
    if (!this._active) return;
    this.baselineFrames = stats?.framesPresented ?? 0;
    const baseline = stats?.presentedMs ?? fallbackPresentedMs;
    this.baselinePresentedMs =
      baseline !== null && Number.isFinite(baseline) ? baseline : null;
    this.startedAtMs = Date.now();
  }

  clear(): void {
    this._active = false;
    this.baselineFrames = 0;
    this.baselinePresentedMs = null;
    this.startedAtMs = 0;
  }

  isSatisfied(
    stats: WebGpuStats | null,
    fallbackPresentedMs: number | null,
    playbackRate: number,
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
    if (distToTarget > toleranceMs) {
      return { satisfied: false, presentedSec: null };
    }

    if (
      this.baselinePresentedMs !== null &&
      Math.abs(this._targetMs - this.baselinePresentedMs) > SMALL_SEEK_THRESHOLD_MS
    ) {
      const distToBaseline = Math.abs(presentedMs - this.baselinePresentedMs);
      if (distToTarget > SMALL_SEEK_THRESHOLD_MS && distToTarget > distToBaseline) {
        return { satisfied: false, presentedSec: null };
      }
    }

    return { satisfied: true, presentedSec: presentedMs / 1000 };
  }

  isTimedOut(timeoutMs: number): boolean {
    if (!this._active || timeoutMs <= 0) return false;
    return Date.now() - this.startedAtMs >= timeoutMs;
  }
}
