// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SuyoriConnectClient } from "../api/connectClient.ts";
import type {
  CanonicalMedia,
  EpisodeMetadata,
  ResolvePlaybackResponse,
} from "../api/types.ts";
import { PlayerView } from "../components/PlayerView.tsx";
import { Html5PlaybackEngine } from "../player/engine/Html5PlaybackEngine.ts";
import { PlayerSurface } from "../player/engine/PlayerSurface.tsx";
import { UnifiedPlaybackEngine } from "../player/engine/UnifiedPlaybackEngine.ts";
import type { EngineLoadRequest } from "../player/engine/types.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const media: CanonicalMedia = {
  ref: { canonicalId: "anime-m16", domain: "MEDIA_DOMAIN_ANIME" },
  metadata: {
    domain: "MEDIA_DOMAIN_ANIME",
    titles: [{ language: "en", value: "Northern Road" }],
  },
};

const episode: EpisodeMetadata = {
  episodeRef: {
    canonicalMediaId: "anime-m16",
    canonicalEpisodeId: "ep-5",
    seasonNumber: 1,
    episodeNumber: 5,
  },
  titles: [{ language: "en", value: "Quiet Signal" }],
};

function makePlayback(
  id = "m16",
  overrides: Partial<ResolvePlaybackResponse> = {},
): ResolvePlaybackResponse {
  return {
    selectedOptionId: `opt-${id}`,
    primaryStream: {
      sessionId: `sess-${id}`,
      streamUrl: `/media/streams/${id}.mp4`,
      deliveryMode: "DELIVERY_MODE_DIRECT_STREAM",
      container: "mp4",
      videoCodec: "h264",
      audioCodec: "aac",
      width: 1920,
      height: 1080,
    },
    ...overrides,
  };
}

function makeLoadRequest(
  overrides: Partial<EngineLoadRequest> = {},
): EngineLoadRequest {
  return {
    streamUrl: "/media/streams/ep5.mp4",
    container: "mp4",
    startSeconds: 809,
    paused: false,
    playbackRate: 1,
    volume: 1,
    muted: false,
    shaderPreset: "off",
    hdrOutput: false,
    hdrDisplaySupported: false,
    ...overrides,
  };
}

function setVideoMediaProps(
  video: HTMLVideoElement,
  props: {
    readyState?: number;
    networkState?: number;
    duration?: number;
    paused?: boolean;
    currentSrc?: string;
    seekable?: { length: number; start: (i: number) => number; end: (i: number) => number };
  },
) {
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined) continue;
    Object.defineProperty(video, key, {
      configurable: true,
      writable: true,
      value,
    });
  }
}

describe("Mobile HTML5 preload, suspend & autoplay recovery (M16)", () => {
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
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  });

  it("renders preload=\"auto\" on PlayerSurface <video>", async () => {
    const engine = new UnifiedPlaybackEngine({
      onWebGpuFallback: vi.fn(),
    });
    engine.connect();

    await act(async () => {
      root.render(
        <PlayerSurface
          engine={engine}
          engineMode="html5"
          streamUrl="/media/streams/preload-check.mp4"
          restart={null}
          subtitleBlobUrl={null}
        />,
      );
    });

    const video = host.querySelector<HTMLVideoElement>('[data-testid="player-video"]')!;
    expect(video).not.toBeNull();
    expect(video.getAttribute("preload")).toBe("auto");
    expect(video.preload).toBe("auto");
    expect(video.getAttribute("src")).toBe("/media/streams/preload-check.mp4");
    engine.destroy();
  });

  it("sets preload=\"auto\" and calls video.load() only for non-blob idle/empty src elements", () => {
    const engine = new Html5PlaybackEngine();
    const video = document.createElement("video");
    video.preload = "none";
    const loadSpy = vi.spyOn(video, "load").mockImplementation(() => {});
    engine.bindVideoElement(video);
    expect(video.preload).toBe("auto");

    // Empty src attribute -> does not call load().
    setVideoMediaProps(video, { readyState: 0, networkState: 0 });
    engine.prepareLoad(makeLoadRequest({ streamUrl: "/media/streams/empty-attr.mp4" }));
    expect(loadSpy).not.toHaveBeenCalled();

    // Non-empty src + readyState 0 + NETWORK_EMPTY (0) -> calls load().
    video.setAttribute("src", "/media/streams/cellular.mp4");
    video.preload = "none";
    setVideoMediaProps(video, { readyState: 0, networkState: 0 });
    engine.prepareLoad(makeLoadRequest({ streamUrl: "/media/streams/cellular.mp4" }));
    expect(video.preload).toBe("auto");
    expect(loadSpy).toHaveBeenCalledTimes(1);

    // Non-empty src + readyState 0 + NETWORK_IDLE (1) -> calls load().
    loadSpy.mockClear();
    setVideoMediaProps(video, { readyState: 0, networkState: 1 });
    engine.prepareLoad(makeLoadRequest({ streamUrl: "/media/streams/cellular.mp4" }));
    expect(loadSpy).toHaveBeenCalledTimes(1);

    // Already NETWORK_LOADING (2) -> does NOT interrupt with load().
    loadSpy.mockClear();
    setVideoMediaProps(video, { readyState: 0, networkState: 2 });
    engine.prepareLoad(makeLoadRequest({ streamUrl: "/media/streams/cellular.mp4" }));
    expect(loadSpy).not.toHaveBeenCalled();

    // MSE blob: URL -> NEVER calls load().
    loadSpy.mockClear();
    video.setAttribute("src", "blob:https://media.example.org/mse-1");
    setVideoMediaProps(video, { readyState: 0, networkState: 0 });
    engine.prepareLoad(
      makeLoadRequest({ streamUrl: "blob:https://media.example.org/mse-1" }),
    );
    expect(loadSpy).not.toHaveBeenCalled();

    engine.destroy();
  });

  it("applies pendingStart immediately on cached readyState >= 1 matching streamUrl without waiting for loadedmetadata", () => {
    const engine = new Html5PlaybackEngine();
    const video = document.createElement("video");
    video.setAttribute("src", "/media/streams/cached.mp4");
    setVideoMediaProps(video, {
      readyState: 1,
      networkState: 1,
      duration: 1440,
      paused: true,
      currentSrc: `${window.location.origin}/media/streams/cached.mp4`,
    });
    const loadSpy = vi.spyOn(video, "load").mockImplementation(() => {});
    const playSpy = vi.spyOn(video, "play").mockResolvedValue();
    engine.bindVideoElement(video);

    engine.prepareLoad(
      makeLoadRequest({
        streamUrl: "/media/streams/cached.mp4",
        startSeconds: 809,
        paused: false,
        playbackRate: 1.25,
      }),
    );

    expect(loadSpy).not.toHaveBeenCalled();
    expect(engine.ready).toBe(true);
    expect(engine.duration).toBe(1440);
    expect(video.currentTime).toBe(809);
    expect(video.playbackRate).toBe(1.25);
    expect(playSpy).toHaveBeenCalledTimes(1);

    // Stale currentSrc from a different URL must NOT trigger fast-path!
    playSpy.mockClear();
    video.setAttribute("src", "/media/streams/other.mp4");
    engine.prepareLoad(
      makeLoadRequest({
        streamUrl: "/media/streams/other.mp4",
        startSeconds: 120,
        paused: false,
      }),
    );
    expect(engine.ready).toBe(false);
    expect(playSpy).not.toHaveBeenCalled();

    engine.destroy();
  });

  it("seeks to pendingStart via seekable range on progressive fMP4 with Infinity duration", () => {
    const engine = new Html5PlaybackEngine();
    const video = document.createElement("video");
    video.setAttribute("src", "/media/streams/progressive.mp4");
    setVideoMediaProps(video, {
      readyState: 0,
      networkState: 2,
      duration: Number.POSITIVE_INFINITY,
      paused: true,
      seekable: {
        length: 1,
        start: () => 0,
        end: () => 1200,
      },
    });
    const playSpy = vi.spyOn(video, "play").mockResolvedValue();
    engine.bindVideoElement(video);

    engine.prepareLoad(
      makeLoadRequest({
        streamUrl: "/media/streams/progressive.mp4",
        startSeconds: 809,
        paused: false,
      }),
    );
    video.dispatchEvent(new Event("loadedmetadata"));

    expect(video.currentTime).toBe(809);
    expect(playSpy).toHaveBeenCalledTimes(1);
    engine.destroy();
  });

  it("recovers from mobile cellular suspend with readyState=0, renders icon-only tap-to-play, stops propagation, and applies 13:29 resume offset on loadedmetadata", async () => {
    vi.spyOn(client.playback, "resolvePlayback").mockResolvedValueOnce(
      makePlayback("cellular-suspend"),
    );

    await act(async () => {
      root.render(
        <PlayerView
          client={client}
          profileId="p1"
          media={media}
          episode={episode}
          resumePositionSeconds={809}
        />,
      );
    });
    await act(async () => {
      await Promise.resolve();
    });

    const video = host.querySelector<HTMLVideoElement>('[data-testid="player-video"]')!;
    expect(video.getAttribute("preload")).toBe("auto");
    setVideoMediaProps(video, {
      readyState: 0,
      networkState: 1, // NETWORK_IDLE
      duration: Number.NaN,
      paused: true,
    });
    const playSpy = vi.spyOn(video, "play").mockImplementation(async () => {
      setVideoMediaProps(video, { paused: false });
      video.dispatchEvent(new Event("play"));
    });

    // Initially loading: spinner active, Play disabled, tap-to-play hidden, 13:29 / --:--.
    expect(host.querySelector('[data-testid="player-loading"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="player-tap-to-play"]')).toBeNull();
    expect(
      host.querySelector<HTMLButtonElement>('[data-testid="player-play-toggle"]')
        ?.disabled,
    ).toBe(true);
    expect(host.querySelector('[data-testid="player-time"]')?.textContent).toBe(
      "13:29 / --:--",
    );

    // Browser suspends preload over cellular with readyState === 0 && networkState === NETWORK_IDLE.
    await act(async () => {
      video.dispatchEvent(new Event("suspend"));
    });

    expect(host.querySelector('[data-testid="player-loading"]')).toBeNull();
    expect(
      host.querySelector<HTMLButtonElement>('[data-testid="player-play-toggle"]')
        ?.disabled,
    ).toBe(false);
    // Timeline stays disabled until duration > 0.
    expect(
      host.querySelector<HTMLInputElement>('[data-testid="player-timeline"]')
        ?.disabled,
    ).toBe(true);
    expect(
      host.querySelector('[data-testid="cinema-hud"]')?.getAttribute("data-hud-visible"),
    ).toBe("true");

    const tapBtn = host.querySelector<HTMLButtonElement>(
      '[data-testid="player-tap-to-play"]',
    )!;
    expect(tapBtn).not.toBeNull();
    expect(tapBtn.getAttribute("aria-label")).toBe("Play");
    // Icon-only: zero visible text clutter.
    expect(tapBtn.textContent?.trim()).toBe("");
    expect(tapBtn.querySelector("svg")).not.toBeNull();

    // Single tap on center Play button invokes el.play() EXACTLY ONCE (stopPropagation prevents stage double-fire),
    // clears tap-to-play, and resumes buffering spinner smoothly while network fetches metadata.
    await act(async () => {
      tapBtn.click();
    });
    expect(playSpy).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[data-testid="player-tap-to-play"]')).toBeNull();
    expect(host.querySelector('[data-testid="player-loading"]')).not.toBeNull();

    // Once loadedmetadata arrives, pendingStart seeks cleanly to 809s (13:29) without double-calling play().
    setVideoMediaProps(video, { readyState: 1, duration: 1440 });
    await act(async () => {
      video.dispatchEvent(new Event("loadedmetadata"));
    });
    expect(video.currentTime).toBe(809);
    expect(playSpy).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[data-testid="player-time"]')?.textContent).toBe(
      "13:29 / 24:00",
    );

    // Playing clears buffering spinner cleanly.
    setVideoMediaProps(video, { readyState: 4 });
    await act(async () => {
      video.dispatchEvent(new Event("playing"));
    });
    expect(host.querySelector('[data-testid="player-loading"]')).toBeNull();
    expect(host.querySelector('[data-testid="player-tap-to-play"]')).toBeNull();
  });

  it("triggers bounded 2.5s startup idle fallback only when readyState=0 & networkState<=IDLE on non-blob sources", () => {
    vi.useFakeTimers();
    const engine = new Html5PlaybackEngine();
    const video = document.createElement("video");
    vi.spyOn(video, "load").mockImplementation(() => {});
    engine.bindVideoElement(video);

    // Case 1: Silently refuses to load (readyState 0, networkState NETWORK_IDLE) -> triggers at 2.5s.
    video.setAttribute("src", "/media/streams/silent-idle.mp4");
    setVideoMediaProps(video, { readyState: 0, networkState: 1, paused: true });
    engine.prepareLoad(makeLoadRequest({ streamUrl: "/media/streams/silent-idle.mp4" }));
    expect(engine.needsUserGesture).toBe(false);
    expect(engine.buffering).toBe(true);

    vi.advanceTimersByTime(2_400);
    expect(engine.needsUserGesture).toBe(false);
    expect(engine.buffering).toBe(true);

    vi.advanceTimersByTime(150);
    expect(engine.needsUserGesture).toBe(true);
    expect(engine.buffering).toBe(false);
    expect(engine.paused).toBe(true);

    // Case 2: Slow network actively loading (NETWORK_LOADING = 2) -> skipped cleanly.
    setVideoMediaProps(video, { readyState: 0, networkState: 2, paused: true });
    engine.prepareLoad(makeLoadRequest({ streamUrl: "/media/streams/slow-3g.mp4" }));
    vi.advanceTimersByTime(5_000);
    expect(engine.needsUserGesture).toBe(false);
    expect(engine.buffering).toBe(true);

    // Case 3: MSE blob: URL -> skipped on both timer AND suspend event.
    video.setAttribute("src", "blob:https://media.example.org/mse-2");
    setVideoMediaProps(video, { readyState: 0, networkState: 1, paused: true });
    engine.prepareLoad(
      makeLoadRequest({ streamUrl: "blob:https://media.example.org/mse-2" }),
    );
    video.dispatchEvent(new Event("suspend"));
    vi.advanceTimersByTime(5_000);
    expect(engine.needsUserGesture).toBe(false);
    expect(engine.buffering).toBe(true);

    engine.destroy();
  });

  it("recovers cleanly when el.play() rejects with NotAllowedError after loadedmetadata, survives canplay while paused, and plays on 1 tap", async () => {
    vi.spyOn(client.playback, "resolvePlayback").mockResolvedValueOnce(
      makePlayback("autoplay-blocked"),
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
    });

    const video = host.querySelector<HTMLVideoElement>('[data-testid="player-video"]')!;
    setVideoMediaProps(video, {
      readyState: 1,
      networkState: 1,
      duration: 1440,
      paused: true,
    });
    const notAllowed = new DOMException(
      "The play method is not allowed by the user agent.",
      "NotAllowedError",
    );
    const playSpy = vi
      .spyOn(video, "play")
      .mockRejectedValueOnce(notAllowed)
      .mockImplementationOnce(async () => {
        setVideoMediaProps(video, { paused: false, readyState: 4 });
        video.dispatchEvent(new Event("play"));
        video.dispatchEvent(new Event("playing"));
      });

    // loadedmetadata calls el.play(), which rejects with NotAllowedError.
    await act(async () => {
      video.dispatchEvent(new Event("loadedmetadata"));
      await Promise.resolve();
    });
    expect(playSpy).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[data-testid="player-loading"]')).toBeNull();
    expect(host.querySelector('[data-testid="player-tap-to-play"]')).not.toBeNull();
    expect(
      host.querySelector<HTMLButtonElement>('[data-testid="player-play-toggle"]')
        ?.disabled,
    ).toBe(false);

    // Subsequent canplay while still paused must NOT dismiss tap-to-play!
    setVideoMediaProps(video, { readyState: 3, paused: true });
    await act(async () => {
      video.dispatchEvent(new Event("canplay"));
    });
    expect(host.querySelector('[data-testid="player-tap-to-play"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="player-loading"]')).toBeNull();

    // 1 tap on tap-to-play starts playback cleanly and dismisses the affordance.
    await act(async () => {
      host
        .querySelector<HTMLButtonElement>('[data-testid="player-tap-to-play"]')!
        .click();
      await Promise.resolve();
    });
    expect(playSpy).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[data-testid="player-tap-to-play"]')).toBeNull();
    expect(host.querySelector('[data-testid="player-loading"]')).toBeNull();
    expect(
      host
        .querySelector<HTMLButtonElement>('[data-testid="player-play-toggle"]')
        ?.getAttribute("aria-label"),
    ).toBe("Pause");
  });

  it("restores tap-to-play on NotAllowedError or same-loadSeq AbortError at readyState=0, ignores post-metadata AbortError, and syncs state in play()", async () => {
    const engine = new Html5PlaybackEngine();
    const video = document.createElement("video");
    video.setAttribute("src", "/media/streams/retry-gesture.mp4");
    setVideoMediaProps(video, {
      readyState: 0,
      networkState: 1,
      duration: Number.NaN,
      paused: true,
    });
    vi.spyOn(video, "load").mockImplementation(() => {});
    const playSpy = vi
      .spyOn(video, "play")
      .mockRejectedValueOnce(new DOMException("Blocked", "NotAllowedError"))
      .mockRejectedValueOnce(new DOMException("Interrupted at idle", "AbortError"))
      .mockRejectedValueOnce(new DOMException("Blocked in play()", "NotAllowedError"))
      .mockRejectedValueOnce(new DOMException("Interrupted after load", "AbortError"));
    engine.bindVideoElement(video);
    engine.prepareLoad(makeLoadRequest({ streamUrl: "/media/streams/retry-gesture.mp4" }));

    video.dispatchEvent(new Event("suspend"));
    expect(engine.needsUserGesture).toBe(true);

    // 1. NotAllowedError -> restores needsUserGesture = true, buffering = false.
    engine.togglePlay();
    expect(engine.needsUserGesture).toBe(false);
    expect(engine.buffering).toBe(true);
    await Promise.resolve();
    expect(playSpy).toHaveBeenCalledTimes(1);
    expect(engine.needsUserGesture).toBe(true);
    expect(engine.buffering).toBe(false);

    // 2. Same-loadSeq AbortError while still stuck at readyState=0 && NETWORK_IDLE ->
    //    restores needsUserGesture = true (never leaves engineOpening spinning forever).
    engine.togglePlay();
    await Promise.resolve();
    expect(playSpy).toHaveBeenCalledTimes(2);
    expect(engine.needsUserGesture).toBe(true);
    expect(engine.buffering).toBe(false);

    // 3. Direct engine.play() emits statechange when clearing needsUserGesture and restores & rethrows on rejection.
    const stateEvents: boolean[] = [];
    engine.on("statechange", (s) => stateEvents.push(s.needsUserGesture));
    await expect(engine.play()).rejects.toThrow("Blocked in play()");
    expect(playSpy).toHaveBeenCalledTimes(3);
    expect(stateEvents).toEqual([false, true]);
    expect(engine.needsUserGesture).toBe(true);
    expect(engine.buffering).toBe(false);

    // 4. Post-metadata AbortError (readyState >= 1) -> clears buffering without forcing needsUserGesture back on.
    setVideoMediaProps(video, { readyState: 3, duration: 1440, paused: true });
    engine.togglePlay();
    await Promise.resolve();
    expect(playSpy).toHaveBeenCalledTimes(4);
    expect(engine.needsUserGesture).toBe(false);
    expect(engine.buffering).toBe(false);

    engine.destroy();
  });

  it("preserves pre-metadata currentTime=809 across progress events, captureSnapshot(), version switch, and paused-preload suspend", async () => {
    vi.useFakeTimers();
    const resolveSpy = vi
      .spyOn(client.playback, "resolvePlayback")
      .mockResolvedValueOnce(makePlayback("switch-v1"))
      .mockResolvedValueOnce(makePlayback("switch-v2"));
    vi.spyOn(client.playback, "listPlaybackOptions").mockResolvedValue({
      options: [
        {
          optionId: "opt-switch-v1",
          releaseTitle: "Release V1 1080p",
          availability: "AVAILABILITY_STATE_INSTANT_CACHED",
          videoCodec: "h264",
          audioCodec: "aac",
          height: 1080,
        },
        {
          optionId: "opt-switch-v2",
          releaseTitle: "Release V2 720p",
          availability: "AVAILABILITY_STATE_INSTANT_CACHED",
          videoCodec: "h264",
          audioCodec: "aac",
          height: 720,
        },
      ],
    });

    await act(async () => {
      root.render(
        <PlayerView
          client={client}
          profileId="p1"
          media={media}
          episode={episode}
          resumePositionSeconds={809}
        />,
      );
    });
    await act(async () => {
      await Promise.resolve();
    });

    const video = host.querySelector<HTMLVideoElement>('[data-testid="player-video"]')!;
    setVideoMediaProps(video, {
      readyState: 0,
      networkState: 1,
      duration: Number.NaN,
      paused: true,
    });
    video.currentTime = 0;

    // Pre-metadata progress event must NOT overwrite 13:29 (809s) back to 00:00!
    await act(async () => {
      video.dispatchEvent(new Event("progress"));
    });
    expect(host.querySelector('[data-testid="player-time"]')?.textContent).toBe(
      "13:29 / --:--",
    );

    // Preload withheld -> enters Tap-to-Play cleanly.
    await act(async () => {
      video.dispatchEvent(new Event("suspend"));
    });
    expect(host.querySelector('[data-testid="player-tap-to-play"]')).not.toBeNull();

    // Opening Settings / Tracks / Versions hides tap-to-play; closing restores it.
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="player-settings-button"]')!.click();
    });
    expect(host.querySelector('[data-testid="player-tap-to-play"]')).toBeNull();
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="player-settings-button"]')!.click();
    });
    expect(host.querySelector('[data-testid="player-tap-to-play"]')).not.toBeNull();

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="player-tracks-button"]')!.click();
    });
    expect(host.querySelector('[data-testid="player-tap-to-play"]')).toBeNull();
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="player-tracks-button"]')!.click();
    });
    expect(host.querySelector('[data-testid="player-tap-to-play"]')).not.toBeNull();

    // Opening Versions modal hides tap-to-play and preserves "Resume from 13:29" even after pre-metadata progress!
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="player-versions-button"]')!.click();
      await Promise.resolve();
    });
    expect(host.querySelector('[data-testid="player-tap-to-play"]')).toBeNull();
    expect(host.textContent).toContain("13:29");

    // Pick V2 -> snapshot preserves time=809 & paused=false (play intent), NOT reset to 0 or paused=true!
    await act(async () => {
      host.querySelectorAll<HTMLButtonElement>('[data-testid="stream-option-row"]')[1]!.click();
      await Promise.resolve();
    });
    expect(resolveSpy).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[data-testid="player-time"]')?.textContent).toBe(
      "13:29 / --:--",
    );

    // Even if V2 also suspends at readyState=0, tap-to-play renders and 1 tap loads & resumes at 809s.
    const playSpy = vi.spyOn(video, "play").mockImplementation(async () => {
      setVideoMediaProps(video, { paused: false });
      video.dispatchEvent(new Event("play"));
    });
    await act(async () => {
      video.dispatchEvent(new Event("suspend"));
    });
    expect(host.querySelector('[data-testid="player-tap-to-play"]')).not.toBeNull();
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="player-tap-to-play"]')!.click();
    });
    expect(playSpy).toHaveBeenCalledTimes(1);
    setVideoMediaProps(video, { readyState: 1, duration: 1440 });
    await act(async () => {
      video.dispatchEvent(new Event("loadedmetadata"));
    });
    expect(video.currentTime).toBe(809);
    expect(playSpy).toHaveBeenCalledTimes(1);

    // Unit-level verification of captureSnapshot() and paused-preload suspend recovery on Html5PlaybackEngine:
    const eng = new Html5PlaybackEngine();
    const v = document.createElement("video");
    v.setAttribute("src", "/media/streams/paused-suspend.mp4");
    setVideoMediaProps(v, { readyState: 0, networkState: 1, paused: true, duration: Number.NaN });
    v.currentTime = 0;
    vi.spyOn(v, "load").mockImplementation(() => {});
    const vPlaySpy = vi.spyOn(v, "play").mockImplementation(async () => {
      setVideoMediaProps(v, { paused: false });
      v.dispatchEvent(new Event("play"));
    });
    const vPauseSpy = vi.spyOn(v, "pause").mockImplementation(() => {});
    eng.bindVideoElement(v);

    // Autoplay load -> pre-metadata progress + suspend -> snapshot keeps time=809 & paused=false.
    eng.prepareLoad(makeLoadRequest({ streamUrl: "/media/streams/paused-suspend.mp4", startSeconds: 809, paused: false }));
    v.dispatchEvent(new Event("progress"));
    expect(eng.currentTime).toBe(809);
    v.dispatchEvent(new Event("suspend"));
    expect(eng.needsUserGesture).toBe(true);
    expect(eng.captureSnapshot()).toMatchObject({ time: 809, paused: false });

    // Paused load -> suspend at readyState=0 -> ALSO sets needsUserGesture=true (no deadlock!),
    // and tapping togglePlay() clears pendingStart.paused so loadedmetadata plays instead of re-pausing!
    eng.prepareLoad(makeLoadRequest({ streamUrl: "/media/streams/paused-suspend.mp4", startSeconds: 600, paused: true }));
    expect(eng.currentTime).toBe(600);
    expect(eng.captureSnapshot()).toMatchObject({ time: 600, paused: true });
    v.dispatchEvent(new Event("suspend"));
    expect(eng.needsUserGesture).toBe(true);
    expect(eng.buffering).toBe(false);

    eng.togglePlay();
    expect(vPlaySpy).toHaveBeenCalledTimes(1);
    setVideoMediaProps(v, { readyState: 1, duration: 1440 });
    v.dispatchEvent(new Event("loadedmetadata"));
    expect(v.currentTime).toBe(600);
    expect(vPauseSpy).not.toHaveBeenCalled();

    // Paused load silent cellular refusal (2.5s timer) also enters needsUserGesture=true.
    setVideoMediaProps(v, { readyState: 0, networkState: 1, paused: true, duration: Number.NaN });
    eng.prepareLoad(makeLoadRequest({ streamUrl: "/media/streams/paused-idle.mp4", startSeconds: 300, paused: true }));
    vi.advanceTimersByTime(2_600);
    expect(eng.needsUserGesture).toBe(true);
    expect(eng.buffering).toBe(false);

    eng.destroy();
  });

  it("hides tap-to-play when a blocking playback error occurs and applies preload=\"auto\" on late bindVideoElement", async () => {
    // Late bindVideoElement after prepareLoad still applies preload="auto" and triggers load().
    const engine = new Html5PlaybackEngine();
    engine.prepareLoad(makeLoadRequest({ streamUrl: "/media/streams/late-bind.mp4" }));
    const lateVideo = document.createElement("video");
    lateVideo.preload = "none";
    lateVideo.setAttribute("src", "/media/streams/late-bind.mp4");
    setVideoMediaProps(lateVideo, { readyState: 0, networkState: 1 });
    const loadSpy = vi.spyOn(lateVideo, "load").mockImplementation(() => {});
    engine.bindVideoElement(lateVideo);
    expect(lateVideo.preload).toBe("auto");
    expect(loadSpy).toHaveBeenCalledTimes(1);
    engine.destroy();

    // Blocking video error hides tap-to-play so recovery overlay renders unobstructed.
    vi.spyOn(client.playback, "resolvePlayback").mockResolvedValueOnce(
      makePlayback("err-after-suspend"),
    );
    vi.spyOn(client.playback, "reportPlaybackFailure").mockResolvedValueOnce({});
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
    });
    const video = host.querySelector<HTMLVideoElement>('[data-testid="player-video"]')!;
    setVideoMediaProps(video, { readyState: 0, networkState: 1, paused: true });
    await act(async () => {
      video.dispatchEvent(new Event("suspend"));
    });
    expect(host.querySelector('[data-testid="player-tap-to-play"]')).not.toBeNull();

    Object.defineProperty(video, "error", {
      configurable: true,
      value: { code: 3, message: "decode error" },
    });
    await act(async () => {
      video.dispatchEvent(new Event("error"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(host.querySelector('[data-testid="player-tap-to-play"]')).toBeNull();
    expect(host.querySelector(".cinema-recovery-overlay")).not.toBeNull();
  });

  it("shows spinner, hides tap-to-play, and disables Play while async version switch ResolvePlayback is in flight, and guards buffered togglePlay & paused metadata recovery", async () => {
    let resolveV2!: (v: ResolvePlaybackResponse) => void;
    const v2Promise = new Promise<ResolvePlaybackResponse>((res) => {
      resolveV2 = res;
    });
    vi.spyOn(client.playback, "resolvePlayback")
      .mockResolvedValueOnce(makePlayback("deferred-v1"))
      .mockReturnValueOnce(v2Promise);
    vi.spyOn(client.playback, "listPlaybackOptions").mockResolvedValue({
      options: [
        {
          optionId: "opt-deferred-v1",
          releaseTitle: "Release V1",
          availability: "AVAILABILITY_STATE_INSTANT_CACHED",
          videoCodec: "h264",
          audioCodec: "aac",
          height: 1080,
        },
        {
          optionId: "opt-deferred-v2",
          releaseTitle: "Release V2",
          availability: "AVAILABILITY_STATE_INSTANT_CACHED",
          videoCodec: "h264",
          audioCodec: "aac",
          height: 720,
        },
      ],
    });

    await act(async () => {
      root.render(
        <PlayerView
          client={client}
          profileId="p1"
          media={media}
          episode={episode}
          resumePositionSeconds={809}
        />,
      );
    });
    await act(async () => {
      await Promise.resolve();
    });

    const video = host.querySelector<HTMLVideoElement>('[data-testid="player-video"]')!;
    setVideoMediaProps(video, {
      readyState: 0,
      networkState: 1,
      duration: Number.NaN,
      paused: true,
    });
    await act(async () => {
      video.dispatchEvent(new Event("suspend"));
    });
    expect(host.querySelector('[data-testid="player-tap-to-play"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="player-loading"]')).toBeNull();
    expect(
      host.querySelector<HTMLButtonElement>('[data-testid="player-play-toggle"]')
        ?.disabled,
    ).toBe(false);

    // Open Versions and select V2 while V2's ResolvePlayback is still pending.
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="player-versions-button"]')!.click();
      await Promise.resolve();
    });
    await act(async () => {
      host.querySelectorAll<HTMLButtonElement>('[data-testid="stream-option-row"]')[1]!.click();
    });

    // While V2 is still resolving: spinner is shown, tap-to-play is hidden, and Play is disabled!
    expect(host.querySelector('[data-testid="player-loading"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="player-tap-to-play"]')).toBeNull();
    expect(
      host.querySelector<HTMLButtonElement>('[data-testid="player-play-toggle"]')
        ?.disabled,
    ).toBe(true);

    // Finish deferred V2 cleanly.
    await act(async () => {
      resolveV2(makePlayback("deferred-v2"));
      await Promise.resolve();
    });

    // P2 unit guards:
    // 1. Tapping Play from already-buffered (readyState >= 3) NotAllowedError avoids spinner flash.
    const eng = new Html5PlaybackEngine();
    const v = document.createElement("video");
    v.setAttribute("src", "/media/streams/buffered-notallowed.mp4");
    setVideoMediaProps(v, { readyState: 3, networkState: 1, duration: 1440, paused: true });
    vi.spyOn(v, "load").mockImplementation(() => {});
    vi.spyOn(v, "play")
      .mockRejectedValueOnce(new DOMException("Blocked", "NotAllowedError"))
      .mockResolvedValueOnce();
    eng.bindVideoElement(v);
    eng.prepareLoad(makeLoadRequest({ streamUrl: "/media/streams/buffered-notallowed.mp4" }));
    v.dispatchEvent(new Event("loadedmetadata"));
    await Promise.resolve();
    expect(eng.needsUserGesture).toBe(true);
    eng.togglePlay();
    expect(eng.needsUserGesture).toBe(false);
    expect(eng.buffering).toBe(false);

    // 2. Paused load that entered needsUserGesture via suspend clears needsUserGesture once loadedmetadata arrives.
    setVideoMediaProps(v, { readyState: 0, networkState: 1, duration: Number.NaN, paused: true });
    eng.prepareLoad(makeLoadRequest({ streamUrl: "/media/streams/paused-recovers.mp4", paused: true }));
    v.dispatchEvent(new Event("suspend"));
    expect(eng.needsUserGesture).toBe(true);
    setVideoMediaProps(v, { readyState: 1, duration: 1440, paused: true });
    v.dispatchEvent(new Event("loadedmetadata"));
    expect(eng.needsUserGesture).toBe(false);
    expect(eng.buffering).toBe(false);

    eng.destroy();
  });
});
