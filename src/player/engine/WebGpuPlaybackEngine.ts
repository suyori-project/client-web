import type { ChapterMark, SubtitleTrack } from "../../api/types.ts";
import type { BrowserAudioTrack } from "../../components/player/TrackPickerPopover.tsx";
import {
  isPermanentWebGpuRuntimeError,
  loadShaderPassSources,
  markWebGpuRuntimeIncompatible,
} from "../webgpu/loader.ts";
import type {
  ShaderPresetId,
  WebGpuEmbeddedModule,
  WebGpuEmbeddedPlayer,
  WebGpuPictureStream,
  WebGpuPlayerState,
  WebGpuStats,
} from "../webgpu/types.ts";
import { TypedEmitter } from "./emitter.ts";
import {
  activeAudioTrackPreference,
  type EngineLoadRequest,
  type PlaybackEngine,
  type PlaybackEngineEventMap,
  type PlaybackRecoveryDiagnostics,
  type PlaybackSnapshot,
  type PresentationProgress,
} from "./types.ts";
import {
  isWebGpuAudioGestureReason,
  mapWebGpuAudioTracks,
  needsProactiveWebGpuGesture,
} from "./webgpuHelpers.ts";
import { WebGpuPresentationTracker } from "./webgpuPresentation.ts";
import {
  applyPostReopenControls,
  buildWebGpuReopenRequest,
  openWebGpuSession,
} from "./webgpuSession.ts";

const DEFAULT_STALL_WATCHDOG_MS = 8_000;
const MAX_REOPEN_ATTEMPTS = 1;
const STATS_POLL_ACTIVE_MS = 250;
const STATS_POLL_WATCHDOG_MS = 500;

export interface WebGpuEngineCallbacks {
  onFallback: (reason: string, snapshot: PlaybackSnapshot) => void;
  onExtrasLoaded?: (extras: { subtitles: SubtitleTrack[]; chapters: ChapterMark[] }) => void;
  onShaderLoadingChange?: (loading: boolean) => void;
  loadEngineModule?: () => Promise<WebGpuEmbeddedModule | null>;
  stallWatchdogMs?: number;
}

/**
 * WebGPU-Player playback engine behind the shared PlaybackEngine contract.
 * Enforces presentation-aware seeking, visibility-aware oscillation-proof stall
 * detection, single bounded session reopen, and state-preserving MSE/HTML5 fallback.
 */
export class WebGpuPlaybackEngine
  extends TypedEmitter<PlaybackEngineEventMap>
  implements PlaybackEngine
{
  readonly kind = "webgpu" as const;

  private stageEl: HTMLElement | null = null;
  private videoEl: HTMLVideoElement | null = null;
  private player: WebGpuEmbeddedPlayer | null = null;
  private openController: AbortController | null = null;
  private shaderController: AbortController | null = null;
  private pollTimer: number | null = null;
  private lastLoadRequest: EngineLoadRequest | null = null;
  private pendingGestureRequest: EngineLoadRequest | null = null;
  private pipStream: WebGpuPictureStream | null = null;
  private pipVideo: HTMLVideoElement | null = null;
  private statsVisible = false;
  private fellBack = false;
  private reopening = false;
  private switchingAudio = false;
  private audioSwitchSeq = 0;
  private desiredPaused = false;
  private visibilityAttached = false;

  private _state: WebGpuPlayerState = "loading";
  private _ready = false;
  private _needsUserGesture = false;
  private _currentTime = 0;
  private _duration = 0;
  private _bufferedEnd = 0;
  private _volume = 1;
  private _muted = false;
  private _playbackRate = 1;
  private _audioTracks: BrowserAudioTrack[] = [];
  private _stats: WebGpuStats | null = null;
  private _route: string | null = null;
  private _videoSize = { width: 1920, height: 1080 };
  private _appliedShaderPreset: ShaderPresetId = "off";
  private _appliedHdrOutput = false;
  private _hdrDisplaySupported = false;

  private readonly callbacks: WebGpuEngineCallbacks;
  private readonly tracker: WebGpuPresentationTracker;

  constructor(callbacks: WebGpuEngineCallbacks) {
    super();
    this.callbacks = callbacks;
    this.tracker = new WebGpuPresentationTracker(
      callbacks.stallWatchdogMs ?? DEFAULT_STALL_WATCHDOG_MS,
    );
  }

  get currentTime() { return this._currentTime; }
  get duration() { return this._duration; }
  get bufferedEnd() { return this._bufferedEnd; }
  get playing() { return this._state === "playing" && !this.reopening && !this.switchingAudio && !this._needsUserGesture; }
  get paused() { return this._needsUserGesture || this._state === "paused" || this._state === "ended"; }
  get ended() { return this._state === "ended"; }
  get ready() { return this._ready; }
  get buffering() {
    if (this._needsUserGesture) return false;
    return (
      this._state === "loading" ||
      this._state === "waiting" ||
      this.reopening ||
      this.switchingAudio ||
      this.tracker.seeking
    );
  }
  get needsUserGesture() { return this._needsUserGesture; }
  get playbackRate() { return this._playbackRate; }
  get volume() { return this._volume; }
  get muted() { return this._muted; }
  get audioTracks(): readonly BrowserAudioTrack[] { return this._audioTracks; }
  get stats() { return this._stats; }
  get route() { return this._route; }
  get videoSize() { return this._videoSize; }
  get presentation(): PresentationProgress { return this.tracker.presentation; }
  get diagnostics(): PlaybackRecoveryDiagnostics { return this.tracker.diagnostics; }

  bindSurface(stageEl: HTMLElement | null, videoEl: HTMLVideoElement | null): void {
    this.stageEl = stageEl;
    this.videoEl = videoEl;
  }

  setStatsVisible(visible: boolean): void {
    if (this.statsVisible === visible) return;
    this.statsVisible = visible;
    if (this.player && this._ready) {
      this.refreshStats();
      this.restartPollTimer();
    }
  }

  load(request: EngineLoadRequest): void {
    this.teardownSession();
    this.fellBack = false;
    this.reopening = false;
    this._needsUserGesture = false;
    this.pendingGestureRequest = null;
    this.desiredPaused = request.paused;
    this.tracker.resetForLoad(this.isDocumentHidden());
    this.attachVisibilityListener();
    this.lastLoadRequest = { ...request };
    this._state = request.paused ? "paused" : "loading";
    this._ready = false;
    this._currentTime = Math.max(0, request.startSeconds);
    this._duration = 0;
    this._bufferedEnd = 0;
    this._volume = Math.min(1, Math.max(0, request.volume));
    this._muted = request.muted;
    this._playbackRate = request.playbackRate;
    this._audioTracks = [];
    this._stats = null;
    this._route = null;
    this._hdrDisplaySupported = request.hdrDisplaySupported;
    this._appliedShaderPreset = request.shaderPreset;
    this._appliedHdrOutput = request.hdrOutput && request.hdrDisplaySupported;
    this._videoSize =
      request.videoWidth && request.videoHeight
        ? { width: request.videoWidth, height: request.videoHeight }
        : { width: 1920, height: 1080 };
    const normalizedRequest: EngineLoadRequest = {
      ...request,
      volume: this._volume,
      muted: this._muted,
    };
    if (needsProactiveWebGpuGesture(request.paused, this._muted)) {
      this._needsUserGesture = true;
      this._state = "paused";
      this.pendingGestureRequest = normalizedRequest;
      this.emit("timeupdate", {
        currentTime: this._currentTime,
        bufferedEnd: this._bufferedEnd,
      });
      this.emitState();
      return;
    }
    this.emit("timeupdate", {
      currentTime: this._currentTime,
      bufferedEnd: this._bufferedEnd,
    });
    this.emitState();
    if (this.stageEl && this.videoEl) {
      this.openSession(normalizedRequest, false);
    }
  }

  clear(): void {
    this.detachVisibilityListener();
    this.teardownSession();
    this.reopening = false;
    this._needsUserGesture = false;
    this.pendingGestureRequest = null;
    this.desiredPaused = true;
    this.lastLoadRequest = null;
    this.tracker.clearSeek();
    this._state = "paused";
    this._ready = false;
    this._currentTime = 0;
    this._duration = 0;
    this._bufferedEnd = 0;
    this._audioTracks = [];
    this._stats = null;
    this._route = null;
    this.emitState();
    this.emitStatsChange();
  }

  setShaderPreset(preset: ShaderPresetId): void {
    if (preset === this._appliedShaderPreset) return;
    this._appliedShaderPreset = preset;
    const player = this.player;
    if (!player || !this._ready) return;
    this.shaderController?.abort();
    const controller = new AbortController();
    this.shaderController = controller;
    this.callbacks.onShaderLoadingChange?.(preset !== "off");
    void loadShaderPassSources(preset, controller.signal)
      .then((sources) => (controller.signal.aborted ? undefined : player.setPasses(sources)))
      .then(() => { if (!controller.signal.aborted) this.refreshStats(); })
      .catch(() => {})
      .finally(() => { if (!controller.signal.aborted) this.callbacks.onShaderLoadingChange?.(false); });
  }

  setHdrOutput(enabled: boolean): void {
    const effective = enabled && this._hdrDisplaySupported;
    if (effective === this._appliedHdrOutput) return;
    this._appliedHdrOutput = effective;
    const player = this.player;
    if (!player || !this._ready) return;
    void player.setHDROutput(effective).then(() => this.refreshStats()).catch(() => {});
  }

  async play(): Promise<void> {
    if (this._needsUserGesture) {
      const pending = this.pendingGestureRequest ?? this.lastLoadRequest;
      this._needsUserGesture = false;
      this.pendingGestureRequest = null;
      this.desiredPaused = false;
      if (this.player && this._ready) {
        this.tracker.resetWatchdog(this.player.stats());
        this.player.play();
        this.emitState();
        return;
      }
      if (pending && this.stageEl && this.videoEl) {
        this._state = "loading";
        this.emitState();
        this.openSession(
          {
            ...pending,
            startSeconds: Math.max(0, this._currentTime),
            paused: false,
            volume: this._volume,
            muted: this._muted,
            playbackRate: this._playbackRate,
          },
          false,
        );
        return;
      }
    }
    const wasPaused = this.paused;
    this.desiredPaused = false;
    if (wasPaused) this.tracker.resetWatchdog(this.player?.stats() ?? null);
    if (this.reopening || !this._ready) {
      this._state = "loading";
      this.emitState();
      return;
    }
    this.player?.play();
  }

  pause(): void {
    this.desiredPaused = true;
    if (this.reopening || !this._ready) {
      this._state = "paused";
      this.emitState();
      return;
    }
    this.player?.pause();
  }

  togglePlay(): void {
    if (this._needsUserGesture) {
      void this.play();
      return;
    }
    if (!this.player && !this.reopening) return;
    if (!this._ready && !this.reopening) return;
    if (this._state === "playing" || this._state === "waiting" || this._state === "loading") {
      this.pause();
    } else {
      void this.play();
    }
  }

  seek(seconds: number): void {
    if (!this.player && !this.reopening) return;
    const clamped = Math.max(0, this._duration > 0 ? Math.min(this._duration, seconds) : seconds);
    this._currentTime = clamped;
    this.tracker.startSeek(
      clamped,
      this.player?.stats() ?? null,
      this.player?.presentedMs() ?? null,
      this.isDocumentHidden(),
    );
    this.emit("seeking", { currentTime: clamped });
    this.emit("timeupdate", { currentTime: clamped, bufferedEnd: this._bufferedEnd });
    this.emitState();
    if (this.player && this._ready && !this.reopening) {
      this.player.seek(Math.round(clamped * 1000));
      this.restartPollTimer();
    }
  }

  setPlaybackRate(rate: number): void {
    this._playbackRate = rate;
    this.player?.setRate(rate);
    this.emit("ratechange", { playbackRate: rate });
  }

  setVolume(volume: number): void {
    const clamped = Math.min(1, Math.max(0, volume));
    this._volume = clamped;
    this._muted = clamped === 0;
    this.player?.setVolume(clamped);
    this.player?.setMuted(clamped === 0);
  }

  setMuted(muted: boolean): void {
    this._muted = muted;
    this.player?.setMuted(muted);
  }

  selectAudioTrack(id: string): void {
    const player = this.player;
    const ordinal = Number(id);
    if (!player || !this._ready || this.reopening || !Number.isInteger(ordinal)) return;
    const seq = ++this.audioSwitchSeq;
    const preSwitchStats = player.stats();
    const preSwitchFrames = preSwitchStats?.framesPresented ?? 0;
    const preSwitchPresentedMs = preSwitchStats?.presentedMs ?? player.presentedMs() ?? null;
    this.switchingAudio = true;
    this.tracker.rebaseInPlaceSession(this.isDocumentHidden());
    const baselineTotalFrames = this.tracker.presentation.framesPresented;
    this.emitState();
    void player
      .setAudio(ordinal)
      .then((res) => {
        if (this.player !== player || this.fellBack || seq !== this.audioSwitchSeq) return;
        this.switchingAudio = false;
        if (!res.eligible) {
          this.triggerFallback(res.reason || "webgpu-audio-switch-failed");
          return;
        }
        this._audioTracks = mapWebGpuAudioTracks(res.audio, res.audioOrdinal);
        this._route = res.route;
        this.tracker.setRoute(res.route);
        this.emit("trackschange", { audioTracks: this._audioTracks });
        this.emitState();
        this.refreshStats();
        const s = player.stats();
        const obs = s ? this.observePlayerStats(s) : null;
        if (!this.tracker.seeking && !obs?.seekResolved) {
          const postSwitchPresentedMs = s?.presentedMs ?? player.presentedMs() ?? null;
          const statsChangedDuringSwitch =
            s !== null &&
            (s.framesPresented !== preSwitchFrames ||
              postSwitchPresentedMs !== preSwitchPresentedMs);
          this.syncTimeAfterReady(s, baselineTotalFrames, statsChangedDuringSwitch);
        }
      })
      .catch((err) => {
        if (this.player !== player || this.fellBack || seq !== this.audioSwitchSeq) return;
        this.switchingAudio = false;
        this.triggerFallback(
          err instanceof Error ? err.message : "webgpu-audio-switch-failed",
        );
      });
  }

  async togglePip(): Promise<void> {
    if (typeof document === "undefined") return;
    if (document.pictureInPictureElement) {
      await document.exitPictureInPicture?.().catch(() => {});
      this.cleanupPip();
      return;
    }
    const player = this.player;
    if (!player || !this._ready || !document.pictureInPictureEnabled) return;
    const picture = player.pictureStream();
    if (!picture) return;
    const pipVideo = document.createElement("video") as HTMLVideoElement & {
      requestPictureInPicture?: () => Promise<unknown>;
    };
    if (typeof pipVideo.requestPictureInPicture !== "function") {
      picture.stop();
      return;
    }
    pipVideo.muted = true;
    pipVideo.playsInline = true;
    pipVideo.srcObject = picture.stream;
    this.pipStream = picture;
    this.pipVideo = pipVideo;
    const onLeave = () => {
      this.cleanupPip();
    };
    pipVideo.addEventListener("leavepictureinpicture", onLeave, { once: true });
    try {
      await pipVideo.play().catch(() => {});
      await pipVideo.requestPictureInPicture();
      player.setPictureInPicture(true);
    } catch {
      pipVideo.removeEventListener("leavepictureinpicture", onLeave);
      this.cleanupPip();
    }
  }

  getPresentedTimeSeconds(): number | null {
    const ms = this.player?.presentedMs();
    return ms !== null && ms !== undefined && Number.isFinite(ms)
      ? ms / 1000
      : null;
  }

  captureSnapshot(): PlaybackSnapshot {
    const unpresentedStart =
      !this._ready &&
      !this.tracker.presentation.hasPresented &&
      this.lastLoadRequest &&
      this.lastLoadRequest.startSeconds > 0
        ? this.lastLoadRequest.startSeconds
        : null;
    return {
      time: this.tracker.seeking
        ? this.tracker.seekTargetSec
        : (unpresentedStart ?? this._currentTime),
      paused: this.reopening || !this._ready ? this.desiredPaused : this.paused,
      rate: this._playbackRate,
      volume: this._volume,
      muted: this._muted,
      audioTrack: activeAudioTrackPreference(this._audioTracks) ?? this.lastLoadRequest?.preferredAudioTrack,
    };
  }

  mountOverlayCanvas(canvas: HTMLCanvasElement): () => void {
    if (this.videoEl) {
      this.videoEl.insertAdjacentElement("afterend", canvas);
      return () => canvas.remove();
    }
    if (this.stageEl) {
      this.stageEl.appendChild(canvas);
      return () => canvas.remove();
    }
    return () => {};
  }

  subscribeNativeTextCues(): () => void { return () => {}; }

  destroy(): void {
    this.detachVisibilityListener();
    this.teardownSession();
    this.clearListeners();
    this.stageEl = null;
    this.videoEl = null;
  }

  private isDocumentHidden(): boolean {
    return typeof document !== "undefined" && document.visibilityState === "hidden";
  }

  private readonly handleVisibilityChange = (): void => {
    if (this.fellBack) return;
    this.tracker.setHidden(this.isDocumentHidden(), this.player?.stats() ?? null);
  };

  private attachVisibilityListener(): void {
    if (this.visibilityAttached || typeof document === "undefined") return;
    document.addEventListener("visibilitychange", this.handleVisibilityChange);
    this.visibilityAttached = true;
  }

  private detachVisibilityListener(): void {
    if (!this.visibilityAttached || typeof document === "undefined") return;
    document.removeEventListener("visibilitychange", this.handleVisibilityChange);
    this.visibilityAttached = false;
  }

  private openSession(request: EngineLoadRequest, isReopen: boolean): void {
    if (!this.stageEl || !this.videoEl) return;
    const controller = new AbortController();
    this.openController = controller;
    let preOpenFrames = 0;

    void openWebGpuSession(this.stageEl, this.videoEl, request, this._appliedHdrOutput, controller.signal, {
      loadEngineModule: this.callbacks.loadEngineModule,
      onExtrasLoaded: this.callbacks.onExtrasLoaded,
      onPlayerCreated: (p) => {
        this.player = p;
        preOpenFrames = p.stats()?.framesPresented ?? 0;
      },
      isCurrentPlayer: (p) => this.player === p,
      onState: (next) => {
        if (!this._ready || this.reopening || this.switchingAudio) return;
        this._state = next;
        if (next === "paused") this.desiredPaused = true;
        else if (next === "playing") this.desiredPaused = false;
        if (next === "ended") {
          this.tracker.clearSeek();
          this.restartPollTimer();
        } else {
          const s = this.player?.stats();
          if (s) this.observePlayerStats(s);
        }
        this.emitState();
        if (next === "ended") this.emit("ended", undefined);
      },
      onTime: (ms) => {
        if (!this._ready || this.reopening || this.switchingAudio) return;
        const s = this.player?.stats();
        if (s) this.observePlayerStats(s);
        if (this.tracker.seeking) {
          if (s?.videoAheadMs != null) this._bufferedEnd = this.tracker.seekTargetSec + s.videoAheadMs / 1000;
          return;
        }
        const sec = ms / 1000;
        this._currentTime = sec;
        if (s?.videoAheadMs != null) this._bufferedEnd = sec + s.videoAheadMs / 1000;
        this.emit("timeupdate", { currentTime: sec, bufferedEnd: this._bufferedEnd });
      },
      onDuration: (ms) => {
        if (ms === null || !Number.isFinite(ms)) return;
        this._duration = ms / 1000;
        this.emit("durationchange", { duration: this._duration });
      },
      onError: (message) => {
        if (this.tracker.seeking && this.tracker.reopenAttempts < MAX_REOPEN_ATTEMPTS) {
          this.handleStallOrRecovery(message || "webgpu-seek-error");
          return;
        }
        this.triggerFallback(message || "webgpu-error");
      },
      onFallback: (reason, atMs) => {
        if (
          this._ready &&
          this.tracker.presentation.hasPresented &&
          atMs !== undefined &&
          Number.isFinite(atMs) &&
          atMs > 0 &&
          !this.tracker.seeking
        ) {
          this._currentTime = atMs / 1000;
        }
        this.triggerFallback(reason);
      },
    })
      .then((opened) => {
        if (!opened || controller.signal.aborted || this.player !== opened.player) return;
        if (opened.videoSize) this._videoSize = opened.videoSize;
        if (opened.durationSec !== null) {
          this._duration = opened.durationSec;
          this.emit("durationchange", { duration: this._duration });
        }
        const hidden = this.isDocumentHidden();
        this.reopening = false;
        this._ready = true;
        this._route = opened.route;
        this._audioTracks = opened.audioTracks;
        this.tracker.setRoute(opened.route);

        const wantPaused = this.desiredPaused;
        this._state = wantPaused ? "paused" : "playing";

        const soughtElsewhere =
          this.tracker.seeking && Math.abs(this.tracker.seekTargetSec - request.startSeconds) > 0.25;
        if (soughtElsewhere) {
          this.tracker.startSeek(this.tracker.seekTargetSec, opened.player.stats(), opened.player.presentedMs(), hidden);
          opened.player.seek(this.tracker.seekTargetMs);
        } else {
          this.tracker.prepareSessionBaseline(preOpenFrames, hidden);
        }
        const baselineTotalFrames = this.tracker.presentation.framesPresented;

        const wasSeekingBeforeControls = this.tracker.seeking;
        if (isReopen || wantPaused !== request.paused) {
          applyPostReopenControls(opened.player, request.paused, wantPaused, this._volume, this._muted, this._playbackRate);
        }
        const seekResolvedDuringControls = wasSeekingBeforeControls && !this.tracker.seeking;

        this.emit("trackschange", { audioTracks: this._audioTracks });
        this.emitState();
        this.refreshStats();
        this.restartPollTimer();
        if (!soughtElsewhere) {
          const initialStats = opened.player.stats();
          const obs = initialStats ? this.observePlayerStats(initialStats) : null;
          if (!this.tracker.seeking && !obs?.seekResolved && !seekResolvedDuringControls) {
            this.syncTimeAfterReady(initialStats, baselineTotalFrames);
          }
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          this.triggerFallback(err instanceof Error ? err.message : "webgpu-open-failed");
        }
      });
  }

  private observePlayerStats(
    stats: WebGpuStats,
  ): { presented: boolean; seekResolved: boolean } {
    const update = this.tracker.observe(
      stats,
      this.player?.presentedMs() ?? null,
      this._playbackRate,
      this._duration,
    );
    if (update.diagnosticsChanged) this.emitStatsChange();
    if (update.seekResolvedSec !== null) {
      this._currentTime = update.seekResolvedSec;
      this.updateBufferedEnd(stats);
      this.restartPollTimer();
      this.emit("timeupdate", { currentTime: this._currentTime, bufferedEnd: this._bufferedEnd });
      this.emitState();
      if (update.presented) this.emit("presentation", this.tracker.presentation);
      this.emit("seeked", { currentTime: this._currentTime, paused: this.paused, ended: this.ended });
      return { presented: update.presented, seekResolved: true };
    }
    if (update.presented) this.emit("presentation", this.tracker.presentation);
    return { presented: update.presented, seekResolved: false };
  }

  private updateBufferedEnd(stats: WebGpuStats | null): void {
    if (stats?.videoAheadMs != null && Number.isFinite(stats.videoAheadMs)) {
      this._bufferedEnd = this._currentTime + Math.max(0, stats.videoAheadMs) / 1000;
    }
  }

  private syncTimeAfterReady(
    stats: WebGpuStats | null,
    baselineTotalFrames: number,
    allowPresentedTimeSync = true,
  ): void {
    const presented = this.tracker.presentation;
    if (
      allowPresentedTimeSync &&
      presented.framesPresented > baselineTotalFrames &&
      presented.presentedTimeSeconds !== null &&
      Number.isFinite(presented.presentedTimeSeconds)
    ) {
      this._currentTime = presented.presentedTimeSeconds;
    }
    this.updateBufferedEnd(stats);
    this.emit("timeupdate", {
      currentTime: this._currentTime,
      bufferedEnd: this._bufferedEnd,
    });
  }

  private restartPollTimer(): void {
    if (this.pollTimer !== null) { window.clearInterval(this.pollTimer); this.pollTimer = null; }
    if (!this.player || !this._ready) return;
    const ms = this.statsVisible || this.tracker.seeking ? STATS_POLL_ACTIVE_MS : STATS_POLL_WATCHDOG_MS;
    this.pollTimer = window.setInterval(() => this.pollHealthAndStats(), ms);
  }

  private pollHealthAndStats(): void {
    const player = this.player;
    if (!player || !this._ready || this.reopening || this.switchingAudio || this.fellBack) return;
    const current = player.stats();
    if (!current) return;
    const obs = this.observePlayerStats(current);
    if (
      !obs.seekResolved &&
      obs.presented &&
      this.paused &&
      !this.tracker.seeking &&
      this.tracker.presentation.presentedTimeSeconds !== null
    ) {
      this._currentTime = this.tracker.presentation.presentedTimeSeconds;
      this.updateBufferedEnd(current);
      this.emit("timeupdate", { currentTime: this._currentTime, bufferedEnd: this._bufferedEnd });
    } else {
      this.updateBufferedEnd(current);
    }
    const stallReason = this.tracker.checkStall(current, this.paused, this.ended, this.isDocumentHidden());
    if (stallReason) { this.handleStallOrRecovery(stallReason); return; }
    this._stats = current;
    if (this.statsVisible) this.emitStatsChange();
  }

  private handleStallOrRecovery(reason: string): void {
    const targetSec = this.tracker.recoveryTargetSeconds(this.lastLoadRequest?.startSeconds, this._currentTime);
    if (this.tracker.reopenAttempts < MAX_REOPEN_ATTEMPTS && this.lastLoadRequest && this.stageEl && this.videoEl) {
      const snapshot = this.captureSnapshot();
      this.desiredPaused = snapshot.paused;
      const reopenRequest = buildWebGpuReopenRequest(
        this.lastLoadRequest, targetSec, snapshot,
        this._appliedShaderPreset, this._appliedHdrOutput, this._hdrDisplaySupported,
      );
      this._currentTime = targetSec;
      this.tracker.beginReopen(reason, this._route);
      this.teardownSession();
      this.reopening = true;
      this._ready = false;
      this.emitState();
      this.emitStatsChange();
      this.openSession(reopenRequest, true);
      return;
    }
    this._currentTime = targetSec;
    this.triggerFallback(this.tracker.reopenAttempts > 0 ? `${reason}-after-reopen` : reason);
  }

  private refreshStats(): void {
    this._stats = this.player?.stats() ?? null;
    this.emitStatsChange();
  }

  private emitStatsChange(): void {
    this.emit("statschange", { stats: this._stats, route: this._route, diagnostics: this.tracker.diagnostics });
  }

  private triggerFallback(reason: string): void {
    if (this.fellBack) return;
    if (isWebGpuAudioGestureReason(reason)) {
      this.enterNeedsUserGesture();
      return;
    }
    if (isPermanentWebGpuRuntimeError(reason)) {
      markWebGpuRuntimeIncompatible(reason);
    }
    this.fellBack = true;
    const snapshot = this.captureSnapshot();
    this.tracker.markFallback(reason, this._route);
    this.reopening = false;
    this._needsUserGesture = false;
    this.pendingGestureRequest = null;
    this.detachVisibilityListener();
    this.teardownSession();
    this._ready = false;
    this._route = null;
    this._stats = null;
    this.emitStatsChange();
    this.callbacks.onFallback(reason, snapshot);
  }

  private enterNeedsUserGesture(): void {
    const base = this.lastLoadRequest;
    const snapshot = this.captureSnapshot();
    this.teardownSession();
    this.reopening = false;
    this._ready = false;
    this._state = "paused";
    this._needsUserGesture = true;
    if (base) {
      this.pendingGestureRequest = {
        ...base,
        startSeconds: Math.max(0, snapshot.time),
        paused: false,
        playbackRate: snapshot.rate,
        volume: snapshot.volume,
        muted: snapshot.muted,
        preferredAudioTrack: snapshot.audioTrack,
      };
    }
    this.emitState();
  }

  private cleanupPip(): void {
    this.player?.setPictureInPicture(false);
    if (this.pipStream) {
      this.pipStream.stop();
      this.pipStream = null;
    }
    if (this.pipVideo) {
      this.pipVideo.srcObject = null;
      this.pipVideo = null;
    }
  }

  private teardownSession(): void {
    this.audioSwitchSeq += 1;
    this.switchingAudio = false;
    this.cleanupPip();
    this.openController?.abort();
    this.openController = null;
    this.shaderController?.abort();
    this.shaderController = null;
    if (this.pollTimer !== null) { window.clearInterval(this.pollTimer); this.pollTimer = null; }
    if (this.player) { this.player.destroy(); this.player = null; }
  }

  private emitState(): void {
    this.emit("statechange", {
      playing: this.playing,
      paused: this.paused,
      ended: this.ended,
      ready: this._ready,
      buffering: this.buffering,
      needsUserGesture: this._needsUserGesture,
    });
  }
}
