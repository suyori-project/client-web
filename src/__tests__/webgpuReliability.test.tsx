// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SuyoriConnectClient } from "../api/connectClient.ts";
import type {
  CanonicalMedia,
  EpisodeMetadata,
  ReportPlaybackProgressRequest,
  ResolvePlaybackResponse,
} from "../api/types.ts";
import { PlayerView } from "../components/PlayerView.tsx";
import * as capabilities from "../player/capabilities.ts";
import { WebGpuPlaybackEngine } from "../player/engine/WebGpuPlaybackEngine.ts";
import { parseWebGpuDecoderBackend } from "../player/engine/webgpuHelpers.ts";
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
  ref: { canonicalId: "anime-rel", domain: "MEDIA_DOMAIN_ANIME" },
  metadata: {
    domain: "MEDIA_DOMAIN_ANIME",
    titles: [{ language: "en", value: "Reliability Test Title" }],
  },
};

const episode: EpisodeMetadata = {
  episodeRef: {
    canonicalMediaId: "anime-rel",
    canonicalEpisodeId: "ep-rel-1",
    seasonNumber: 1,
    episodeNumber: 1,
  },
  titles: [{ language: "en", value: "Episode 1" }],
};

function makePlayback(id = "rel"): ResolvePlaybackResponse {
  return {
    selectedOptionId: `opt-${id}`,
    primaryStream: {
      sessionId: `sess-${id}`,
      streamUrl: `https://media.example.org/${id}.mp4`,
      deliveryMode: "DELIVERY_MODE_DIRECT_STREAM",
      container: "mp4",
      videoCodec: "hevc",
      audioCodec: "aac",
      width: 1920,
      height: 1080,
    },
    subtitles: [
      { trackId: `sub-en-${id}`, language: "en", label: "English", format: "vtt" },
      { trackId: `sub-jp-${id}`, language: "ja", label: "Japanese", format: "vtt" },
    ],
    trace: {
      traceId: "trace-rel-1",
      selectedMode: "DELIVERY_MODE_DIRECT_STREAM",
      selectedSourcePluginId: "source_demo",
      decisions: [],
    },
  };
}

interface SimulatedWebGpuInstance {
  events: WebGpuPlayerEvents;
  openRequests: WebGpuOpenRequest[];
  seeks: number[];
  audioSwitches: number[];
  rates: number[];
  volumes: number[];
  mutedValues: boolean[];
  destroyed: boolean;
  stats: WebGpuStats;
  presentFrame: (mediaTimeMs: number, extra?: Partial<WebGpuStats>) => void;
  advanceClockOnly: (mediaTimeMs: number) => void;
}

function makeSimulatedWebGpuModule(route = "webcodecs frame-pool, audio decoded-pcm") {
  const instances: SimulatedWebGpuInstance[] = [];

  const mod: WebGpuEmbeddedModule = {
    isEmbeddedPlayerSupported: () => true,
    warmUp: async () => {},
    createEmbeddedPlayer: (_surface, events) => {
      const audioTracks = [
        { ordinal: 0, codec: "aac", channels: 2, language: "jpn", title: "Japanese", isDefault: true },
        { ordinal: 1, codec: "aac", channels: 2, language: "eng", title: "English", isDefault: false },
      ];
      const rec: SimulatedWebGpuInstance = {
        events,
        openRequests: [],
        seeks: [],
        audioSwitches: [],
        rates: [],
        volumes: [],
        mutedValues: [],
        destroyed: false,
        stats: {
          route,
          video: {
            Codec: "hevc",
            Profile: "Main 10",
            BitDepth: 10,
            Width: 1920,
            Height: 1080,
            Channels: null,
            ChannelLayout: null,
            ColorTransfer: "bt709",
            ColorPrimaries: "bt709",
            Language: null,
            Title: null,
          },
          audio: {
            Codec: "aac",
            Profile: null,
            BitDepth: null,
            Width: null,
            Height: null,
            Channels: 2,
            ChannelLayout: "stereo",
            ColorTransfer: null,
            ColorPrimaries: null,
            Language: "jpn",
            Title: "Japanese",
          },
          dolbyVisionProfile: null,
          toneMapped: false,
          audioOutputLayout: "stereo",
          audioObjects: null,
          audioUnderflows: 0,
          framesPresented: 0,
          framesDropped: 0,
          passes: [],
          framesLate: 0,
          videoAheadMs: 1_850,
          audioAheadMs: 1_200,
          clockMs: 0,
          presentedMs: null,
        },
        presentFrame(mediaTimeMs, extra) {
          rec.stats = {
            ...rec.stats,
            ...extra,
            framesPresented: rec.stats.framesPresented + 1,
            presentedMs: mediaTimeMs,
            clockMs: mediaTimeMs,
          };
          events.onTime(mediaTimeMs);
        },
        advanceClockOnly(mediaTimeMs) {
          rec.stats.clockMs = mediaTimeMs;
          events.onTime(mediaTimeMs);
        },
      };

      const player: WebGpuEmbeddedPlayer = {
        open: async (req) => {
          rec.openRequests.push(req);
          rec.stats.clockMs = req.startMs;
          return {
            eligible: true,
            audio: audioTracks,
            audioOrdinal: 0,
            width: 1920,
            height: 1080,
            durationMs: 1_440_000,
            route: rec.stats.route,
          };
        },
        play: () => events.onState("playing"),
        pause: () => events.onState("paused"),
        seek: (ms) => {
          rec.seeks.push(ms);
          rec.stats.clockMs = ms;
        },
        setVolume: (v) => { rec.volumes.push(v); },
        setMuted: (m) => { rec.mutedValues.push(m); },
        setRate: (r) => { rec.rates.push(r); },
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
            width: 1920,
            height: 1080,
            durationMs: 1_440_000,
            route: rec.stats.route,
          };
        },
        presentedMs: () => rec.stats.presentedMs,
        stats: () => ({ ...rec.stats }),
        destroy: () => { rec.destroyed = true; },
      };
      instances.push(rec);
      return player;
    },
  };
  return { mod, instances };
}

describe("M14 WebGPU playback reliability: presentation-aware seeking, stall watchdog, recovery & progress gating", () => {
  let host: HTMLDivElement;
  let root: Root;
  let client: SuyoriConnectClient;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    client = new SuyoriConnectClient();
    vi.spyOn(client.playback, "stopPlaybackSession").mockResolvedValue({ released: true });
    vi.spyOn(client.playback, "fetchSubtitle").mockResolvedValue({
      format: "vtt",
      payload: btoa("WEBVTT\n\n00:00:01.000 --> 00:00:05.000\nSub"),
    });
    vi.spyOn(client.playback, "listPlaybackOptions").mockResolvedValue({ options: [] });
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  });

  async function mountWebGpuPlayer(
    fake: ReturnType<typeof makeSimulatedWebGpuModule>,
    onProgress: (ev: ReportPlaybackProgressRequest) => void,
    props?: Partial<Parameters<typeof PlayerView>[0]>,
  ) {
    vi.spyOn(webgpuLoader, "loadWebGpuEngine").mockResolvedValue(fake.mod);
    const realProbed = await capabilities.probeBrowserCapabilities({ webgpuSupported: true });
    vi.spyOn(capabilities, "probeBrowserCapabilities").mockImplementation(async (override) => {
      if (override?.webgpuSupported === false) {
        return capabilities.probeBrowserCapabilities({ webgpuSupported: false });
      }
      return structuredClone(realProbed);
    });
    vi.spyOn(client.playback, "resolvePlayback").mockResolvedValue(makePlayback());

    await act(async () => {
      root.render(
        <PlayerView
          client={client}
          profileId="p1"
          media={media}
          episode={episode}
          onProgress={onProgress}
          {...props}
        />,
      );
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
  }

  it("gates seeked on real post-seek frame presentation near target and rejects stale pre-seek frames", async () => {
    vi.useFakeTimers();
    const fake = makeSimulatedWebGpuModule();
    const onFallback = vi.fn();
    const stage = document.createElement("div");
    const video = document.createElement("video");
    stage.appendChild(video);

    const engine = new WebGpuPlaybackEngine({
      onFallback,
      loadEngineModule: async () => fake.mod,
      stallWatchdogMs: 8_000,
    });
    const seekedEvents: Array<{ currentTime: number; paused: boolean }> = [];
    const seekingEvents: number[] = [];
    engine.on("seeking", ({ currentTime }) => seekingEvents.push(currentTime));
    engine.on("seeked", ({ currentTime, paused }) => seekedEvents.push({ currentTime, paused }));

    engine.bindSurface(stage, video);
    engine.load({
      streamUrl: "https://media.example.org/test.mp4",
      container: "mp4",
      startSeconds: 0,
      paused: false,
      playbackRate: 1,
      volume: 1,
      muted: false,
      shaderPreset: "off",
      hdrOutput: false,
      hdrDisplaySupported: false,
    });
    await vi.advanceTimersByTimeAsync(0);

    const inst = fake.instances[0]!;
    // Present initial playback frames at 10s.
    inst.presentFrame(10_000);
    expect(engine.buffering).toBe(false);

    // Seek to 120s: seeking fires immediately, seeked MUST NOT fire synchronously, buffering MUST be true.
    engine.seek(120);
    expect(seekingEvents).toEqual([120]);
    expect(seekedEvents).toHaveLength(0);
    expect(engine.buffering).toBe(true);

    // A stale pre-seek frame at 10.04s must NOT satisfy the 120s seek!
    inst.presentFrame(10_040);
    expect(seekedEvents).toHaveLength(0);
    expect(engine.buffering).toBe(true);
    expect(engine.currentTime).toBe(120); // Scrubber does not snap back to stale 10s!

    // Internal clock advancing to 121s with zero newly presented frames must NOT emit seeked!
    inst.advanceClockOnly(121_000);
    expect(seekedEvents).toHaveLength(0);
    expect(engine.buffering).toBe(true);

    // Presenting a real post-seek frame near 120s clears buffering and emits seeked once.
    inst.presentFrame(120_120);
    expect(engine.buffering).toBe(false);
    expect(seekedEvents).toEqual([{ currentTime: 120.12, paused: false }]);
    expect(onFallback).not.toHaveBeenCalled();

    // Seeking while paused also waits for a real post-seek frame via poll timer.
    engine.pause();
    engine.seek(300);
    expect(seekedEvents).toHaveLength(1);
    expect(engine.buffering).toBe(true);

    inst.stats.framesPresented += 1;
    inst.stats.presentedMs = 300_000;
    await vi.advanceTimersByTimeAsync(300);
    expect(engine.buffering).toBe(false);
    expect(seekedEvents).toEqual([
      { currentTime: 120.12, paused: false },
      { currentTime: 300, paused: true },
    ]);
    engine.destroy();
  });

  it("recovers from a post-seek stall via ONE clean WebGPU reopen at target timestamp without falling back when frames resume", async () => {
    vi.useFakeTimers();
    const fake = makeSimulatedWebGpuModule();
    const onFallback = vi.fn();
    const stage = document.createElement("div");
    const video = document.createElement("video");
    stage.appendChild(video);

    const engine = new WebGpuPlaybackEngine({
      onFallback,
      loadEngineModule: async () => fake.mod,
      stallWatchdogMs: 5_000,
    });
    const seekedEvents: number[] = [];
    engine.on("seeked", ({ currentTime }) => seekedEvents.push(currentTime));

    engine.bindSurface(stage, video);
    engine.load({
      streamUrl: "https://media.example.org/test.mp4",
      container: "mp4",
      startSeconds: 0,
      paused: false,
      playbackRate: 1.5,
      volume: 0.65,
      muted: false,
      preferredAudioTrack: { id: "1", language: "eng", label: "English" },
      shaderPreset: "off",
      hdrOutput: false,
      hdrDisplaySupported: false,
    });
    await vi.advanceTimersByTimeAsync(0);

    const inst1 = fake.instances[0]!;
    inst1.presentFrame(15_000);
    engine.seek(240);
    expect(seekedEvents).toHaveLength(0);
    expect(engine.buffering).toBe(true);

    // Decoder stalls post-seek with zero new frames for 5s -> triggers 1 clean WebGPU reopen at 240s.
    await vi.advanceTimersByTimeAsync(5_500);
    expect(fake.instances).toHaveLength(2);
    expect(inst1.destroyed).toBe(true);
    expect(onFallback).not.toHaveBeenCalled();

    const inst2 = fake.instances[1]!;
    expect(inst2.openRequests[0]).toMatchObject({
      startMs: 240_000,
      paused: false,
      rate: 1.5,
      volume: 0.65,
      muted: false,
    });
    expect(inst2.audioSwitches).toContain(1);
    expect(engine.diagnostics).toMatchObject({
      reopenAttempts: 1,
      lastRecoveryReason: "webgpu-post-seek-stalled",
      recoveryStatus: "reopening",
      fallbackReason: null,
    });

    // Reopened session presents a real frame at 240.08s -> seek completes & recovery succeeds!
    inst2.presentFrame(240_080);
    expect(seekedEvents).toEqual([240.08]);
    expect(engine.buffering).toBe(false);
    expect(engine.diagnostics).toMatchObject({
      reopenAttempts: 1,
      lastRecoveryReason: "webgpu-post-seek-stalled",
      recoveryStatus: "recovered",
      fallbackReason: null,
    });
    expect(onFallback).not.toHaveBeenCalled();
    engine.destroy();
  });

  it("healthy 30s WebGPU playback emits bounded progress RPCs (initial + heartbeats + explicit transitions) with zero fallback", async () => {
    vi.useFakeTimers();
    const fake = makeSimulatedWebGpuModule("gpu frame-pool gpu-package, audio decoded-pcm");
    const progressCalls: ReportPlaybackProgressRequest[] = [];
    await mountWebGpuPlayer(fake, (ev) => progressCalls.push(ev));

    expect(host.querySelector('[data-testid="cinema-player"]')?.getAttribute("data-engine")).toBe("webgpu");
    const inst = fake.instances[0]!;

    // Before first frame is presented: zero progress reports.
    expect(progressCalls).toHaveLength(0);

    // Simulate 30 seconds of healthy 1-fps ticks (real frames advancing every second).
    for (let sec = 1; sec <= 30; sec += 1) {
      await act(async () => {
        inst.presentFrame(sec * 1000, { framesDropped: 1, framesLate: 2, videoAheadMs: 2_340 });
        await vi.advanceTimersByTimeAsync(1_000);
      });
    }

    // Initial confirmed play (at 1s) + 3 periodic 10s heartbeats (10s, 20s, 30s) = 4 bounded reports.
    expect(progressCalls).toHaveLength(4);
    expect(progressCalls.map((r) => r.paused)).toEqual([false, false, false, false]);
    expect(progressCalls[0]!.positionSeconds).toBe(1);
    expect(progressCalls.at(-1)!.positionSeconds).toBe(30);

    // Explicit user pause + resume adds exactly 2 transitions.
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="player-play-toggle"]')!.click();
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="player-play-toggle"]')!.click();
    });
    expect(progressCalls).toHaveLength(6);
    expect(progressCalls[4]!.paused).toBe(true);
    expect(progressCalls[5]!.paused).toBe(false);

    // Zero reopen, zero fallback!
    expect(fake.instances).toHaveLength(1);
    expect(host.querySelector('[data-testid="cinema-player"]')?.getAttribute("data-engine")).toBe("webgpu");

    // Stats for Nerds surfaces WebGPU route, decoder backend, presented/dropped/late frames & videoAheadMs.
    expect(host.textContent).not.toContain("gpu-package");
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "i", bubbles: true }));
    });
    const stats = host.querySelector('[data-testid="stats-for-nerds"]')!;
    expect(stats.querySelector('[data-testid="stats-decoder-backend"]')?.textContent).toBe("gpu (gpu-package)");
    expect(stats.querySelector('[data-testid="stats-webgpu-route"]')?.textContent).toContain("gpu frame-pool gpu-package");
    expect(stats.querySelector('[data-testid="stats-frames"]')?.textContent).toBe("30 presented · 1 dropped · 2 late");
    expect(stats.querySelector('[data-testid="stats-buffer"]')?.textContent).toContain("2340 ms");
  });

  it("continuous zero-frame stall performs 1 clean reopen at target timestamp then state-preserving fallback with zero phantom progress", async () => {
    vi.useFakeTimers();
    const fake = makeSimulatedWebGpuModule("wasm frame-pool, audio decoded-pcm");
    const progressCalls: ReportPlaybackProgressRequest[] = [];
    await mountWebGpuPlayer(fake, (ev) => progressCalls.push(ev), {
      resumePositionSeconds: 180,
    });

    const inst1 = fake.instances[0]!;
    expect(inst1.openRequests[0]).toMatchObject({ startMs: 180_000, paused: false });

    // Switch playback rate to 1.25x and audio to English while video presents 0 frames.
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="player-settings-button"]')!.click();
    });
    const rateBtn = Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent === "1.25×",
    )!;
    await act(async () => rateBtn.click());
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

    // Simulate audio/internal clock ticking forward for 30s with ZERO frames presented.
    for (let sec = 1; sec <= 30; sec += 1) {
      await act(async () => {
        const active = fake.instances.at(-1)!;
        if (!active.destroyed) active.advanceClockOnly((180 + sec) * 1000);
        await vi.advanceTimersByTimeAsync(1_000);
      });
    }

    // Strictly 1 clean WebGPU reopen at exact target timestamp (180s), then fallback to HTML5!
    expect(fake.instances).toHaveLength(2);
    expect(fake.instances[1]!.openRequests[0]).toMatchObject({
      startMs: 180_000,
      paused: false,
      rate: 1.25,
    });
    expect(fake.instances[1]!.audioSwitches).toContain(1);
    expect(host.querySelector('[data-testid="cinema-player"]')?.getAttribute("data-engine")).toBe("html5");

    // HTML5 fallback preserves exact 180s target position and 1.25x rate.
    const video = host.querySelector<HTMLVideoElement>('[data-testid="player-video"]')!;
    Object.defineProperties(video, {
      duration: { configurable: true, value: 1440 },
      paused: { configurable: true, writable: true, value: true },
    });
    const playSpy = vi.spyOn(video, "play").mockResolvedValue();
    await act(async () => video.dispatchEvent(new Event("loadedmetadata")));
    expect(video.currentTime).toBe(180);
    expect(video.playbackRate).toBe(1.25);
    expect(playSpy).toHaveBeenCalledOnce();

    // ZERO phantom progress RPCs saved during the zero-frame stall!
    expect(progressCalls).toHaveLength(0);

    // Stats for Nerds preserves fallback reason & previous WebGPU route post-fallback.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "i", bubbles: true }));
    });
    const stats = host.querySelector('[data-testid="stats-for-nerds"]')!;
    expect(stats.querySelector('[data-testid="stats-recovery"]')?.textContent).toContain(
      "webgpu-presentation-stalled-after-reopen",
    );
    expect(stats.querySelector('[data-testid="stats-recovery"]')?.textContent).toContain("1 reopen");
    expect(stats.querySelector('[data-testid="stats-webgpu-route"]')?.textContent).toContain(
      "wasm frame-pool",
    );
  });

  it("30s alternating waiting/playing with zero new frames never resets watchdog, never spams progress, saves zero phantom progress, reopens once then falls back", async () => {
    vi.useFakeTimers();
    const fake = makeSimulatedWebGpuModule("webcodecs frame-pool, audio decoded-pcm");
    const progressCalls: ReportPlaybackProgressRequest[] = [];
    await mountWebGpuPlayer(fake, (ev) => progressCalls.push(ev));

    const inst1 = fake.instances[0]!;
    // Present healthy video up to 45s so we have prior real playback before the stall!
    await act(async () => {
      inst1.presentFrame(45_000);
    });
    expect(progressCalls).toHaveLength(1);
    expect(progressCalls[0]!.positionSeconds).toBe(45);

    // User seeks to 300s (via skip/timeline -> engine.seek), then decoder oscillates waiting <-> playing
    // every 1s for 30 seconds with ZERO newly presented frames while audio clock drifts forward.
    const timeline = host.querySelector<HTMLInputElement>('[data-testid="player-timeline"]')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(timeline, "300");
      timeline.dispatchEvent(new Event("input", { bubbles: true }));
      timeline.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(inst1.seeks.at(-1)).toBe(300_000);
    // No premature seeked progress RPC saved!
    expect(progressCalls).toHaveLength(1);

    for (let sec = 1; sec <= 30; sec += 1) {
      await act(async () => {
        const active = fake.instances.at(-1)!;
        if (!active.destroyed) {
          active.events.onState(sec % 2 === 1 ? "waiting" : "playing");
          active.advanceClockOnly((300 + sec) * 1000);
        }
        await vi.advanceTimersByTimeAsync(1_000);
      });
    }

    // 1. Buffering oscillations NEVER spammed ReportPlaybackProgress and saved ZERO phantom progress!
    expect(progressCalls).toHaveLength(1);
    expect(progressCalls[0]!.positionSeconds).toBe(45);

    // 2. Watchdog was NOT defeated by waiting <-> playing bounces: fired on schedule,
    // performed strictly ONE clean WebGPU reopen at target timestamp (300s), then fell back!
    expect(fake.instances).toHaveLength(2);
    expect(fake.instances[1]!.openRequests[0]).toMatchObject({
      startMs: 300_000,
      paused: false,
      rate: 1,
    });
    expect(host.querySelector('[data-testid="cinema-player"]')?.getAttribute("data-engine")).toBe("html5");

    // 3. Fallback preserved exact target seek timestamp (300s) onto HTML5!
    const video = host.querySelector<HTMLVideoElement>('[data-testid="player-video"]')!;
    Object.defineProperties(video, {
      duration: { configurable: true, value: 1440 },
      paused: { configurable: true, writable: true, value: true },
    });
    vi.spyOn(video, "play").mockResolvedValue();
    await act(async () => video.dispatchEvent(new Event("loadedmetadata")));
    expect(video.currentTime).toBe(300);

    // 4. Stats for Nerds records the post-seek stall fallback reason cleanly.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "i", bubbles: true }));
    });
    const stats = host.querySelector('[data-testid="stats-for-nerds"]')!;
    expect(stats.querySelector('[data-testid="stats-recovery"]')?.textContent).toContain(
      "webgpu-post-seek-stalled-after-reopen",
    );
  });

  it("falls back cleanly from stalled MKV WebGPU stream to server-assisted HTML5 while preserving position, rate, and subtitle selection", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 404 })));
    const fake = makeSimulatedWebGpuModule("webcodecs frame-pool, audio decoded-pcm");
    const progressCalls: ReportPlaybackProgressRequest[] = [];
    vi.spyOn(webgpuLoader, "loadWebGpuEngine").mockResolvedValue(fake.mod);
    const webgpuProbed = await capabilities.probeBrowserCapabilities({ webgpuSupported: true });
    const html5Probed = await capabilities.probeBrowserCapabilities({ webgpuSupported: false });
    vi.spyOn(capabilities, "probeBrowserCapabilities").mockImplementation(async (override) => {
      if (override?.webgpuSupported === false) return structuredClone(html5Probed);
      return structuredClone(webgpuProbed);
    });
    const mkvPlayback: ResolvePlaybackResponse = {
      selectedOptionId: "opt-mkv",
      primaryStream: {
        sessionId: "sess-mkv",
        streamUrl: "https://media.example.org/ep1.mkv",
        deliveryMode: "DELIVERY_MODE_DIRECT_STREAM",
        container: "mkv",
        videoCodec: "hevc",
        audioCodec: "flac",
        width: 1920,
        height: 1080,
      },
      subtitles: [
        { trackId: "sub-en-mkv", language: "en", label: "English", format: "vtt" },
        { trackId: "sub-jp-mkv", language: "ja", label: "Japanese", format: "vtt" },
      ],
    };
    const html5AssistedPlayback: ResolvePlaybackResponse = {
      selectedOptionId: "opt-mkv",
      primaryStream: {
        sessionId: "sess-remux",
        streamUrl: "https://media.example.org/ep1-remux.mp4",
        deliveryMode: "DELIVERY_MODE_LOSSLESS_REMUX",
        container: "mp4",
        videoCodec: "h264",
        audioCodec: "aac",
        width: 1920,
        height: 1080,
      },
      subtitles: [
        { trackId: "sub-en-remux", language: "en", label: "English", format: "vtt" },
        { trackId: "sub-jp-remux", language: "ja", label: "Japanese", format: "vtt" },
      ],
    };
    const resolveSpy = vi
      .spyOn(client.playback, "resolvePlayback")
      .mockResolvedValueOnce(mkvPlayback)
      .mockResolvedValueOnce(html5AssistedPlayback);

    await act(async () => {
      root.render(
        <PlayerView
          client={client}
          profileId="p1"
          media={media}
          episode={episode}
          resumePositionSeconds={210}
          onProgress={(ev) => progressCalls.push(ev)}
        />,
      );
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    // Pick Japanese subtitles before stall.
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="player-tracks-button"]')!.click();
    });
    const subItems = host.querySelectorAll<HTMLButtonElement>('[data-testid="subtitle-option-item"]');
    await act(async () => subItems[1]!.click());

    // Stall for 20s with alternating waiting/playing and zero frames -> 1 reopen then server-assisted HTML5 fallback!
    for (let sec = 1; sec <= 20; sec += 1) {
      await act(async () => {
        const active = fake.instances.at(-1)!;
        if (!active.destroyed) {
          active.events.onState(sec % 2 === 1 ? "waiting" : "playing");
          active.advanceClockOnly((210 + sec) * 1000);
        }
        await vi.advanceTimersByTimeAsync(1_000);
      });
    }

    expect(fake.instances).toHaveLength(2);
    expect(resolveSpy).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[data-testid="cinema-player"]')?.getAttribute("data-engine")).toBe("html5");
    expect(progressCalls).toHaveLength(0);

    // Server-assisted HTML5 stream preserves 210s position and Japanese subtitle selection!
    const video = host.querySelector<HTMLVideoElement>('[data-testid="player-video"]')!;
    Object.defineProperties(video, {
      duration: { configurable: true, value: 1440 },
      paused: { configurable: true, writable: true, value: true },
    });
    vi.spyOn(video, "play").mockResolvedValue();
    await act(async () => video.dispatchEvent(new Event("loadedmetadata")));
    expect(video.currentTime).toBe(210);
    expect(client.playback.fetchSubtitle).toHaveBeenLastCalledWith(
      expect.objectContaining({ trackId: "sub-jp-remux" }),
      expect.any(AbortSignal),
    );
  });

  it("suspends stall and seek deadlines while document is hidden and resumes cleanly on return to visible", async () => {
    vi.useFakeTimers();
    let visibility: DocumentVisibilityState = "visible";
    const visSpy = vi
      .spyOn(document, "visibilityState", "get")
      .mockImplementation(() => visibility);
    const setVisibility = (next: DocumentVisibilityState) => {
      visibility = next;
      document.dispatchEvent(new Event("visibilitychange"));
    };

    const fake = makeSimulatedWebGpuModule();
    const onFallback = vi.fn();
    const stage = document.createElement("div");
    const video = document.createElement("video");
    stage.appendChild(video);

    const engine = new WebGpuPlaybackEngine({
      onFallback,
      loadEngineModule: async () => fake.mod,
      stallWatchdogMs: 8_000,
    });
    const seekedEvents: number[] = [];
    engine.on("seeked", ({ currentTime }) => seekedEvents.push(currentTime));

    engine.bindSurface(stage, video);
    engine.load({
      streamUrl: "https://media.example.org/bg.mp4",
      container: "mp4",
      startSeconds: 0,
      paused: false,
      playbackRate: 1,
      volume: 1,
      muted: false,
      shaderPreset: "off",
      hdrOutput: false,
      hdrDisplaySupported: false,
    });
    await vi.advanceTimersByTimeAsync(0);

    const inst = fake.instances[0]!;
    inst.presentFrame(10_000);

    // Hide tab for 20s (> 2x 8s stall watchdog) while audio clock advances and rAF video pauses.
    setVisibility("hidden");
    for (let sec = 1; sec <= 20; sec += 1) {
      inst.advanceClockOnly((10 + sec) * 1000);
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(fake.instances).toHaveLength(1);
    expect(onFallback).not.toHaveBeenCalled();
    expect(engine.diagnostics.reopenAttempts).toBe(0);

    // Return to visible: watchdog re-anchors cleanly; resuming frames at 30.1s causes zero rewind/stall.
    setVisibility("visible");
    await vi.advanceTimersByTimeAsync(500);
    expect(fake.instances).toHaveLength(1);
    inst.presentFrame(30_100);
    expect(engine.presentation.presentedTimeSeconds).toBe(30.1);
    expect(engine.diagnostics.reopenAttempts).toBe(0);

    // Seek to 120s, hide tab for 15s while audio advances to 135s, then return visible.
    engine.seek(120);
    expect(engine.buffering).toBe(true);
    setVisibility("hidden");
    for (let sec = 1; sec <= 15; sec += 1) {
      inst.advanceClockOnly((120 + sec) * 1000);
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(fake.instances).toHaveLength(1);
    expect(onFallback).not.toHaveBeenCalled();

    setVisibility("visible");
    // Returning visible presents video at 135.2s (15.2s past 120s seek target) -> satisfies seek cleanly!
    inst.presentFrame(135_200);
    expect(engine.buffering).toBe(false);
    expect(seekedEvents).toEqual([135.2]);
    expect(fake.instances).toHaveLength(1);
    expect(onFallback).not.toHaveBeenCalled();

    // If video genuinely freezes AFTER becoming visible for >= 8s, watchdog still fires on schedule.
    await vi.advanceTimersByTimeAsync(8_500);
    expect(fake.instances).toHaveLength(2);

    visSpy.mockRestore();
    engine.destroy();
  });

  it("handles Frame #1 presented before open() resolves on paused loads/reopens and preserves user pause during reopen", async () => {
    vi.useFakeTimers();
    const progressCalls: ReportPlaybackProgressRequest[] = [];
    let emitFrameDuringOpen = false;
    let openCount = 0;
    let resolveOpenGate: (() => void) | null = null;
    const pauseCalls: number[] = [];
    const playCalls: number[] = [];

    const instances: Array<{
      events: WebGpuPlayerEvents;
      stats: WebGpuStats;
      openRequests: WebGpuOpenRequest[];
    }> = [];

    const raceMod: WebGpuEmbeddedModule = {
      isEmbeddedPlayerSupported: () => true,
      warmUp: async () => {},
      createEmbeddedPlayer: (_surface, events) => {
        const idx = instances.length;
        pauseCalls[idx] = 0;
        playCalls[idx] = 0;
        const rec = {
          events,
          openRequests: [] as WebGpuOpenRequest[],
          stats: {
            route: "webcodecs frame-pool, audio decoded-pcm",
            video: null,
            audio: null,
            dolbyVisionProfile: null,
            toneMapped: false,
            audioOutputLayout: "stereo",
            audioObjects: null,
            audioUnderflows: 0,
            framesPresented: 0,
            framesDropped: 0,
            passes: [],
            framesLate: 0,
            videoAheadMs: 1_500,
            audioAheadMs: 1_000,
            clockMs: 0,
            presentedMs: null as number | null,
          } satisfies WebGpuStats,
        };
        const player: WebGpuEmbeddedPlayer = {
          open: async (req) => {
            openCount += 1;
            rec.openRequests.push(req);
            // Simulate EmbeddedPlayer emitting intermediate loading/playing events before open() resolves.
            events.onState("loading");
            events.onState("playing");
            if (openCount === 2 && resolveOpenGate === null) {
              await new Promise<void>((r) => {
                resolveOpenGate = r;
              });
            }
            if (emitFrameDuringOpen) {
              rec.stats.framesPresented += 1;
              rec.stats.presentedMs = req.startMs;
              rec.stats.clockMs = req.startMs;
              events.onTime(req.startMs);
            }
            return {
              eligible: true,
              audio: [
                { ordinal: 0, codec: "aac", channels: 2, language: "jpn", title: "Japanese", isDefault: true },
              ],
              audioOrdinal: 0,
              width: 1920,
              height: 1080,
              durationMs: 1_440_000,
              route: rec.stats.route,
            };
          },
          play: () => {
            playCalls[idx] = (playCalls[idx] ?? 0) + 1;
            events.onState("playing");
          },
          pause: () => {
            pauseCalls[idx] = (pauseCalls[idx] ?? 0) + 1;
            events.onState("paused");
          },
          seek: (ms) => {
            rec.stats.clockMs = ms;
          },
          setVolume: () => {},
          setMuted: () => {},
          setRate: () => {},
          setPasses: async () => ({ activePasses: [] }),
          setHDROutput: async () => {},
          pictureStream: () => null,
          setPictureInPicture: () => {},
          setAudio: async (ordinal) => ({
            eligible: true,
            audio: [
              { ordinal: 0, codec: "aac", channels: 2, language: "jpn", title: "Japanese", isDefault: true },
            ],
            audioOrdinal: ordinal,
            width: 1920,
            height: 1080,
            durationMs: 1_440_000,
            route: rec.stats.route,
          }),
          presentedMs: () => rec.stats.presentedMs,
          stats: () => ({ ...rec.stats }),
          destroy: () => {},
        };
        instances.push(rec);
        return player;
      },
    };

    // Part A: Paused post-seek reopen where Frame #1 presents BEFORE open() resolves,
    // plus user calling pause() while reopen is in flight (must NOT be clobbered by onState("playing")).
    vi.spyOn(webgpuLoader, "loadWebGpuEngine").mockResolvedValue(raceMod);
    const realProbed = await capabilities.probeBrowserCapabilities({ webgpuSupported: true });
    vi.spyOn(capabilities, "probeBrowserCapabilities").mockResolvedValue(structuredClone(realProbed));
    vi.spyOn(client.playback, "resolvePlayback").mockResolvedValue(makePlayback());

    await act(async () => {
      root.render(
        <PlayerView
          client={client}
          profileId="p1"
          media={media}
          episode={episode}
          onProgress={(ev) => progressCalls.push(ev)}
        />,
      );
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    // Seek to 240s; instance 0 stalls for 8s -> triggers reopen (instance 1) which blocks on resolveOpenGate.
    const timeline = host.querySelector<HTMLInputElement>('[data-testid="player-timeline"]')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(timeline, "240");
      timeline.dispatchEvent(new Event("input", { bubbles: true }));
      timeline.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_500);
    });
    expect(instances).toHaveLength(2);

    // User clicks Pause WHILE reopening (after EmbeddedPlayer already fired intermediate onState("playing")).
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="player-play-toggle"]')!.click();
    });

    // Now Frame #1 presents DURING open() right before open() resolves!
    emitFrameDuringOpen = true;
    await act(async () => {
      resolveOpenGate?.();
      await vi.advanceTimersByTimeAsync(0);
    });

    // 1. User pause during reopen was preserved (pause() invoked on reopened player, not playing).
    expect(pauseCalls[1]).toBe(1);
    // 2. Frame #1 presented before open() resolved was NOT swallowed: buffering cleared, seeked fired after ready=true,
    //    and usePlayerProgress persisted the paused post-seek position (240s) exactly once!
    expect(host.querySelector('[data-testid="player-loading"]')).toBeNull();
    expect(progressCalls).toHaveLength(1);
    expect(progressCalls[0]).toMatchObject({ positionSeconds: 240, paused: true });

    // 3. Staying paused for 15s must NOT trigger a false post-seek stall fallback!
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(host.querySelector('[data-testid="cinema-player"]')?.getAttribute("data-engine")).toBe("webgpu");
    expect(instances).toHaveLength(2);

    // Part B: Direct paused initial load where Frame #1 presents before open() resolves is NOT swallowed.
    const stage = document.createElement("div");
    const video = document.createElement("video");
    stage.appendChild(video);
    const onFallback = vi.fn();
    const pausedEngine = new WebGpuPlaybackEngine({
      onFallback,
      loadEngineModule: async () => raceMod,
      stallWatchdogMs: 5_000,
    });
    pausedEngine.bindSurface(stage, video);
    pausedEngine.load({
      streamUrl: "https://media.example.org/paused-load.mp4",
      container: "mp4",
      startSeconds: 120,
      paused: true,
      playbackRate: 1,
      volume: 1,
      muted: false,
      shaderPreset: "off",
      hdrOutput: false,
      hdrDisplaySupported: false,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(pausedEngine.ready).toBe(true);
    expect(pausedEngine.paused).toBe(true);
    expect(pausedEngine.presentation.hasPresented).toBe(true);
    expect(pausedEngine.presentation.presentedTimeSeconds).toBe(120);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(onFallback).not.toHaveBeenCalled();
    pausedEngine.destroy();
  });

  it("resolves PendingSeekTracker on VFR overshoot > 2.5s and ended without mutating confirmed state on stale pre-seek frames", async () => {
    vi.useFakeTimers();
    const fake = makeSimulatedWebGpuModule();
    const onFallback = vi.fn();
    const stage = document.createElement("div");
    const video = document.createElement("video");
    stage.appendChild(video);

    const engine = new WebGpuPlaybackEngine({
      onFallback,
      loadEngineModule: async () => fake.mod,
      stallWatchdogMs: 5_000,
    });
    const seekedEvents: number[] = [];
    const presentationEvents: number[] = [];
    engine.on("seeked", ({ currentTime }) => seekedEvents.push(currentTime));
    engine.on("presentation", (p) => {
      if (p.presentedTimeSeconds !== null) presentationEvents.push(p.presentedTimeSeconds);
    });

    engine.bindSurface(stage, video);
    engine.load({
      streamUrl: "https://media.example.org/vfr.mp4",
      container: "mp4",
      startSeconds: 0,
      paused: false,
      playbackRate: 1,
      volume: 1,
      muted: false,
      shaderPreset: "off",
      hdrOutput: false,
      hdrDisplaySupported: false,
    });
    await vi.advanceTimersByTimeAsync(0);

    const inst = fake.instances[0]!;
    inst.presentFrame(10_000);
    expect(presentationEvents).toEqual([10]);

    // Forward seek 10s -> 120s: stale pre-seek frame at 10.04s must NOT mutate confirmedTimeSec or emit presentation!
    engine.seek(120);
    inst.presentFrame(10_040);
    expect(seekedEvents).toHaveLength(0);
    expect(engine.presentation.presentedTimeSeconds).toBe(10);
    expect(presentationEvents).toEqual([10]);

    // First post-seek frame lands 4.5s ahead of target (VFR still hold at 124.5s) -> MUST satisfy, not wedge!
    inst.presentFrame(124_500);
    expect(engine.buffering).toBe(false);
    expect(seekedEvents).toEqual([124.5]);
    expect(engine.presentation.presentedTimeSeconds).toBe(124.5);

    // Backward seek 124.5s -> 10s: stale pre-seek frame at 124.54s is REJECTED; VFR overshoot at 14.2s is ACCEPTED!
    engine.seek(10);
    inst.presentFrame(124_540);
    expect(seekedEvents).toEqual([124.5]);
    expect(engine.buffering).toBe(true);
    expect(engine.presentation.presentedTimeSeconds).toBe(124.5);

    inst.presentFrame(14_200);
    expect(engine.buffering).toBe(false);
    expect(seekedEvents).toEqual([124.5, 14.2]);

    // Stale pre-seek frame during post-seek reopen must NOT flip recoveryStatus to "recovered"!
    engine.seek(400);
    await vi.advanceTimersByTimeAsync(5_500);
    expect(fake.instances).toHaveLength(2);
    expect(engine.diagnostics.recoveryStatus).toBe("reopening");
    const inst2 = fake.instances[1]!;
    inst2.presentFrame(14_240);
    expect(engine.diagnostics.recoveryStatus).toBe("reopening");
    expect(engine.buffering).toBe(true);
    inst2.presentFrame(400_050);
    expect(engine.diagnostics.recoveryStatus).toBe("recovered");
    expect(engine.buffering).toBe(false);

    // Seek near EOF transitioning straight to "ended" clears pendingSeek so buffering is false when ended!
    engine.seek(1440);
    expect(engine.buffering).toBe(true);
    inst2.events.onState("ended");
    expect(engine.ended).toBe(true);
    expect(engine.buffering).toBe(false);

    // Even after waiting past stallWatchdogMs while ended, zero reopen/fallback triggers.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fake.instances).toHaveLength(2);
    expect(onFallback).not.toHaveBeenCalled();
    engine.destroy();
  });

  it("rebases frame counters across setAudio track switches after 60s without false stall/rewind and falls back on ineligible/failed setAudio", async () => {
    vi.useFakeTimers();
    let setAudioMode: "reset-ok" | "ineligible" | "reject" = "reset-ok";
    const instances: Array<{
      events: WebGpuPlayerEvents;
      stats: WebGpuStats;
      presentFrame: (ms: number) => void;
    }> = [];

    const audioMod: WebGpuEmbeddedModule = {
      isEmbeddedPlayerSupported: () => true,
      warmUp: async () => {},
      createEmbeddedPlayer: (_surface, events) => {
        const audioTracks = [
          { ordinal: 0, codec: "aac", channels: 2, language: "jpn", title: "Japanese", isDefault: true },
          { ordinal: 1, codec: "dts", channels: 6, language: "eng", title: "English", isDefault: false },
        ];
        const rec = {
          events,
          stats: {
            route: "webcodecs frame-pool, audio decoded-pcm",
            video: null,
            audio: null,
            dolbyVisionProfile: null,
            toneMapped: false,
            audioOutputLayout: "stereo",
            audioObjects: null,
            audioUnderflows: 0,
            framesPresented: 0,
            framesDropped: 0,
            passes: [],
            framesLate: 0,
            videoAheadMs: 2_000,
            audioAheadMs: 1_000,
            clockMs: 0,
            presentedMs: null as number | null,
          } satisfies WebGpuStats,
          presentFrame(ms: number) {
            rec.stats = {
              ...rec.stats,
              framesPresented: rec.stats.framesPresented + 1,
              presentedMs: ms,
              clockMs: ms,
            };
            events.onTime(ms);
          },
        };
        const player: WebGpuEmbeddedPlayer = {
          open: async (req) => {
            rec.stats.clockMs = req.startMs;
            return {
              eligible: true,
              audio: audioTracks,
              audioOrdinal: 0,
              width: 1920,
              height: 1080,
              durationMs: 1_440_000,
              route: rec.stats.route,
            };
          },
          play: () => events.onState("playing"),
          pause: () => events.onState("paused"),
          seek: (ms) => { rec.stats.clockMs = ms; },
          setVolume: () => {},
          setMuted: () => {},
          setRate: () => {},
          setPasses: async () => ({ activePasses: [] }),
          setHDROutput: async () => {},
          pictureStream: () => null,
          setPictureInPicture: () => {},
          setAudio: async (ordinal) => {
            // Mirror real EmbeddedPlayer.js: tearing down old route resets presenter frame counter to 0.
            rec.stats.framesPresented = 0;
            rec.stats.presentedMs = null;
            if (setAudioMode === "ineligible") {
              return { eligible: false, reason: "unsupported-audio-codec" };
            }
            if (setAudioMode === "reject") {
              throw new Error("audio-pipeline-init-failed");
            }
            return {
              eligible: true,
              audio: audioTracks,
              audioOrdinal: ordinal,
              width: 1920,
              height: 1080,
              durationMs: 1_440_000,
              route: rec.stats.route,
            };
          },
          presentedMs: () => rec.stats.presentedMs,
          stats: () => ({ ...rec.stats }),
          destroy: () => {},
        };
        instances.push(rec);
        return player;
      },
    };

    // Part A: Full PlayerView with 60s (1440 frames) of playback -> switch audio -> 12s more playback.
    const progressCalls: ReportPlaybackProgressRequest[] = [];
    vi.spyOn(webgpuLoader, "loadWebGpuEngine").mockResolvedValue(audioMod);
    const realProbed = await capabilities.probeBrowserCapabilities({ webgpuSupported: true });
    vi.spyOn(capabilities, "probeBrowserCapabilities").mockResolvedValue(structuredClone(realProbed));
    vi.spyOn(client.playback, "resolvePlayback").mockResolvedValue(makePlayback());

    await act(async () => {
      root.render(
        <PlayerView
          client={client}
          profileId="p1"
          media={media}
          episode={episode}
          onProgress={(ev) => progressCalls.push(ev)}
        />,
      );
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    const inst = instances[0]!;
    // Simulate 60s @ 24fps (1440 frames presented).
    await act(async () => {
      inst.stats.framesPresented = 1_439;
      inst.presentFrame(60_000);
    });
    expect(progressCalls).toHaveLength(1);
    expect(progressCalls[0]!.positionSeconds).toBe(60);

    // Switch audio track to English: EmbeddedPlayer resets framesPresented from 1440 back to 0!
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
    await act(async () => {
      engBtn.click();
      await vi.advanceTimersByTimeAsync(0);
    });

    // Advance 12s (> 8s watchdog) with post-switch frames counting from 1..12 (all << 1440!).
    for (let sec = 1; sec <= 12; sec += 1) {
      await act(async () => {
        inst.presentFrame((60 + sec) * 1000);
        await vi.advanceTimersByTimeAsync(1_000);
      });
    }

    // Zero false stall, zero reopen, zero rewind, zero fallback, and heartbeat saved 70s cleanly!
    expect(instances).toHaveLength(1);
    expect(host.querySelector('[data-testid="cinema-player"]')?.getAttribute("data-engine")).toBe("webgpu");
    expect(progressCalls).toHaveLength(2);
    expect(progressCalls[1]!.positionSeconds).toBe(70);

    // Part B: setAudio returning { eligible: false } triggers clean state-preserving fallback.
    const stage = document.createElement("div");
    const video = document.createElement("video");
    stage.appendChild(video);
    const onFallback1 = vi.fn();
    const eng1 = new WebGpuPlaybackEngine({
      onFallback: onFallback1,
      loadEngineModule: async () => audioMod,
    });
    eng1.bindSurface(stage, video);
    eng1.load({
      streamUrl: "https://media.example.org/a1.mp4",
      container: "mp4",
      startSeconds: 50,
      paused: false,
      playbackRate: 1,
      volume: 1,
      muted: false,
      shaderPreset: "off",
      hdrOutput: false,
      hdrDisplaySupported: false,
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    setAudioMode = "ineligible";
    eng1.selectAudioTrack("1");
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(onFallback1).toHaveBeenCalledWith(
      "unsupported-audio-codec",
      expect.objectContaining({ time: 50, paused: false }),
    );
    eng1.destroy();

    // Part C: setAudio rejecting triggers clean state-preserving fallback.
    const onFallback2 = vi.fn();
    const eng2 = new WebGpuPlaybackEngine({
      onFallback: onFallback2,
      loadEngineModule: async () => audioMod,
    });
    eng2.bindSurface(stage, video);
    eng2.load({
      streamUrl: "https://media.example.org/a2.mp4",
      container: "mp4",
      startSeconds: 75,
      paused: true,
      playbackRate: 1.25,
      volume: 0.9,
      muted: false,
      shaderPreset: "off",
      hdrOutput: false,
      hdrDisplaySupported: false,
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    setAudioMode = "reject";
    eng2.selectAudioTrack("1");
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(onFallback2).toHaveBeenCalledWith(
      "audio-pipeline-init-failed",
      expect.objectContaining({ time: 75, paused: true, rate: 1.25 }),
    );
    eng2.destroy();
  });

  it("restores HUD time on paused version switch and paused load without persisting phantom progress before presentation", async () => {
    vi.useFakeTimers();
    const progressCalls: ReportPlaybackProgressRequest[] = [];
    let presentDuringOpenMs: number | null = null;
    const instances: Array<{
      events: WebGpuPlayerEvents;
      openRequests: WebGpuOpenRequest[];
      stats: WebGpuStats;
      presentFrame: (ms: number) => void;
    }> = [];

    const pausedSwitchMod: WebGpuEmbeddedModule = {
      isEmbeddedPlayerSupported: () => true,
      warmUp: async () => {},
      createEmbeddedPlayer: (_surface, events) => {
        const audioTracks = [
          { ordinal: 0, codec: "aac", channels: 2, language: "jpn", title: "Japanese", isDefault: true },
        ];
        const rec = {
          events,
          openRequests: [] as WebGpuOpenRequest[],
          stats: {
            route: "webcodecs frame-pool, audio decoded-pcm",
            video: null,
            audio: null,
            dolbyVisionProfile: null,
            toneMapped: false,
            audioOutputLayout: "stereo",
            audioObjects: null,
            audioUnderflows: 0,
            framesPresented: 0,
            framesDropped: 0,
            passes: [],
            framesLate: 0,
            videoAheadMs: 1_850,
            audioAheadMs: 1_000,
            clockMs: 0,
            presentedMs: null as number | null,
          } satisfies WebGpuStats,
          presentFrame(ms: number) {
            rec.stats = {
              ...rec.stats,
              framesPresented: rec.stats.framesPresented + 1,
              presentedMs: ms,
              clockMs: ms,
            };
            events.onTime(ms);
          },
        };
        const player: WebGpuEmbeddedPlayer = {
          open: async (req) => {
            rec.openRequests.push(req);
            rec.stats.clockMs = req.startMs;
            // Mirror real EmbeddedPlayer: initial onTime(startMs) fires BEFORE open() resolves
            // (dropped while !_ready), and no further onTime fires while paused.
            if (presentDuringOpenMs !== null) {
              rec.stats.framesPresented += 1;
              rec.stats.presentedMs = presentDuringOpenMs;
              rec.stats.clockMs = presentDuringOpenMs;
              events.onTime(presentDuringOpenMs);
            } else {
              events.onTime(req.startMs);
            }
            return {
              eligible: true,
              audio: audioTracks,
              audioOrdinal: 0,
              width: 1920,
              height: 1080,
              durationMs: 1_440_000,
              route: rec.stats.route,
            };
          },
          play: () => events.onState("playing"),
          pause: () => events.onState("paused"),
          seek: (ms) => { rec.stats.clockMs = ms; },
          setVolume: () => {},
          setMuted: () => {},
          setRate: () => {},
          setPasses: async () => ({ activePasses: [] }),
          setHDROutput: async () => {},
          pictureStream: () => null,
          setPictureInPicture: () => {},
          setAudio: async (ordinal) => ({
            eligible: true,
            audio: audioTracks,
            audioOrdinal: ordinal,
            width: 1920,
            height: 1080,
            durationMs: 1_440_000,
            route: rec.stats.route,
          }),
          presentedMs: () => rec.stats.presentedMs,
          stats: () => ({ ...rec.stats }),
          destroy: () => {},
        };
        instances.push(rec);
        return player;
      },
    };

    vi.spyOn(webgpuLoader, "loadWebGpuEngine").mockResolvedValue(pausedSwitchMod);
    const realProbed = await capabilities.probeBrowserCapabilities({ webgpuSupported: true });
    vi.spyOn(capabilities, "probeBrowserCapabilities").mockResolvedValue(structuredClone(realProbed));
    vi.spyOn(client.playback, "listPlaybackOptions").mockResolvedValue({
      options: [
        { optionId: "opt-v1", releaseTitle: "Release v1", availability: "AVAILABILITY_STATE_INSTANT_CACHED" },
        { optionId: "opt-v2", releaseTitle: "Release v2", availability: "AVAILABILITY_STATE_INSTANT_CACHED" },
      ],
    });
    vi.spyOn(client.playback, "resolvePlayback")
      .mockResolvedValueOnce(makePlayback("v1"))
      .mockResolvedValueOnce(makePlayback("v2"));

    await act(async () => {
      root.render(
        <PlayerView
          client={client}
          profileId="p1"
          media={media}
          episode={episode}
          onProgress={(ev) => progressCalls.push(ev)}
        />,
      );
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    // Advance v1 to 54s, then pause.
    const inst1 = instances[0]!;
    await act(async () => {
      inst1.presentFrame(54_000);
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="player-play-toggle"]')!.click();
    });
    expect(host.querySelector('[data-testid="player-time"]')?.textContent).toContain("0:54");
    const callsBeforeSwitch = progressCalls.length;

    // Switch to Release v2 while paused at 54s: usePlayerController calls ui.resetTiming()
    // (resetting React currentTime to 0) then engine.load("webgpu", { startSeconds: 54, paused: true }).
    // Release v2 opens WITHOUT presenting Frame #1 yet and emits no post-open onTime while paused.
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="player-versions-button"]')!.click();
    });
    const rows = host.querySelectorAll<HTMLButtonElement>('[data-testid="stream-option-row"]');
    await act(async () => {
      rows[1]!.click();
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(instances).toHaveLength(2);
    expect(instances[1]!.openRequests[0]).toMatchObject({ startMs: 54_000, paused: true });
    // HUD time & timeline are restored to 00:54 (NOT stuck at 00:00!).
    expect(host.querySelector('[data-testid="player-time"]')?.textContent).toBe("00:54 / 24:00");
    const timeline = host.querySelector<HTMLInputElement>('[data-testid="player-timeline"]')!;
    expect(Number(timeline.value)).toBeCloseTo(54, 1);

    // Zero phantom progress persisted for v2 while no video frame has been presented!
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(progressCalls.slice(callsBeforeSwitch)).toHaveLength(0);

    // Even if user plays v2 without any frame presented, zero phantom progress is persisted.
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="player-play-toggle"]')!.click();
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(progressCalls.slice(callsBeforeSwitch)).toHaveLength(0);

    // Direct WebGpuPlaybackEngine paused load where Frame #1 presents during open() at 54.25s:
    // emits timeupdate for startSeconds on load() and syncs exact presentedMs + bufferedEnd on ready.
    presentDuringOpenMs = 54_250;
    const stage = document.createElement("div");
    const video = document.createElement("video");
    stage.appendChild(video);
    const timeUpdates: Array<{ currentTime: number; bufferedEnd: number }> = [];
    const directEngine = new WebGpuPlaybackEngine({
      onFallback: vi.fn(),
      loadEngineModule: async () => pausedSwitchMod,
    });
    directEngine.on("timeupdate", (ev) => timeUpdates.push(ev));
    directEngine.bindSurface(stage, video);
    directEngine.load({
      streamUrl: "https://media.example.org/paused-switch.mp4",
      container: "mp4",
      startSeconds: 54,
      paused: true,
      playbackRate: 1,
      volume: 1,
      muted: false,
      shaderPreset: "off",
      hdrOutput: false,
      hdrDisplaySupported: false,
    });
    expect(timeUpdates).toEqual([{ currentTime: 54, bufferedEnd: 0 }]);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(directEngine.ready).toBe(true);
    expect(directEngine.paused).toBe(true);
    expect(directEngine.currentTime).toBeCloseTo(54.25, 2);
    expect(directEngine.bufferedEnd).toBeCloseTo(56.1, 2);
    expect(directEngine.presentation.hasPresented).toBe(true);
    expect(timeUpdates.at(-1)).toEqual({ currentTime: 54.25, bufferedEnd: 56.1 });
    directEngine.destroy();
  });

  it("keeps timeupdate and bufferedEnd synced across paused post-seek reopen and paused audio track switch", async () => {
    vi.useFakeTimers();
    let reopenFrameMs: number | null = null;
    let audioSwitchFrameMs: number | null = null;
    const instances: Array<{
      events: WebGpuPlayerEvents;
      stats: WebGpuStats;
      presentFrame: (ms: number) => void;
    }> = [];

    const mod: WebGpuEmbeddedModule = {
      isEmbeddedPlayerSupported: () => true,
      warmUp: async () => {},
      createEmbeddedPlayer: (_surface, events) => {
        const audioTracks = [
          { ordinal: 0, codec: "aac", channels: 2, language: "jpn", title: "Japanese", isDefault: true },
          { ordinal: 1, codec: "aac", channels: 2, language: "eng", title: "English", isDefault: false },
        ];
        const rec = {
          events,
          stats: {
            route: "webcodecs frame-pool, audio decoded-pcm",
            video: null,
            audio: null,
            dolbyVisionProfile: null,
            toneMapped: false,
            audioOutputLayout: "stereo",
            audioObjects: null,
            audioUnderflows: 0,
            framesPresented: 0,
            framesDropped: 0,
            passes: [],
            framesLate: 0,
            videoAheadMs: 1_500,
            audioAheadMs: 1_000,
            clockMs: 0,
            presentedMs: null as number | null,
          } satisfies WebGpuStats,
          presentFrame(ms: number) {
            rec.stats = {
              ...rec.stats,
              framesPresented: rec.stats.framesPresented + 1,
              presentedMs: ms,
              clockMs: ms,
            };
            events.onTime(ms);
          },
        };
        const player: WebGpuEmbeddedPlayer = {
          open: async (req) => {
            rec.stats.clockMs = req.startMs;
            if (reopenFrameMs !== null) {
              rec.stats.framesPresented += 1;
              rec.stats.presentedMs = reopenFrameMs;
              rec.stats.clockMs = reopenFrameMs;
              events.onTime(reopenFrameMs);
            }
            return {
              eligible: true,
              audio: audioTracks,
              audioOrdinal: 0,
              width: 1920,
              height: 1080,
              durationMs: 1_440_000,
              route: rec.stats.route,
            };
          },
          play: () => events.onState("playing"),
          pause: () => events.onState("paused"),
          seek: (ms) => { rec.stats.clockMs = ms; },
          setVolume: () => {},
          setMuted: () => {},
          setRate: () => {},
          setPasses: async () => ({ activePasses: [] }),
          setHDROutput: async () => {},
          pictureStream: () => null,
          setPictureInPicture: () => {},
          setAudio: async (ordinal) => {
            rec.stats.framesPresented = 0;
            rec.stats.presentedMs = null;
            if (audioSwitchFrameMs !== null) {
              rec.stats.framesPresented = 1;
              rec.stats.presentedMs = audioSwitchFrameMs;
              rec.stats.clockMs = audioSwitchFrameMs;
              // Dropped while switchingAudio === true; no subsequent onTime fires while paused.
              events.onTime(audioSwitchFrameMs);
            }
            return {
              eligible: true,
              audio: audioTracks,
              audioOrdinal: ordinal,
              width: 1920,
              height: 1080,
              durationMs: 1_440_000,
              route: rec.stats.route,
            };
          },
          presentedMs: () => rec.stats.presentedMs,
          stats: () => ({ ...rec.stats }),
          destroy: () => {},
        };
        instances.push(rec);
        return player;
      },
    };

    const stage = document.createElement("div");
    const video = document.createElement("video");
    stage.appendChild(video);
    const timeUpdates: Array<{ currentTime: number; bufferedEnd: number }> = [];
    const engine = new WebGpuPlaybackEngine({
      onFallback: vi.fn(),
      loadEngineModule: async () => mod,
      stallWatchdogMs: 5_000,
    });
    engine.on("timeupdate", (ev) => timeUpdates.push(ev));
    engine.bindSurface(stage, video);
    engine.load({
      streamUrl: "https://media.example.org/paused-reopen-audio.mp4",
      container: "mp4",
      startSeconds: 0,
      paused: false,
      playbackRate: 1,
      volume: 1,
      muted: false,
      shaderPreset: "off",
      hdrOutput: false,
      hdrDisplaySupported: false,
    });
    await vi.advanceTimersByTimeAsync(0);

    // 1. Paused post-seek reopen: seek to 240s, stall -> reopen while paused, Frame #1 lands at 240.15s.
    instances[0]!.presentFrame(30_000);
    engine.seek(240);
    engine.pause();
    reopenFrameMs = 240_150;
    await vi.advanceTimersByTimeAsync(5_500);

    expect(instances).toHaveLength(2);
    expect(engine.paused).toBe(true);
    expect(engine.buffering).toBe(false);
    expect(engine.currentTime).toBeCloseTo(240.15, 2);
    expect(engine.bufferedEnd).toBeCloseTo(241.65, 2);
    expect(timeUpdates.at(-1)).toEqual({ currentTime: 240.15, bufferedEnd: 241.65 });

    // 2. Paused audio track switch: setAudio presents Frame #1 at 240.4s during switch (onTime dropped).
    // Syncs _currentTime & _bufferedEnd via timeupdate without requiring any post-switch onTime.
    timeUpdates.length = 0;
    audioSwitchFrameMs = 240_400;
    engine.selectAudioTrack("1");
    await vi.advanceTimersByTimeAsync(0);

    expect(engine.paused).toBe(true);
    expect(engine.currentTime).toBeCloseTo(240.4, 2);
    expect(engine.bufferedEnd).toBeCloseTo(241.9, 2);
    expect(timeUpdates.at(-1)).toEqual({ currentTime: 240.4, bufferedEnd: 241.9 });

    // 3. Paused audio track switch where Frame #1 arrives asynchronously on a later poll tick (no onTime):
    timeUpdates.length = 0;
    audioSwitchFrameMs = null;
    engine.selectAudioTrack("0");
    await vi.advanceTimersByTimeAsync(0);
    // Preserves 240.4s (never resets to 0) while awaiting Frame #1.
    expect(engine.currentTime).toBeCloseTo(240.4, 2);
    expect(timeUpdates.at(-1)).toEqual({ currentTime: 240.4, bufferedEnd: 241.9 });

    // Frame #1 arrives asynchronously at 240.6s without firing onTime -> poll tick syncs timeupdate.
    instances[1]!.stats.framesPresented = 1;
    instances[1]!.stats.presentedMs = 240_600;
    await vi.advanceTimersByTimeAsync(500);
    expect(engine.currentTime).toBeCloseTo(240.6, 2);
    expect(timeUpdates.at(-1)).toEqual({ currentTime: 240.6, bufferedEnd: 242.1 });
    engine.destroy();
  });

  it("parses active WebGPU decoder backend strings cleanly for diagnostics", () => {
    expect(parseWebGpuDecoderBackend("webcodecs frame-pool, audio decoded-pcm")).toBe("webcodecs");
    expect(parseWebGpuDecoderBackend("gpu frame-pool gpu-package, audio decoded-pcm")).toBe(
      "gpu (gpu-package)",
    );
    expect(parseWebGpuDecoderBackend("wasm frame-pool, audio none")).toBe("wasm");
    expect(parseWebGpuDecoderBackend(null)).toBeNull();
  });
});
