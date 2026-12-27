// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ResolvePlaybackResponse } from "../api/types.ts";
import { StatsForNerdsPopover } from "../components/player/StatsForNerdsPopover.tsx";
import * as capabilities from "../player/capabilities.ts";
import {
  attachHlsStream,
  shouldBindDirectHtml5Src,
  type HlsConstructorLike,
  type HlsInstanceLike,
} from "../player/engine/hlsAdapter.ts";
import { Html5PlaybackEngine } from "../player/engine/Html5PlaybackEngine.ts";
import { PlayerSurface } from "../player/engine/PlayerSurface.tsx";
import { UnifiedPlaybackEngine } from "../player/engine/UnifiedPlaybackEngine.ts";
import { preparePlaybackStream } from "../player/sessionCommit.ts";
import { isHlsStream } from "../player/sessionHelpers.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

interface FakeHlsController {
  ctor: HlsConstructorLike;
  configs: Array<Record<string, unknown> | undefined>;
  sources: string[];
  attachedVideos: HTMLVideoElement[];
  startLoadCalls: number;
  startLoadArgs: Array<number | undefined>;
  recoverMediaErrorCalls: number;
  destroyed: boolean;
  instance: HlsInstanceLike | null;
  emit: (event: string, data?: unknown) => void;
  setAudioTracks: (tracks: Array<{ id?: number; name?: string; lang?: string }>, active?: number) => void;
}

function makeFakeHls(supported = true): FakeHlsController {
  const listeners = new Map<string, Array<(ev: string, data: unknown) => void>>();
  let tracks: Array<{ id?: number; name?: string; lang?: string }> = [];
  let activeTrack = 0;

  const ctrl: FakeHlsController = {
    configs: [],
    sources: [],
    attachedVideos: [],
    startLoadCalls: 0,
    startLoadArgs: [],
    recoverMediaErrorCalls: 0,
    destroyed: false,
    instance: null,
    emit(event, data) {
      for (const fn of listeners.get(event) ?? []) {
        fn(event, data);
      }
    },
    setAudioTracks(nextTracks, active = 0) {
      tracks = nextTracks;
      activeTrack = active;
    },
    ctor: null as unknown as HlsConstructorLike,
  };

  class FakeHls implements HlsInstanceLike {
    static isSupported = () => supported;
    static Events = {
      MANIFEST_PARSED: "hlsManifestParsed",
      LEVEL_UPDATED: "hlsLevelUpdated",
      AUDIO_TRACKS_UPDATED: "hlsAudioTracksUpdated",
      AUDIO_TRACK_SWITCHED: "hlsAudioTrackSwitched",
      ERROR: "hlsError",
    };
    static ErrorTypes = {
      NETWORK_ERROR: "networkError",
      MEDIA_ERROR: "mediaError",
    };

    constructor(config?: Record<string, unknown>) {
      ctrl.configs.push(config);
      ctrl.instance = this;
    }

    get audioTracks() {
      return tracks;
    }
    get audioTrack() {
      return activeTrack;
    }
    set audioTrack(idx: number) {
      activeTrack = idx;
      ctrl.emit(FakeHls.Events.AUDIO_TRACK_SWITCHED, { id: idx });
    }
    loadSource(url: string) {
      ctrl.sources.push(url);
    }
    attachMedia(video: HTMLVideoElement) {
      ctrl.attachedVideos.push(video);
    }
    startLoad(startPosition?: number) {
      ctrl.startLoadCalls += 1;
      ctrl.startLoadArgs.push(startPosition);
    }
    recoverMediaError() {
      ctrl.recoverMediaErrorCalls += 1;
    }
    on(event: string, listener: (ev: string, data: unknown) => void) {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
    }
    destroy() {
      ctrl.destroyed = true;
    }
  }

  ctrl.ctor = FakeHls as unknown as HlsConstructorLike;
  return ctrl;
}

describe("VOD HLS playback via hls.js and native Safari HLS", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("detects HLS streams by container or .m3u8 pathname and advertises hls capability", async () => {
    expect(isHlsStream("hls", "/media/s1")).toBe(true);
    expect(isHlsStream("mp4", "/media/streams/master.m3u8?token=abc")).toBe(true);
    expect(isHlsStream("mp4", "/media/streams/video.mp4")).toBe(false);

    const mseProbed = await capabilities.probeBrowserCapabilities({
      createVideoElement: () => ({ canPlayType: () => "" }),
      hlsSupported: true,
    });
    expect(mseProbed.capabilities.directContainers).toContain("hls");

    const nativeSafariProbed = await capabilities.probeBrowserCapabilities({
      createVideoElement: () => ({
        canPlayType: (mime) =>
          mime === "application/vnd.apple.mpegurl" ? "maybe" : "",
      }),
    });
    expect(nativeSafariProbed.capabilities.directContainers).toContain("hls");
  });

  it("bypasses WebGPU cleanly for HLS streams even when WebGPU is available", async () => {
    const probed = await capabilities.probeBrowserCapabilities({
      webgpuSupported: true,
      hlsSupported: true,
    });
    vi.spyOn(capabilities, "probeBrowserCapabilities").mockResolvedValue(probed);

    const playback: ResolvePlaybackResponse = {
      selectedOptionId: "opt-hls",
      primaryStream: {
        sessionId: "sess-hls-1",
        streamUrl: "/media/sessions/s1/master.m3u8",
        deliveryMode: "DELIVERY_MODE_VIDEO_TRANSCODE",
        container: "hls",
        videoCodec: "h264",
        audioCodec: "aac",
      },
    };
    const ac = new AbortController();
    const prepared = await preparePlaybackStream(
      playback,
      null,
      false,
      ac.signal,
      vi.fn(),
    );
    expect(prepared.engineMode).toBe("html5");
    expect(prepared.demuxed).toBe(false);
    expect(prepared.rawStreamUrl).toBe("/media/sessions/s1/master.m3u8");
  });

  it("leaves <video src> unbound when hls.js owns MSE, passes startPosition, syncs duration & multi-audio, and recovers bounded fatal errors", async () => {
    vi.stubGlobal("MediaSource", { isTypeSupported: () => true });
    expect(shouldBindDirectHtml5Src("hls", "/media/master.m3u8")).toBe(false);
    expect(shouldBindDirectHtml5Src("mp4", "/media/video.mp4")).toBe(true);

    const fakeHls = makeFakeHls(true);
    fakeHls.setAudioTracks(
      [
        { id: 0, name: "Japanese", lang: "jpn" },
        { id: 1, name: "English", lang: "eng" },
      ],
      0,
    );

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root: Root = createRoot(host);
    const unified = new UnifiedPlaybackEngine({
      onWebGpuFallback: vi.fn(),
      loadHlsModule: async () => ({ default: fakeHls.ctor }),
    });

    await act(async () => {
      root.render(
        <PlayerSurface
          engine={unified}
          engineMode="html5"
          streamUrl="/media/master.m3u8"
          container="hls"
          restart={null}
          subtitleBlobUrl={null}
        />,
      );
    });

    const video = host.querySelector<HTMLVideoElement>('[data-testid="player-video"]')!;
    expect(video.getAttribute("src")).toBeNull();

    const durations: number[] = [];
    const routes: Array<string | null> = [];
    const errors: string[] = [];
    unified.on("durationchange", ({ duration }) => durations.push(duration));
    unified.on("statschange", ({ route }) => routes.push(route));
    unified.on("error", ({ message }) => errors.push(message));

    unified.load("html5", {
      streamUrl: "/media/master.m3u8",
      container: "hls",
      startSeconds: 185,
      paused: false,
      playbackRate: 1,
      volume: 1,
      muted: false,
      preferredAudioTrack: { language: "eng" },
      shaderPreset: "off",
      hdrOutput: false,
      hdrDisplaySupported: false,
    });

    await vi.waitFor(() => expect(fakeHls.sources).toEqual(["/media/master.m3u8"]));
    expect(fakeHls.attachedVideos).toEqual([video]);
    expect(fakeHls.configs[0]).toMatchObject({
      autoStartLoad: false,
      startPosition: 185,
    });
    expect(routes.at(-1)).toBe("HLS.js (MSE)");
    expect(fakeHls.startLoadCalls).toBe(0);

    // Manifest parsed syncs multi-audio and applies preferred English track BEFORE startLoad.
    fakeHls.emit(fakeHls.ctor.Events.MANIFEST_PARSED, {});
    expect(fakeHls.startLoadCalls).toBe(1);
    expect(fakeHls.startLoadArgs).toEqual([185]);
    expect(unified.audioTracks).toEqual([
      { id: "0", label: "Japanese", language: "jpn", enabled: false },
      { id: "1", label: "English", language: "eng", enabled: true },
    ]);

    // Switching audio track updates hls.audioTrack cleanly.
    unified.selectAudioTrack("0");
    expect(unified.audioTracks[0]?.enabled).toBe(true);
    expect(unified.audioTracks[1]?.enabled).toBe(false);

    // LEVEL_UPDATED updates duration cleanly.
    fakeHls.emit(fakeHls.ctor.Events.LEVEL_UPDATED, {
      details: { live: false, totalduration: 1426.5 },
    });
    expect(durations).toContain(1426.5);
    expect(unified.duration).toBe(1426.5);

    // Bounded fatal error recovery: 2 network retries (plus 1 initial startLoad), then 2 media retries, then escalate.
    fakeHls.emit(fakeHls.ctor.Events.ERROR, {
      fatal: true,
      type: fakeHls.ctor.ErrorTypes.NETWORK_ERROR,
      details: "fragLoadError",
    });
    fakeHls.emit(fakeHls.ctor.Events.ERROR, {
      fatal: true,
      type: fakeHls.ctor.ErrorTypes.NETWORK_ERROR,
      details: "fragLoadError",
    });
    expect(fakeHls.startLoadCalls).toBe(3);
    expect(errors).toHaveLength(0);

    fakeHls.emit(fakeHls.ctor.Events.ERROR, {
      fatal: true,
      type: fakeHls.ctor.ErrorTypes.MEDIA_ERROR,
      details: "bufferStalledError",
    });
    fakeHls.emit(fakeHls.ctor.Events.ERROR, {
      fatal: true,
      type: fakeHls.ctor.ErrorTypes.MEDIA_ERROR,
      details: "bufferStalledError",
    });
    expect(fakeHls.recoverMediaErrorCalls).toBe(2);
    expect(errors).toHaveLength(0);

    // 3rd fatal network error exceeds bound -> destroys hls and emits engine error.
    fakeHls.emit(fakeHls.ctor.Events.ERROR, {
      fatal: true,
      type: fakeHls.ctor.ErrorTypes.NETWORK_ERROR,
      details: "fragLoadTimeout",
    });
    expect(fakeHls.destroyed).toBe(true);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("fragLoadTimeout");

    unified.destroy();
    await act(async () => root.unmount());
    host.remove();
  });

  it("falls back to Native Safari HLS when Hls.isSupported() is false and renders HLS labels in Stats for Nerds", async () => {
    const fakeHls = makeFakeHls(false);
    const video = document.createElement("video");
    vi.spyOn(video, "canPlayType").mockImplementation((mime) =>
      mime === "application/vnd.apple.mpegurl" ? "maybe" : "",
    );
    const loadSpy = vi.spyOn(video, "load").mockImplementation(() => {});

    const routes: string[] = [];
    const handle = await attachHlsStream(
      video,
      {
        streamUrl: "/media/safari.m3u8",
        container: "hls",
        startSeconds: 0,
        paused: false,
        playbackRate: 1,
        volume: 1,
        muted: false,
        shaderPreset: "off",
        hdrOutput: false,
        hdrDisplaySupported: false,
      },
      {
        onRoute: (r) => routes.push(r),
        onDuration: vi.fn(),
        onAudioTracks: vi.fn(),
        onFatalError: vi.fn(),
      },
      { loadHlsModule: async () => ({ default: fakeHls.ctor }) },
    );
    expect(handle?.route).toBe("HLS (Native)");
    expect(routes).toEqual(["HLS (Native)"]);
    expect(video.getAttribute("src")).toBe("/media/safari.m3u8");
    expect(loadSpy).toHaveBeenCalledOnce();

    // Verify Stats for Nerds shows HLS.js (MSE) and HLS (Native) cleanly.
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const playback: ResolvePlaybackResponse = {
      selectedOptionId: "opt-hls",
      primaryStream: {
        sessionId: "sess-hls-2",
        streamUrl: "/media/safari.m3u8",
        deliveryMode: "DELIVERY_MODE_VIDEO_TRANSCODE",
        container: "hls",
        videoCodec: "h264",
        audioCodec: "aac",
      },
    };

    await act(async () => {
      root.render(
        <StatsForNerdsPopover
          playback={playback}
          engineMode="html5"
          webgpuRoute="HLS.js (MSE)"
          demuxed={false}
          assActive={true}
          bufferedAheadSeconds={12.4}
          currentTime={29}
          duration={1426}
          playbackRate={1}
          onClose={vi.fn()}
        />,
      );
    });
    expect(host.querySelector('[data-testid="stats-renderer"]')?.textContent).toBe(
      "HLS.js (MSE) + JASSUB",
    );
    expect(
      host.querySelector('[data-testid="stats-decoder-backend"]')?.textContent,
    ).toBe("HLS.js (MSE)");

    await act(async () => {
      root.render(
        <StatsForNerdsPopover
          playback={playback}
          engineMode="html5"
          webgpuRoute="HLS (Native)"
          demuxed={false}
          assActive={false}
          bufferedAheadSeconds={8}
          currentTime={10}
          duration={1426}
          playbackRate={1}
          onClose={vi.fn()}
        />,
      );
    });
    expect(host.querySelector('[data-testid="stats-renderer"]')?.textContent).toBe(
      "HLS (Native)",
    );
    expect(
      host.querySelector('[data-testid="stats-decoder-backend"]')?.textContent,
    ).toBe("HLS (Native)");

    await act(async () => root.unmount());
    host.remove();
  });

  it("tears down active HLS session cleanly on Html5PlaybackEngine.clear() and destroy()", async () => {
    const fakeHls = makeFakeHls(true);
    const video = document.createElement("video");
    const engine = new Html5PlaybackEngine({
      loadHlsModule: async () => ({ default: fakeHls.ctor }),
    });
    engine.bindVideoElement(video);
    engine.prepareLoad({
      streamUrl: "/media/stream.m3u8",
      container: "hls",
      startSeconds: 0,
      paused: true,
      playbackRate: 1,
      volume: 1,
      muted: false,
      shaderPreset: "off",
      hdrOutput: false,
      hdrDisplaySupported: false,
    });
    await vi.waitFor(() => expect(fakeHls.sources).toHaveLength(1));
    expect(fakeHls.destroyed).toBe(false);

    engine.clear();
    expect(fakeHls.destroyed).toBe(true);
    expect(engine.route).toBeNull();
    engine.destroy();
  });

  it("keeps pendingStart armed across zero-duration loadedmetadata until HLS LEVEL_UPDATED supplies VOD duration, and clears on explicit seek", async () => {
    const fakeHls = makeFakeHls(true);
    const video = document.createElement("video");
    let mockDuration = Number.NaN;
    Object.defineProperties(video, {
      duration: { configurable: true, get: () => mockDuration },
      paused: { configurable: true, writable: true, value: true },
    });
    vi.spyOn(video, "play").mockResolvedValue();

    const engine = new Html5PlaybackEngine({
      loadHlsModule: async () => ({ default: fakeHls.ctor }),
    });
    engine.bindVideoElement(video);
    engine.prepareLoad({
      streamUrl: "/media/deferred-resume.m3u8",
      container: "hls",
      startSeconds: 325,
      paused: false,
      playbackRate: 1,
      volume: 1,
      muted: false,
      shaderPreset: "off",
      hdrOutput: false,
      hdrDisplaySupported: false,
    });
    await vi.waitFor(() => expect(fakeHls.sources).toHaveLength(1));

    // loadedmetadata fires while duration is still NaN and seekable is empty.
    video.dispatchEvent(new Event("loadedmetadata"));
    expect(video.currentTime).toBe(0);
    expect(engine.currentTime).toBe(325);
    expect(engine.captureSnapshot().time).toBe(325);

    // LEVEL_UPDATED supplies VOD duration -> deferred resume seek lands cleanly!
    mockDuration = 1420;
    fakeHls.emit(fakeHls.ctor.Events.LEVEL_UPDATED, {
      details: { live: false, totalduration: 1420 },
    });
    expect(video.currentTime).toBe(325);
    expect(engine.currentTime).toBe(325);

    // Verify explicit user seek clears an unapplied pendingStart so user wins.
    mockDuration = Number.NaN;
    video.currentTime = 0;
    engine.prepareLoad({
      streamUrl: "/media/deferred-resume-2.m3u8",
      container: "hls",
      startSeconds: 400,
      paused: true,
      playbackRate: 1,
      volume: 1,
      muted: false,
      shaderPreset: "off",
      hdrOutput: false,
      hdrDisplaySupported: false,
    });
    await vi.waitFor(() => expect(fakeHls.sources).toHaveLength(2));
    video.dispatchEvent(new Event("loadedmetadata"));
    engine.seek(60);
    mockDuration = 1420;
    fakeHls.emit(fakeHls.ctor.Events.LEVEL_UPDATED, {
      details: { live: false, totalduration: 1420 },
    });
    expect(video.currentTime).toBe(60);
    engine.destroy();
  });

  it("preserves hls.js B-frame start offset <= 0.5s when startSeconds === 0, while resetting > 0.5s or non-HLS streams to 0", async () => {
    const fakeHls = makeFakeHls(true);
    const video = document.createElement("video");
    Object.defineProperties(video, {
      duration: { configurable: true, value: 1420 },
      paused: { configurable: true, writable: true, value: true },
    });
    vi.spyOn(video, "play").mockResolvedValue();

    let currentTimeSetterCalls = 0;
    let currentTimeValue = 0;
    Object.defineProperty(video, "currentTime", {
      configurable: true,
      get: () => currentTimeValue,
      set: (value: number) => {
        currentTimeSetterCalls += 1;
        currentTimeValue = value;
      },
    });

    const engine = new Html5PlaybackEngine({
      loadHlsModule: async () => ({ default: fakeHls.ctor }),
    });
    engine.bindVideoElement(video);

    // 1. HLS.js (MSE) with startSeconds === 0 and gap-controller offset at 0.183s -> must NOT reset to 0.
    engine.prepareLoad({
      streamUrl: "/media/bframe-start.m3u8",
      container: "hls",
      startSeconds: 0,
      paused: true,
      playbackRate: 1,
      volume: 1,
      muted: false,
      shaderPreset: "off",
      hdrOutput: false,
      hdrDisplaySupported: false,
    });
    await vi.waitFor(() => expect(fakeHls.sources).toHaveLength(1));
    currentTimeValue = 0.183;
    currentTimeSetterCalls = 0;
    video.dispatchEvent(new Event("loadedmetadata"));
    expect(currentTimeSetterCalls).toBe(0);
    expect(video.currentTime).toBe(0.183);
    expect(engine.currentTime).toBe(0.183);

    // 2. HLS.js (MSE) with startSeconds === 0 and stale currentTime > 0.5s -> MUST reset to 0.
    engine.prepareLoad({
      streamUrl: "/media/stale-offset.m3u8",
      container: "hls",
      startSeconds: 0,
      paused: true,
      playbackRate: 1,
      volume: 1,
      muted: false,
      shaderPreset: "off",
      hdrOutput: false,
      hdrDisplaySupported: false,
    });
    await vi.waitFor(() => expect(fakeHls.sources).toHaveLength(2));
    currentTimeValue = 0.75;
    currentTimeSetterCalls = 0;
    video.dispatchEvent(new Event("loadedmetadata"));
    expect(currentTimeSetterCalls).toBe(1);
    expect(video.currentTime).toBe(0);
    expect(engine.currentTime).toBe(0);

    // 3. Non-HLS direct stream with startSeconds === 0 and currentTime === 0.183s -> MUST still reset to 0.
    engine.prepareLoad({
      streamUrl: "/media/direct.mp4",
      container: "mp4",
      startSeconds: 0,
      paused: true,
      playbackRate: 1,
      volume: 1,
      muted: false,
      shaderPreset: "off",
      hdrOutput: false,
      hdrDisplaySupported: false,
    });
    currentTimeValue = 0.183;
    currentTimeSetterCalls = 0;
    video.dispatchEvent(new Event("loadedmetadata"));
    expect(currentTimeSetterCalls).toBe(1);
    expect(video.currentTime).toBe(0);
    expect(engine.currentTime).toBe(0);

    engine.destroy();
  });
});
