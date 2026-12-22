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
import { browser, first } from "./browser.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const media: CanonicalMedia = {
  ref: { canonicalId: "show-1", domain: "MEDIA_DOMAIN_ANIME" },
  metadata: {
    domain: "MEDIA_DOMAIN_ANIME",
    titles: [{ language: "en", value: "Frieren" }],
  },
};

const ep1: EpisodeMetadata = {
  episodeRef: {
    canonicalMediaId: "show-1",
    canonicalEpisodeId: "ep-1",
    seasonNumber: 1,
    episodeNumber: 1,
  },
  titles: [{ language: "en", value: "The Journey's End" }],
};

const ep2: EpisodeMetadata = {
  episodeRef: {
    canonicalMediaId: "show-1",
    canonicalEpisodeId: "ep-2",
    seasonNumber: 1,
    episodeNumber: 2,
  },
  titles: [{ language: "en", value: "It Didn't Have to Be Magic" }],
};

const basePlayback: ResolvePlaybackResponse = {
  primaryStream: {
    sessionId: "sess-1",
    streamUrl: "https://media.example.org/ep1.mp4",
    deliveryMode: "DELIVERY_MODE_DIRECT_STREAM",
    container: "mp4",
    videoCodec: "h264",
    audioCodec: "aac",
    width: 1920,
    height: 1080,
  },
  selectedOptionId: "opt-1",
  subtitles: [
    {
      trackId: "sub-en",
      language: "en",
      label: "English",
      format: "vtt",
    },
  ],
  segments: [
    { kind: "MEDIA_SEGMENT_KIND_INTRO", startSeconds: 10, endSeconds: 90 },
    { kind: "MEDIA_SEGMENT_KIND_OUTRO", startSeconds: 200, endSeconds: 240 },
  ],
  chapters: [
    { title: "Opening", startSeconds: 10, endSeconds: 90 },
    { title: "Story", startSeconds: 90, endSeconds: 200 },
  ],
  trace: {
    traceId: "trace-abc",
    selectedMode: "DELIVERY_MODE_DIRECT_STREAM",
    selectedSourcePluginId: "source_demo",
    decisions: [
      { step: "rank", candidateId: "opt-1", outcome: "selected", reason: "best match" },
    ],
  },
};

function key(k: string, extra: KeyboardEventInit = {}) {
  window.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, ...extra }));
}

describe("Cinema Player HUD, shortcuts, failover & diagnostics", () => {
  let host: HTMLDivElement;
  let root: Root;
  let client: SuyoriConnectClient;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    client = new SuyoriConnectClient();
    vi.spyOn(client.playback, "stopPlaybackSession").mockResolvedValue({ released: true });
    vi.spyOn(client.playback, "listPlaybackOptions").mockResolvedValue({ options: [] });
    vi.spyOn(client.playback, "fetchSubtitle").mockResolvedValue({
      format: "vtt",
      payload: btoa("WEBVTT\n\n00:00:01.000 --> 00:00:05.000\nHello world"),
    });
  });

  afterEach(async () => {
    vi.useRealTimers();
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  });

  const renderPlayer = async (props: Partial<Parameters<typeof PlayerView>[0]> = {}) => {
    await act(async () => {
      root.render(
        <PlayerView
          client={client}
          profileId="p-1"
          media={media}
          episode={ep1}
          nextEpisode={ep2}
          onSelectEpisode={vi.fn()}
          onBack={vi.fn()}
          {...props}
        />,
      );
    });
  };

  it("renders edge-to-edge without native controls or exposed diagnostics, and hides Stats for Nerds by default", async () => {
    vi.spyOn(client.playback, "resolvePlayback").mockResolvedValueOnce(basePlayback);
    await renderPlayer();

    const video = host.querySelector("video")!;
    expect(video.hasAttribute("controls")).toBe(false);
    expect(host.textContent).not.toContain("Renderer:");
    expect(host.textContent).not.toContain("Inspect FallbackTrace");
    expect(host.textContent).not.toContain("DELIVERY_MODE_");
    expect(host.querySelector('[data-testid="stats-for-nerds"]')).toBeNull();

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="player-settings-button"]')!.click();
    });
    expect(host.querySelector('[data-testid="player-settings-menu"]')).not.toBeNull();

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="toggle-stats-for-nerds"]')!.click();
    });
    const stats = host.querySelector('[data-testid="stats-for-nerds"]')!;
    expect(stats.textContent).toContain("trace-abc");
    expect(stats.textContent).toContain("Direct Stream");
    expect(stats.textContent).toContain("sess-1");
  });

  it("auto-hides HUD after 2.8s while playing and reveals on pointer move", async () => {
    vi.useFakeTimers();
    vi.spyOn(client.playback, "resolvePlayback").mockResolvedValueOnce(basePlayback);
    await renderPlayer();
    const video = host.querySelector("video")!;
    const player = host.querySelector('[data-testid="cinema-player"]')!;

    await act(async () => {
      Object.defineProperty(video, "paused", { configurable: true, value: false });
      video.dispatchEvent(new Event("playing"));
    });
    expect(player.getAttribute("data-hud-visible")).toBe("true");

    await act(async () => {
      vi.advanceTimersByTime(2900);
    });
    expect(player.getAttribute("data-hud-visible")).toBe("false");
    expect(player.classList.contains("hud-hidden")).toBe(true);

    await act(async () => {
      player.dispatchEvent(new PointerEvent("pointermove", { bubbles: true }));
    });
    expect(player.getAttribute("data-hud-visible")).toBe("true");
  });

  it("supports keyboard shortcuts (K, ArrowRight, M, C, S, I, Esc)", async () => {
    vi.spyOn(client.playback, "resolvePlayback").mockResolvedValueOnce(basePlayback);
    const onBack = vi.fn();
    await renderPlayer({ onBack });
    const video = host.querySelector("video")!;
    Object.defineProperty(video, "duration", { configurable: true, value: 240 });
    Object.defineProperty(video, "paused", { configurable: true, value: true });
    const playSpy = vi.spyOn(video, "play").mockResolvedValue();

    await act(async () => key("k"));
    expect(playSpy).toHaveBeenCalledOnce();

    video.currentTime = 20;
    await act(async () => video.dispatchEvent(new Event("timeupdate")));
    await act(async () => key("ArrowRight"));
    expect(video.currentTime).toBe(30);

    await act(async () => key("m"));
    expect(video.muted).toBe(true);

    await act(async () => key("s"));
    expect(video.currentTime).toBe(90);

    await act(async () => key("c"));
    await act(async () => key("i"));
    expect(host.querySelector('[data-testid="stats-for-nerds"]')).not.toBeNull();

    // Esc closes Stats for Nerds first, then calls onBack on second press.
    await act(async () => key("Escape"));
    expect(host.querySelector('[data-testid="stats-for-nerds"]')).toBeNull();
    expect(onBack).not.toHaveBeenCalled();

    await act(async () => key("Escape"));
    expect(onBack).toHaveBeenCalledOnce();
  });

  it("shows Up Next card near episode end and triggers automatic failover toast on error", async () => {
    const failoverPlayback: ResolvePlaybackResponse = {
      ...basePlayback,
      primaryStream: {
        ...basePlayback.primaryStream!,
        sessionId: "sess-failover",
        streamUrl: "https://media.example.org/backup.mp4",
      },
      selectedOptionId: "opt-2",
    };
    const onToast = vi.fn();
    const onSelectEpisode = vi.fn();
    vi.spyOn(client.playback, "resolvePlayback").mockResolvedValueOnce(basePlayback);
    const reportFail = vi
      .spyOn(client.playback, "reportPlaybackFailure")
      .mockResolvedValueOnce({ playback: failoverPlayback });

    await renderPlayer({ onToast, onSelectEpisode });
    const video = host.querySelector("video")!;
    Object.defineProperty(video, "duration", { configurable: true, value: 240 });
    await act(async () => video.dispatchEvent(new Event("durationchange")));
    video.currentTime = 220;
    await act(async () => video.dispatchEvent(new Event("timeupdate")));

    const upNext = host.querySelector('[data-testid="up-next-card"]');
    expect(upNext).not.toBeNull();
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="up-next-play"]')!.click();
    });
    expect(onSelectEpisode).toHaveBeenCalledWith(ep2);

    Object.defineProperty(video, "error", {
      configurable: true,
      value: { code: 3, message: "decode error" },
    });
    await act(async () => {
      video.dispatchEvent(new Event("error"));
    });
    expect(reportFail).toHaveBeenCalledWith(
      expect.objectContaining({
        profileId: "p-1",
        playbackSessionId: "sess-1",
        reason: "PLAYBACK_FAILURE_REASON_DECODE",
        excludeOptionIds: ["opt-1"],
      }),
      expect.any(AbortSignal),
    );
    expect(onToast).toHaveBeenCalledWith("Switched stream");
    expect(video.getAttribute("src")).toContain("backup.mp4");
  });

  it("displays non-blocking Cache & Play progress indicator and allows cancel", async () => {
    vi.useFakeTimers();
    vi.spyOn(client.playback, "resolvePlayback").mockResolvedValueOnce({
      acquisitionSessionId: "acq-1",
      cacheProgress: {
        state: "CACHE_STATE_CACHING",
        progressPercent: 42,
        retryAfterSeconds: 5,
      },
    });
    await renderPlayer();
    const pill = host.querySelector('[data-testid="cache-progress-pill"]');
    expect(pill).not.toBeNull();
    expect(pill!.textContent).toContain("42%");

    await act(async () => {
      pill!.querySelector<HTMLButtonElement>("button")!.click();
    });
    expect(client.playback.stopPlaybackSession).toHaveBeenCalledWith({
      profileId: "p-1",
      playbackSessionId: "acq-1",
    });
    expect(host.querySelector('[data-testid="cache-progress-pill"]')).toBeNull();
  });

  it("does not toggle play/pause when clicking inside the Versions modal and ignores Ctrl+C / Space on buttons", async () => {
    vi.spyOn(client.playback, "resolvePlayback").mockResolvedValueOnce(basePlayback);
    await renderPlayer();
    const video = host.querySelector("video")!;
    Object.defineProperty(video, "paused", { configurable: true, value: true });
    const playSpy = vi.spyOn(video, "play").mockResolvedValue();

    // Space on a focused button must not trigger global player toggle.
    const settingsBtn = host.querySelector<HTMLButtonElement>('[data-testid="player-settings-button"]')!;
    settingsBtn.focus();
    await act(async () => {
      settingsBtn.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    });
    expect(playSpy).not.toHaveBeenCalled();

    // Ctrl+C must not toggle subtitles.
    await act(async () => key("c", { ctrlKey: true }));

    // Open Versions modal and click inside its backdrop/surface; video must not toggle play.
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="player-versions-button"]')!.click();
    });
    const dialog = host.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog).not.toBeNull();
    await act(async () => dialog.click());
    expect(playSpy).not.toHaveBeenCalled();
  });

  it("honors in-player 'From the start' even after resumePositionSeconds updates, and preserves paused state", async () => {
    const secondPlayback: ResolvePlaybackResponse = {
      ...basePlayback,
      primaryStream: {
        ...basePlayback.primaryStream!,
        sessionId: "sess-2",
        streamUrl: "https://media.example.org/ep1-alt.mp4",
      },
      selectedOptionId: "opt-2",
    };
    vi.spyOn(client.playback, "resolvePlayback")
      .mockResolvedValueOnce(basePlayback)
      .mockResolvedValueOnce(secondPlayback);
    vi.spyOn(client.playback, "listPlaybackOptions").mockResolvedValue({
      options: [
        { optionId: "opt-1", releaseTitle: "Release 1", availability: "AVAILABILITY_STATE_INSTANT_CACHED" },
        { optionId: "opt-2", releaseTitle: "Release 2", availability: "AVAILABILITY_STATE_INSTANT_CACHED" },
      ],
    });

    await renderPlayer({ resumePositionSeconds: 0 });
    const video = host.querySelector("video")!;
    Object.defineProperty(video, "duration", { configurable: true, value: 240 });
    Object.defineProperty(video, "paused", { configurable: true, value: true });
    const playSpy = vi.spyOn(video, "play").mockResolvedValue();

    // Initial loadedmetadata auto-plays once, then user seeks to 55s and pauses.
    await act(async () => video.dispatchEvent(new Event("loadedmetadata")));
    expect(playSpy).toHaveBeenCalledOnce();
    playSpy.mockClear();

    video.currentTime = 55;
    await act(async () => video.dispatchEvent(new Event("timeupdate")));
    // Simulate live progress tick updating resumePositionSeconds prop from App.
    await renderPlayer({ resumePositionSeconds: 55 });

    // Open in-player Versions, pick "From the start", select Release 2.
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="player-versions-button"]')!.click();
    });
    const startBtn = Array.from(host.querySelectorAll<HTMLButtonElement>("button"))
      .find((b) => b.textContent === "From the start")!;
    await act(async () => startBtn.click());
    const rows = host.querySelectorAll<HTMLButtonElement>('[data-testid="stream-option-row"]');
    await act(async () => rows[1]!.click());

    // Simulate second stream loading metadata while paused.
    video.currentTime = 55;
    await act(async () => video.dispatchEvent(new Event("loadedmetadata")));
    expect(video.currentTime).toBe(0);
    expect(playSpy).not.toHaveBeenCalled();
  });

  it("keeps shortcuts and Escape working after focusing range sliders, switches, and popover inputs", async () => {
    vi.spyOn(client.playback, "resolvePlayback").mockResolvedValueOnce(basePlayback);
    await renderPlayer();
    const video = host.querySelector("video")!;
    Object.defineProperty(video, "duration", { configurable: true, value: 240 });
    Object.defineProperty(video, "paused", { configurable: true, value: true });
    const playSpy = vi.spyOn(video, "play").mockResolvedValue();

    // Focus scrub bar (<input type="range">): Space/M still work; ArrowRight yields to native slider.
    const timeline = host.querySelector<HTMLInputElement>('[data-testid="player-timeline"]')!;
    await act(async () => {
      timeline.focus();
      timeline.dispatchEvent(new KeyboardEvent("keydown", { key: "m", bubbles: true }));
    });
    expect(video.muted).toBe(true);
    await act(async () => {
      timeline.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    });
    expect(playSpy).toHaveBeenCalledOnce();

    // Focus Watch Together text input: Escape still closes the popover cleanly.
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="player-wt-button"]')!.click();
    });
    const roomInput = host.querySelector<HTMLInputElement>('[data-testid="room-input"]')!;
    expect(roomInput).not.toBeNull();
    await act(async () => {
      roomInput.focus();
      roomInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(host.querySelector('[data-testid="watch-together-popover"]')).toBeNull();
  });

  it("suppresses player hotkeys when an external modal is open behind PlayerView", async () => {
    vi.spyOn(client.playback, "resolvePlayback").mockResolvedValueOnce(basePlayback);
    await renderPlayer({ externalModalOpen: true });
    const video = host.querySelector("video")!;
    Object.defineProperty(video, "paused", { configurable: true, value: true });
    const playSpy = vi.spyOn(video, "play").mockResolvedValue();

    await act(async () => key("k"));
    await act(async () => key("m"));
    await act(async () => key("v"));
    expect(playSpy).not.toHaveBeenCalled();
    expect(video.muted).toBe(false);
    expect(host.querySelector('[role="dialog"]')).toBeNull();
  });
});

describe("App-level Escape layering in Cinema Player", () => {
  const ui = browser();

  beforeEach(() => {
    ui.rpc.mockImplementation((name) => {
      switch (name) {
        case "GetLayout":
          return { shelves: [{ shelfId: "featured", items: [media] }] };
        case "GetMedia":
          return { media, episodes: [ep1, ep2] };
        case "ResolvePlayback":
          return basePlayback;
        case "ListPlaybackOptions":
          return { options: [] };
        case "StopPlaybackSession":
          return { released: true };
      }
    });
  });

  it("closes Stats for Nerds and popovers on Esc before leaving the player, and ignores / and Ctrl+K", async () => {
    await ui.open();
    await ui.click("media-card");
    await ui.click("detail-play-button");
    expect(ui.find('[data-testid="cinema-player"]')).not.toBeNull();

    // `/` and Ctrl+K must not jump to Discover while in the player.
    await act(async () => key("/"));
    await act(async () => key("k", { ctrlKey: true }));
    expect(ui.find('[data-testid="cinema-player"]')).not.toBeNull();

    // Open Stats for Nerds via I; first Esc closes Stats without leaving player.
    await act(async () => key("i"));
    expect(ui.find('[data-testid="stats-for-nerds"]')).not.toBeNull();
    await act(async () => key("Escape"));
    expect(ui.find('[data-testid="stats-for-nerds"]')).toBeNull();
    expect(ui.find('[data-testid="cinema-player"]')).not.toBeNull();

    // Open Settings popover; Esc closes popover without leaving player.
    await ui.click("player-settings-button");
    expect(ui.find('[data-testid="player-settings-menu"]')).not.toBeNull();
    await act(async () => key("Escape"));
    expect(ui.find('[data-testid="player-settings-menu"]')).toBeNull();
    expect(ui.find('[data-testid="cinema-player"]')).not.toBeNull();

    // Final Esc returns to Title Details.
    await act(async () => key("Escape"));
    expect(ui.find('[data-testid="cinema-player"]')).toBeNull();
    expect(ui.find('[data-testid="detail-play-button"]')).not.toBeNull();
    expect(first.profileId).toBeTruthy();
  });
});
