import type { MediaStreamDescriptor } from "../../api/types.ts";
import type { BrowserAudioTrack } from "../../components/player/TrackPickerPopover.tsx";
import { prepareMatroska } from "../matroska/pipeline.ts";
import { computeBufferedEnd } from "../sessionHelpers.ts";
import { TypedEmitter } from "./emitter.ts";
import {
  attachHtml5VideoListeners,
  readHtml5AudioTracks,
  readHtml5Presentation,
  selectHtml5AudioTrack,
  subscribeHtml5TextCues,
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
}

/**
 * HTML5 / MSE playback engine encapsulating all direct HTMLVideoElement access.
 * No code outside src/player/engine/ interacts with HTMLVideoElement directly.
 */
export class Html5PlaybackEngine
  extends TypedEmitter<PlaybackEngineEventMap>
  implements PlaybackEngine
{
  readonly kind = "html5" as const;

  private video: HTMLVideoElement | null = null;
  private detachListeners: (() => void) | null = null;
  private active = true;
  private pendingStart: PendingStart | null = null;
  private _audioTracks: BrowserAudioTrack[] = [];
  private _buffering = false;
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

  get currentTime(): number {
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
  get playbackRate(): number {
    const el = this.video;
    return el && Number.isFinite(el.playbackRate) && el.playbackRate > 0 ? el.playbackRate : this._playbackRate;
  }
  get volume(): number { return this.video ? this.video.volume : this._volume; }
  get muted(): boolean { return this.video ? this.video.muted : this._muted; }
  get audioTracks(): readonly BrowserAudioTrack[] { return this._audioTracks; }
  get stats() { return null; }
  get route() { return null; }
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
      this.pendingStart = null;
      this.video?.pause();
    }
  }

  bindVideoElement(el: HTMLVideoElement | null): void {
    if (this.video === el && (!el || this.detachListeners !== null)) return;
    this.detachListeners?.();
    this.detachListeners = null;
    this.video = el;
    if (!el) return;

    el.volume = this._volume;
    el.muted = this._muted;
    el.playbackRate = this._playbackRate;

    this.detachListeners = attachHtml5VideoListeners(el, {
      isActive: () => this.active,
      onTimeUpdate: (currentTime, bufferedEnd) => {
        this._currentTime = currentTime;
        this._bufferedEnd = bufferedEnd;
        if (this._hasPresented) this._framesPresented += 1;
        this.emit("timeupdate", { currentTime, bufferedEnd });
      },
      onLoadedMetadata: (videoEl, dur) => {
        this._ready = true;
        this._duration = dur;
        this.emit("durationchange", { duration: dur });
        this._audioTracks = readHtml5AudioTracks(videoEl);
        this.emit("trackschange", { audioTracks: this._audioTracks });
        const wasPausedStart = Boolean(this.pendingStart?.paused);
        this.applyPendingStart(videoEl, dur);
        if (wasPausedStart) this._buffering = false;
        this.emitState();
      },
      onDurationChange: (dur) => {
        this._duration = dur;
        this.emit("durationchange", { duration: dur });
      },
      onWaiting: () => {
        this._buffering = true;
        this.emitState();
      },
      onCanPlay: () => {
        this._ready = true;
        this._buffering = false;
        if (el.readyState >= 2) this._hasPresented = true;
        this.emitState();
      },
      onPlay: (playing) => {
        this._playing = playing;
        this.emitState();
      },
      onPlaying: () => {
        this._ready = true;
        this._playing = true;
        this._buffering = false;
        this._hasPresented = true;
        this._framesPresented += 1;
        this.emitState();
        this.emit("presentation", this.presentation);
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
      onError: (mediaError, message) => {
        this.emit("error", { mediaError, message });
      },
    });
  }

  prepareLoad(request: EngineLoadRequest): void {
    this._volume = Math.min(1, Math.max(0, request.volume));
    this._muted = request.muted;
    this._playbackRate = request.playbackRate;
    this._buffering = !request.paused;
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
    if (this.video) {
      this.video.volume = this._volume;
      this.video.muted = this._muted;
      this.video.playbackRate = this._playbackRate;
    }
    this.emit("timeupdate", {
      currentTime: this._currentTime,
      bufferedEnd: this._bufferedEnd,
    });
    this.emitState();
  }

  clear(): void {
    this.pendingStart = null;
    this._playing = false;
    this._buffering = false;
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
    if (this.video) await this.video.play();
  }

  pause(): void {
    this.video?.pause();
  }

  togglePlay(): void {
    const el = this.video;
    if (!el) return;
    if (!this.ready && this.duration <= 0) return;
    if (el.paused) void el.play().catch(() => {});
    else el.pause();
  }

  seek(seconds: number): void {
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
    return {
      time: el && Number.isFinite(el.currentTime) ? el.currentTime : this._currentTime,
      paused: el ? el.paused || el.ended : !this._playing,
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

  destroy(): void {
    this.detachListeners?.();
    this.detachListeners = null;
    this.pendingStart = null;
    this.clearListeners();
    this.video = null;
  }

  private applyPendingStart(el: HTMLVideoElement, dur: number): void {
    const pending = this.pendingStart;
    if (!pending) return;
    this.pendingStart = null;

    el.playbackRate = pending.playbackRate;
    this._playbackRate = pending.playbackRate;

    if (pending.preferredAudioTrack && this._audioTracks.length > 0) {
      const matched = matchAudioTrack(this._audioTracks, pending.preferredAudioTrack);
      if (matched && !matched.enabled) this.selectAudioTrack(matched.id);
    }

    if (pending.startSeconds > 0 && dur > 0) {
      el.currentTime = Math.min(pending.startSeconds, dur);
      this._currentTime = el.currentTime;
    } else if (pending.startSeconds === 0 && el.currentTime !== 0) {
      el.currentTime = 0;
      this._currentTime = 0;
    }

    if (pending.paused) {
      if (!el.paused) el.pause();
    } else if (el.paused) {
      void el.play().catch(() => {
        if (this.video === el && el.paused) {
          this._buffering = false;
          this.emitState();
        }
      });
    }
  }

  private emitState(): void {
    this.emit("statechange", {
      playing: this.playing,
      paused: this.paused,
      ended: this.ended,
      ready: this.ready,
      buffering: this._buffering,
    });
  }
}
