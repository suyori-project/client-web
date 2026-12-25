// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectRpcError, SuyoriConnectClient } from "../api/connectClient.ts";
import type {
  CanonicalMedia,
  EpisodeMetadata,
  ResolvePlaybackResponse,
} from "../api/types.ts";
import { App } from "../App.tsx";
import { PlayerView } from "../components/PlayerView.tsx";
import { PlayerHudOverlay } from "../components/player/PlayerHudOverlay.tsx";
import * as assRenderer from "../player/assRenderer.ts";
import * as capabilities from "../player/capabilities.ts";
import { Html5PlaybackEngine } from "../player/engine/Html5PlaybackEngine.ts";
import { WebGpuPlaybackEngine } from "../player/engine/WebGpuPlaybackEngine.ts";
import type { PlaybackEngineState } from "../player/engine/types.ts";
import * as webgpuLoader from "../player/webgpu/loader.ts";
import type {
  WebGpuEmbeddedModule,
  WebGpuEmbeddedPlayer,
  WebGpuOpenResult,
  WebGpuPlayerEvents,
  WebGpuStats,
} from "../player/webgpu/types.ts";
import { ToastHost } from "../ui/Toast.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const SRC_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

const media: CanonicalMedia = {
  ref: { canonicalId: "anime-m15", domain: "MEDIA_DOMAIN_ANIME" },
  metadata: {
    domain: "MEDIA_DOMAIN_ANIME",
    titles: [{ language: "en", value: "Starlight Stage" }],
  },
};

const episode: EpisodeMetadata = {
  episodeRef: {
    canonicalMediaId: "anime-m15",
    canonicalEpisodeId: "ep-2",
    seasonNumber: 1,
    episodeNumber: 2,
  },
  titles: [{ language: "en", value: "Second Act" }],
};

function makePlayback(
  id = "m15",
  overrides: Partial<ResolvePlaybackResponse> = {},
): ResolvePlaybackResponse {
  return {
    selectedOptionId: `opt-${id}`,
    primaryStream: {
      sessionId: `sess-${id}`,
      streamUrl: `https://media.example.org/${id}.mp4`,
      deliveryMode: "DELIVERY_MODE_DIRECT_STREAM",
      container: "mp4",
      videoCodec: "h264",
      audioCodec: "aac",
      width: 1920,
      height: 1080,
    },
    segments: [
      { kind: "MEDIA_SEGMENT_KIND_INTRO", startSeconds: 0, endSeconds: 90 },
      { kind: "MEDIA_SEGMENT_KIND_INTRO", startSeconds: 800, endSeconds: 890 },
    ],
    ...overrides,
  };
}

function makeDeferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (err?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeControlledWebGpuModule(
  openGate: () => Promise<WebGpuOpenResult>,
) {
  let activeEvents: WebGpuPlayerEvents | null = null;
  let pauseCalls = 0;
  let playCalls = 0;
  const seekCalls: number[] = [];
  const stats: WebGpuStats = {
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
    presentedMs: null,
  };

  const mod: WebGpuEmbeddedModule = {
    isEmbeddedPlayerSupported: () => true,
    warmUp: async () => {},
    createEmbeddedPlayer: (_surface, events) => {
      activeEvents = events;
      const player: WebGpuEmbeddedPlayer = {
        open: () => openGate(),
        play: () => {
          playCalls += 1;
          events.onState("playing");
        },
        pause: () => {
          pauseCalls += 1;
          events.onState("paused");
        },
        seek: (ms) => {
          seekCalls.push(ms);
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
          audio: [],
          audioOrdinal: ordinal,
          width: 1920,
          height: 1080,
          durationMs: 1_440_000,
          route: stats.route,
        }),
        presentedMs: () => stats.presentedMs,
        stats: () => ({ ...stats }),
        destroy: () => {},
      };
      return player;
    },
  };

  return {
    mod,
    getEvents: () => activeEvents,
    getPauseCalls: () => pauseCalls,
    getPlayCalls: () => playCalls,
    getSeekCalls: () => seekCalls,
  };
}

describe("Mobile & progressive playback polish", () => {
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
    vi.spyOn(client.playback, "listPlaybackOptions").mockResolvedValue({
      options: [],
    });
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  });

  it("styles .ass-overlay with object-fit: contain and clears player toasts below the top header", () => {
    const playbackCss = readFileSync(
      path.join(SRC_ROOT, "styles/playback.css"),
      "utf8",
    );
    const modalsCss = readFileSync(
      path.join(SRC_ROOT, "styles/modals-settings.css"),
      "utf8",
    );

    const assBlock = playbackCss.match(/\.ass-overlay\s*\{[^}]*\}/)?.[0] ?? "";
    expect(assBlock).toContain("object-fit: contain;");

    expect(playbackCss).toContain(".cinema-toast-stack");
    expect(playbackCss).toMatch(/\.cinema-toast-stack\s*\{[^}]*top:\s*calc\(88px/s);
    expect(playbackCss).toMatch(/\.cinema-toast-stack\s*\{[^}]*display:\s*flex;/s);
    expect(playbackCss).toMatch(/\.cinema-toast-stack\s*\{[^}]*flex-direction:\s*column;/s);
    expect(playbackCss).toMatch(/\.cinema-toast-stack\s*\{[^}]*width:\s*max-content;/s);
    expect(modalsCss).toMatch(/\.toast-host\s*\{[^}]*width:\s*max-content;/s);
    expect(modalsCss).not.toContain(".toast-host-player");
  });

  it("renders ToastHost cleanly for non-player app surfaces and suppresses it inside Cinema Player", async () => {
    await act(async () => {
      root.render(<ToastHost toasts={[{ id: 1, text: "Marked as watched" }]} />);
    });
    const hostEl = host.querySelector('[data-testid="toast-host"]');
    expect(hostEl?.className).toBe("toast-host");
    expect(hostEl?.textContent).toContain("Marked as watched");

    // In full App, pre-player toasts from Title Details are hidden while player route is active.
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/GetCurrentUser")) {
        return new Response(JSON.stringify({ user: { userId: "u1", displayName: "Viewer" } }), { status: 200 });
      }
      if (url.endsWith("/ListProfiles")) {
        return new Response(JSON.stringify({ profiles: [{ profileId: "p1", userId: "u1", name: "Main", isDefault: true }] }), { status: 200 });
      }
      if (url.endsWith("/GetLayout")) {
        return new Response(JSON.stringify({ shelves: [{ shelfId: "f", title: "Featured", placement: "home", items: [media] }] }), { status: 200 });
      }
      if (url.endsWith("/GetMedia")) {
        return new Response(JSON.stringify({ media, episodes: [episode], relations: [] }), { status: 200 });
      }
      if (url.endsWith("/UpdateLibraryEntry")) {
        return new Response(
          JSON.stringify({
            entry: {
              profileId: "p1",
              canonicalMediaId: "anime-m15",
              status: "WATCH_STATUS_WATCHING",
            },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/ResolvePlayback")) {
        return new Response(JSON.stringify(makePlayback("app-toast-suppress")), { status: 200 });
      }
      return new Response(JSON.stringify({ released: true }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    await act(async () => {
      root.render(<App />);
    });
    for (let i = 0; i < 4; i++) {
      await act(async () => {
        await Promise.resolve();
      });
    }
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="media-card"]')!.click();
    });
    for (let i = 0; i < 4; i++) {
      await act(async () => {
        await Promise.resolve();
      });
    }
    // Trigger an active pre-player app toast on Title Details and confirm ToastHost renders it.
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="detail-status-button"]')!.click();
    });
    await act(async () => {
      host
        .querySelector<HTMLButtonElement>('[data-testid="library-status-WATCH_STATUS_WATCHING"]')!
        .click();
    });
    for (let i = 0; i < 4; i++) {
      await act(async () => {
        await Promise.resolve();
      });
    }
    expect(host.querySelector('[data-testid="toast-host"]')?.textContent).toContain(
      "Marked as",
    );

    // Entering Cinema Player while that pre-player toast is still live suppresses ToastHost completely.
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="detail-play-button"]')!.click();
    });
    for (let i = 0; i < 4; i++) {
      await act(async () => {
        await Promise.resolve();
      });
    }
    expect(host.querySelector('[data-testid="cinema-player"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="toast-host"]')).toBeNull();
  });

  it("renders --:-- instead of 00:00 in PlayerHudOverlay whenever duration <= 0 and disables scrubbing", async () => {
    const onSeek = vi.fn();
    const renderHud = (currentTime: number, duration: number, playDisabled = false) =>
      act(async () => {
        root.render(
          <PlayerHudOverlay
            media={media}
            episode={episode}
            playback={null}
            visible
            playing={false}
            playDisabled={playDisabled}
            currentTime={currentTime}
            duration={duration}
            bufferedEnd={0}
            volume={1}
            muted={false}
            fullscreen={false}
            pipSupported={true}
            activePopover={null}
            onTogglePlay={vi.fn()}
            onSeek={onSeek}
            onSkipBy={vi.fn()}
            onToggleMute={vi.fn()}
            onChangeVolume={vi.fn()}
            onOpenVersions={vi.fn()}
            onTogglePopover={vi.fn()}
            onTogglePip={vi.fn()}
            onToggleFullscreen={vi.fn()}
            onScrubStateChange={vi.fn()}
            onTimelineHoverChange={vi.fn()}
            onInteract={vi.fn()}
          />,
        );
      });

    await renderHud(0, 0, true);
    expect(host.querySelector('[data-testid="player-time"]')?.textContent).toBe(
      "00:00 / --:--",
    );
    expect(host.querySelector(".hud-time-current")?.textContent).toBe("00:00");
    expect(host.querySelector(".hud-time-total")?.textContent).toBe("--:--");
    expect(
      host.querySelector<HTMLButtonElement>('[data-testid="player-play-toggle"]')
        ?.disabled,
    ).toBe(true);
    expect(
      host.querySelector<HTMLButtonElement>('[data-testid="player-skip-back"]')
        ?.disabled,
    ).toBe(true);
    expect(
      host.querySelector<HTMLButtonElement>('[data-testid="player-skip-forward"]')
        ?.disabled,
    ).toBe(true);
    expect(
      host.querySelector<HTMLButtonElement>('[data-testid="player-pip-button"]')
        ?.disabled,
    ).toBe(true);
    const timeline = host.querySelector<HTMLInputElement>(
      '[data-testid="player-timeline"]',
    )!;
    expect(timeline.disabled).toBe(true);
    await act(async () => {
      timeline.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(onSeek).not.toHaveBeenCalled();

    // Resume timestamp before metadata loads: 13:27 / --:-- (never 13:27 / 00:00).
    await renderHud(807, 0, true);
    expect(host.querySelector('[data-testid="player-time"]')?.textContent).toBe(
      "13:27 / --:--",
    );

    // Non-finite / negative duration also renders --:--.
    await renderHud(12, Number.NaN, true);
    expect(host.querySelector('[data-testid="player-time"]')?.textContent).toBe(
      "00:12 / --:--",
    );

    // Once metadata loads (duration > 0), shows full duration and enables scrubbing.
    await renderHud(807, 1440, false);
    expect(host.querySelector('[data-testid="player-time"]')?.textContent).toBe(
      "13:27 / 24:00",
    );
    expect(
      host.querySelector<HTMLInputElement>('[data-testid="player-timeline"]')
        ?.disabled,
    ).toBe(false);
    expect(
      host.querySelector<HTMLButtonElement>('[data-testid="player-skip-back"]')
        ?.disabled,
    ).toBe(false);
    expect(
      host.querySelector<HTMLButtonElement>('[data-testid="player-skip-forward"]')
        ?.disabled,
    ).toBe(false);
    expect(
      host.querySelector<HTMLButtonElement>('[data-testid="player-pip-button"]')
        ?.disabled,
    ).toBe(false);
  });

  it("WebGpuPlaybackEngine.load() emits immediate buffering statechange, preserves resume time, and guards togglePlay while opening", async () => {
    const openDeferred = makeDeferred<WebGpuOpenResult>();
    const controlled = makeControlledWebGpuModule(() => openDeferred.promise);
    const stage = document.createElement("div");
    const video = document.createElement("video");
    stage.appendChild(video);

    const engine = new WebGpuPlaybackEngine({
      onFallback: vi.fn(),
      loadEngineModule: async () => controlled.mod,
    });
    const states: PlaybackEngineState[] = [];
    const times: number[] = [];
    engine.on("statechange", (s) => states.push({ ...s }));
    engine.on("timeupdate", ({ currentTime }) => times.push(currentTime));

    engine.bindSurface(stage, video);
    engine.load({
      streamUrl: "https://media.example.org/test.mp4",
      container: "mp4",
      videoWidth: 1440,
      videoHeight: 1080,
      startSeconds: 807,
      paused: false,
      playbackRate: 1,
      volume: 1,
      muted: false,
      shaderPreset: "off",
      hdrOutput: false,
      hdrDisplaySupported: false,
    });

    // Emits buffering: true, ready: false immediately on load().
    expect(states).toEqual([
      {
        playing: false,
        paused: false,
        ended: false,
        ready: false,
        buffering: true,
        needsUserGesture: false,
      },
    ]);
    expect(times).toEqual([807]);
    expect(engine.buffering).toBe(true);
    expect(engine.ready).toBe(false);
    expect(engine.videoSize).toEqual({ width: 1440, height: 1080 });

    // Tapping togglePlay while still in initial !ready open does NOT pause/cancel autoplay.
    await Promise.resolve();
    engine.togglePlay();
    expect(engine.buffering).toBe(true);
    expect(engine.paused).toBe(false);
    expect(controlled.getPauseCalls()).toBe(0);

    // Resolving open() transitions directly to ready: true, playing: true, buffering: false.
    openDeferred.resolve({
      eligible: true,
      audio: [],
      audioOrdinal: 0,
      width: 1440,
      height: 1080,
      durationMs: 1_440_000,
      route: "webcodecs frame-pool, audio decoded-pcm",
    });
    await vi.waitFor(() => expect(engine.ready).toBe(true));
    expect(engine.playing).toBe(true);
    expect(engine.buffering).toBe(false);
    expect(engine.duration).toBe(1440);
    engine.destroy();
  });

  it("Html5PlaybackEngine.prepareLoad() emits continuous buffering: true until canplay/playing and clears on loadedmetadata when paused", () => {
    const video = document.createElement("video");
    Object.defineProperties(video, {
      duration: { configurable: true, value: Number.NaN },
      paused: { configurable: true, writable: true, value: true },
    });
    const playSpy = vi.spyOn(video, "play").mockResolvedValue();

    const engine = new Html5PlaybackEngine();
    const states: PlaybackEngineState[] = [];
    const times: number[] = [];
    engine.on("statechange", (s) => states.push({ ...s }));
    engine.on("timeupdate", ({ currentTime }) => times.push(currentTime));
    engine.bindVideoElement(video);

    engine.prepareLoad({
      streamUrl: "https://media.example.org/ep2.mp4",
      container: "mp4",
      startSeconds: 807,
      paused: false,
      playbackRate: 1,
      volume: 1,
      muted: false,
      shaderPreset: "off",
      hdrOutput: false,
      hdrDisplaySupported: false,
    });

    // Immediately emits timeupdate(807) and buffering: true, ready: false.
    expect(times).toEqual([807]);
    expect(states.at(-1)).toEqual({
      playing: false,
      paused: false,
      ended: false,
      ready: false,
      buffering: true,
      needsUserGesture: false,
    });
    expect(engine.buffering).toBe(true);

    // Tapping togglePlay while unready with duration <= 0 is ignored.
    engine.togglePlay();
    expect(playSpy).not.toHaveBeenCalled();

    // loadedmetadata sets duration & calls play(), keeping buffering: true until canplay/playing.
    Object.defineProperty(video, "duration", { configurable: true, value: 1440 });
    video.dispatchEvent(new Event("loadedmetadata"));
    expect(playSpy).toHaveBeenCalledOnce();
    expect(engine.ready).toBe(true);
    expect(engine.buffering).toBe(true);

    // canplay clears buffering seamlessly.
    video.dispatchEvent(new Event("canplay"));
    expect(engine.buffering).toBe(false);

    // Paused load sets buffering: false immediately and stays false through loadedmetadata.
    playSpy.mockClear();
    engine.prepareLoad({
      streamUrl: "https://media.example.org/ep2-alt.mp4",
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
    expect(engine.buffering).toBe(false);
    expect(engine.paused).toBe(true);
    expect(times.at(-1)).toBe(120);
    video.dispatchEvent(new Event("loadedmetadata"));
    expect(engine.buffering).toBe(false);
    expect(playSpy).not.toHaveBeenCalled();
    engine.destroy();
  });

  it("keeps loading spinner continuous with zero gap, hides Skip Intro until ready & duration > 0, and shows Skip Intro immediately once ready in intro", async () => {
    const resolveDeferred = makeDeferred<ResolvePlaybackResponse>();
    const openDeferred = makeDeferred<WebGpuOpenResult>();
    const controlled = makeControlledWebGpuModule(() => openDeferred.promise);

    vi.spyOn(webgpuLoader, "loadWebGpuEngine").mockResolvedValue(controlled.mod);
    const realProbed = await capabilities.probeBrowserCapabilities({
      webgpuSupported: true,
    });
    vi.spyOn(capabilities, "probeBrowserCapabilities").mockResolvedValue(
      structuredClone(realProbed),
    );
    vi.spyOn(client.playback, "resolvePlayback").mockReturnValueOnce(
      resolveDeferred.promise,
    );

    await act(async () => {
      root.render(
        <PlayerView
          client={client}
          profileId="p1"
          media={media}
          episode={episode}
          resumePositionSeconds={0}
        />,
      );
    });

    // Phase 1: During ResolvePlayback, spinner is active, duration is --:--, Skip Intro hidden.
    expect(host.querySelector('[data-testid="player-loading"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="player-time"]')?.textContent).toBe(
      "00:00 / --:--",
    );
    expect(host.querySelector('[data-testid="skip-segment"]')).toBeNull();
    expect(
      host.querySelector<HTMLButtonElement>('[data-testid="player-play-toggle"]')
        ?.disabled,
    ).toBe(true);

    // Phase 2: ResolvePlayback finishes -> WebGPU is opening -> ZERO spinner gap, Skip Intro STILL hidden!
    await act(async () => {
      resolveDeferred.resolve(makePlayback("wg-flow"));
      await Promise.resolve();
    });
    expect(host.querySelector('[data-testid="player-loading"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="player-time"]')?.textContent).toBe(
      "00:00 / --:--",
    );
    expect(host.querySelector('[data-testid="skip-segment"]')).toBeNull();
    expect(
      host.querySelector<HTMLButtonElement>('[data-testid="player-play-toggle"]')
        ?.disabled,
    ).toBe(true);

    // Clicking the stage during initial unready open must not pause/kill the spinner.
    await act(async () => {
      host
        .querySelector<HTMLElement>('[data-testid="cinema-player"]')!
        .click();
    });
    expect(host.querySelector('[data-testid="player-loading"]')).not.toBeNull();
    expect(controlled.getPauseCalls()).toBe(0);

    // Phase 3: WebGPU finishes opening with duration 1440s; playback advances to t=2s inside [0, 90] intro.
    await act(async () => {
      openDeferred.resolve({
        eligible: true,
        audio: [],
        audioOrdinal: 0,
        width: 1920,
        height: 1080,
        durationMs: 1_440_000,
        route: "webcodecs frame-pool, audio decoded-pcm",
      });
      await Promise.resolve();
    });
    await act(async () => {
      controlled.getEvents()?.onTime(2_000);
    });

    expect(host.querySelector('[data-testid="player-loading"]')).toBeNull();
    expect(host.querySelector('[data-testid="player-time"]')?.textContent).toBe(
      "00:02 / 24:00",
    );
    expect(
      host.querySelector<HTMLButtonElement>('[data-testid="player-play-toggle"]')
        ?.disabled,
    ).toBe(false);
    // Skip Intro appears immediately once playback is ready with duration > 0!
    expect(host.querySelector('[data-testid="skip-segment"]')?.textContent).toContain(
      "Skip Intro",
    );
  });

  it("keeps loading spinner continuous through HTML5 resume load with 13:27 / --:-- until metadata + canplay", async () => {
    const resolveDeferred = makeDeferred<ResolvePlaybackResponse>();
    vi.spyOn(client.playback, "resolvePlayback").mockReturnValueOnce(
      resolveDeferred.promise,
    );

    await act(async () => {
      root.render(
        <PlayerView
          client={client}
          profileId="p1"
          media={media}
          episode={episode}
          resumePositionSeconds={807}
        />,
      );
    });

    // Phase 1: Waiting for ResolvePlayback — pre-seeded resume position shows 13:27 / --:-- immediately
    // with zero 00:00 / --:-- flash, and Watch Together is disabled until an active session exists.
    expect(host.querySelector('[data-testid="player-loading"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="player-time"]')?.textContent).toBe(
      "13:27 / --:--",
    );
    expect(host.querySelector('[data-testid="skip-segment"]')).toBeNull();
    expect(
      host.querySelector<HTMLButtonElement>('[data-testid="player-wt-button"]')
        ?.disabled,
    ).toBe(true);

    // Phase 2: ResolvePlayback returns HTML5 stream; spinner stays active and HUD keeps 13:27 / --:--.
    // Watch Together remains disabled on both desktop HUD and mobile settings menu until playable.
    await act(async () => {
      resolveDeferred.resolve(makePlayback("html5-resume"));
      await Promise.resolve();
    });
    expect(host.querySelector('[data-testid="player-loading"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="player-time"]')?.textContent).toBe(
      "13:27 / --:--",
    );
    expect(host.querySelector('[data-testid="skip-segment"]')).toBeNull();
    expect(
      host.querySelector<HTMLButtonElement>('[data-testid="player-wt-button"]')
        ?.disabled,
    ).toBe(true);
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="player-settings-button"]')!.click();
    });
    const settingsWt = host.querySelector<HTMLButtonElement>(
      '[data-testid="settings-watch-together"]',
    )!;
    expect(settingsWt.disabled).toBe(true);
    await act(async () => {
      settingsWt.click();
    });
    expect(host.querySelector('[data-testid="watch-together-popover"]')).toBeNull();
    // Close settings popover before continuing.
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="player-settings-button"]')!.click();
    });
    expect(
      host.querySelector<HTMLButtonElement>('[data-testid="player-skip-back"]')
        ?.disabled,
    ).toBe(true);
    expect(
      host.querySelector<HTMLButtonElement>('[data-testid="player-skip-forward"]')
        ?.disabled,
    ).toBe(true);

    // Pressing ArrowLeft/ArrowRight/J/L/S or double-tapping mobile edges before duration loads
    // must be no-ops that preserve the 13:27 / --:-- resume position.
    const prevInnerWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    try {
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "l", bubbles: true }));
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "j", bubbles: true }));
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", bubbles: true }));
        const stage = host.querySelector<HTMLElement>('[data-testid="cinema-player"]')!;
        vi.spyOn(stage, "getBoundingClientRect").mockReturnValue({
          x: 0, y: 0, left: 0, top: 0, right: 390, bottom: 844, width: 390, height: 844, toJSON: () => ({}),
        });
        stage.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 40, clientY: 400 }));
        stage.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 350, clientY: 400 }));
      });
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: prevInnerWidth });
    }
    expect(host.querySelector('[data-testid="player-time"]')?.textContent).toBe(
      "13:27 / --:--",
    );

    const video = host.querySelector<HTMLVideoElement>('[data-testid="player-video"]')!;
    Object.defineProperties(video, {
      duration: { configurable: true, value: 1440 },
      paused: { configurable: true, writable: true, value: true },
    });
    const playSpy = vi.spyOn(video, "play").mockResolvedValue();

    // Phase 3: loadedmetadata sets duration -> 13:27 / 24:00, keeps spinner until canplay/playing,
    // and enables Watch Together cleanly without any phantom popover queued from earlier taps.
    await act(async () => {
      video.dispatchEvent(new Event("loadedmetadata"));
    });
    expect(playSpy).toHaveBeenCalledOnce();
    expect(host.querySelector('[data-testid="player-loading"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="player-time"]')?.textContent).toBe(
      "13:27 / 24:00",
    );
    expect(
      host.querySelector<HTMLButtonElement>('[data-testid="player-wt-button"]')
        ?.disabled,
    ).toBe(false);
    expect(host.querySelector('[data-testid="watch-together-popover"]')).toBeNull();
    // Once ready with duration > 0 at 13:27 (807s inside [800, 890]), Skip Intro renders cleanly.
    expect(host.querySelector('[data-testid="skip-segment"]')?.textContent).toContain(
      "Skip Intro",
    );

    // Phase 4: canplay clears spinner cleanly.
    await act(async () => {
      video.dispatchEvent(new Event("canplay"));
    });
    expect(host.querySelector('[data-testid="player-loading"]')).toBeNull();
  });

  it("suppresses subtitle error banners on stale failover rejection and AbortError", async () => {
    const slowSub = makeDeferred<{ format: string; payload: string }>();
    const failoverDeferred = makeDeferred<{ playback: ResolvePlaybackResponse }>();
    const fetchSubSpy = vi
      .spyOn(client.playback, "fetchSubtitle")
      .mockReturnValueOnce(slowSub.promise)
      .mockResolvedValueOnce({
        format: "vtt",
        payload: btoa("WEBVTT\n\n00:00:01.000 --> 00:00:05.000\nBackup"),
      });

    vi.spyOn(client.playback, "resolvePlayback").mockResolvedValueOnce(
      makePlayback("orig", {
        subtitles: [
          { trackId: "sub-orig", language: "en", label: "English", format: "vtt" },
        ],
      }),
    );
    vi.spyOn(client.playback, "reportPlaybackFailure").mockReturnValueOnce(
      failoverDeferred.promise,
    );

    await act(async () => {
      root.render(
        <PlayerView
          client={client}
          profileId="p1"
          media={media}
          episode={episode}
        />,
      );
    });
    expect(fetchSubSpy).toHaveBeenCalledTimes(1);

    // Start failover on stream error while original subtitle fetch is still in flight.
    const video = host.querySelector<HTMLVideoElement>('[data-testid="player-video"]')!;
    Object.defineProperty(video, "error", {
      configurable: true,
      value: { code: 3, message: "decode error" },
    });
    await act(async () => {
      video.dispatchEvent(new Event("error"));
    });

    // Original subtitle fetch rejects with network error during active failover switch -> suppressed!
    await act(async () => {
      slowSub.reject(new DOMException("Aborted", "AbortError"));
      await Promise.resolve();
    });
    expect(host.querySelector('[data-testid="subtitle-error-toast"]')).toBeNull();

    // Failover commits replacement stream with fresh subtitle track -> loads cleanly.
    await act(async () => {
      failoverDeferred.resolve({
        playback: makePlayback("backup", {
          subtitles: [
            { trackId: "sub-backup", language: "en", label: "English", format: "vtt" },
          ],
        }),
      });
      await Promise.resolve();
    });
    expect(host.querySelector('[data-testid="subtitle-error-toast"]')).toBeNull();
    expect(fetchSubSpy).toHaveBeenCalledTimes(2);
  });

  it("suppresses ASS fallback error banner when font attachment fetch returns HTTP 410", async () => {
    vi.stubGlobal(
      "OffscreenCanvas",
      class {
        getContext() {
          return null;
        }
      },
    );
    vi.stubGlobal("Worker", class {});
    Object.defineProperty(
      HTMLCanvasElement.prototype,
      "transferControlToOffscreen",
      { configurable: true, value: vi.fn() },
    );

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response("[Script Info]\n[Events]\nDialogue: 0,0:00:01.00,0:00:04.00,Default,,0,0,0,,Hi", {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(new Response("session gone", { status: 410 }));
    vi.stubGlobal("fetch", fetchMock);

    vi.spyOn(client.playback, "resolvePlayback").mockResolvedValueOnce(
      makePlayback("ass-410", {
        subtitles: [
          {
            trackId: "sub-ass-410",
            language: "en",
            label: "English ASS",
            format: "ass",
            url: "https://media.example.org/media/subtitles/track.ass",
            fontUrls: ["https://media.example.org/media/fonts/revoked.ttf"],
          },
        ],
      }),
    );

    try {
      await act(async () => {
        root.render(
          <PlayerView
            client={client}
            profileId="p1"
            media={media}
            episode={episode}
          />,
        );
      });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(host.querySelector('[data-testid="subtitle-error-toast"]')).toBeNull();
      expect(host.textContent).not.toContain("Styled subtitles unavailable");
    } finally {
      Reflect.deleteProperty(
        HTMLCanvasElement.prototype,
        "transferControlToOffscreen",
      );
    }
  });

  it("suppresses subtitle error banners on HTTP 410 (session revoked) and AbortError, retries 503 Retry-After quietly, and surfaces genuine errors", async () => {
    vi.useFakeTimers();

    // Case A: HTTP 410 on /media/ subtitle asset -> NO error banner!
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("gone", { status: 410 })),
    );
    vi.spyOn(client.playback, "resolvePlayback").mockResolvedValueOnce(
      makePlayback("sub410", {
        subtitles: [
          {
            trackId: "sub-410",
            language: "en",
            label: "English",
            format: "vtt",
            url: "https://media.example.org/media/subtitles/revoked",
          },
        ],
      }),
    );

    await act(async () => {
      root.render(
        <PlayerView
          client={client}
          profileId="p1"
          media={media}
          episode={episode}
        />,
      );
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(host.querySelector('[data-testid="subtitle-error-toast"]')).toBeNull();
    expect(host.textContent).not.toContain(
      "Unable to load the selected subtitle track.",
    );

    // Case B: Progressive HTTP 503 Retry-After on ConnectRPC fetchSubtitle -> retries quietly & succeeds!
    const rpcSpy = vi
      .spyOn(client.playback, "fetchSubtitle")
      .mockRejectedValueOnce(
        new ConnectRpcError("unavailable", "preparing", 503, "1"),
      )
      .mockResolvedValueOnce({
        format: "vtt",
        payload: btoa("WEBVTT\n\n00:00:01.000 --> 00:00:05.000\nReady cue"),
      });

    vi.spyOn(client.playback, "resolvePlayback").mockResolvedValueOnce(
      makePlayback("sub503", {
        subtitles: [
          {
            trackId: "sub-503",
            language: "en",
            label: "English",
            format: "vtt",
          },
        ],
      }),
    );

    await act(async () => {
      root.render(
        <PlayerView
          client={client}
          profileId="p1"
          media={media}
          episode={episode}
          launchId={1}
        />,
      );
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    // Still retrying quietly: no premature error banner!
    expect(host.querySelector('[data-testid="subtitle-error-toast"]')).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(rpcSpy).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[data-testid="subtitle-error-toast"]')).toBeNull();

    // Case C: HTTP 410 on ConnectRPC fetchSubtitle -> suppressed cleanly!
    rpcSpy.mockReset();
    rpcSpy.mockRejectedValueOnce(
      new ConnectRpcError("failed_precondition", "session revoked", 410),
    );
    vi.spyOn(client.playback, "resolvePlayback").mockResolvedValueOnce(
      makePlayback("sub-rpc-410", {
        subtitles: [
          {
            trackId: "sub-rpc-410",
            language: "en",
            label: "English",
            format: "vtt",
          },
        ],
      }),
    );
    await act(async () => {
      root.render(
        <PlayerView
          client={client}
          profileId="p1"
          media={media}
          episode={episode}
          launchId={2}
        />,
      );
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(host.querySelector('[data-testid="subtitle-error-toast"]')).toBeNull();

    // Case D: Genuine HTTP 500 on an active non-switching session -> surfaces clean error toast!
    rpcSpy.mockReset();
    rpcSpy.mockRejectedValueOnce(new ConnectRpcError("internal", "boom", 500));
    vi.spyOn(client.playback, "resolvePlayback").mockResolvedValueOnce(
      makePlayback("sub-500", {
        subtitles: [
          {
            trackId: "sub-500",
            language: "en",
            label: "English",
            format: "vtt",
          },
        ],
      }),
    );
    await act(async () => {
      root.render(
        <PlayerView
          client={client}
          profileId="p1"
          media={media}
          episode={episode}
          launchId={3}
        />,
      );
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(
      host.querySelector('[data-testid="subtitle-error-toast"]')?.textContent,
    ).toBe("Unable to load the selected subtitle track.");
  });

  it("stacks simultaneous subtitle error and player toast cleanly inside one unified .cinema-toast-stack", async () => {
    vi.spyOn(client.playback, "fetchSubtitle").mockRejectedValueOnce(
      new ConnectRpcError("internal", "boom", 500),
    );
    vi.spyOn(client.playback, "resolvePlayback").mockResolvedValueOnce(
      makePlayback("stack-toast", {
        subtitles: [
          { trackId: "sub-fail", language: "en", label: "English", format: "vtt" },
        ],
      }),
    );

    await act(async () => {
      root.render(
        <PlayerView
          client={client}
          profileId="p1"
          media={media}
          episode={episode}
        />,
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(
      host.querySelector('[data-testid="subtitle-error-toast"]')?.textContent,
    ).toBe("Unable to load the selected subtitle track.");

    // Trigger a simultaneous transient player toast via 'c' shortcut while subtitleError is visible
    // (selecting a second time keeps subtitleError? Wait: toggling off clears selectedTrack; use
    // WatchTogether or failover toast so BOTH notices remain mounted simultaneously!).
    const failoverPlayback = makePlayback("stack-toast-2", {
      subtitles: [
        { trackId: "sub-fail-2", language: "en", label: "English", format: "vtt" },
      ],
    });
    vi.spyOn(client.playback, "fetchSubtitle").mockRejectedValueOnce(
      new ConnectRpcError("internal", "boom2", 500),
    );
    vi.spyOn(client.playback, "reportPlaybackFailure").mockResolvedValueOnce({
      playback: failoverPlayback,
    });
    const video = host.querySelector<HTMLVideoElement>('[data-testid="player-video"]')!;
    Object.defineProperty(video, "error", {
      configurable: true,
      value: { code: 3, message: "decode error" },
    });
    await act(async () => {
      video.dispatchEvent(new Event("error"));
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const stack = host.querySelector('[data-testid="cinema-toast-stack"]');
    expect(stack).not.toBeNull();
    const subToast = stack!.querySelector('[data-testid="subtitle-error-toast"]');
    const playerToast = stack!.querySelector('[data-testid="player-toast"]');
    expect(subToast?.textContent).toBe("Unable to load the selected subtitle track.");
    expect(playerToast?.textContent).toBe("Switched stream");
    expect(stack!.children).toHaveLength(2);
  });

  it("exits to clean Retry / Choose version recovery without an endless spinner when cancelling cache acquisition", async () => {
    vi.useFakeTimers();
    const resolveSpy = vi
      .spyOn(client.playback, "resolvePlayback")
      .mockResolvedValueOnce({
        acquisitionSessionId: "acq-cancel-1",
        cacheProgress: {
          state: "CACHE_STATE_CACHING",
          progressPercent: 35,
          retryAfterSeconds: 5,
        },
      })
      .mockResolvedValueOnce(makePlayback("after-cancel-retry"));

    await act(async () => {
      root.render(
        <PlayerView
          client={client}
          profileId="p1"
          media={media}
          episode={episode}
          initialOptionId="opt-uncached"
          initialAcquireUncached
        />,
      );
    });

    const pill = host.querySelector('[data-testid="cache-progress-pill"]');
    expect(pill).not.toBeNull();

    // Clicking Cancel must clear cacheProgress AND show recovery controls with ZERO infinite spinner.
    await act(async () => {
      pill!.querySelector<HTMLButtonElement>("button")!.click();
    });
    expect(host.querySelector('[data-testid="cache-progress-pill"]')).toBeNull();
    expect(host.querySelector('[data-testid="player-loading"]')).toBeNull();
    const retryBtn = host.querySelector<HTMLButtonElement>('[data-testid="player-replay"]');
    expect(retryBtn?.textContent).toBe("Retry");
    expect(host.textContent).toContain("Choose version");

    // Clicking Retry starts a fresh resolve with the remembered option/uncached preference.
    await act(async () => {
      retryBtn!.click();
    });
    expect(resolveSpy).toHaveBeenCalledTimes(2);
    expect(resolveSpy.mock.calls[1]?.[0]).toMatchObject({
      preferredOptionId: "opt-uncached",
      acquireUncached: true,
    });
  });

  it("suppresses async ASS worker onFailure fallback toast during an active stream switch", async () => {
    let capturedOnFailure: (() => void) | undefined;
    vi.spyOn(assRenderer, "mountAss").mockImplementation(
      async (_target, _raw, _fonts, _signal, onFailure) => {
        capturedOnFailure = onFailure;
      },
    );
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          "[Script Info]\n[Events]\nDialogue: 0,0:00:01.00,0:00:04.00,Default,,0,0,0,,Hi",
          { status: 200 },
        ),
      ),
    );
    const failoverDeferred = makeDeferred<{ playback: ResolvePlaybackResponse }>();
    vi.spyOn(client.playback, "resolvePlayback").mockResolvedValueOnce(
      makePlayback("ass-switch", {
        subtitles: [
          {
            trackId: "sub-ass-1",
            language: "en",
            label: "English ASS",
            format: "ass",
            url: "https://media.example.org/media/subtitles/track.ass",
          },
        ],
      }),
    );
    vi.spyOn(client.playback, "reportPlaybackFailure").mockReturnValueOnce(
      failoverDeferred.promise,
    );

    await act(async () => {
      root.render(
        <PlayerView
          client={client}
          profileId="p1"
          media={media}
          episode={episode}
        />,
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(capturedOnFailure).toBeTypeOf("function");

    // Begin an active failover switch before the worker asynchronously reports failure.
    const video = host.querySelector<HTMLVideoElement>('[data-testid="player-video"]')!;
    Object.defineProperty(video, "error", {
      configurable: true,
      value: { code: 3, message: "decode error" },
    });
    await act(async () => {
      video.dispatchEvent(new Event("error"));
    });

    // Stale async worker failure during active failover switch must NOT flash fallback toast!
    await act(async () => {
      capturedOnFailure?.();
    });
    expect(host.querySelector('[data-testid="subtitle-error-toast"]')).toBeNull();
    expect(host.textContent).not.toContain("Styled subtitles unavailable");

    // Clean up deferred promise so teardown completes cleanly.
    await act(async () => {
      failoverDeferred.resolve({ playback: makePlayback("ass-switch-2") });
      await Promise.resolve();
    });
  });

  it("clears recovery overlay on Cancel -> Retry caching, restores Retry on failed retry, and stops acquisition mid-poll #2", async () => {
    vi.useFakeTimers();
    const poll2Deferred = makeDeferred<ResolvePlaybackResponse>();
    const retryDeferred = makeDeferred<ResolvePlaybackResponse>();
    const stopSpy = vi
      .spyOn(client.playback, "stopPlaybackSession")
      .mockResolvedValue({ released: true });
    const resolveSpy = vi
      .spyOn(client.playback, "resolvePlayback")
      .mockResolvedValueOnce({
        acquisitionSessionId: "acq-poll-1",
        cacheProgress: {
          state: "CACHE_STATE_CACHING",
          progressPercent: 20,
          retryAfterSeconds: 2,
        },
      })
      .mockReturnValueOnce(poll2Deferred.promise)
      .mockReturnValueOnce(retryDeferred.promise)
      .mockRejectedValueOnce(new Error("cache server unavailable"));

    await act(async () => {
      root.render(
        <PlayerView
          client={client}
          profileId="p1"
          media={media}
          episode={episode}
          initialOptionId="opt-uncached"
          initialAcquireUncached
          resumePositionSeconds={807}
        />,
      );
    });
    expect(host.querySelector('[data-testid="cache-progress-pill"]')).not.toBeNull();

    // Advance 2s so poll #2 starts (in flight before resolving) -> Cancel mid-poll #2 must still release acq-poll-1!
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(resolveSpy).toHaveBeenCalledTimes(2);
    expect(resolveSpy.mock.calls[1]?.[0]).toMatchObject({
      acquisitionSessionId: "acq-poll-1",
    });

    await act(async () => {
      host
        .querySelector('[data-testid="cache-progress-pill"] button')!
        .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(stopSpy).toHaveBeenCalledWith({
      profileId: "p1",
      playbackSessionId: "acq-poll-1",
    });
    expect(host.querySelector(".cinema-recovery-overlay")).not.toBeNull();
    expect(host.querySelector('[data-testid="player-loading"]')).toBeNull();

    // Clicking Retry immediately clears recovery overlay & shows loading spinner while resolving.
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="player-replay"]')!.click();
    });
    expect(host.querySelector(".cinema-recovery-overlay")).toBeNull();
    expect(host.querySelector('[data-testid="player-loading"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="player-time"]')?.textContent).toBe(
      "13:27 / --:--",
    );

    // When Retry resolves to CACHE_STATE_CACHING, cache pill renders unobstructed with NO recovery overlay!
    await act(async () => {
      retryDeferred.resolve({
        acquisitionSessionId: "acq-poll-2",
        cacheProgress: {
          state: "CACHE_STATE_CACHING",
          progressPercent: 55,
          retryAfterSeconds: 5,
        },
      });
      await Promise.resolve();
    });
    expect(host.querySelector(".cinema-recovery-overlay")).toBeNull();
    expect(host.querySelector('[data-testid="player-loading"]')).toBeNull();
    const pill2 = host.querySelector('[data-testid="cache-progress-pill"]');
    expect(pill2).not.toBeNull();

    // Cancel again -> Retry fails -> recovery overlay returns with error + Retry + Choose version.
    await act(async () => {
      pill2!.querySelector<HTMLButtonElement>("button")!.click();
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="player-replay"]')!.click();
      await Promise.resolve();
    });
    expect(host.querySelector(".cinema-recovery-overlay")).not.toBeNull();
    expect(host.querySelector('[data-testid="player-replay"]')?.textContent).toBe("Retry");
    expect(host.textContent).toContain("Choose version");
  });

  it("does not double-render localToast when an external onToast callback is supplied", async () => {
    const externalToast = vi.fn();
    vi.spyOn(client.playback, "fetchSubtitle").mockResolvedValue({
      format: "vtt",
      payload: btoa("WEBVTT\n\n00:00:01.000 --> 00:00:05.000\nLine"),
    });
    vi.spyOn(client.playback, "resolvePlayback").mockResolvedValueOnce(
      makePlayback("external-toast", {
        subtitles: [{ trackId: "sub-1", language: "en", label: "English", format: "vtt" }],
      }),
    );

    await act(async () => {
      root.render(
        <PlayerView
          client={client}
          profileId="p1"
          media={media}
          episode={episode}
          onToast={externalToast}
        />,
      );
    });
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "c", bubbles: true }));
    });
    expect(externalToast).toHaveBeenCalledWith("Subtitles off");
    expect(host.querySelector('[data-testid="player-toast"]')).toBeNull();
  });

  it("enforces unified canTogglePlay and canSeek across caching, paused pre-metadata load, and WebGPU pre-ready durationchange", async () => {
    // Part A: WebGPU emits onDuration before open() resolves -> Play, -10s, +10s, PiP, timeline, hotkeys all stay disabled/no-op!
    const openDeferred = makeDeferred<WebGpuOpenResult>();
    const controlled = makeControlledWebGpuModule(() => openDeferred.promise);
    vi.spyOn(webgpuLoader, "loadWebGpuEngine").mockResolvedValue(controlled.mod);
    const realProbed = await capabilities.probeBrowserCapabilities({ webgpuSupported: true });
    vi.spyOn(capabilities, "probeBrowserCapabilities").mockResolvedValue(
      structuredClone(realProbed),
    );
    vi.spyOn(client.playback, "resolvePlayback").mockResolvedValueOnce(
      makePlayback("wg-pre-ready"),
    );

    await act(async () => {
      root.render(
        <PlayerView
          client={client}
          profileId="p1"
          media={media}
          episode={episode}
          startFromBeginning
          resumePositionSeconds={807}
        />,
      );
    });
    // startFromBeginning=true must show 00:00 / --:-- (not pre-seeded 13:27).
    expect(host.querySelector('[data-testid="player-time"]')?.textContent).toBe(
      "00:00 / --:--",
    );

    // Emit early durationchange while WebGPU open() is still pending (ready=false).
    await act(async () => {
      controlled.getEvents()?.onDuration(1_440_000);
    });
    expect(
      host.querySelector<HTMLButtonElement>('[data-testid="player-play-toggle"]')?.disabled,
    ).toBe(true);
    expect(
      host.querySelector<HTMLButtonElement>('[data-testid="player-skip-back"]')?.disabled,
    ).toBe(true);
    expect(
      host.querySelector<HTMLButtonElement>('[data-testid="player-skip-forward"]')?.disabled,
    ).toBe(true);
    expect(
      host.querySelector<HTMLInputElement>('[data-testid="player-timeline"]')?.disabled,
    ).toBe(true);

    // Space / K / ArrowRight / S must all be no-ops while !ready.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", bubbles: true }));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", bubbles: true }));
    });
    expect(controlled.getPauseCalls()).toBe(0);
    expect(controlled.getSeekCalls()).toHaveLength(0);

    // Resolving open() enables all transport controls cleanly.
    await act(async () => {
      openDeferred.resolve({
        eligible: true,
        audio: [],
        audioOrdinal: 0,
        width: 1920,
        height: 1080,
        durationMs: 1_440_000,
        route: "webcodecs frame-pool, audio decoded-pcm",
      });
      await Promise.resolve();
    });
    expect(
      host.querySelector<HTMLButtonElement>('[data-testid="player-play-toggle"]')?.disabled,
    ).toBe(false);
    expect(
      host.querySelector<HTMLButtonElement>('[data-testid="player-skip-back"]')?.disabled,
    ).toBe(false);
    expect(
      host.querySelector<HTMLInputElement>('[data-testid="player-timeline"]')?.disabled,
    ).toBe(false);
  });

  it("blocks Play/Seek/Hotkeys during paused pre-metadata HTML5 load and during cache acquisition", async () => {
    vi.useFakeTimers();
    const resolveSpy = vi
      .spyOn(client.playback, "resolvePlayback")
      .mockResolvedValueOnce(makePlayback("paused-pre-meta-1"))
      .mockResolvedValueOnce(makePlayback("paused-pre-meta-2"))
      .mockResolvedValueOnce({
        acquisitionSessionId: "acq-block-1",
        cacheProgress: {
          state: "CACHE_STATE_CACHING",
          progressPercent: 10,
          retryAfterSeconds: 5,
        },
      });
    vi.spyOn(client.playback, "listPlaybackOptions").mockResolvedValue({
      options: [
        {
          optionId: "opt-2",
          releaseTitle: "Alt Release",
          availability: "AVAILABILITY_STATE_INSTANT_CACHED",
          videoCodec: "h264",
          audioCodec: "aac",
          height: 1080,
        },
        {
          optionId: "opt-uncached",
          releaseTitle: "Uncached Release",
          availability: "AVAILABILITY_STATE_UNCACHED_DOWNLOAD_REQUIRED",
          acquisitionAllowed: true,
          videoCodec: "h264",
          audioCodec: "aac",
          height: 1080,
        },
      ],
    });

    await act(async () => {
      root.render(
        <PlayerView client={client} profileId="p1" media={media} episode={episode} />,
      );
    });
    const video = host.querySelector<HTMLVideoElement>('[data-testid="player-video"]')!;
    Object.defineProperties(video, {
      duration: { configurable: true, writable: true, value: 1440 },
      paused: { configurable: true, writable: true, value: true },
    });
    const playSpy = vi.spyOn(video, "play").mockResolvedValue();
    await act(async () => {
      video.dispatchEvent(new Event("loadedmetadata"));
    });
    playSpy.mockClear();

    // Switch version while paused -> simulate new stream before metadata arrives (duration=NaN).
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="player-versions-button"]')!.click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    Object.defineProperty(video, "duration", { configurable: true, writable: true, value: Number.NaN });
    await act(async () => {
      host.querySelectorAll<HTMLButtonElement>('[data-testid="stream-option-row"]')[0]!.click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(resolveSpy).toHaveBeenCalledTimes(2);
    expect(
      host.querySelector<HTMLButtonElement>('[data-testid="player-play-toggle"]')?.disabled,
    ).toBe(true);
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
      host.querySelector<HTMLElement>('[data-testid="cinema-player"]')!.click();
    });
    expect(playSpy).not.toHaveBeenCalled();

    // Now restore metadata -> switch to uncached version -> isCaching disables all transport + hotkeys!
    Object.defineProperty(video, "duration", { configurable: true, writable: true, value: 1440 });
    await act(async () => {
      video.dispatchEvent(new Event("loadedmetadata"));
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="player-versions-button"]')!.click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      host.querySelectorAll<HTMLButtonElement>('[data-testid="stream-option-row"]')[1]!.click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(host.querySelector('[data-testid="cache-progress-pill"]')).not.toBeNull();
    expect(
      host.querySelector<HTMLButtonElement>('[data-testid="player-play-toggle"]')?.disabled,
    ).toBe(true);
    expect(
      host.querySelector<HTMLButtonElement>('[data-testid="player-wt-button"]')?.disabled,
    ).toBe(true);
    expect(
      host.querySelector<HTMLInputElement>('[data-testid="player-timeline"]')?.disabled,
    ).toBe(true);
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="player-settings-button"]')!.click();
    });
    expect(
      host.querySelector<HTMLButtonElement>('[data-testid="settings-watch-together"]')?.disabled,
    ).toBe(true);
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="player-settings-button"]')!.click();
    });
    playSpy.mockClear();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", bubbles: true }));
    });
    expect(playSpy).not.toHaveBeenCalled();
  });

  it("auto-dismisses subtitleError notices after 4.5s and cleans up cleanly on unmount", async () => {
    vi.useFakeTimers();
    vi.spyOn(client.playback, "fetchSubtitle").mockRejectedValueOnce(
      new ConnectRpcError("internal", "boom", 500),
    );
    vi.spyOn(client.playback, "resolvePlayback").mockResolvedValueOnce(
      makePlayback("sub-autodismiss", {
        subtitles: [{ trackId: "sub-err", language: "en", label: "English", format: "vtt" }],
      }),
    );

    await act(async () => {
      root.render(
        <PlayerView client={client} profileId="p1" media={media} episode={episode} />,
      );
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(
      host.querySelector('[data-testid="subtitle-error-toast"]')?.textContent,
    ).toBe("Unable to load the selected subtitle track.");

    // Still visible just before 4.5s, then dismissed cleanly after 4.5s.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_000);
    });
    expect(host.querySelector('[data-testid="subtitle-error-toast"]')).not.toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(host.querySelector('[data-testid="subtitle-error-toast"]')).toBeNull();
  });

  it("preserves saved resume position when initial ResolvePlayback fails and user clicks Retry", async () => {
    const resolveSpy = vi
      .spyOn(client.playback, "resolvePlayback")
      .mockRejectedValueOnce(new Error("temporary upstream error"))
      .mockResolvedValueOnce(makePlayback("retry-resume-ok"));

    await act(async () => {
      root.render(
        <PlayerView
          client={client}
          profileId="p1"
          media={media}
          episode={episode}
          resumePositionSeconds={807}
        />,
      );
    });
    await act(async () => {
      await Promise.resolve();
    });

    const retryBtn = host.querySelector<HTMLButtonElement>('[data-testid="player-replay"]');
    expect(retryBtn?.textContent).toBe("Retry");

    await act(async () => {
      retryBtn!.click();
      await Promise.resolve();
    });
    expect(resolveSpy).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[data-testid="player-time"]')?.textContent).toBe(
      "13:27 / --:--",
    );

    const video = host.querySelector<HTMLVideoElement>('[data-testid="player-video"]')!;
    Object.defineProperties(video, {
      duration: { configurable: true, value: 1440 },
      paused: { configurable: true, writable: true, value: true },
    });
    vi.spyOn(video, "play").mockResolvedValue();
    await act(async () => {
      video.dispatchEvent(new Event("loadedmetadata"));
    });
    expect(video.currentTime).toBe(807);
    expect(host.querySelector('[data-testid="player-time"]')?.textContent).toBe(
      "13:27 / 24:00",
    );
  });
});
