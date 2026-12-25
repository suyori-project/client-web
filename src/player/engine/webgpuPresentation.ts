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
 * for WebGpuPlaybackEngine. Keeps frame counts monotonic across a clean reopen,
 * suspends stall deadlines while the tab is hidden, and ignores stale pre-seek
 * frames so they never mutate confirmed progress or recovery state.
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

  get seeking(): boolean { return this.pendingSeek.active; }
  get seekTargetSec(): number { return this.pendingSeek.targetSec; }
  get seekTargetMs(): number { return this.pendingSeek.targetMs; }
  get reopenAttempts(): number { return this._reopenAttempts; }
  get diagnostics(): PlaybackRecoveryDiagnostics { return { ...this._diagnostics }; }
  get presentation(): PresentationProgress {
    return {
      hasPresented: this._hasPresented,
      framesPresented: this.framesOffset + this.lastPlayerFrames,
      presentedTimeSeconds: this.confirmedTimeSec,
      requiresFrameAdvance: true,
    };
  }

  resetForLoad(hidden = false): void {
    this.pendingSeek.clear();
    this.framesOffset = 0;
    this.lastPlayerFrames = 0;
    this._hasPresented = false;
    this.confirmedTimeSec = null;
    this._reopenAttempts = 0;
    this._diagnostics = { ...EMPTY_RECOVERY_DIAGNOSTICS };
    this.watchdog.reset(null, 0);
    this.watchdog.setHidden(hidden, null);
    this.pendingSeek.setHidden(hidden);
  }

  resetWatchdog(stats: WebGpuStats | null): void {
    this.watchdog.reset(stats);
  }

  setHidden(hidden: boolean, stats: WebGpuStats | null): void {
    this.watchdog.setHidden(hidden, stats);
    this.pendingSeek.setHidden(hidden);
  }

  setRoute(route: string): void {
    this._diagnostics = { ...this._diagnostics, lastWebGpuRoute: route };
  }

  /**
   * Establishes the pre-open frame baseline right before `observe` runs on a
   * newly opened player so Frame #1 presented during `open()`/`setAudio()` is
   * never swallowed on paused loads or paused post-seek reopens.
   */
  prepareSessionBaseline(preOpenFrames: number, hidden: boolean): void {
    this.lastPlayerFrames = preOpenFrames;
    this.watchdog.reset(null, preOpenFrames);
    this.watchdog.setHidden(hidden, null);
    if (this.pendingSeek.active) {
      this.pendingSeek.rebaseAfterReopen(preOpenFrames, hidden);
    }
  }

  /**
   * Rolls the monotonic frame offset and rebases player-local counters when
   * WebGPU-Player resets its internal presenter session in place (e.g. setAudio).
   */
  rebaseInPlaceSession(hidden: boolean): void {
    this.framesOffset += this.lastPlayerFrames;
    this.lastPlayerFrames = 0;
    this.watchdog.reset(null, 0);
    this.watchdog.setHidden(hidden, null);
    if (this.pendingSeek.active) {
      this.pendingSeek.rebaseAfterReopen(0, hidden);
    }
  }

  startSeek(
    targetSec: number,
    stats: WebGpuStats | null,
    presentedMs: number | null,
    hidden = false,
  ): void {
    this.pendingSeek.start(targetSec, stats, presentedMs, hidden);
    this.watchdog.reset(stats);
    this.watchdog.setHidden(hidden, stats);
  }

  clearSeek(): void {
    this.pendingSeek.clear();
  }

  observe(
    stats: WebGpuStats,
    fallbackPresentedMs: number | null,
    playbackRate: number,
    durationSec = 0,
  ): ObservedPresentationUpdate {
    let presented = false;
    let diagnosticsChanged = false;
    let seekResolvedSec: number | null = null;
    const presentedMs = stats.presentedMs ?? fallbackPresentedMs;

    if (this.pendingSeek.active) {
      const check = this.pendingSeek.isSatisfied(
        stats,
        presentedMs,
        playbackRate,
        durationSec,
      );
      if (!check.satisfied) {
        return { presented: false, seekResolvedSec: null, diagnosticsChanged: false };
      }
      seekResolvedSec = check.presentedSec ?? this.pendingSeek.targetSec;
      this.pendingSeek.clear();
    }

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

    return { presented, seekResolvedSec, diagnosticsChanged };
  }

  checkStall(
    stats: WebGpuStats,
    paused: boolean,
    ended: boolean,
    hidden: boolean,
  ): string | null {
    if (hidden) return null;
    if (this.pendingSeek.active) {
      return this.pendingSeek.isTimedOut(this.stallWatchdogMs)
        ? "webgpu-post-seek-stalled"
        : null;
    }
    return this.watchdog.check(stats, !paused && !ended)
      ? "webgpu-presentation-stalled"
      : null;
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
