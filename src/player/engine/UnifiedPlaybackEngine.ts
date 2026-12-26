import type { ChapterMark, MediaStreamDescriptor, SubtitleTrack } from "../../api/types.ts";
import type { BrowserAudioTrack } from "../../components/player/TrackPickerPopover.tsx";
import type { RendererMode } from "../capabilities.ts";
import type { ShaderPresetId, WebGpuEmbeddedModule, WebGpuStats } from "../webgpu/types.ts";
import { TypedEmitter } from "./emitter.ts";
import type { HlsModuleLoader } from "./hlsAdapter.ts";
import { Html5PlaybackEngine } from "./Html5PlaybackEngine.ts";
import type {
  EngineLoadRequest,
  PlaybackEngine,
  PlaybackEngineEventMap,
  PlaybackEngineEventName,
  PlaybackRecoveryDiagnostics,
  PlaybackSnapshot,
  PresentationProgress,
} from "./types.ts";
import { WebGpuPlaybackEngine } from "./WebGpuPlaybackEngine.ts";

export interface UnifiedEngineCallbacks {
  onWebGpuFallback: (reason: string, snapshot: PlaybackSnapshot) => void;
  onWebGpuExtrasLoaded?: (extras: {
    subtitles: SubtitleTrack[];
    chapters: ChapterMark[];
  }) => void;
  onShaderLoadingChange?: (loading: boolean) => void;
  loadWebGpuModule?: () => Promise<WebGpuEmbeddedModule | null>;
  loadHlsModule?: HlsModuleLoader;
  stallWatchdogMs?: number;
}

const FORWARDED_EVENTS: readonly PlaybackEngineEventName[] = [
  "timeupdate",
  "statechange",
  "durationchange",
  "ratechange",
  "seeking",
  "seeked",
  "ended",
  "trackschange",
  "statschange",
  "presentation",
  "error",
];

/**
 * Stable PlaybackEngine facade that routes every call and event to the active
 * underlying engine (WebGpuPlaybackEngine or Html5PlaybackEngine) without
 * requiring callers to re-subscribe across engine switches or fallbacks.
 */
export class UnifiedPlaybackEngine
  extends TypedEmitter<PlaybackEngineEventMap>
  implements PlaybackEngine
{
  private readonly html5: Html5PlaybackEngine;
  private readonly webgpu: WebGpuPlaybackEngine;
  private readonly unsubs: Array<() => void> = [];
  private _mode: RendererMode = "html5";
  private stageEl: HTMLElement | null = null;
  private videoEl: HTMLVideoElement | null = null;
  private pendingWebGpuLoad: EngineLoadRequest | null = null;
  private fallbackDiagnostics: PlaybackRecoveryDiagnostics | null = null;

  constructor(callbacks: UnifiedEngineCallbacks) {
    super();
    this.html5 = new Html5PlaybackEngine({
      loadHlsModule: callbacks.loadHlsModule,
    });
    this.webgpu = new WebGpuPlaybackEngine({
      onFallback: (reason, snapshot) => {
        this.fallbackDiagnostics = this.webgpu.diagnostics;
        callbacks.onWebGpuFallback(reason, snapshot);
      },
      onExtrasLoaded: (extras) => callbacks.onWebGpuExtrasLoaded?.(extras),
      onShaderLoadingChange: (loading) =>
        callbacks.onShaderLoadingChange?.(loading),
      loadEngineModule: callbacks.loadWebGpuModule,
      stallWatchdogMs: callbacks.stallWatchdogMs,
    });

    this.connectForwarding();
  }

  connect(): void {
    this.connectForwarding();
    if (this.videoEl) {
      this.html5.bindVideoElement(this.videoEl);
    }
    this.webgpu.bindSurface(this.stageEl, this.videoEl);
  }

  private connectForwarding(): void {
    if (this.unsubs.length > 0) return;
    for (const eventName of FORWARDED_EVENTS) {
      this.unsubs.push(
        this.html5.on(eventName, (payload) => {
          if (this._mode === "html5") {
            if (eventName === "statschange") {
              const statsPayload =
                payload as PlaybackEngineEventMap["statschange"];
              this.emit("statschange", {
                ...statsPayload,
                diagnostics: this.diagnostics,
              });
              return;
            }
            this.emit(eventName, payload as never);
          }
        }),
      );
      this.unsubs.push(
        this.webgpu.on(eventName, (payload) => {
          if (this._mode === "webgpu") {
            this.emit(eventName, payload as never);
          }
        }),
      );
    }
  }

  private get active(): PlaybackEngine {
    return this._mode === "webgpu" ? this.webgpu : this.html5;
  }

  get kind(): RendererMode {
    return this._mode;
  }

  get currentTime(): number {
    return this.active.currentTime;
  }

  get duration(): number {
    return this.active.duration;
  }

  get bufferedEnd(): number {
    return this.active.bufferedEnd;
  }

  get playing(): boolean {
    return this.active.playing;
  }

  get paused(): boolean {
    return this.active.paused;
  }

  get ended(): boolean {
    return this.active.ended;
  }

  get ready(): boolean {
    return this.active.ready;
  }

  get buffering(): boolean {
    return this.active.buffering;
  }

  get needsUserGesture(): boolean {
    return this.active.needsUserGesture;
  }

  get playbackRate(): number {
    return this.active.playbackRate;
  }

  get volume(): number {
    return this.active.volume;
  }

  get muted(): boolean {
    return this.active.muted;
  }

  get audioTracks(): readonly BrowserAudioTrack[] {
    return this.active.audioTracks;
  }

  get stats(): WebGpuStats | null {
    return this.active.stats;
  }

  get route(): string | null {
    return this.active.route;
  }

  get presentation(): PresentationProgress {
    return this.active.presentation;
  }

  get diagnostics(): PlaybackRecoveryDiagnostics {
    if (this._mode === "webgpu") return this.webgpu.diagnostics;
    return this.fallbackDiagnostics
      ? { ...this.fallbackDiagnostics }
      : this.html5.diagnostics;
  }

  get videoSize(): { width: number; height: number } {
    return this.active.videoSize;
  }

  readonly bindStageElement = (el: HTMLElement | null): void => {
    this.stageEl = el;
    this.webgpu.bindSurface(this.stageEl, this.videoEl);
    this.flushPendingWebGpuLoad();
  };

  readonly bindVideoElement = (el: HTMLVideoElement | null): void => {
    this.videoEl = el;
    this.html5.bindVideoElement(el);
    this.webgpu.bindSurface(this.stageEl, this.videoEl);
    this.flushPendingWebGpuLoad();
  };

  load(mode: RendererMode, request: EngineLoadRequest): void {
    this.pendingWebGpuLoad = null;
    this._mode = mode;
    if (mode === "webgpu") {
      this.fallbackDiagnostics = null;
      this.html5.setActive(false);
      if (this.stageEl && this.videoEl) {
        this.webgpu.load(request);
      } else {
        this.pendingWebGpuLoad = request;
        this.emit("timeupdate", {
          currentTime: Math.max(0, request.startSeconds),
          bufferedEnd: 0,
        });
        this.emit("statechange", {
          playing: false,
          paused: request.paused,
          ended: false,
          ready: false,
          buffering: !request.paused,
          needsUserGesture: false,
        });
      }
    } else {
      this.webgpu.clear();
      this.html5.setActive(true);
      this.html5.prepareLoad(request);
      this.emit("statschange", {
        stats: null,
        route: this.html5.route,
        diagnostics: this.diagnostics,
      });
    }
  }

  clear(): void {
    this.pendingWebGpuLoad = null;
    this.fallbackDiagnostics = null;
    this.webgpu.clear();
    this.html5.clear();
  }

  setShaderPreset(preset: ShaderPresetId): void {
    this.webgpu.setShaderPreset(preset);
  }

  setHdrOutput(enabled: boolean): void {
    this.webgpu.setHdrOutput(enabled);
  }

  setStatsVisible(visible: boolean): void {
    this.webgpu.setStatsVisible(visible);
  }

  prepareMseMatroska(
    stream: MediaStreamDescriptor,
    signal: AbortSignal,
    onFailure: () => void,
  ) {
    return this.html5.prepareMseMatroska(stream, signal, onFailure);
  }

  play(): Promise<void> {
    return this.active.play();
  }

  pause(): void {
    this.active.pause();
  }

  togglePlay(): void {
    this.active.togglePlay();
  }

  seek(seconds: number): void {
    this.active.seek(seconds);
  }

  setPlaybackRate(rate: number): void {
    this.html5.setPlaybackRate(rate);
    this.webgpu.setPlaybackRate(rate);
  }

  setVolume(volume: number): void {
    this.html5.setVolume(volume);
    this.webgpu.setVolume(volume);
  }

  setMuted(muted: boolean): void {
    this.html5.setMuted(muted);
    this.webgpu.setMuted(muted);
  }

  selectAudioTrack(id: string): void {
    this.active.selectAudioTrack(id);
  }

  togglePip(): Promise<void> {
    return this.active.togglePip();
  }

  captureSnapshot(): PlaybackSnapshot {
    return this.active.captureSnapshot();
  }

  mountOverlayCanvas(canvas: HTMLCanvasElement): () => void {
    return this.active.mountOverlayCanvas(canvas);
  }

  subscribeNativeTextCues(listener: (cueText: string) => void): () => void {
    if (this._mode !== "html5") return () => {};
    return this.html5.subscribeNativeTextCues(listener);
  }

  getNativeVideoElement(): HTMLVideoElement | null {
    if (this._mode !== "html5") return null;
    return this.html5.getNativeVideoElement();
  }

  getPresentedTimeSeconds(): number | null {
    return this.active.getPresentedTimeSeconds?.() ?? null;
  }

  enterNativeFullscreen(): boolean {
    return this.active.enterNativeFullscreen?.() ?? false;
  }

  destroy(): void {
    this.pendingWebGpuLoad = null;
    for (const unsub of this.unsubs) unsub();
    this.unsubs.length = 0;
    this.webgpu.destroy();
    this.html5.destroy();
    this.clearListeners();
  }

  private flushPendingWebGpuLoad(): void {
    if (
      this._mode === "webgpu" &&
      this.pendingWebGpuLoad &&
      this.stageEl &&
      this.videoEl
    ) {
      const req = this.pendingWebGpuLoad;
      this.pendingWebGpuLoad = null;
      this.webgpu.load(req);
    }
  }
}
