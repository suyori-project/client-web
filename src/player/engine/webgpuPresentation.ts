import type { WebGpuStats } from "../webgpu/types.ts";
import {
  EMPTY_RECOVERY_DIAGNOSTICS,
  type PlaybackRecoveryDiagnostics,
  type PresentationProgress,
} from "./types.ts";
import {
  FramePresentationWatchdog,
  PendingSeekTracker,
} from "./webgpuHelpers.ts";

export interface ObservedPresentationUpdate {
  presented: boolean;
  seekResolvedSec: number | null;
  diagnosticsChanged: boolean;
}

/**
 * Cohesive presentation, seek-completion, and bounded-recovery state machine
 * for WebGpuPlaybackEngine. Keeps frame counts monotonic across a clean reopen
 * and ensures zero-frame stalls never advance confirmed presented progress.
 */
export class WebGpuPresentationTracker {
  private readonly watchdog: FramePresentationWatchdog;
  private readonly pendingSeek = new PendingSeekTracker();
  private readonly stallWatchdogMs: number;

  private framesOffset = 0;
  private lastPlayerFrames = 0;
  private _hasPresented = false;
  private confirmedTimeSec: number | null = null;
  private _reopenAttempts = 0;
  private _diagnostics: PlaybackRecoveryDiagnostics = {
    ...EMPTY_RECOVERY_DIAGNOSTICS,
  };

  constructor(stallWatchdogMs: number) {
    this.stallWatchdogMs = stallWatchdogMs;
    this.watchdog = new FramePresentationWatchdog(stallWatchdogMs);
  }

  get seeking(): boolean {
    return this.pendingSeek.active;
  }

  get seekTargetSec(): number {
    return this.pendingSeek.targetSec;
  }

  get seekTargetMs(): number {
    return this.pendingSeek.targetMs;
  }

  get reopenAttempts(): number {
    return this._reopenAttempts;
  }

  get diagnostics(): PlaybackRecoveryDiagnostics {
    return { ...this._diagnostics };
  }

  get presentation(): PresentationProgress {
    return {
      hasPresented: this._hasPresented,
      framesPresented: this.framesOffset + this.lastPlayerFrames,
      presentedTimeSeconds: this.confirmedTimeSec,
      requiresFrameAdvance: true,
    };
  }

  resetForLoad(): void {
    this.pendingSeek.clear();
    this.framesOffset = 0;
    this.lastPlayerFrames = 0;
    this._hasPresented = false;
    this.confirmedTimeSec = null;
    this._reopenAttempts = 0;
    this._diagnostics = { ...EMPTY_RECOVERY_DIAGNOSTICS };
  }

  resetWatchdog(stats: WebGpuStats | null): void {
    this.watchdog.reset(stats);
  }

  setRoute(route: string): void {
    this._diagnostics = { ...this._diagnostics, lastWebGpuRoute: route };
  }

  onSessionOpened(
    stats: WebGpuStats | null,
    presentedMs: number | null,
  ): void {
    this.lastPlayerFrames = stats?.framesPresented ?? 0;
    this.watchdog.reset(stats);
    if (this.pendingSeek.active) {
      this.pendingSeek.rebaseAfterReopen(stats, presentedMs);
    }
  }

  startSeek(
    targetSec: number,
    stats: WebGpuStats | null,
    presentedMs: number | null,
  ): void {
    this.pendingSeek.start(targetSec, stats, presentedMs);
    this.watchdog.reset(stats);
  }

  clearSeek(): void {
    this.pendingSeek.clear();
  }

  observe(
    stats: WebGpuStats,
    fallbackPresentedMs: number | null,
    playbackRate: number,
  ): ObservedPresentationUpdate {
    let presented = false;
    let diagnosticsChanged = false;
    let seekResolvedSec: number | null = null;
    const presentedMs = stats.presentedMs ?? fallbackPresentedMs;

    if (stats.framesPresented > this.lastPlayerFrames) {
      this.lastPlayerFrames = stats.framesPresented;
      this.watchdog.observe(stats);
      if (
        presentedMs !== null &&
        Number.isFinite(presentedMs) &&
        presentedMs >= 0
      ) {
        this.confirmedTimeSec = presentedMs / 1000;
        this._hasPresented = true;
        presented = true;
        if (this._diagnostics.recoveryStatus === "reopening") {
          this._diagnostics = {
            ...this._diagnostics,
            recoveryStatus: "recovered",
          };
          diagnosticsChanged = true;
        }
      }
    }

    if (this.pendingSeek.active) {
      const check = this.pendingSeek.isSatisfied(
        stats,
        presentedMs,
        playbackRate,
      );
      if (check.satisfied) {
        seekResolvedSec = check.presentedSec ?? this.pendingSeek.targetSec;
        this.pendingSeek.clear();
      }
    }

    return { presented, seekResolvedSec, diagnosticsChanged };
  }

  checkStall(stats: WebGpuStats, paused: boolean, ended: boolean): string | null {
    const expectingFrames = (!paused && !ended) || this.pendingSeek.active;
    const stalled =
      this.watchdog.check(stats, expectingFrames) ||
      (this.pendingSeek.active &&
        this.pendingSeek.isTimedOut(this.stallWatchdogMs));
    if (!stalled) return null;
    return this.pendingSeek.active
      ? "webgpu-post-seek-stalled"
      : "webgpu-presentation-stalled";
  }

  recoveryTargetSeconds(
    initialLoadStartSec: number | undefined,
    currentTimeSec: number,
  ): number {
    if (this.pendingSeek.active) return this.pendingSeek.targetSec;
    if (!this._hasPresented && initialLoadStartSec !== undefined) {
      return Math.max(0, initialLoadStartSec);
    }
    if (this.confirmedTimeSec !== null) {
      return Math.max(0, this.confirmedTimeSec);
    }
    return Math.max(0, currentTimeSec);
  }

  beginReopen(reason: string, activeRoute: string | null): void {
    this._reopenAttempts += 1;
    this.framesOffset += this.lastPlayerFrames;
    this.lastPlayerFrames = 0;
    this._diagnostics = {
      reopenAttempts: this._reopenAttempts,
      lastRecoveryReason: reason,
      recoveryStatus: "reopening",
      fallbackReason: null,
      lastWebGpuRoute: activeRoute ?? this._diagnostics.lastWebGpuRoute,
    };
  }

  markFallback(reason: string, activeRoute: string | null): void {
    this._diagnostics = {
      ...this._diagnostics,
      recoveryStatus: "fallback",
      fallbackReason: reason,
      lastWebGpuRoute: activeRoute ?? this._diagnostics.lastWebGpuRoute,
    };
    this.pendingSeek.clear();
  }
}
