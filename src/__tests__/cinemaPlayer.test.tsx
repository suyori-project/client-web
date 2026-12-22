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
});
