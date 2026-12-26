// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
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
import { PlayerSettingsMenu } from "../components/player/PlayerSettingsMenu.tsx";
import { StatsForNerdsPopover } from "../components/player/StatsForNerdsPopover.tsx";
import { TrackPickerPopover } from "../components/player/TrackPickerPopover.tsx";
import { WatchTogetherPopover } from "../components/player/WatchTogetherPopover.tsx";
import * as assRenderer from "../player/assRenderer.ts";
import { Html5PlaybackEngine } from "../player/engine/Html5PlaybackEngine.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const SRC_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

const media: CanonicalMedia = {
  ref: { canonicalId: "anime-m19", domain: "MEDIA_DOMAIN_ANIME" },
  metadata: {
    domain: "MEDIA_DOMAIN_ANIME",
    titles: [{ language: "en", value: "Frieren: Beyond Journey's End" }],
  },
};

const episode: EpisodeMetadata = {
  episodeRef: {
    canonicalMediaId: "anime-m19",
    canonicalEpisodeId: "ep-1",
    seasonNumber: 1,
    episodeNumber: 1,
  },
  titles: [{ language: "en", value: "The Journey's End" }],
};

function makePlayback(
  overrides: Partial<ResolvePlaybackResponse> = {},
): ResolvePlaybackResponse {
  return {
    selectedOptionId: "opt-m19",
    primaryStream: {
      sessionId: "sess-m19",
      streamUrl: "https://media.example.org/m19.mp4",
      deliveryMode: "DELIVERY_MODE_DIRECT_STREAM",
      container: "mp4",
      videoCodec: "h264",
      audioCodec: "aac",
      width: 1920,
      height: 1080,
    },
    subtitles: [
      {
        trackId: "sub-ass-1",
        language: "en",
        label: "English (ASS)",
        format: "ass",
        url: "https://media.example.org/media/subtitles/m19.ass",
      },
    ],
    ...overrides,
  };
}

describe("M19 progressive subtitle convergence, PiP isolation, popover pointer containment & HUD polish", () => {
  let host: HTMLDivElement;
  let root: Root;
  let client: SuyoriConnectClient;
  const origPipDescriptor = Object.getOwnPropertyDescriptor(
    document,
    "pictureInPictureEnabled",
  );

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
    if (origPipDescriptor) {
      Object.defineProperty(document, "pictureInPictureEnabled", origPipDescriptor);
    } else {
      Reflect.deleteProperty(document, "pictureInPictureEnabled");
    }
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  });

  it("polls progressive ASS subtitles at 1000ms for the first 5 polls, then 2500ms, updating ASS content in place", async () => {
    vi.useFakeTimers();
    const updateTrackContent = vi.fn(async () => {});
    const setDelaySeconds = vi.fn();
    const mountAssSpy = vi
      .spyOn(assRenderer, "mountAss")
      .mockResolvedValue({ setDelaySeconds, updateTrackContent });

    let fetchCount = 0;
    const fetchMock = vi.fn(async () => {
      fetchCount += 1;
      const complete = fetchCount >= 7 ? "true" : "false";
      const body =
        fetchCount === 1
          ? "[Script Info]\n[Events]\nDialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,Line 1"
          : `[Script Info]\n[Events]\nDialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,Line ${fetchCount}`;
      return new Response(body, {
        status: 200,
        headers: { "X-Suyori-Subtitle-Complete": complete },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(client.playback, "resolvePlayback").mockResolvedValue(
      makePlayback(),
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
      await vi.advanceTimersByTimeAsync(0);
    });

    // Initial fetch (#1) mounts ASS once.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mountAssSpy).toHaveBeenCalledTimes(1);
    expect(updateTrackContent).not.toHaveBeenCalled();

    // First 5 progressive polls run at 1000ms intervals (fetches #2 through #6).
    for (let poll = 1; poll <= 5; poll += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(999);
      });
      expect(fetchMock).toHaveBeenCalledTimes(poll);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(fetchMock).toHaveBeenCalledTimes(poll + 1);
    }
    expect(mountAssSpy).toHaveBeenCalledTimes(1);
    expect(updateTrackContent).toHaveBeenCalledTimes(5);

    // Poll #6 switches to 2500ms interval (not triggered at 1000ms or 2499ms).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(6);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_499);
    });
    expect(fetchMock).toHaveBeenCalledTimes(6);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    // Fetch #7 returns X-Suyori-Subtitle-Complete: true and updates ASS in place.
    expect(fetchMock).toHaveBeenCalledTimes(7);
    expect(updateTrackContent).toHaveBeenCalledTimes(6);
    expect(updateTrackContent).toHaveBeenLastCalledWith(
      expect.stringContaining("Line 7"),
    );

    // No further polling once complete.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(7);
  });

  it("sets disablePictureInPicture on <video> when W3C PiP is unsupported or while any popover/modal is open, and clears it otherwise", async () => {
    vi.spyOn(client.playback, "resolvePlayback").mockResolvedValue(
      makePlayback({ subtitles: [] }),
    );

    // Case 1: Firefox / unsupported W3C PiP -> disablePictureInPicture is ALWAYS set.
    Object.defineProperty(document, "pictureInPictureEnabled", {
      configurable: true,
      value: false,
    });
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
    const video1 = host.querySelector<HTMLVideoElement>(
      '[data-testid="player-video"]',
    )!;
    expect(video1.hasAttribute("disablepictureinpicture")).toBe(true);
    expect(host.querySelector('[data-testid="player-pip-button"]')).toBeNull();

    // Case 2: Chromium/Safari (W3C PiP supported) -> false when closed, true when popover or modal opens.
    Object.defineProperty(document, "pictureInPictureEnabled", {
      configurable: true,
      value: true,
    });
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
    const video2 = host.querySelector<HTMLVideoElement>(
      '[data-testid="player-video"]',
    )!;
    expect(video2.hasAttribute("disablepictureinpicture")).toBe(false);
    expect(
      host.querySelector('[data-testid="player-pip-button"]'),
    ).not.toBeNull();

    // Open Track Picker -> disablePictureInPicture becomes true and stage marks data-popover-open="true".
    const stage2 = host.querySelector<HTMLElement>('[data-testid="cinema-player"]')!;
    expect(stage2.getAttribute("data-popover-open")).toBe("false");
    await act(async () => {
      host
        .querySelector<HTMLButtonElement>('[data-testid="player-tracks-button"]')!
        .click();
    });
    expect(
      host.querySelector('[data-testid="track-picker-popover"]'),
    ).not.toBeNull();
    expect(video2.hasAttribute("disablepictureinpicture")).toBe(true);
    expect(stage2.getAttribute("data-popover-open")).toBe("true");

    // Close Track Picker -> disablePictureInPicture and data-popover-open return to false.
    await act(async () => {
      host
        .querySelector<HTMLButtonElement>('button[aria-label="Close tracks"]')!
        .click();
    });
    expect(
      host.querySelector('[data-testid="track-picker-popover"]'),
    ).toBeNull();
    expect(video2.hasAttribute("disablepictureinpicture")).toBe(false);
    expect(stage2.getAttribute("data-popover-open")).toBe("false");

    // Open Settings popover -> true; close -> false.
    await act(async () => {
      host
        .querySelector<HTMLButtonElement>('[data-testid="player-settings-button"]')!
        .click();
    });
    expect(video2.hasAttribute("disablepictureinpicture")).toBe(true);
    await act(async () => {
      host
        .querySelector<HTMLButtonElement>('button[aria-label="Close settings"]')!
        .click();
    });
    expect(video2.hasAttribute("disablepictureinpicture")).toBe(false);

    // Open Versions modal -> true; close -> false.
    await act(async () => {
      host
        .querySelector<HTMLButtonElement>('[data-testid="player-versions-button"]')!
        .click();
    });
    expect(video2.hasAttribute("disablepictureinpicture")).toBe(true);

    // External modal open also sets disablePictureInPicture.
    await act(async () => {
      root.render(
        <PlayerView
          client={client}
          profileId="p1"
          media={media}
          episode={episode}
          launchId={1}
          externalModalOpen
        />,
      );
    });
    expect(video2.hasAttribute("disablepictureinpicture")).toBe(true);
  });

  it("stops pointerdown, pointerup, and click propagation on all four player popovers", async () => {
    const stageDown = vi.fn();
    const stageUp = vi.fn();
    const stageClick = vi.fn();
    const engine = new Html5PlaybackEngine();

    await act(async () => {
      root.render(
        <div
          onPointerDown={stageDown}
          onPointerUp={stageUp}
          onClick={stageClick}
        >
          <TrackPickerPopover
            subtitles={[]}
            selectedSubtitleId=""
            onSelectSubtitle={vi.fn()}
            assStyling
            onToggleAssStyling={vi.fn()}
            subtitleDelay={0}
            onChangeSubtitleDelay={vi.fn()}
            audioTracks={[]}
            onSelectAudioTrack={vi.fn()}
            onOpenVersions={vi.fn()}
            onClose={vi.fn()}
          />
          <PlayerSettingsMenu
            playbackRate={1}
            onChangePlaybackRate={vi.fn()}
            autoNext
            onToggleAutoNext={vi.fn()}
            autoSkipIntro={false}
            onToggleAutoSkipIntro={vi.fn()}
            autoSkipOutro={false}
            onToggleAutoSkipOutro={vi.fn()}
            assStyling
            onToggleAssStyling={vi.fn()}
            subtitleDelay={0}
            onChangeSubtitleDelay={vi.fn()}
            showStats={false}
            onToggleStats={vi.fn()}
            onOpenWatchTogether={vi.fn()}
            onClose={vi.fn()}
          />
          <WatchTogetherPopover
            open
            client={client}
            profileId="p1"
            canonicalMediaId="anime-m19"
            canonicalEpisodeId="ep-1"
            engine={engine}
            onRoomChange={vi.fn()}
            onClose={vi.fn()}
          />
          <StatsForNerdsPopover
            playback={makePlayback()}
            demuxed={false}
            assActive
            bufferedAheadSeconds={10}
            currentTime={5}
            duration={120}
            playbackRate={1}
            onClose={vi.fn()}
          />
        </div>,
      );
    });

    const popovers = [
      host.querySelector<HTMLElement>('[data-testid="track-picker-popover"]')!,
      host.querySelector<HTMLElement>('[data-testid="player-settings-menu"]')!,
      host.querySelector<HTMLElement>('[data-testid="watch-together-popover"]')!,
      host.querySelector<HTMLElement>('[data-testid="stats-for-nerds"]')!,
    ];

    for (const popover of popovers) {
      expect(popover).not.toBeNull();
      const closeBtn = popover.querySelector<HTMLButtonElement>(
        'button[aria-label^="Close"]',
      )!;
      expect(closeBtn).not.toBeNull();
      await act(async () => {
        closeBtn.dispatchEvent(
          new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }),
        );
        closeBtn.dispatchEvent(
          new PointerEvent("pointerup", { bubbles: true, pointerType: "mouse" }),
        );
        closeBtn.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
    }

    expect(stageDown).not.toHaveBeenCalled();
    expect(stageUp).not.toHaveBeenCalled();
    expect(stageClick).not.toHaveBeenCalled();
    engine.destroy();
  });

  it("keeps suppress-bottom-play during coarse HUD fade-out and styles coarse landscape .up-next-dismiss & frosted .hud-back-btn", async () => {
    vi.useFakeTimers();
    vi.spyOn(client.playback, "resolvePlayback").mockResolvedValue(
      makePlayback({ subtitles: [] }),
    );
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
    const hud = host.querySelector<HTMLElement>('[data-testid="cinema-hud"]')!;
    const video = host.querySelector<HTMLVideoElement>('[data-testid="player-video"]')!;
    Object.defineProperties(video, {
      duration: { configurable: true, value: 1426 },
      paused: { configurable: true, writable: true, value: false },
    });

    await act(async () => {
      video.dispatchEvent(new Event("loadedmetadata"));
      video.currentTime = 45;
      video.dispatchEvent(new Event("timeupdate"));
      video.dispatchEvent(new Event("playing"));
    });

    // While HUD is visible on touch device, both has-center-transport and suppress-bottom-play are active.
    expect(stage.getAttribute("data-hud-visible")).toBe("true");
    expect(hud.classList.contains("suppress-bottom-play")).toBe(true);

    // After auto-hide hides the HUD, suppress-bottom-play stays set so the bottom play button never flashes during fade-out.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_500);
    });
    expect(stage.getAttribute("data-hud-visible")).toBe("false");
    expect(hud.classList.contains("suppress-bottom-play")).toBe(true);

    // Verify CSS polish rules for coarse landscape .up-next-dismiss (>= 44x44) and frosted .hud-back-btn in max-height: 500px.
    const playbackCss = readFileSync(
      path.join(SRC_ROOT, "styles/playback.css"),
      "utf8",
    );
    const timelineCss = readFileSync(
      path.join(SRC_ROOT, "styles/player-timeline.css"),
      "utf8",
    );
    expect(playbackCss).toContain(".cinema-hud.suppress-bottom-play .hud-play-btn");
    expect(playbackCss).not.toContain("height: calc(100% - 94px)");
    expect(playbackCss).toMatch(/\.cinema-scrims\s*\{[\s\S]*?z-index:\s*2;/);
    expect(playbackCss).toMatch(/\.ass-overlay\s*\{[\s\S]*?z-index:\s*3;/);
    expect(playbackCss).toMatch(/\.cinema-hud\s*\{[\s\S]*?z-index:\s*10;/);
    expect(playbackCss).toMatch(
      /@media\s*\(orientation:\s*landscape\)\s*and\s*\(max-height:\s*500px\)[\s\S]*?\.cinema-player\[data-hud-visible="true"\]\s+\.ass-overlay[\s\S]*?top:\s*56px\s*!important;[\s\S]*?bottom:\s*72px\s*!important;[\s\S]*?height:\s*calc\(100%\s*-\s*128px\)\s*!important;/,
    );
    expect(playbackCss).toMatch(
      /@media\s*\(orientation:\s*landscape\)\s*and\s*\(min-height:\s*501px\)[\s\S]*?\.cinema-player\[data-hud-visible="true"\]\s+\.ass-overlay[\s\S]*?top:\s*56px\s*!important;[\s\S]*?bottom:\s*96px\s*!important;[\s\S]*?height:\s*calc\(100%\s*-\s*152px\)\s*!important;[\s\S]*?\.cinema-player\[data-hud-visible="true"\]\[data-popover-open="true"\]\s+\.ass-overlay[\s\S]*?right:\s*calc\(332px/,
    );
    expect(host.querySelector('[data-testid="cinema-scrims"]')).not.toBeNull();
    expect(hud.querySelector(".cinema-scrim-top")).toBeNull();
    expect(playbackCss).toMatch(
      /@media\s*\(max-height:\s*500px\)[\s\S]*\.hud-back-btn,\s*\n\s*\.cinema-hud-top-right\s+\.hud-icon-btn\s*\{[\s\S]*backdrop-filter:\s*blur\(var\(--suyori-blur-frosted\)\);/,
    );
    expect(timelineCss).toMatch(
      /@media\s*\(max-width:\s*767px\),\s*\(hover:\s*none\),\s*\(pointer:\s*coarse\)[\s\S]*?\.up-next-dismiss\s*\{[\s\S]*?min-width:\s*var\(--suyori-min-touch\);[\s\S]*?min-height:\s*var\(--suyori-min-touch\);/,
    );
  });

  it("renders SDH instead of HI in TrackPickerPopover and omits duplicate SDH when label already mentions (CC) or SDH", async () => {
    await act(async () => {
      root.render(
        <TrackPickerPopover
          subtitles={[
            {
              trackId: "s1",
              language: "en",
              label: "English",
              format: "ass",
              hearingImpaired: true,
            },
            {
              trackId: "s2",
              language: "ja",
              label: "Japanese (CC)",
              format: "vtt",
              hearingImpaired: true,
            },
            {
              trackId: "s3",
              language: "en",
              label: "English SDH",
              format: "srt",
              hearingImpaired: true,
            },
          ]}
          selectedSubtitleId="s1"
          onSelectSubtitle={vi.fn()}
          assStyling
          onToggleAssStyling={vi.fn()}
          subtitleDelay={0}
          onChangeSubtitleDelay={vi.fn()}
          audioTracks={[]}
          onSelectAudioTrack={vi.fn()}
          onOpenVersions={vi.fn()}
          onClose={vi.fn()}
        />,
      );
    });

    const metas = Array.from(
      host.querySelectorAll('[data-testid="subtitle-option-item"] .popover-item-meta'),
    ).map((el) => el.textContent);
    expect(metas).toEqual(["EN · ASS · SDH", "JA · VTT", "EN · SRT"]);
  });
});
