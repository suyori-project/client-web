// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SuyoriConnectClient } from "../api/connectClient.ts";
import { DiscoverView } from "../components/browse/DiscoverView.tsx";
import { HeroSpotlight } from "../components/browse/HeroSpotlight.tsx";
import { LoginView } from "../components/LoginView.tsx";
import { EpisodeGrid } from "../components/detail/EpisodeGrid.tsx";
import { InlineLibraryBar } from "../components/detail/InlineLibraryBar.tsx";
import { StreamSelectorModal } from "../components/player/StreamSelectorModal.tsx";
import { humanizePluginId, primaryTitle } from "../ui/mediaHelpers.ts";
import { browser, first } from "./browser.tsx";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

describe("M8 redesign surfaces & contracts", () => {
  const ui = browser();

  it("opens StreamSelectorModal instead of auto-playing when STREAM_SELECTION_MODE_ALWAYS_CHOOSE is set", async () => {
    ui.account.profiles = [
      {
        ...first,
        playbackPreferences: {
          preferredAudioLanguages: ["ja"],
          preferredSubtitleLanguages: ["en"],
          autoSkipIntro: false,
          autoSkipOutro: false,
          preferOriginalAudio: true,
          streamSelectionMode: "STREAM_SELECTION_MODE_ALWAYS_CHOOSE",
        },
      },
    ];
    const anime = {
      ref: { canonicalId: "frieren", domain: "MEDIA_DOMAIN_ANIME" as const },
      metadata: {
        titles: [{ language: "en", value: "Frieren" }],
        totalEpisodes: 28,
      },
    };
    const ep1 = {
      episodeRef: {
        canonicalMediaId: "frieren",
        canonicalEpisodeId: "ep-1",
        episodeNumber: 1,
      },
      titles: [{ language: "en", value: "The Journey's End" }],
    };

    ui.rpc.mockImplementation((method) => {
      if (method === "GetLayout") {
        return { shelves: [{ shelfId: "home", title: "Trending", items: [anime] }] };
      }
      if (method === "GetMedia") {
        return { media: anime, episodes: [ep1] };
      }
      if (method === "ListPlaybackOptions") {
        return {
          options: [
            {
              optionId: "opt-1",
              releaseTitle: "[Group] Frieren - 01 [1080p HEVC].mkv",
              height: 1080,
              videoCodec: "hevc",
              bitDepth: 10,
              availability: "AVAILABILITY_STATE_INSTANT_CACHED",
              predictedMode: "DELIVERY_MODE_DIRECT_STREAM",
              sizeBytes: "1450000000",
            },
          ],
        };
      }
    });

    await ui.open();
    await ui.click("media-card");
    expect(ui.calls("ResolvePlayback")).toHaveLength(0);
    await ui.click("detail-play-button");
    expect(ui.calls("ResolvePlayback")).toHaveLength(0);
    expect(ui.calls("ListPlaybackOptions")).toHaveLength(1);
    expect(ui.calls("ListPlaybackOptions")[0]).toMatchObject({
      canonicalMediaId: "frieren",
      canonicalEpisodeId: "ep-1",
    });
    expect(ui.all('[data-testid="stream-option-row"]')).toHaveLength(1);
  });

  it("resolves episode context before opening StreamSelectorModal when ALWAYS_CHOOSE is triggered from Home Hero", async () => {
    ui.account.profiles = [
      {
        ...first,
        playbackPreferences: {
          preferredAudioLanguages: ["ja"],
          preferredSubtitleLanguages: ["en"],
          autoSkipIntro: false,
          autoSkipOutro: false,
          preferOriginalAudio: true,
          streamSelectionMode: "STREAM_SELECTION_MODE_ALWAYS_CHOOSE",
        },
      },
    ];
    const anime = {
      ref: { canonicalId: "frieren", domain: "MEDIA_DOMAIN_ANIME" as const },
      metadata: {
        titles: [{ language: "en", value: "Frieren" }],
        totalEpisodes: 28,
      },
      profileEntry: {
        profileId: first.profileId,
        status: "WATCH_STATUS_WATCHING" as const,
        progressCount: 1,
      },
    };
    const episodes = [1, 2].map((n) => ({
      episodeRef: {
        canonicalMediaId: "frieren",
        canonicalEpisodeId: `ep-${n}`,
        episodeNumber: n,
      },
      titles: [{ language: "en", value: `Ep ${n}` }],
    }));
    ui.rpc.mockImplementation((method) => {
      if (method === "GetLayout") {
        return { shelves: [{ shelfId: "home", title: "Trending", items: [anime] }] };
      }
      if (method === "GetMedia") return { media: anime, episodes };
      if (method === "ListPlaybackOptions") {
        return { options: [{ optionId: "opt-2", releaseTitle: "Ep 2 1080p.mkv", height: 1080 }] };
      }
    });

    await ui.open();
    await ui.click("hero-play-button");
    expect(ui.calls("ResolvePlayback")).toHaveLength(0);
    expect(ui.calls("ListPlaybackOptions")).toHaveLength(1);
    expect(ui.calls("ListPlaybackOptions")[0]).toMatchObject({
      canonicalMediaId: "frieren",
      canonicalEpisodeId: "ep-2",
    });
  });

  it("renders Airing Schedule calendar and fetches UTC window via GetAiringSchedule", async () => {
    const show = {
      ref: { canonicalId: "show-1", domain: "MEDIA_DOMAIN_ANIME" as const },
      metadata: { titles: [{ language: "en", value: "Dungeon Meshi" }] },
      profileEntry: {
        profileId: first.profileId,
        status: "WATCH_STATUS_WATCHING" as const,
      },
    };
    ui.rpc.mockImplementation((method) => {
      if (method === "GetAiringSchedule") {
        return {
          entries: [
            {
              media: show,
              episode: {
                episodeRef: {
                  canonicalMediaId: "show-1",
                  canonicalEpisodeId: "ep-12",
                  episodeNumber: 12,
                },
                airedAt: new Date().toISOString(),
              },
            },
          ],
        };
      }
    });

    await ui.open();
    await ui.click("nav-calendar");
    expect(ui.calls("GetAiringSchedule").length).toBeGreaterThanOrEqual(1);
    expect(ui.text()).toContain("Airing Schedule");
    expect(ui.text()).toContain("Dungeon Meshi");
    expect(ui.text()).toContain("Ep 12");
  });

  it("hides sync conflict pill in Library when conflicts = 0 and opens ConflictDrawer when > 0", async () => {
    let withConflict = false;
    const item = {
      ref: { canonicalId: "m-1", domain: "MEDIA_DOMAIN_ANIME" as const },
      metadata: {
        titles: [{ language: "en", value: "Pluto" }],
        totalEpisodes: 8,
      },
    };
    const entry = {
      profileId: first.profileId,
      media: item.ref,
      status: "WATCH_STATUS_WATCHING" as const,
      progressCount: 3,
    };
    ui.rpc.mockImplementation((method) => {
      if (method === "ListLibraryEntries") {
        return { entries: [entry], media: [{ ...item, profileEntry: entry }] };
      }
      if (method === "ListSyncConflicts") {
        return {
          conflicts: withConflict
            ? [
                {
                  conflictId: "c1",
                  profileId: first.profileId,
                  media: item.ref,
                  pluginId: "library_anilist",
                  fieldName: "progressCount",
                  localValue: "3",
                  remoteValue: "5",
                },
              ]
            : [],
        };
      }
    });

    await ui.open();
    await ui.click("nav-library");
    expect(ui.find('[data-testid="library-conflicts-pill"]')).toBeNull();
    expect(ui.text()).toContain("Pluto");

    withConflict = true;
    await ui.click("nav-browse");
    await ui.click("nav-library");
    expect(ui.field("library-conflicts-pill").textContent).toContain(
      "1 sync conflict",
    );
    await ui.click("library-conflicts-pill");
    expect(ui.text()).toContain("Sync Conflicts (1)");
    expect(ui.text()).toContain("Episodes watched");
  });
});

describe("Sign-in gate copy hygiene", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  });

  it("shows clean Suyori wordmark and single sign-in pill without protocol jargon or server URL input", async () => {
    const fetchImpl = vi.fn(async () =>
      Response.json({
        providers: [
          {
            pluginId: "auth_pocket",
            displayName: "Pocket ID",
            supportsOidcPkce: true,
            supportsDeviceFlow: true,
          },
        ],
      }),
    );
    const client = new SuyoriConnectClient({ fetchImpl });
    await act(async () =>
      root.render(
        <LoginView
          client={client}
          serverBaseUrl=""
          onServerBaseUrlChange={() => {}}
          onAuthenticated={() => {}}
        />,
      ),
    );
    expect(host.querySelector('[data-testid="server-url-input"]')).toBeNull();
    expect(host.textContent).toContain("Sign in with Pocket ID");
    expect(host.textContent).toContain("Sign in on another device");
    expect(host.textContent).not.toMatch(/PKCE|OIDC|S256|Public API URL/i);
  });

  it("humanizes plugin IDs using display names and never leaks raw canonicalId as title", () => {
    expect(humanizePluginId("tracker_alpha", "Tracker Alpha")).toBe(
      "Tracker Alpha",
    );
    expect(humanizePluginId("custom_sync-bridge")).toBe("Custom Sync Bridge");
    expect(humanizePluginId(undefined)).toBe("Tracker");
    expect(
      primaryTitle({ ref: { canonicalId: "0195f0aa-raw-uuid" } }),
    ).toBe("Untitled");
  });

  it("tracks canonical watched state across sort reversal when watchedEpisodeIds is omitted", async () => {
    const media = {
      ref: { canonicalId: "m1", domain: "MEDIA_DOMAIN_ANIME" as const },
      metadata: { titles: [{ language: "en", value: "Test" }] },
    };
    const episodes = [1, 2, 3].map((n) => ({
      episodeRef: {
        canonicalMediaId: "m1",
        canonicalEpisodeId: `ep-${n}`,
        episodeNumber: n,
      },
      titles: [{ language: "en", value: `Ep ${n}` }],
    }));
    await act(async () =>
      root.render(
        <EpisodeGrid
          media={media}
          episodes={episodes}
          entry={{ profileId: "p1", progressCount: 1 }}
          onPlayEpisode={() => {}}
          onOpenVersions={() => {}}
          onToggleWatched={() => {}}
        />,
      ),
    );
    const watchedBefore = () =>
      Array.from(host.querySelectorAll(".episode-card.watched")).map(
        (el) => el.getAttribute("data-episode-number"),
      );
    expect(watchedBefore()).toEqual(["1"]);
    const sortBtn = Array.from(host.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("1 → 3"),
    )!;
    await act(async () => sortBtn.click());
    expect(watchedBefore()).toEqual(["1"]);
  });

  it("renders Resume / From the start segmented toggle in StreamSelectorModal when resumePositionSeconds > 10", async () => {
    const onSelectOption = vi.fn();
    const fetchImpl = vi.fn(async () =>
      Response.json({
        options: [
          {
            optionId: "opt-1",
            releaseTitle: "Show.S01E01.1080p.mkv",
            height: 1080,
            availability: "AVAILABILITY_STATE_INSTANT_CACHED",
          },
        ],
      }),
    );
    const client = new SuyoriConnectClient({ fetchImpl });
    await act(async () =>
      root.render(
        <StreamSelectorModal
          open
          client={client}
          profileId="p1"
          media={{
            ref: { canonicalId: "m1", domain: "MEDIA_DOMAIN_ANIME" },
            metadata: { titles: [{ language: "en", value: "Test Show" }] },
          }}
          resumePositionSeconds={1107}
          onClose={() => {}}
          onSelectOption={onSelectOption}
        />,
      ),
    );
    expect(host.textContent).toContain("Resume from 18:27");
    const fromStart = Array.from(host.querySelectorAll("button")).find(
      (b) => b.textContent === "From the start",
    )!;
    await act(async () => fromStart.click());
    const row = host.querySelector<HTMLButtonElement>(
      '[data-testid="stream-option-row"]',
    )!;
    await act(async () => row.click());
    expect(onSelectOption).toHaveBeenCalledWith(
      expect.objectContaining({ optionId: "opt-1" }),
      true,
    );
  });

  it("shows Rewatch on HeroSpotlight for completed series instead of Resume Ep N+1", async () => {
    await act(async () =>
      root.render(
        <HeroSpotlight
          items={[
            {
              ref: { canonicalId: "done-1", domain: "MEDIA_DOMAIN_ANIME" },
              metadata: {
                titles: [{ language: "en", value: "Completed Show" }],
                totalEpisodes: 28,
              },
              profileEntry: {
                profileId: "p1",
                status: "WATCH_STATUS_COMPLETED",
                progressCount: 28,
              },
            },
          ]}
          onPlay={() => {}}
          onOpenDetails={() => {}}
        />,
      ),
    );
    expect(host.querySelector('[data-testid="hero-play-button"]')?.textContent).toBe("Rewatch");
  });

  it("uses On Hold consistently for WATCH_STATUS_PAUSED in InlineLibraryBar", async () => {
    const client = new SuyoriConnectClient({ fetchImpl: vi.fn() });
    await act(async () =>
      root.render(
        <InlineLibraryBar
          client={client}
          profileId="p1"
          canonicalMediaId="m1"
          entry={{ profileId: "p1", status: "WATCH_STATUS_PAUSED" }}
          onEntryUpdated={() => {}}
          onToast={() => {}}
        />,
      ),
    );
    const btn = host.querySelector<HTMLButtonElement>('[data-testid="detail-status-button"]')!;
    expect(btn.textContent).toContain("On Hold");
    await act(async () => btn.click());
    expect(host.querySelector('[data-testid="library-status-WATCH_STATUS_PAUSED"]')?.textContent).toBe("On Hold");
  });

  it("does not duplicate active domain chip in DiscoverView", async () => {
    const fetchImpl = vi.fn(async () =>
      Response.json({
        items: [
          {
            ref: { canonicalId: "m1", domain: "MEDIA_DOMAIN_ANIME" },
            metadata: {
              titles: [{ language: "en", value: "Frieren" }],
              genres: ["Fantasy", "Drama"],
              releaseYear: 2023,
            },
          },
        ],
      }),
    );
    const client = new SuyoriConnectClient({ fetchImpl });
    await act(async () =>
      root.render(
        <DiscoverView client={client} profileId="p1" onSelectMedia={() => {}} />,
      ),
    );
    const animeChip = Array.from(host.querySelectorAll("button")).find(
      (b) => b.textContent === "Anime",
    )!;
    await act(async () => animeChip.click());
    expect(host.querySelectorAll('[data-testid="active-filter-chip"]')).toHaveLength(0);
    const genreSelect = host.querySelector<HTMLSelectElement>('select[aria-label="Genre"]')!;
    await act(async () => {
      genreSelect.value = "Fantasy";
      genreSelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const activeChips = Array.from(
      host.querySelectorAll('[data-testid="active-filter-chip"]'),
    ).map((el) => el.textContent?.trim());
    expect(activeChips).toEqual(["Fantasy"]);
  });

  it("hides redundant StreamSelectorModal filter chips when <= 2 options and shows only discriminating chips when > 2", async () => {
    const mkOption = (id: string, height: number, hdr = false) => ({
      optionId: id,
      releaseTitle: `Show.${id}.${height}p.mkv`,
      height,
      hdrProfile: hdr ? ("HDR_PROFILE_HDR10" as const) : ("HDR_PROFILE_SDR" as const),
      availability: "AVAILABILITY_STATE_INSTANT_CACHED" as const,
      predictedMode: "DELIVERY_MODE_DIRECT_STREAM" as const,
    });
    const media = {
      ref: { canonicalId: "m1", domain: "MEDIA_DOMAIN_ANIME" as const },
      metadata: { titles: [{ language: "en", value: "Test Show" }] },
    };

    const twoClient = new SuyoriConnectClient({
      fetchImpl: vi.fn(async () =>
        Response.json({ options: [mkOption("a", 1080), mkOption("b", 2160, true)] }),
      ),
    });
    await act(async () =>
      root.render(
        <StreamSelectorModal
          open
          client={twoClient}
          profileId="p1"
          media={media}
          onClose={() => {}}
          onSelectOption={() => {}}
        />,
      ),
    );
    expect(host.querySelectorAll(".filter-chip")).toHaveLength(0);

    const threeClient = new SuyoriConnectClient({
      fetchImpl: vi.fn(async () =>
        Response.json({
          options: [mkOption("a", 1080), mkOption("b", 2160, true), mkOption("c", 1080)],
        }),
      ),
    });
    await act(async () =>
      root.render(
        <StreamSelectorModal
          open
          client={threeClient}
          profileId="p1"
          media={media}
          onClose={() => {}}
          onSelectOption={() => {}}
        />,
      ),
    );
    const chipLabels = Array.from(host.querySelectorAll(".filter-chip")).map(
      (b) => b.textContent,
    );
    expect(chipLabels).toEqual(["4K", "1080p", "HDR"]);
  });
});
