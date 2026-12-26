// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SuyoriConnectClient } from "../api/connectClient.ts";
import type {
  CanonicalMedia,
  EpisodeMetadata,
  ResolvePlaybackResponse,
  WatchTogetherRoom,
} from "../api/types.ts";
import { PlayerView } from "../components/PlayerView.tsx";
import * as capabilities from "../player/capabilities.ts";
import type { HlsConstructorLike } from "../player/engine/hlsAdapter.ts";
import { UnifiedPlaybackEngine } from "../player/engine/UnifiedPlaybackEngine.ts";
import { WebGpuPlaybackEngine } from "../player/engine/WebGpuPlaybackEngine.ts";
import { connectLiveRoom } from "../player/liveRoom.ts";
import { fetchMediaAsset } from "../player/mediaAssets.ts";
import { viewCache } from "../state/viewCache.ts";
import * as webgpuLoader from "../player/webgpu/loader.ts";
import type {
  WebGpuEmbeddedModule,
  WebGpuEmbeddedPlayer,
  WebGpuOpenRequest,
  WebGpuPlayerEvents,
  WebGpuStats,
} from "../player/webgpu/types.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const media: CanonicalMedia = {
  ref: { canonicalId: "anime-1", domain: "MEDIA_DOMAIN_ANIME" },
  metadata: {
    domain: "MEDIA_DOMAIN_ANIME",
    titles: [{ language: "en", value: "Engine Test Title" }],
  },
};

const episode: EpisodeMetadata = {
  episodeRef: {
    canonicalMediaId: "anime-1",
    canonicalEpisodeId: "ep-1",
    seasonNumber: 1,
    episodeNumber: 1,
  },
  titles: [{ language: "en", value: "Episode 1" }],
};

function makePlayback(
  id: string,
  container = "mp4",
  subtitles = [
    { trackId: `sub-en-${id}`, language: "en", label: "English", format: "vtt" },
    { trackId: `sub-es-${id}`, language: "es", label: "Spanish", format: "vtt" },
  ],
): ResolvePlaybackResponse {
  return {
    selectedOptionId: `opt-${id}`,
    primaryStream: {
      sessionId: `sess-${id}`,
      streamUrl: `https://media.example.org/${id}.${container}`,
      deliveryMode: "DELIVERY_MODE_DIRECT_STREAM",
      container,
      videoCodec: container === "mkv" ? "hevc" : "h264",
      audioCodec: container === "mkv" ? "flac" : "aac",
      width: 1280,
      height: 720,
    },
    subtitles,
    segments: [
      { kind: "MEDIA_SEGMENT_KIND_INTRO", startSeconds: 10, endSeconds: 90 },
    ],
  };
}

function makeFakeWebGpuModule() {
  const instances: Array<{
    events: WebGpuPlayerEvents;
    openRequests: WebGpuOpenRequest[];
    seeks: number[];
    rates: number[];
    audioSwitches: number[];
    playCount: number;
    pauseCount: number;
    destroyed: boolean;
    stats: WebGpuStats;
    player: WebGpuEmbeddedPlayer;
  }> = [];

  const mod: WebGpuEmbeddedModule = {
    isEmbeddedPlayerSupported: () => true,
    warmUp: async () => {},
    createEmbeddedPlayer: (_surface, events) => {
      const rec = {
        events,
        openRequests: [] as WebGpuOpenRequest[],
        seeks: [] as number[],
        rates: [] as number[],
        audioSwitches: [] as number[],
        playCount: 0,
        pauseCount: 0,
        destroyed: false,
        stats: {
          route: "gpu frame-pool, audio decoded-pcm",
          video: null,
          audio: null,
          dolbyVisionProfile: null,
          toneMapped: false,
          audioOutputLayout: "stereo",
          audioObjects: null,
          audioUnderflows: 0,
          framesPresented: 10,
          framesDropped: 0,
          passes: [],
          framesLate: 0,
          videoAheadMs: 2500,
          audioAheadMs: 1000,
          clockMs: 0,
          presentedMs: 0,
        } satisfies WebGpuStats,
        player: null as unknown as WebGpuEmbeddedPlayer,
      };
      let paused = false;
      const audioTracks = [
        { ordinal: 0, codec: "flac", channels: 2, language: "jpn", title: "Japanese", isDefault: true },
        { ordinal: 1, codec: "opus", channels: 2, language: "eng", title: "English", isDefault: false },
      ];
      const player: WebGpuEmbeddedPlayer = {
        open: async (req) => {
          rec.openRequests.push(req);
          paused = req.paused;
          rec.stats.clockMs = req.startMs;
          return {
            eligible: true,
            audio: audioTracks,
            audioOrdinal: 0,
            width: 1280,
            height: 720,
            durationMs: 1_200_000,
            route: rec.stats.route,
          };
        },
        play: () => {
          rec.playCount += 1;
          paused = false;
          events.onState("playing");
        },
        pause: () => {
          rec.pauseCount += 1;
          paused = true;
          events.onState("paused");
        },
        seek: (ms) => {
          rec.seeks.push(ms);
          rec.stats.clockMs = ms;
        },
        setVolume: () => {},
        setMuted: () => {},
        setRate: (r) => {
          rec.rates.push(r);
        },
        setPasses: async () => ({ activePasses: [] }),
        setHDROutput: async () => {},
        pictureStream: () => null,
        setPictureInPicture: () => {},
        setAudio: async (ordinal) => {
          rec.audioSwitches.push(ordinal);
          return {
            eligible: true,
            audio: audioTracks,
            audioOrdinal: ordinal,
            width: 1280,
            height: 720,
            durationMs: 1_200_000,
            route: rec.stats.route,
          };
        },
        presentedMs: () => rec.stats.presentedMs,
        stats: () => ({ ...rec.stats }),
        destroy: () => {
          rec.destroyed = true;
        },
      };
      void paused;
      rec.player = player;
      instances.push(rec);
      return player;
    },
  };
  return { mod, instances };
}

describe("Unified PlaybackEngine: state preservation, WebGPU parity & stall watchdog", () => {
  let host: HTMLDivElement;
  let root: Root;
  let client: SuyoriConnectClient;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    client = new SuyoriConnectClient();
    vi.spyOn(client.playback, "stopPlaybackSession").mockResolvedValue({
      released: true,
    });
    vi.spyOn(client.playback, "fetchSubtitle").mockResolvedValue({
      format: "vtt",
      payload: btoa("WEBVTT\n\n00:00:01.000 --> 00:00:05.000\nSub"),
    });
    vi.spyOn(client.playback, "listPlaybackOptions").mockResolvedValue({
      options: [
        { optionId: "opt-v1", releaseTitle: "Release v1", availability: "AVAILABILITY_STATE_INSTANT_CACHED" },
        { optionId: "opt-v2", releaseTitle: "Release v2", availability: "AVAILABILITY_STATE_INSTANT_CACHED" },
      ],
    });
  });

  afterEach(async () => {
    vi.useRealTimers();
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  });

  it("preserves exact non-zero position, paused state, playback rate, and audio/subtitle tracks across HTML5 version switches", async () => {
    vi.spyOn(client.playback, "resolvePlayback")
      .mockResolvedValueOnce(makePlayback("v1", "mp4"))
      .mockResolvedValueOnce(makePlayback("v2", "mp4"));

    await act(async () => {
      root.render(
        <PlayerView client={client} profileId="p1" media={media} episode={episode} />,
      );
    });

    const video = host.querySelector<HTMLVideoElement>('[data-testid="player-video"]')!;
    const audioTracksV1 = [
      { id: "a0", label: "Japanese", language: "jpn", enabled: true },
      { id: "a1", label: "English", language: "eng", enabled: false },
    ];
    Object.defineProperties(video, {
      duration: { configurable: true, value: 1400 },
      paused: { configurable: true, writable: true, value: true },
      audioTracks: { configurable: true, writable: true, value: audioTracksV1 },
    });
    const playSpy = vi.spyOn(video, "play").mockImplementation(async () => {
      Object.defineProperty(video, "paused", { configurable: true, writable: true, value: false });
      video.dispatchEvent(new Event("playing"));
    });
    const pauseSpy = vi.spyOn(video, "pause").mockImplementation(() => {
      Object.defineProperty(video, "paused", { configurable: true, writable: true, value: true });
      video.dispatchEvent(new Event("pause"));
    });

    // Initial auto-play on metadata load.
    await act(async () => video.dispatchEvent(new Event("loadedmetadata")));
    expect(playSpy).toHaveBeenCalledOnce();
    playSpy.mockClear();

    // Seek to 10:00 (600s), change playback rate to 1.5x, pick Spanish subtitles and English audio, then pause.
    video.currentTime = 600;
    await act(async () => video.dispatchEvent(new Event("timeupdate")));
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="player-settings-button"]')!.click();
    });
    const rateBtn = Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent === "1.5×",
    )!;
    await act(async () => rateBtn.click());
    expect(video.playbackRate).toBe(1.5);

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="player-tracks-button"]')!.click();
    });
    const subItems = host.querySelectorAll<HTMLButtonElement>('[data-testid="subtitle-option-item"]');
    await act(async () => subItems[1]!.click()); // Spanish
    const audioTab = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
      (b) => b.textContent === "Audio",
    )!;
    await act(async () => audioTab.click());
    const engAudio = Array.from(host.querySelectorAll<HTMLButtonElement>(".popover-item")).find(
      (b) => b.textContent?.includes("English"),
    )!;
    await act(async () => engAudio.click());
    expect(audioTracksV1[1]!.enabled).toBe(true);

    // Pause before switching versions.
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="player-play-toggle"]')!.click();
    });
    expect(pauseSpy).toHaveBeenCalled();
    expect(video.paused).toBe(true);

    // Switch to Release v2 while paused at 10:00.
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="player-versions-button"]')!.click();
    });
    const rows = host.querySelectorAll<HTMLButtonElement>('[data-testid="stream-option-row"]');
    await act(async () => rows[1]!.click());

    // Simulate v2 loading metadata with fresh audio tracks starting at 0.
    const audioTracksV2 = [
      { id: "b0", label: "Japanese", language: "jpn", enabled: true },
      { id: "b1", label: "English", language: "eng", enabled: false },
    ];
    Object.defineProperty(video, "audioTracks", {
      configurable: true,
      writable: true,
      value: audioTracksV2,
    });
    video.currentTime = 0;
    video.playbackRate = 1;
    await act(async () => video.dispatchEvent(new Event("loadedmetadata")));

    expect(video.currentTime).toBe(600);
    expect(video.playbackRate).toBe(1.5);
    expect(video.paused).toBe(true);
    expect(playSpy).not.toHaveBeenCalled();
    expect(audioTracksV2[1]!.enabled).toBe(true);
    expect(client.playback.fetchSubtitle).toHaveBeenLastCalledWith(
      expect.objectContaining({ trackId: "sub-es-v2" }),
      expect.any(AbortSignal),
    );
  });

  it("preserves exact paused position, rate, audio/subtitle tracks across WebGPU version switches & WebGPU -> HTML5 fallback", async () => {
    const fake = makeFakeWebGpuModule();
    vi.spyOn(webgpuLoader, "loadWebGpuEngine").mockResolvedValue(fake.mod);
    const realProbed = await capabilities.probeBrowserCapabilities({ webgpuSupported: true });
    vi.spyOn(capabilities, "probeBrowserCapabilities").mockImplementation(async (override) => {
      if (override?.webgpuSupported === false) {
        return capabilities.probeBrowserCapabilities({ webgpuSupported: false });
      }
      return structuredClone(realProbed);
    });
    vi.spyOn(client.playback, "resolvePlayback")
      .mockResolvedValueOnce(makePlayback("v1", "mp4"))
      .mockResolvedValueOnce(makePlayback("v2", "mp4"));

    await act(async () => {
      root.render(
        <PlayerView client={client} profileId="p1" media={media} episode={episode} />,
      );
    });
    await act(async () => { await Promise.resolve(); });

    expect(host.querySelector('[data-testid="cinema-player"]')?.getAttribute("data-engine")).toBe("webgpu");
    expect(fake.instances).toHaveLength(1);
    const inst1 = fake.instances[0]!;
    expect(inst1.openRequests[0]).toMatchObject({ startMs: 0, paused: false, rate: 1 });

    // Advance to 600s (10:00), switch to 1.25x, switch audio to English, pause.
    await act(async () => {
      inst1.events.onTime(600_000);
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="player-settings-button"]')!.click();
    });
    const rateBtn = Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent === "1.25×",
    )!;
    await act(async () => rateBtn.click());
    expect(inst1.rates).toContain(1.25);

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="player-tracks-button"]')!.click();
    });
    const audioTab = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
      (b) => b.textContent === "Audio",
    )!;
    await act(async () => audioTab.click());
    const engBtn = Array.from(host.querySelectorAll<HTMLButtonElement>(".popover-item")).find(
      (b) => b.textContent?.includes("English"),
    )!;
    await act(async () => engBtn.click());
    expect(inst1.audioSwitches).toContain(1);

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="player-play-toggle"]')!.click();
    });
    expect(inst1.pauseCount).toBeGreaterThan(0);

    // Switch to Release v2 while paused at 600s.
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="player-versions-button"]')!.click();
    });
    const rows = host.querySelectorAll<HTMLButtonElement>('[data-testid="stream-option-row"]');
    await act(async () => rows[1]!.click());
    await act(async () => { await Promise.resolve(); });

    expect(fake.instances).toHaveLength(2);
    const inst2 = fake.instances[1]!;
    expect(inst2.openRequests[0]).toMatchObject({
      startMs: 600_000,
      paused: true,
      rate: 1.25,
    });
    expect(inst2.audioSwitches).toContain(1);

    // Now trigger WebGPU -> HTML5 fallback while still paused at 600s!
    const video = host.querySelector<HTMLVideoElement>('[data-testid="player-video"]')!;
    Object.defineProperties(video, {
      duration: { configurable: true, value: 1200 },
      paused: { configurable: true, writable: true, value: true },
    });
    const playSpy = vi.spyOn(video, "play").mockResolvedValue();

    await act(async () => {
      inst2.events.onFallback("playback-stalled", 600_000);
    });
    expect(host.querySelector('[data-testid="cinema-player"]')?.getAttribute("data-engine")).toBe("html5");

    video.currentTime = 0;
    video.playbackRate = 1;
    await act(async () => video.dispatchEvent(new Event("loadedmetadata")));
    expect(video.currentTime).toBe(600);
    expect(video.playbackRate).toBe(1.25);
    expect(playSpy).not.toHaveBeenCalled();
  });

  it("supports Skip Intro click, auto-skip, and S hotkey during active WebGPU playback with <video> hidden", async () => {
    const fake = makeFakeWebGpuModule();
    vi.spyOn(webgpuLoader, "loadWebGpuEngine").mockResolvedValue(fake.mod);
    const realProbed = await capabilities.probeBrowserCapabilities({ webgpuSupported: true });
    vi.spyOn(capabilities, "probeBrowserCapabilities").mockResolvedValue(realProbed);
    vi.spyOn(client.playback, "resolvePlayback").mockResolvedValueOnce(makePlayback("wg", "mp4"));

    await act(async () => {
      root.render(
        <PlayerView
          client={client}
          profileId="p1"
          media={media}
          episode={episode}
          preferences={{
            preferredAudioLanguages: [],
            preferredSubtitleLanguages: [],
            preferOriginalAudio: true,
            autoSkipIntro: false,
            autoSkipOutro: false,
          }}
        />,
      );
    });
    await act(async () => { await Promise.resolve(); });

    const video = host.querySelector<HTMLVideoElement>('[data-testid="player-video"]')!;
    expect(video.style.visibility).toBe("hidden");
    const inst = fake.instances[0]!;

    // Move WebGPU clock into intro [10, 90] and click Skip Intro button.
    await act(async () => inst.events.onTime(20_000));
    const skipBtn = host.querySelector<HTMLButtonElement>('[data-testid="skip-segment"]')!;
    expect(skipBtn).not.toBeNull();
    await act(async () => skipBtn.click());
    expect(inst.seeks.at(-1)).toBe(90_000);
    expect(video.currentTime).toBe(0);

    // Move back into intro and press 'S' hotkey.
    await act(async () => inst.events.onTime(25_000));
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", bubbles: true }));
    });
    expect(inst.seeks.at(-1)).toBe(90_000);
    expect(video.currentTime).toBe(0);

    // Enable autoSkipIntro via settings while playing inside intro -> auto-skips on WebGPU!
    await act(async () => inst.events.onTime(15_000));
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="player-settings-button"]')!.click();
    });
    const autoIntroToggle = Array.from(host.querySelectorAll<HTMLLabelElement>(".popover-toggle-row"))
      .find((el) => el.textContent?.includes("Auto-skip intro"))!
      .querySelector<HTMLInputElement>("input")!;
    await act(async () => autoIntroToggle.click());
    expect(inst.seeks.at(-1)).toBe(90_000);
  });

  it("drives Watch Together host publishing and guest drift sync strictly over WebGpuPlaybackEngine", async () => {
    vi.useFakeTimers();
    const anchor = "2026-01-01T00:00:00.000Z";
    vi.setSystemTime(Date.parse(anchor));
    const fake = makeFakeWebGpuModule();
    const stage = document.createElement("div");
    const hiddenVideo = document.createElement("video");
    stage.appendChild(hiddenVideo);

    const engine = new WebGpuPlaybackEngine({
      onFallback: vi.fn(),
      loadEngineModule: async () => fake.mod,
    });
    engine.bindSurface(stage, hiddenVideo);
    engine.load({
      streamUrl: "https://media.example.org/test.mkv",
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
    await vi.advanceTimersByTimeAsync(0);
    const inst = fake.instances[0]!;

    const api = client.watchTogether;
    const socket = {
      readyState: WebSocket.OPEN,
      close: vi.fn(),
      send: vi.fn(),
      onmessage: null as WebSocket["onmessage"],
      onclose: null as WebSocket["onclose"],
    };
    vi.spyOn(api, "connect").mockReturnValue(socket as unknown as WebSocket);
    vi.spyOn(api, "getServerTime").mockResolvedValue({ serverTime: anchor });

    const emitRoom = (kind: string, room: WatchTogetherRoom) => {
      socket.onmessage?.call(
        socket as unknown as WebSocket,
        new MessageEvent("message", {
          data: JSON.stringify({ event: { kind: `WATCH_TOGETHER_EVENT_KIND_${kind}`, room } }),
        }),
      );
    };

    // Host publishes WebGPU play/seek/rate events without touching hiddenVideo.
    const hostConn = connectLiveRoom({
      api,
      binding: { roomId: "r1", profileId: "host" },
      engine,
      onRoom: vi.fn(),
      onStatus: vi.fn(),
      onClosed: vi.fn(),
    });
    await vi.advanceTimersByTimeAsync(0);
    emitRoom("SNAPSHOT", {
      roomId: "r1",
      hostProfileId: "host",
      revision: "1",
      stateTimestamp: anchor,
      positionSeconds: 0,
      playbackRate: 1,
      playing: false,
    });
    expect(socket.send).toHaveBeenCalledTimes(1);

    emitRoom("PLAY", {
      roomId: "r1",
      hostProfileId: "host",
      revision: "2",
      stateTimestamp: anchor,
      positionSeconds: 0,
      playbackRate: 1,
      playing: false,
    });
    engine.seek(42);
    // Presentation-aware seeking: seeked must not fire synchronously before a post-seek frame presents.
    expect(engine.buffering).toBe(true);
    expect(socket.send).toHaveBeenCalledTimes(1);

    // Once WebGPU presents a real post-seek frame near 42s, seeked emits and Watch Together publishes.
    inst.stats.framesPresented += 1;
    inst.stats.presentedMs = 42_000;
    inst.events.onTime(42_000);
    expect(engine.buffering).toBe(false);
    expect(JSON.parse(socket.send.mock.calls.at(-1)![0]).sync).toMatchObject({
      positionSeconds: 42,
      expectedRevision: "2",
    });
    expect(hiddenVideo.currentTime).toBe(0);
    hostConn.close();

    // Follower applies authoritative snapshots directly onto WebGPU engine.
    socket.send.mockClear();
    const guestConn = connectLiveRoom({
      api,
      binding: { roomId: "r1", profileId: "guest" },
      engine,
      onRoom: vi.fn(),
      onStatus: vi.fn(),
      onClosed: vi.fn(),
    });
    await vi.advanceTimersByTimeAsync(0);
    emitRoom("SNAPSHOT", {
      roomId: "r1",
      hostProfileId: "host",
      revision: "3",
      stateTimestamp: anchor,
      positionSeconds: 15,
      playbackRate: 1.5,
      playing: true,
    });
    expect(inst.seeks.at(-1)).toBe(15_000);
    expect(inst.rates.at(-1)).toBe(1.5);
    expect(inst.playCount).toBe(1);
    expect(socket.send).not.toHaveBeenCalled();
    expect(hiddenVideo.currentTime).toBe(0);
    guestConn.close();
    engine.destroy();
  });

  it("triggers bounded state-preserving fallback when WebGPU frame presentation stalls while playing", async () => {
    vi.useFakeTimers();
    const fake = makeFakeWebGpuModule();
    const onFallback = vi.fn();
    const stage = document.createElement("div");
    const video = document.createElement("video");
    stage.appendChild(video);

    const engine = new WebGpuPlaybackEngine({
      onFallback,
      loadEngineModule: async () => fake.mod,
      stallWatchdogMs: 3_000,
    });
    engine.bindSurface(stage, video);
    engine.load({
      streamUrl: "https://media.example.org/stall.mp4",
      container: "mp4",
      startSeconds: 12,
      paused: false,
      playbackRate: 1.25,
      volume: 0.8,
      muted: false,
      shaderPreset: "off",
      hdrOutput: false,
      hdrDisplaySupported: false,
    });
    await vi.advanceTimersByTimeAsync(0);
    const inst = fake.instances[0]!;
    // Simulate clock advancing and frames dropping while framesPresented stays frozen.
    inst.stats.framesPresented = 1;
    inst.stats.framesDropped = 12;
    inst.stats.clockMs = 15_000;
    inst.events.onTime(15_000);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(fake.instances).toHaveLength(1);
    expect(onFallback).not.toHaveBeenCalled();

    // First stall threshold triggers ONE clean WebGPU reopen preserving state (no fallback yet).
    await vi.advanceTimersByTimeAsync(1_500);
    expect(fake.instances).toHaveLength(2);
    expect(fake.instances[1]!.openRequests[0]).toMatchObject({
      startMs: 12_000,
      paused: false,
      rate: 1.25,
      volume: 0.8,
    });
    expect(onFallback).not.toHaveBeenCalled();

    // Second stall threshold with zero newly presented frames triggers state-preserving fallback.
    await vi.advanceTimersByTimeAsync(3_500);
    expect(fake.instances).toHaveLength(2);
    expect(onFallback).toHaveBeenCalledWith(
      "webgpu-presentation-stalled-after-reopen",
      expect.objectContaining({
        time: 12,
        paused: false,
        rate: 1.25,
        volume: 0.8,
      }),
    );
    expect(inst.stats.framesPresented).toBe(1); // Never fabricated!
    engine.destroy();
  });

  it("preserves WebGPU fallback diagnostics when HTML5/HLS emits an async statschange route update", async () => {
    vi.stubGlobal("MediaSource", { isTypeSupported: () => true });
    const fake = makeFakeWebGpuModule();
    let resolveHlsModule!: (mod: { default: HlsConstructorLike }) => void;
    const hlsModulePromise = new Promise<{ default: HlsConstructorLike }>((resolve) => {
      resolveHlsModule = resolve;
    });

    class FakeHls {
      static Events = {
        MANIFEST_PARSED: "hlsManifestParsed",
        LEVEL_UPDATED: "hlsLevelUpdated",
        AUDIO_TRACKS_UPDATED: "hlsAudioTracksUpdated",
        AUDIO_TRACK_SWITCHED: "hlsAudioTrackSwitched",
        ERROR: "hlsError",
      };
      static ErrorTypes = {
        MEDIA_ERROR: "mediaError",
        NETWORK_ERROR: "networkError",
      };
      static isSupported() {
        return true;
      }
      audioTracks = [];
      audioTrack = -1;
      on() {}
      attachMedia() {}
      loadSource() {}
      recoverMediaError() {}
      startLoad() {}
      destroy() {}
    }

    const stage = document.createElement("div");
    const video = document.createElement("video");
    stage.appendChild(video);

    let fallbackReason = "";
    const engine = new UnifiedPlaybackEngine({
      loadWebGpuModule: async () => fake.mod,
      loadHlsModule: () => hlsModulePromise,
      onWebGpuFallback: (reason, snapshot) => {
        fallbackReason = reason;
        engine.load("html5", {
          streamUrl: "https://media.example.org/fallback/master.m3u8",
          container: "hls",
          startSeconds: snapshot.time,
          paused: snapshot.paused,
          playbackRate: snapshot.rate,
          volume: snapshot.volume,
          muted: snapshot.muted,
          shaderPreset: "off",
          hdrOutput: false,
          hdrDisplaySupported: false,
        });
      },
    });
    engine.bindStageElement(stage);
    engine.bindVideoElement(video);

    const emittedStats: Array<{
      route: string | null;
      fallbackReason: string | null;
      recoveryStatus: string | null;
      lastWebGpuRoute: string | null;
    }> = [];
    engine.on("statschange", ({ route, diagnostics }) => {
      emittedStats.push({
        route,
        fallbackReason: diagnostics.fallbackReason,
        recoveryStatus: diagnostics.recoveryStatus,
        lastWebGpuRoute: diagnostics.lastWebGpuRoute,
      });
    });

    engine.load("webgpu", {
      streamUrl: "https://media.example.org/primary.mkv",
      container: "mkv",
      startSeconds: 0,
      paused: false,
      playbackRate: 1,
      volume: 1,
      muted: false,
      shaderPreset: "off",
      hdrOutput: false,
      hdrDisplaySupported: false,
    });
    await vi.waitFor(() => {
      expect(engine.route).toBe("gpu frame-pool, audio decoded-pcm");
    });

    const inst = fake.instances[0]!;
    inst.events.onFallback("playback-stalled", 12_000);
    expect(fallbackReason).toBe("playback-stalled");
    expect(engine.kind).toBe("html5");
    expect(engine.diagnostics).toMatchObject({
      recoveryStatus: "fallback",
      fallbackReason: "playback-stalled",
      lastWebGpuRoute: "gpu frame-pool, audio decoded-pcm",
    });

    // Resolve the lazy hls.js import so Html5PlaybackEngine emits its async
    // "HLS.js (MSE)" statschange after the WebGPU -> HTML5 fallback load.
    resolveHlsModule({ default: FakeHls as unknown as HlsConstructorLike });
    await vi.waitFor(() => {
      expect(engine.route).toBe("HLS.js (MSE)");
    });

    const hlsStatsEvent = emittedStats.find((s) => s.route === "HLS.js (MSE)");
    expect(hlsStatsEvent).toEqual({
      route: "HLS.js (MSE)",
      fallbackReason: "playback-stalled",
      recoveryStatus: "fallback",
      lastWebGpuRoute: "gpu frame-pool, audio decoded-pcm",
    });
    expect(engine.diagnostics).toMatchObject({
      recoveryStatus: "fallback",
      fallbackReason: "playback-stalled",
      lastWebGpuRoute: "gpu frame-pool, audio decoded-pcm",
    });
    engine.destroy();
    vi.unstubAllGlobals();
  });

  it("retries transient 503 + Retry-After responses cleanly in fetchMediaAsset and preserves extraHeaders", async () => {
    vi.useFakeTimers();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response("busy", { status: 503, headers: { "Retry-After": "1" } }),
      )
      .mockResolvedValueOnce(new Response("WEBVTT\n\nok", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const ac = new AbortController();
    const pending = fetchMediaAsset(
      "/media/subtitles/1",
      ac.signal,
      undefined,
      undefined,
      "GET",
      { "X-Suyori-Subtitle-Progressive": "1" },
    );
    await vi.advanceTimersByTimeAsync(1_100);
    const res = await pending;
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("WEBVTT");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect((fetchMock.mock.calls[0]?.[1] as RequestInit)?.headers).toEqual({
      "X-Suyori-Subtitle-Progressive": "1",
    });
    expect((fetchMock.mock.calls[1]?.[1] as RequestInit)?.headers).toEqual({
      "X-Suyori-Subtitle-Progressive": "1",
    });
  });

  it("preserves request.startSeconds when WebGPU calls onFallback(reason, 0) before first frame presentation", async () => {
    const fake = makeFakeWebGpuModule();
    let capturedSnapshot: { time: number } | null = null;
    const engine = new WebGpuPlaybackEngine({
      onFallback: (_reason, snapshot) => {
        capturedSnapshot = snapshot;
      },
      loadEngineModule: async () => fake.mod,
    });
    const stage = document.createElement("div");
    const video = document.createElement("video");
    engine.bindSurface(stage, video);

    // Delay open() so onFallback(reason, 0) runs pre-ready & pre-presentation.
    const origCreate = fake.mod.createEmbeddedPlayer;
    fake.mod.createEmbeddedPlayer = (surface, events) => {
      const p = origCreate(surface, events);
      p.open = async () => {
        events.onFallback("webcodecs-unavailable", 0);
        return { eligible: false, reason: "webcodecs-unavailable" };
      };
      return p;
    };

    engine.load({
      streamUrl: "https://media.example.org/ep1.mkv",
      container: "mkv",
      startSeconds: 512,
      paused: false,
      playbackRate: 1,
      volume: 1,
      muted: false,
      shaderPreset: "off",
      hdrOutput: false,
      hdrDisplaySupported: false,
    });

    await vi.waitFor(() => expect(capturedSnapshot).not.toBeNull());
    expect(capturedSnapshot!.time).toBe(512);
    engine.destroy();
  });

  it("drops mkv from directContainers on WebGPU Matroska fallback failure and preserves mid-episode resume into HLS", async () => {
    const fake = makeFakeWebGpuModule();
    const origCreate = fake.mod.createEmbeddedPlayer;
    fake.mod.createEmbeddedPlayer = (surface, events) => {
      const p = origCreate(surface, events);
      p.open = async () => {
        events.onFallback("firefox-webgpu-fallback", 0);
        return { eligible: false, reason: "firefox-webgpu-fallback" };
      };
      return p;
    };
    vi.spyOn(webgpuLoader, "loadWebGpuEngine").mockResolvedValue(fake.mod);
    const probed = await capabilities.probeBrowserCapabilities({
      webgpuSupported: true,
      hlsSupported: true,
    });
    probed.capabilities.directContainers = ["mkv", "mp4", "hls"];
    vi.spyOn(capabilities, "probeBrowserCapabilities").mockImplementation(
      async (overrides) => ({
        ...structuredClone(probed),
        capabilities: {
          ...structuredClone(probed.capabilities),
          ...(overrides?.webgpuSupported === false ? { webgpuSupported: false } : {}),
        },
      }),
    );

    // Fail MSE Matroska fetch so fallbackFromWebGpu hits .catch -> demuxFailed = true -> resolve()!
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("bad mkv", { status: 500 })),
    );

    const resolveSpy = vi
      .spyOn(client.playback, "resolvePlayback")
      .mockResolvedValueOnce(makePlayback("mkv1", "mkv", []))
      .mockResolvedValueOnce({
        selectedOptionId: "opt-transcode",
        primaryStream: {
          sessionId: "sess-transcode",
          streamUrl: "https://media.example.org/transcode/stream.mp4",
          deliveryMode: "DELIVERY_MODE_VIDEO_TRANSCODE",
          container: "mp4",
          videoCodec: "h264",
          audioCodec: "aac",
        },
        subtitles: [],
      });

    await act(async () => {
      root.render(
        <PlayerView
          client={client}
          profileId="p1"
          media={media}
          episode={episode}
          resumePositionSeconds={425}
        />,
      );
    });

    await vi.waitFor(() => {
      expect(resolveSpy).toHaveBeenCalledTimes(2);
      expect(
        host.querySelector('[data-testid="cinema-player"]')?.getAttribute("data-engine"),
      ).toBe("html5");
    });
    const secondClientCaps = resolveSpy.mock.calls[1]?.[0]?.client;
    expect(secondClientCaps?.directContainers).not.toContain("mkv");
    expect(host.querySelector('[data-testid="player-time"]')?.textContent).toContain(
      "07:05",
    );
    vi.unstubAllGlobals();
  });

  it("updates viewCache mediaDetail episodeProgress and profileEntry.resume immediately via patchMediaResume", () => {
    viewCache.clearAll();
    viewCache.setMediaDetail("p1", "anime-1", {
      media,
      episodes: [episode],
      episodeProgress: [],
      relations: [],
      updatedAt: 1,
    });

    viewCache.patchMediaResume("p1", "anime-1", "ep-1", 615.8, 1440, false);
    const updated = viewCache.getMediaDetail("p1", "anime-1");
    expect(updated?.episodeProgress).toEqual([
      expect.objectContaining({
        canonicalEpisodeId: "ep-1",
        positionSeconds: 615,
        durationSeconds: 1440,
      }),
    ]);
    expect(updated?.media.profileEntry?.resume).toMatchObject({
      canonicalEpisodeId: "ep-1",
      positionSeconds: 615,
      durationSeconds: 1440,
    });

    // Completed playback clears the saved resume cleanly.
    viewCache.patchMediaResume("p1", "anime-1", "ep-1", 1400, 1440, true);
    const cleared = viewCache.getMediaDetail("p1", "anime-1");
    expect(cleared?.episodeProgress).toEqual([]);
    expect(cleared?.media.profileEntry?.resume).toBeUndefined();
    viewCache.clearAll();
  });
});
