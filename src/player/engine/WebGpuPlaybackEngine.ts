import type { ChapterMark, SubtitleTrack } from "../../api/types.ts";
import type { BrowserAudioTrack } from "../../components/player/TrackPickerPopover.tsx";
import { loadShaderPassSources } from "../webgpu/loader.ts";
import type {
  ShaderPresetId,
  WebGpuEmbeddedModule,
  WebGpuEmbeddedPlayer,
  WebGpuPlayerState,
  WebGpuStats,
} from "../webgpu/types.ts";
import { TypedEmitter } from "./emitter.ts";
import {
  activeAudioTrackPreference,
  type EngineLoadRequest,
  type PlaybackEngine,
  type PlaybackEngineEventMap,
  type PlaybackSnapshot,
} from "./types.ts";
import {
  FramePresentationWatchdog,
  mapWebGpuAudioTracks,
} from "./webgpuHelpers.ts";
import { openWebGpuSession } from "./webgpuSession.ts";

const DEFAULT_STALL_WATCHDOG_MS = 12_000;
const STATS_POLL_VISIBLE_MS = 250;
const STATS_POLL_WATCHDOG_MS = 500;

export interface WebGpuEngineCallbacks {
  onFallback: (reason: string, snapshot: PlaybackSnapshot) => void;
  onExtrasLoaded?: (extras: {
    subtitles: SubtitleTrack[];
    chapters: ChapterMark[];
  }) => void;
  onShaderLoadingChange?: (loading: boolean) => void;
  loadEngineModule?: () => Promise<WebGpuEmbeddedModule | null>;
  stallWatchdogMs?: number;
}

/**
 * WebGPU-Player playback engine behind the shared PlaybackEngine contract.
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
  private statsVisible = false;
  private fellBack = false;

  private _state: WebGpuPlayerState = "loading";
  private _ready = false;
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
  private readonly watchdog: FramePresentationWatchdog;

  constructor(callbacks: WebGpuEngineCallbacks) {
    super();
    this.callbacks = callbacks;
    this.watchdog = new FramePresentationWatchdog(
      callbacks.stallWatchdogMs ?? DEFAULT_STALL_WATCHDOG_MS,
    );
  }

  get currentTime() { return this._currentTime; }
  get duration() { return this._duration; }
  get bufferedEnd() { return this._bufferedEnd; }
  get playing() { return this._state === "playing"; }
  get paused() { return this._state === "paused" || this._state === "ended"; }
  get ended() { return this._state === "ended"; }
  get ready() { return this._ready; }
  get buffering() { return this._state === "loading" || this._state === "waiting"; }
  get playbackRate() { return this._playbackRate; }
  get volume() { return this._volume; }
  get muted() { return this._muted; }
  get audioTracks(): readonly BrowserAudioTrack[] { return this._audioTracks; }
  get stats() { return this._stats; }
  get route() { return this._route; }
  get videoSize() { return this._videoSize; }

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

    if (!this.stageEl || !this.videoEl) return;

    const controller = new AbortController();
    this.openController = controller;
    void openWebGpuSession(
      this.stageEl,
      this.videoEl,
      { ...request, volume: this._volume, muted: this._muted },
      this._appliedHdrOutput,
      controller.signal,
      {
        loadEngineModule: this.callbacks.loadEngineModule,
        onExtrasLoaded: this.callbacks.onExtrasLoaded,
        onPlayerCreated: (p) => { this.player = p; },
        isCurrentPlayer: (p) => this.player === p,
        onState: (next) => {
          const prev = this._state;
          this._state = next;
          if (next === "playing" && prev !== "playing") {
            this.watchdog.reset(this.player?.stats() ?? null, this._currentTime * 1000);
          }
          this.emitState();
          if (next === "ended") this.emit("ended", undefined);
        },
        onTime: (ms) => {
          const sec = ms / 1000;
          this._currentTime = sec;
          const s = this.player?.stats();
          if (s?.videoAheadMs != null) this._bufferedEnd = sec + s.videoAheadMs / 1000;
          this.emit("timeupdate", { currentTime: sec, bufferedEnd: this._bufferedEnd });
        },
        onDuration: (ms) => {
          if (ms === null || !Number.isFinite(ms)) return;
          this._duration = ms / 1000;
          this.emit("durationchange", { duration: this._duration });
        },
        onFallback: (reason, atMs) => {
          if (atMs !== undefined && Number.isFinite(atMs) && atMs >= 0) {
            this._currentTime = atMs / 1000;
          }
          this.triggerFallback(reason);
        },
      },
    )
      .then((opened) => {
        if (!opened || controller.signal.aborted || this.player !== opened.player) return;
        if (opened.videoSize) this._videoSize = opened.videoSize;
        if (opened.durationSec !== null) {
          this._duration = opened.durationSec;
          this.emit("durationchange", { duration: this._duration });
        }
        this._ready = true;
        this._route = opened.route;
        this._audioTracks = opened.audioTracks;
        this._state = request.paused ? "paused" : "playing";
        this.watchdog.reset(opened.player.stats(), this._currentTime * 1000);
        this.emit("trackschange", { audioTracks: this._audioTracks });
        this.emitState();
        this.refreshStats();
        this.restartPollTimer();
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          this.triggerFallback(err instanceof Error ? err.message : "webgpu-open-failed");
        }
      });
  }

  clear(): void {
    this.teardownSession();
    this._state = "paused";
    this._ready = false;
    this._currentTime = 0;
    this._duration = 0;
    this._bufferedEnd = 0;
    this._audioTracks = [];
    this._stats = null;
    this._route = null;
    this.emitState();
    this.emit("statschange", { stats: null, route: null });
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
      .finally(() => {
        if (!controller.signal.aborted) this.callbacks.onShaderLoadingChange?.(false);
      });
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
    this.watchdog.reset(this.player?.stats() ?? null, this._currentTime * 1000);
    this.player?.play();
  }

  pause(): void {
    this.player?.pause();
  }

  togglePlay(): void {
    if (!this.player) return;
    if (this._state === "playing" || this._state === "waiting") {
      this.player.pause();
    } else {
      this.watchdog.reset(this.player.stats(), this._currentTime * 1000);
      this.player.play();
    }
  }

  seek(seconds: number): void {
    const player = this.player;
    if (!player) return;
    const clamped = Math.max(0, this._duration > 0 ? Math.min(this._duration, seconds) : seconds);
    this._currentTime = clamped;
    this.watchdog.reset(player.stats(), clamped * 1000);
    this.emit("seeking", { currentTime: clamped });
    player.seek(Math.round(clamped * 1000));
    this.emit("timeupdate", { currentTime: clamped, bufferedEnd: this._bufferedEnd });
    this.emit("seeked", { currentTime: clamped, paused: this.paused, ended: this.ended });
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
    if (!player || !Number.isInteger(ordinal)) return;
    this.watchdog.reset(player.stats(), this._currentTime * 1000);
    void player
      .setAudio(ordinal)
      .then((res) => {
        if (res.eligible && this.player === player) {
          this._audioTracks = mapWebGpuAudioTracks(res.audio, res.audioOrdinal);
          this._route = res.route;
          this.emit("trackschange", { audioTracks: this._audioTracks });
          this.refreshStats();
        }
      })
      .catch(() => {});
  }

  async togglePip(): Promise<void> {}

  captureSnapshot(): PlaybackSnapshot {
    return {
      time: this._currentTime,
      paused: this.paused,
      rate: this._playbackRate,
      volume: this._volume,
      muted: this._muted,
      audioTrack: activeAudioTrackPreference(this._audioTracks),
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

  subscribeNativeTextCues(): () => void {
    return () => {};
  }

  destroy(): void {
    this.teardownSession();
    this.clearListeners();
    this.stageEl = null;
    this.videoEl = null;
  }

  private restartPollTimer(): void {
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (!this.player || !this._ready) return;
    const ms = this.statsVisible ? STATS_POLL_VISIBLE_MS : STATS_POLL_WATCHDOG_MS;
    this.pollTimer = window.setInterval(() => this.pollHealthAndStats(), ms);
  }

  private pollHealthAndStats(): void {
    const player = this.player;
    if (!player || !this._ready || this.fellBack) return;
    const current = player.stats();
    if (!current) return;
    if (current.videoAheadMs != null) {
      this._bufferedEnd = this._currentTime + current.videoAheadMs / 1000;
    }
    if (this.watchdog.check(current, this._state === "playing")) {
      this.triggerFallback("webgpu-presentation-stalled");
      return;
    }
    this._stats = current;
    if (this.statsVisible) {
      this.emit("statschange", { stats: current, route: this._route });
    }
  }

  private refreshStats(): void {
    const current = this.player?.stats() ?? null;
    this._stats = current;
    this.emit("statschange", { stats: current, route: this._route });
  }

  private triggerFallback(reason: string): void {
    if (this.fellBack) return;
    this.fellBack = true;
    const snapshot = this.captureSnapshot();
    this.teardownSession();
    this._ready = false;
    this._route = null;
    this._stats = null;
    this.emit("statschange", { stats: null, route: null });
    this.callbacks.onFallback(reason, snapshot);
  }

  private teardownSession(): void {
    this.openController?.abort();
    this.openController = null;
    this.shaderController?.abort();
    this.shaderController = null;
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.player) {
      this.player.destroy();
      this.player = null;
    }
  }

  private emitState(): void {
    this.emit("statechange", {
      playing: this.playing,
      paused: this.paused,
      ended: this.ended,
      ready: this._ready,
      buffering: this.buffering,
    });
  }
}
