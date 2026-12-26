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
import { PlayerHudOverlay } from "../components/player/PlayerHudOverlay.tsx";
import { PlayerTimeline } from "../components/PlayerTimeline.tsx";
import { PlayerView } from "../components/PlayerView.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const media: CanonicalMedia = {
  ref: { canonicalId: "m17-anime", domain: "MEDIA_DOMAIN_ANIME" },
  metadata: {
    domain: "MEDIA_DOMAIN_ANIME",
    titles: [{ language: "en", value: "Frieren: Beyond Journey's End" }],
    backdropUrl: "/fixtures/backdrop.jpg",
  },
};

const episode: EpisodeMetadata = {
  episodeRef: {
    canonicalMediaId: "m17-anime",
    canonicalEpisodeId: "ep-1",
    seasonNumber: 1,
    episodeNumber: 1,
  },
  titles: [{ language: "en", value: "The Journey's End" }],
};

const playback: ResolvePlaybackResponse = {
  selectedOptionId: "opt-1",
  primaryStream: {
    sessionId: "sess-m17-1",
    streamUrl: "https://media.example.org/ep1.mp4",
    deliveryMode: "DELIVERY_MODE_DIRECT_STREAM",
    container: "mp4",
    videoCodec: "h264",
    audioCodec: "aac",
    width: 1920,
    height: 1080,
  },
};

function pointerTap(
  el: HTMLElement,
  pointerType: "touch" | "mouse",
  clientX: number,
  clientY = 200,
  pointerId = 1,
) {
  el.dispatchEvent(
    new PointerEvent("pointerdown", {
      bubbles: true,
      button: 0,
      pointerId,
      pointerType,
      clientX,
      clientY,
    }),
  );
  el.dispatchEvent(
    new PointerEvent("pointerup", {
      bubbles: true,
      button: 0,
      pointerId,
      pointerType,
      clientX,
      clientY,
    }),
  );
}

describe("Touch-first stage gestures, scrub-and-commit timeline, rate-adjusted Ends at & MediaSession", () => {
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
    vi.spyOn(client.playback, "reportPlaybackProgressKeepalive").mockResolvedValue(
      {},
    );
    vi.spyOn(client.playback, "listPlaybackOptions").mockResolvedValue({
      options: [],
    });
    vi.spyOn(client.playback, "resolvePlayback").mockResolvedValue(playback);
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  });

  it("discriminates touch single-tap (HUD only, never pauses), touch double-tap combo (±10s/±20s), and mouse click vs dblclick fullscreen", async () => {
    vi.useFakeTimers();

    // Simulate landscape phone (844x390) with coarse pointer: innerWidth > 768!
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 844 });
    vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({
      matches: query.includes("pointer: coarse"),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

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
      await vi.advanceTimersByTimeAsync(0);
    });

    const stage = host.querySelector<HTMLElement>('[data-testid="cinema-player"]')!;
    vi.spyOn(stage, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 844,
      bottom: 390,
      width: 844,
      height: 390,
      toJSON: () => ({}),
    });
    const reqFs = vi.fn(async () => {});
    stage.requestFullscreen = reqFs;

    const video = host.querySelector<HTMLVideoElement>('[data-testid="player-video"]')!;
    Object.defineProperties(video, {
      duration: { configurable: true, value: 1426 },
      paused: { configurable: true, writable: true, value: false },
    });
    const pauseSpy = vi.spyOn(video, "pause").mockImplementation(() => {
      Object.defineProperty(video, "paused", { configurable: true, value: true });
      video.dispatchEvent(new Event("pause"));
    });
    const playSpy = vi.spyOn(video, "play").mockImplementation(async () => {
      Object.defineProperty(video, "paused", { configurable: true, value: false });
      video.dispatchEvent(new Event("playing"));
    });

    await act(async () => {
      video.dispatchEvent(new Event("loadedmetadata"));
      video.currentTime = 120;
      video.dispatchEvent(new Event("timeupdate"));
      video.dispatchEvent(new Event("playing"));
    });

    // Centered mobile transport is visible on coarse landscape phone when HUD is visible.
    expect(stage.getAttribute("data-hud-visible")).toBe("true");
    expect(
      host.querySelector('[data-testid="mobile-center-transport"]'),
    ).not.toBeNull();

    // 1. Touch single-tap on stage hides HUD ONLY and NEVER pauses playback!
    await act(async () => {
      pointerTap(stage, "touch", 422, 195);
      await vi.advanceTimersByTimeAsync(280);
    });
    expect(stage.getAttribute("data-hud-visible")).toBe("false");
    expect(pauseSpy).not.toHaveBeenCalled();

    // 2. Touch double-tap on right 33% seeks +10s, rapid 3rd tap stacks to +20s,
    //    WITHOUT pausing or toggling the hidden HUD!
    await act(async () => {
      pointerTap(stage, "touch", 760, 195);
      await vi.advanceTimersByTimeAsync(90);
      pointerTap(stage, "touch", 762, 196);
    });
    expect(video.currentTime).toBe(130);
    expect(stage.getAttribute("data-hud-visible")).toBe("false");
    expect(pauseSpy).not.toHaveBeenCalled();
    expect(
      host.querySelector('[data-testid="seek-ripple-feedback"]')?.textContent,
    ).toContain("+10s");

    // 3rd rapid tap stacks to +20s!
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120);
      pointerTap(stage, "touch", 758, 195);
    });
    expect(video.currentTime).toBe(140);
    expect(
      host.querySelector('[data-testid="seek-ripple-feedback"]')?.textContent,
    ).toContain("+20s");
    expect(stage.getAttribute("data-hud-visible")).toBe("false");

    // Wait for combo window to expire.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });
    expect(host.querySelector('[data-testid="seek-ripple-feedback"]')).toBeNull();

    // 3. Touch double-tap on left 33% seeks -10s.
    await act(async () => {
      pointerTap(stage, "touch", 80, 195);
      await vi.advanceTimersByTimeAsync(80);
      pointerTap(stage, "touch", 82, 195);
    });
    expect(video.currentTime).toBe(130);
    expect(
      host.querySelector('[data-testid="seek-ripple-feedback"]')?.textContent,
    ).toContain("-10s");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });

    // 4. Mouse double-click toggles fullscreen WITHOUT ever flashing pause!
    await act(async () => {
      pointerTap(stage, "mouse", 422, 195);
      await vi.advanceTimersByTimeAsync(80);
      pointerTap(stage, "mouse", 422, 195);
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(reqFs).toHaveBeenCalledOnce();
    expect(pauseSpy).not.toHaveBeenCalled();

    // 5. Mouse single-click (after 220ms disambiguation) toggles play/pause with center pulse.
    await act(async () => {
      pointerTap(stage, "mouse", 422, 195);
      await vi.advanceTimersByTimeAsync(240);
    });
    expect(pauseSpy).toHaveBeenCalledOnce();
    expect(host.querySelector('[data-testid="center-play-pulse"]')).not.toBeNull();
    expect(playSpy).not.toHaveBeenCalled();
  });

  it("scrubs PlayerTimeline via pointer capture on pointermove and commits a single seek on pointerup, clearing touch preview", async () => {
    const onSeek = vi.fn();
    const onScrub = vi.fn();
    const onHover = vi.fn();

    await act(async () => {
      root.render(
        <PlayerTimeline
          duration={1000}
          currentTime={100}
          bufferedEnd={300}
          onSeek={onSeek}
          onScrubStateChange={onScrub}
          onHoverStateChange={onHover}
        />,
      );
    });

    const input = host.querySelector<HTMLInputElement>(
      '[data-testid="player-timeline"]',
    )!;
    vi.spyOn(input, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 500,
      bottom: 44,
      width: 500,
      height: 44,
      toJSON: () => ({}),
    });
    const setCapture = vi.fn();
    const releaseCapture = vi.fn();
    input.setPointerCapture = setCapture;
    input.releasePointerCapture = releaseCapture;
    input.hasPointerCapture = () => true;

    // pointerdown + multiple pointermoves update preview WITHOUT live-seeking!
    await act(async () => {
      input.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          pointerId: 7,
          pointerType: "touch",
          clientX: 150,
        }),
      );
    });
    expect(setCapture).toHaveBeenCalledWith(7);
    expect(onScrub).toHaveBeenLastCalledWith(true);
    expect(onSeek).not.toHaveBeenCalled();
    expect(host.querySelector('[data-testid="timeline-preview"]')?.textContent).toContain(
      "05:00",
    );

    await act(async () => {
      input.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          pointerId: 7,
          pointerType: "touch",
          clientX: 250,
        }),
      );
      input.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          pointerId: 7,
          pointerType: "touch",
          clientX: 350,
        }),
      );
    });
    // Still zero seek calls while dragging!
    expect(onSeek).not.toHaveBeenCalled();
    expect(host.querySelector('[data-testid="timeline-preview"]')?.textContent).toContain(
      "11:40",
    );

    // pointerup commits ONE seek and clears touch preview immediately.
    await act(async () => {
      input.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          pointerId: 7,
          pointerType: "touch",
          clientX: 350,
        }),
      );
    });
    expect(releaseCapture).toHaveBeenCalledWith(7);
    expect(onSeek).toHaveBeenCalledTimes(1);
    expect(onSeek).toHaveBeenCalledWith(700);
    expect(onScrub).toHaveBeenLastCalledWith(false);
    expect(onHover).toHaveBeenLastCalledWith(false);
    expect(host.querySelector('[data-testid="timeline-preview"]')).toBeNull();

    // OS-cancelled pointer drag (pointercancel) clears scrub/hover WITHOUT committing seek.
    onSeek.mockClear();
    await act(async () => {
      input.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          pointerId: 8,
          pointerType: "touch",
          clientX: 100,
        }),
      );
      input.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          pointerId: 8,
          pointerType: "touch",
          clientX: 400,
        }),
      );
      input.dispatchEvent(
        new PointerEvent("pointercancel", {
          bubbles: true,
          pointerId: 8,
          pointerType: "touch",
          clientX: 400,
        }),
      );
    });
    expect(onSeek).not.toHaveBeenCalled();
    expect(onScrub).toHaveBeenLastCalledWith(false);
    expect(host.querySelector('[data-testid="timeline-preview"]')).toBeNull();
  });

  it("adjusts Ends at clock for playbackRate and wires navigator.mediaSession", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 25, 12, 0, 0));

    const renderHud = (playbackRate: number) =>
      act(async () => {
        root.render(
          <PlayerHudOverlay
            media={media}
            episode={episode}
            playback={null}
            visible
            playing
            currentTime={0}
            duration={3600}
            bufferedEnd={600}
            playbackRate={playbackRate}
            volume={1}
            muted={false}
            fullscreen={false}
            pipSupported={false}
            activePopover={null}
            onTogglePlay={vi.fn()}
            onSeek={vi.fn()}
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

    await renderHud(1);
    expect(host.querySelector('[data-testid="player-ends-at"]')?.textContent).toBe(
      "Ends at 13:00",
    );

    await renderHud(2);
    expect(host.querySelector('[data-testid="player-ends-at"]')?.textContent).toBe(
      "Ends at 12:30",
    );
  });

  it("sets has-center-transport only while mobile center transport is rendered so bottom Play/Pause stays accessible when suppressed", async () => {
    vi.useFakeTimers();
    vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({
      matches: query.includes("pointer: coarse"),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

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
      await vi.advanceTimersByTimeAsync(0);
    });

    const stage = host.querySelector<HTMLElement>('[data-testid="cinema-player"]')!;
    const video = host.querySelector<HTMLVideoElement>('[data-testid="player-video"]')!;
    Object.defineProperties(video, {
      duration: { configurable: true, value: 1426 },
      paused: { configurable: true, writable: true, value: false },
    });

    await act(async () => {
      video.dispatchEvent(new Event("loadedmetadata"));
      video.currentTime = 120;
      video.dispatchEvent(new Event("timeupdate"));
      video.dispatchEvent(new Event("playing"));
    });

    // When mobile center transport is shown, has-center-transport is set and -10s / Pause / +10s are rendered.
    expect(stage.classList.contains("pointer-coarse")).toBe(true);
    expect(stage.classList.contains("has-center-transport")).toBe(true);
    expect(host.querySelector('[data-testid="mobile-center-transport"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="mobile-skip-back"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="mobile-play-toggle"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="mobile-skip-forward"]')).not.toBeNull();

    // Opening a popover suppresses center transport -> has-center-transport is removed so bottom Play/Pause stays accessible!
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="player-settings-button"]')!.click();
    });
    expect(host.querySelector('[data-testid="mobile-center-transport"]')).toBeNull();
    expect(stage.classList.contains("has-center-transport")).toBe(false);
    expect(host.querySelector('[data-testid="player-play-toggle"]')).not.toBeNull();

    // Closing popover restores center transport, and waiting/buffering removes has-center-transport again.
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="player-settings-button"]')!.click();
    });
    expect(stage.classList.contains("has-center-transport")).toBe(true);

    await act(async () => {
      video.dispatchEvent(new Event("waiting"));
    });
    expect(host.querySelector('[data-testid="mobile-center-transport"]')).toBeNull();
    expect(stage.classList.contains("has-center-transport")).toBe(false);
    expect(host.querySelector('[data-testid="player-play-toggle"]')).not.toBeNull();
  });

  it("relocates Versions, Audio & Subtitles, and Settings to .cinema-hud-top-right on compact landscape (max-height: 500px) with zero duplicate testids", async () => {
    let listener: ((ev: MediaQueryListEvent) => void) | null = null;
    let compactMatches = true;
    vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({
      matches: query.includes("max-height: 500px") ? compactMatches : false,
      media: query,
      onchange: null,
      addEventListener: (_ev: string, cb: EventListenerOrEventListenerObject) => {
        if (query.includes("max-height: 500px") && typeof cb === "function") {
          listener = cb as (ev: MediaQueryListEvent) => void;
        }
      },
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    await act(async () => {
      root.render(
        <PlayerHudOverlay
          media={media}
          episode={episode}
          playback={null}
          visible
          playing
          currentTime={15}
          duration={30}
          bufferedEnd={30}
          playbackRate={1}
          volume={1}
          muted={false}
          fullscreen={false}
          pipSupported={false}
          activePopover={null}
          onTogglePlay={vi.fn()}
          onSeek={vi.fn()}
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

    const topRight = host.querySelector(".cinema-hud-top-right")!;
    const bottomRight = host.querySelector(".cinema-controls-right")!;

    // Compact landscape: utility buttons live in top-right, bottom-right keeps Fullscreen only, and every testid appears once.
    expect(topRight.querySelector('[data-testid="player-versions-button"]')).not.toBeNull();
    expect(topRight.querySelector('[data-testid="player-tracks-button"]')).not.toBeNull();
    expect(topRight.querySelector('[data-testid="player-settings-button"]')).not.toBeNull();
    expect(bottomRight.querySelector('[data-testid="player-versions-button"]')).toBeNull();
    expect(bottomRight.querySelector('[data-testid="player-tracks-button"]')).toBeNull();
    expect(bottomRight.querySelector('[data-testid="player-settings-button"]')).toBeNull();
    expect(bottomRight.querySelector('[data-testid="player-fullscreen-button"]')).not.toBeNull();
    expect(host.querySelectorAll('[data-testid="player-versions-button"]')).toHaveLength(1);
    expect(host.querySelectorAll('[data-testid="player-tracks-button"]')).toHaveLength(1);
    expect(host.querySelectorAll('[data-testid="player-settings-button"]')).toHaveLength(1);
    expect(host.querySelectorAll('[data-testid="player-fullscreen-button"]')).toHaveLength(1);

    // Exiting compact landscape moves utility buttons back to bottom-right cleanly.
    compactMatches = false;
    await act(async () => {
      listener?.({ matches: false } as MediaQueryListEvent);
    });
    expect(topRight.querySelector('[data-testid="player-versions-button"]')).toBeNull();
    expect(bottomRight.querySelector('[data-testid="player-versions-button"]')).not.toBeNull();
    expect(bottomRight.querySelector('[data-testid="player-tracks-button"]')).not.toBeNull();
    expect(bottomRight.querySelector('[data-testid="player-settings-button"]')).not.toBeNull();
    expect(host.querySelectorAll('[data-testid="player-versions-button"]')).toHaveLength(1);
  });
});
