import type { MediaStreamDescriptor } from "../../api/types.ts";
import type { BrowserAudioTrack } from "../../components/player/TrackPickerPopover.tsx";
import { prepareMatroska } from "../matroska/pipeline.ts";
import { computeBufferedEnd, isHlsStream } from "../sessionHelpers.ts";
import { TypedEmitter } from "./emitter.ts";
import {
  attachHlsStream,
  type HlsModuleLoader,
  type HlsSessionHandle,
} from "./hlsAdapter.ts";
import {
  attachHtml5VideoListeners,
  HTML5_HAVE_METADATA,
  HTML5_NETWORK_IDLE,
  HTML5_NETWORK_LOADING,
  isAbortPlayError,
  readHtml5AudioTracks,
  readHtml5Presentation,
  selectHtml5AudioTrack,
  subscribeHtml5TextCues,
  videoMatchesStreamUrl,
} from "./html5Bindings.ts";
import {
  activeAudioTrackPreference,
  EMPTY_RECOVERY_DIAGNOSTICS,
  matchAudioTrack,
  type AudioTrackPreference,
  type EngineLoadRequest,
  type PlaybackEngine,
  type PlaybackEngineEventMap,
  type PlaybackRecoveryDiagnostics,
  type PlaybackSnapshot,
  type PresentationProgress,
} from "./types.ts";

interface PendingStart {
  startSeconds: number;
  paused: boolean;
  playbackRate: number;
  preferredAudioTrack?: AudioTrackPreference;
  controlsApplied?: boolean;
}

const STARTUP_IDLE_TIMEOUT_MS = 2_500;

export interface Html5EngineOptions {
  loadHlsModule?: HlsModuleLoader;
}

/**
 * HTML5 / MSE / HLS playback engine encapsulating all direct HTMLVideoElement access.
 * No code outside src/player/engine/ interacts with HTMLVideoElement directly.
 */
export class Html5PlaybackEngine
  extends TypedEmitter<PlaybackEngineEventMap>
  implements PlaybackEngine
{
  readonly kind = "html5" as const;

  private readonly loadHlsModule?: HlsModuleLoader;
  private video: HTMLVideoElement | null = null;
  private detachListeners: (() => void) | null = null;
  private hlsHandle: HlsSessionHandle | null = null;
  private hlsAbort: AbortController | null = null;
  private hlsManagedMse = false;
  private pendingLoadRequest: EngineLoadRequest | null = null;
  private active = true;
  private pendingStart: PendingStart | null = null;
  private lastStreamUrl = "";
  private loadSeq = 0;
  private startupIdleTimer: number | null = null;
  private _route: string | null = null;
  private _audioTracks: BrowserAudioTrack[] = [];
  private _buffering = false;
  private _needsUserGesture = false;
  private _playing = false;
  private _ready = false;
  private _volume = 1;
  private _muted = false;
  private _playbackRate = 1;
  private _duration = 0;
  private _currentTime = 0;
  private _bufferedEnd = 0;
  private _hasPresented = false;
  private _framesPresented = 0;

  constructor(options?: Html5EngineOptions) {
    super();
    this.loadHlsModule = options?.loadHlsModule;
  }

  get currentTime(): number {
    if (this.hasUnappliedResumeStart(this.video)) {
      return this.pendingStart!.startSeconds;
    }
    const el = this.video;
    return el && Number.isFinite(el.currentTime) ? el.currentTime : this._currentTime;
  }
  get duration(): number {
    const el = this.video;
    return el && Number.isFinite(el.duration) && el.duration > 0 ? el.duration : this._duration;
  }
  get bufferedEnd(): number { return this.video ? computeBufferedEnd(this.video) : this._bufferedEnd; }
  get playing(): boolean { return this.video ? this._playing && !this.video.paused && !this.video.ended : this._playing; }
  get paused(): boolean {
    if (this._needsUserGesture) return true;
    if (!this._ready && this.pendingStart) return this.pendingStart.paused;
    return this.video ? this.video.paused : !this._playing;
  }
  get ended(): boolean { return this.video ? this.video.ended : false; }
  get ready(): boolean {
    if (this._ready) return true;
    if (this.pendingStart) return false;
    return this.video ? this.video.readyState > 0 : false;
  }
  get buffering(): boolean { return this._buffering; }
  get needsUserGesture(): boolean { return this._needsUserGesture; }
  get playbackRate(): number {
    const el = this.video;
    return el && Number.isFinite(el.playbackRate) && el.playbackRate > 0 ? el.playbackRate : this._playbackRate;
  }
  get volume(): number { return this.video ? this.video.volume : this._volume; }
  get muted(): boolean { return this.video ? this.video.muted : this._muted; }
  get audioTracks(): readonly BrowserAudioTrack[] { return this._audioTracks; }
  get stats() { return null; }
  get route() { return this._route; }
  get presentation(): PresentationProgress {
    return readHtml5Presentation(
      this.video,
      this._hasPresented,
      this._framesPresented,
      this.currentTime,
    );
  }
  get diagnostics(): PlaybackRecoveryDiagnostics { return { ...EMPTY_RECOVERY_DIAGNOSTICS }; }
  get videoSize(): { width: number; height: number } {
    return { width: this.video?.videoWidth || 0, height: this.video?.videoHeight || 0 };
  }

  setActive(active: boolean): void {
    this.active = active;
    if (!active) {
      this.clearStartupIdleTimer();
      this.teardownHls();
      this.loadSeq += 1;
      this.pendingStart = null;
      this.pendingLoadRequest = null;
      this.lastStreamUrl = "";
      this._route = null;
      this._needsUserGesture = false;
      this.video?.pause();
    }
  }

  bindVideoElement(el: HTMLVideoElement | null): void {
    if (this.video === el && (!el || this.detachListeners !== null)) return;
    this.detachListeners?.();
    this.detachListeners = null;
    this.video = el;
    if (!el) return;

    el.preload = "auto";
    el.volume = this._volume;
    el.muted = this._muted;
    el.playbackRate = this._playbackRate;

    this.detachListeners = attachHtml5VideoListeners(el, {
      isActive: () => this.active,
      onTimeUpdate: (currentTime, bufferedEnd) => {
        this._bufferedEnd = bufferedEnd;
        if (this.hasUnappliedResumeStart(el) && currentTime < 1) {
          this.emit("timeupdate", {
            currentTime: this.pendingStart!.startSeconds,
            bufferedEnd,
          });
          return;
        }
        this._currentTime = currentTime;
        if (this._hasPresented) this._framesPresented += 1;
        this.emit("timeupdate", { currentTime, bufferedEnd });
      },
      onLoadedMetadata: (videoEl, dur) => {
        this.handleLoadedMetadata(videoEl, dur);
      },
      onDurationChange: (dur) => {
        this._duration = dur;
        if (this.pendingStart && this.pendingStart.startSeconds > 0 && dur > 0) {
          this.applyPendingStart(el, dur);
        }
        this.emit("durationchange", { duration: dur });
      },
      onWaiting: () => {
        this._buffering = true;
        this.emitState();
      },
      onCanPlay: () => {
        this.clearStartupIdleTimer();
        this._ready = true;
        this._buffering = false;
        if (this.pendingStart && this.pendingStart.startSeconds > 0) {
          this.applyPendingStart(el, this.duration);
        }
        if (!el.paused && !el.ended) this._needsUserGesture = false;
        if (
          el.readyState >= 2 &&
          (!this.pendingStart || this.pendingStart.startSeconds <= 0)
        ) {
          this._hasPresented = true;
        }
        this.emitState();
      },
      onPlay: (playing) => {
        this.clearStartupIdleTimer();
        this._playing = playing;
        this._needsUserGesture = false;
        this.emitState();
      },
      onPlaying: () => {
        this.clearStartupIdleTimer();
        this._ready = true;
        this._playing = true;
        this._buffering = false;
        this._needsUserGesture = false;
        if (this.pendingStart && this.pendingStart.startSeconds > 0) {
          this.applyPendingStart(el, this.duration);
        }
        if (!this.pendingStart || this.pendingStart.startSeconds <= 0) {
          this._hasPresented = true;
          this._framesPresented += 1;
          this.emitState();
          this.emit("presentation", this.presentation);
        } else {
          this.emitState();
        }
      },
      onPause: () => {
        this._playing = false;
        this.emitState();
      },
      onRateChange: (playbackRate) => {
        this._playbackRate = playbackRate;
        this.emit("ratechange", { playbackRate });
      },
      onSeeking: (currentTime) => {
        this._currentTime = currentTime;
        this.emit("seeking", { currentTime });
      },
      onSeeked: (currentTime, paused, ended) => {
        this._currentTime = currentTime;
        this._hasPresented = true;
        this._framesPresented += 1;
        this.emit("presentation", this.presentation);
        this.emit("timeupdate", { currentTime, bufferedEnd: this.bufferedEnd });
        this.emit("seeked", { currentTime, paused, ended });
      },
      onEnded: () => {
        this._playing = false;
        this.emitState();
        this.emit("ended", undefined);
      },
      onSuspend: () => {
        if (
          !this._ready &&
          this.pendingStart &&
          !this.lastStreamUrl.startsWith("blob:") &&
          el.readyState === 0 &&
          el.networkState <= HTML5_NETWORK_IDLE
        ) {
          this.enterNeedsUserGesture();
        }
      },
      onError: (mediaError, message) => {
        this.clearStartupIdleTimer();
        this._needsUserGesture = false;
        this.emit("error", { mediaError, message });
      },
    });

    if (this.active && this.pendingLoadRequest) {
      const req = this.pendingLoadRequest;
      this.pendingLoadRequest = null;
      if (isHlsStream(req.container, req.streamUrl)) {
        this.startHlsAttach(el, req, this.loadSeq);
      } else {
        this.syncElementLoadState(el, req.streamUrl);
      }
    } else if (this.active && this.pendingStart && this.lastStreamUrl) {
      this.syncElementLoadState(el, this.lastStreamUrl);
    }
  }

  prepareLoad(request: EngineLoadRequest): void {
    this.clearStartupIdleTimer();
    this.teardownHls();
    this.loadSeq += 1;
    const seq = this.loadSeq;
    this.lastStreamUrl = request.streamUrl;
    this._route = null;
    this._volume = Math.min(1, Math.max(0, request.volume));
    this._muted = request.muted;
    this._playbackRate = request.playbackRate;
    this._buffering = !request.paused;
    this._needsUserGesture = false;
    this._playing = false;
    this._ready = false;
    this._duration = 0;
    this._currentTime = Math.max(0, request.startSeconds);
    this._bufferedEnd = 0;
    this._audioTracks = [];
    this._hasPresented = false;
    this._framesPresented = 0;
    this.pendingStart = {
      startSeconds: Math.max(0, request.startSeconds),
      paused: request.paused,
      playbackRate: request.playbackRate,
      preferredAudioTrack: request.preferredAudioTrack,
    };
    const el = this.video;
    if (el) {
      el.preload = "auto";
      el.volume = this._volume;
      el.muted = this._muted;
      el.playbackRate = this._playbackRate;
    }
    this.emit("timeupdate", {
      currentTime: this._currentTime,
      bufferedEnd: this._bufferedEnd,
    });
    this.emitState();
    this.emit("statschange", {
      stats: null,
      route: this._route,
      diagnostics: this.diagnostics,
    });
    if (el && this.active) {
      this.pendingLoadRequest = null;
      if (isHlsStream(request.container, request.streamUrl)) {
        this.startHlsAttach(el, request, seq);
      } else {
        this.syncElementLoadState(el, request.streamUrl);
      }
    } else if (this.active) {
      this.pendingLoadRequest = { ...request };
    }
  }

  clear(): void {
    this.clearStartupIdleTimer();
    this.teardownHls();
    this.loadSeq += 1;
    this.pendingStart = null;
    this.pendingLoadRequest = null;
    this.lastStreamUrl = "";
    this._route = null;
    this._playing = false;
    this._buffering = false;
    this._needsUserGesture = false;
    this._ready = false;
    this._duration = 0;
    this._currentTime = 0;
    this._bufferedEnd = 0;
    this._audioTracks = [];
    this._hasPresented = false;
    this._framesPresented = 0;
    this.video?.pause();
    this.emitState();
  }

  prepareMseMatroska(
    stream: MediaStreamDescriptor,
    signal: AbortSignal,
    onFailure: () => void,
  ) {
    if (!this.video) return Promise.reject(new Error("No compatible stream is available."));
    return prepareMatroska(stream, this.video, signal, onFailure);
  }

  async play(): Promise<void> {
    const el = this.video;
    if (!el) return;
    this.clearStartupIdleTimer();
    const seq = this.loadSeq;
    const hadNeedsGesture = this._needsUserGesture;
    if (this.pendingStart) this.pendingStart.paused = false;
    if (hadNeedsGesture) {
      this._needsUserGesture = false;
      this.emitState();
    }
    try {
      await el.play();
    } catch (err) {
      if (this.video === el && this.active && seq === this.loadSeq && el.paused) {
        const isStuckPreMetadataAbort =
          el.readyState === 0 && el.networkState <= HTML5_NETWORK_IDLE;
        if (!isAbortPlayError(err) || isStuckPreMetadataAbort) {
          this._needsUserGesture = true;
          this._buffering = false;
          this.emitState();
        }
      }
      throw err;
    }
  }

  pause(): void {
    this.video?.pause();
  }

  togglePlay(): void {
    const el = this.video;
    if (!el) return;
    if (!this._needsUserGesture && !this.ready && this.duration <= 0) return;
    if (el.paused) {
      this.clearStartupIdleTimer();
      const seq = this.loadSeq;
      const shouldBuffer = !this._ready || el.readyState < 3;
      if (this.pendingStart) this.pendingStart.paused = false;
      this._needsUserGesture = false;
      if (shouldBuffer) this._buffering = true;
      this.emitState();
      this.invokeElementPlay(el, seq);
    } else {
      el.pause();
    }
  }

  seek(seconds: number): void {
    this.pendingStart = null;
    const el = this.video;
    if (!el) return;
    const max = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : this._duration;
    el.currentTime = Math.max(0, max > 0 ? Math.min(max, seconds) : seconds);
    this._currentTime = el.currentTime;
    this.emit("timeupdate", { currentTime: this._currentTime, bufferedEnd: this.bufferedEnd });
  }

  setPlaybackRate(rate: number): void {
    this._playbackRate = rate;
    if (this.video) this.video.playbackRate = rate;
    this.emit("ratechange", { playbackRate: rate });
  }

  setVolume(volume: number): void {
    const clamped = Math.min(1, Math.max(0, volume));
    this._volume = clamped;
    this._muted = clamped === 0;
    if (this.video) {
      this.video.volume = clamped;
      this.video.muted = clamped === 0;
    }
  }

  setMuted(muted: boolean): void {
    this._muted = muted;
    if (this.video) this.video.muted = muted;
  }

  selectAudioTrack(id: string): void {
    if (this.hlsHandle?.selectAudioTrack(id)) {
      return;
    }
    const tracks = selectHtml5AudioTrack(this.video, id);
    if (!tracks) return;
    this._audioTracks = tracks;
    this.emit("trackschange", { audioTracks: tracks });
  }

  async togglePip(): Promise<void> {
    const el = this.video as
      | (HTMLVideoElement & { requestPictureInPicture?: () => Promise<void> })
      | null;
    if (!el?.requestPictureInPicture) return;
    if (document.pictureInPictureElement) {
      await document.exitPictureInPicture?.().catch(() => {});
    } else {
      await el.requestPictureInPicture().catch(() => {});
    }
  }

  captureSnapshot(): PlaybackSnapshot {
    const el = this.video;
    const preMetadataPending = !this._ready ? this.pendingStart : null;
    const time = this.hasUnappliedResumeStart(el)
      ? this.pendingStart!.startSeconds
      : el && Number.isFinite(el.currentTime)
        ? el.currentTime
        : this._currentTime;
    const paused = preMetadataPending
      ? preMetadataPending.paused
      : this._needsUserGesture
        ? false
        : el
          ? el.paused || el.ended
          : !this._playing;
    return {
      time,
      paused,
      rate:
        el && Number.isFinite(el.playbackRate) && el.playbackRate > 0
          ? el.playbackRate
          : this._playbackRate,
      volume: el ? el.volume : this._volume,
      muted: el ? el.muted : this._muted,
      audioTrack: activeAudioTrackPreference(this._audioTracks),
    };
  }

  mountOverlayCanvas(canvas: HTMLCanvasElement): () => void {
    if (!this.video) return () => {};
    this.video.insertAdjacentElement("afterend", canvas);
    return () => canvas.remove();
  }

  subscribeNativeTextCues(listener: (cueText: string) => void): () => void {
    return this.video ? subscribeHtml5TextCues(this.video, listener) : () => {};
  }

  getNativeVideoElement(): HTMLVideoElement | null {
    return this.video;
  }

  enterNativeFullscreen(): boolean {
    const el = this.video as
      | (HTMLVideoElement & { webkitEnterFullscreen?: () => void })
      | null;
    if (typeof el?.webkitEnterFullscreen === "function") {
      try {
        el.webkitEnterFullscreen();
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  destroy(): void {
    this.clearStartupIdleTimer();
    this.teardownHls();
    this.loadSeq += 1;
    this.detachListeners?.();
    this.detachListeners = null;
    this.pendingStart = null;
    this.pendingLoadRequest = null;
    this.lastStreamUrl = "";
    this._route = null;
    this._needsUserGesture = false;
    this.clearListeners();
    this.video = null;
  }

  private teardownHls(): void {
    this.hlsAbort?.abort();
    this.hlsAbort = null;
    this.hlsHandle?.destroy();
    this.hlsHandle = null;
    this.hlsManagedMse = false;
  }

  private startHlsAttach(
    el: HTMLVideoElement,
    request: EngineLoadRequest,
    seq: number,
  ): void {
    const controller = new AbortController();
    this.hlsAbort = controller;
    void attachHlsStream(
      el,
      request,
      {
        onRoute: (route) => {
          if (!this.active || seq !== this.loadSeq || controller.signal.aborted) {
            return;
          }
          this._route = route;
          this.hlsManagedMse = route === "HLS.js (MSE)";
          this.emit("statschange", {
            stats: null,
            route: this._route,
            diagnostics: this.diagnostics,
          });
        },
        onDuration: (dur) => {
          if (!this.active || seq !== this.loadSeq || controller.signal.aborted) {
            return;
          }
          this._duration = dur;
          if (this.pendingStart && this.pendingStart.startSeconds > 0 && dur > 0) {
            this.applyPendingStart(el, dur);
          }
          this.emit("durationchange", { duration: dur });
        },
        onAudioTracks: (tracks) => {
          if (!this.active || seq !== this.loadSeq || controller.signal.aborted) {
            return;
          }
          this._audioTracks = tracks;
          this.emit("trackschange", { audioTracks: tracks });
        },
        onFatalError: (message) => {
          if (!this.active || seq !== this.loadSeq || controller.signal.aborted) {
            return;
          }
          this.clearStartupIdleTimer();
          this._needsUserGesture = false;
          this._buffering = false;
          this.emitState();
          this.emit("error", { mediaError: el.error, message });
        },
      },
      { signal: controller.signal, loadHlsModule: this.loadHlsModule },
    ).then((handle) => {
      if (!handle) return;
      if (!this.active || seq !== this.loadSeq || controller.signal.aborted) {
        handle.destroy();
        return;
      }
      this.hlsHandle = handle;
      this.hlsManagedMse = handle.managesMse;
    });
  }

  private hasUnappliedResumeStart(el: HTMLVideoElement | null): boolean {
    if (!this.pendingStart || this.pendingStart.startSeconds <= 0) {
      return false;
    }
    const elTime = el && Number.isFinite(el.currentTime) ? el.currentTime : 0;
    if (!this._ready) return elTime === 0;
    return !this._hasPresented && elTime < 1;
  }

  private clearStartupIdleTimer(): void {
    if (this.startupIdleTimer !== null) {
      window.clearTimeout(this.startupIdleTimer);
      this.startupIdleTimer = null;
    }
  }

  private enterNeedsUserGesture(): void {
    this.clearStartupIdleTimer();
    this._needsUserGesture = true;
    this._buffering = false;
    this.emitState();
  }

  private syncElementLoadState(el: HTMLVideoElement, streamUrl: string): void {
    const hasLoadedResource =
      el.networkState === HTML5_NETWORK_IDLE ||
      el.networkState === HTML5_NETWORK_LOADING;
    if (
      el.readyState >= HTML5_HAVE_METADATA &&
      hasLoadedResource &&
      videoMatchesStreamUrl(el, streamUrl)
    ) {
      this.handleLoadedMetadata(el, Number.isFinite(el.duration) ? el.duration : 0);
      return;
    }
    const attrSrc = el.getAttribute("src") ?? "";
    const isBlob = streamUrl.startsWith("blob:") || attrSrc.startsWith("blob:");
    if (
      el.readyState === 0 &&
      Boolean(attrSrc) &&
      !isBlob &&
      el.networkState !== HTML5_NETWORK_LOADING &&
      typeof el.load === "function"
    ) {
      el.load();
    }
    if (
      !this._ready &&
      !this._needsUserGesture &&
      this.pendingStart &&
      Boolean(attrSrc) &&
      !isBlob
    ) {
      const seq = this.loadSeq;
      this.startupIdleTimer = window.setTimeout(() => {
        this.startupIdleTimer = null;
        if (
          !this.active ||
          this.video !== el ||
          seq !== this.loadSeq ||
          this._ready ||
          !this.pendingStart
        ) {
          return;
        }
        if (el.readyState === 0 && el.networkState <= HTML5_NETWORK_IDLE) {
          this.enterNeedsUserGesture();
        }
      }, STARTUP_IDLE_TIMEOUT_MS);
    }
  }

  private handleLoadedMetadata(videoEl: HTMLVideoElement, dur: number): void {
    this.clearStartupIdleTimer();
    this._ready = true;
    const effectiveDur =
      Number.isFinite(dur) && dur > 0 ? dur : this._duration;
    if (effectiveDur > 0) {
      this._duration = effectiveDur;
      this.emit("durationchange", { duration: effectiveDur });
    }
    if (!this.hlsManagedMse) {
      this._audioTracks = readHtml5AudioTracks(videoEl);
      this.emit("trackschange", { audioTracks: this._audioTracks });
    }
    const wasPausedStart = Boolean(this.pendingStart?.paused);
    this.applyPendingStart(videoEl, effectiveDur);
    if (wasPausedStart) {
      this._buffering = false;
      this._needsUserGesture = false;
    } else if (!videoEl.paused && !videoEl.ended && videoEl.readyState >= 3) {
      this._playing = true;
      this._buffering = false;
      this._needsUserGesture = false;
      this._hasPresented = true;
    }
    this.emitState();
  }

  private invokeElementPlay(el: HTMLVideoElement, seq: number): void {
    const playResult = el.play();
    if (playResult && typeof playResult.catch === "function") {
      void playResult.catch((err) => {
        if (this.video !== el || !this.active || seq !== this.loadSeq) return;
        if (el.paused) {
          const isStuckPreMetadataAbort =
            el.readyState === 0 && el.networkState <= HTML5_NETWORK_IDLE;
          if (!isAbortPlayError(err) || isStuckPreMetadataAbort) {
            this._needsUserGesture = true;
          }
          this._buffering = false;
          this.emitState();
        }
      });
    }
  }

  private applyPendingStart(el: HTMLVideoElement, dur: number): void {
    const pending = this.pendingStart;
    if (!pending) return;

    if (!pending.controlsApplied) {
      el.playbackRate = pending.playbackRate;
      this._playbackRate = pending.playbackRate;

      if (pending.preferredAudioTrack && this._audioTracks.length > 0) {
        const matched = matchAudioTrack(this._audioTracks, pending.preferredAudioTrack);
        if (matched && !matched.enabled) this.selectAudioTrack(matched.id);
      }
    }

    let seekApplied = true;
    if (pending.startSeconds > 0) {
      const effectiveDur =
        Number.isFinite(dur) && dur > 0
          ? dur
          : Number.isFinite(el.duration) && el.duration > 0
            ? el.duration
            : this._duration;
      const target =
        effectiveDur > 0
          ? Math.min(pending.startSeconds, effectiveDur)
          : pending.startSeconds;
      const alreadyNearTarget =
        this.hlsManagedMse &&
        Number.isFinite(el.currentTime) &&
        Math.abs(el.currentTime - target) <= 1.5;
      if (alreadyNearTarget) {
        this._currentTime = el.currentTime;
      } else if (effectiveDur > 0) {
        el.currentTime = target;
        this._currentTime = el.currentTime;
      } else if (el.seekable && el.seekable.length > 0) {
        const seekableEnd = el.seekable.end(el.seekable.length - 1);
        if (Number.isFinite(seekableEnd) && seekableEnd >= pending.startSeconds) {
          el.currentTime = pending.startSeconds;
          this._currentTime = el.currentTime;
        } else {
          seekApplied = false;
        }
      } else {
        seekApplied = false;
      }
    } else if (
      pending.startSeconds === 0 &&
      el.currentTime !== 0 &&
      !(this.hlsManagedMse && el.currentTime > 0 && el.currentTime <= 0.5)
    ) {
      el.currentTime = 0;
      this._currentTime = 0;
    } else if (pending.startSeconds === 0 && el.currentTime > 0) {
      this._currentTime = el.currentTime;
    }

    if (!pending.controlsApplied) {
      pending.controlsApplied = true;
      if (pending.paused) {
        if (!el.paused) el.pause();
      } else if (el.paused) {
        this.invokeElementPlay(el, this.loadSeq);
      }
    }

    if (seekApplied) {
      this.pendingStart = null;
    }
  }

  private emitState(): void {
    this.emit("statechange", {
      playing: this.playing,
      paused: this.paused,
      ended: this.ended,
      ready: this.ready,
      buffering: this._buffering,
      needsUserGesture: this._needsUserGesture,
    });
  }
}
