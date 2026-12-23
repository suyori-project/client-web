// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SuyoriConnectClient } from "../api/connectClient.ts";
import { HeroSpotlight } from "../components/browse/HeroSpotlight.tsx";
import { domainPlacement, HomeView } from "../components/browse/HomeView.tsx";
import { TitleDetailsView } from "../components/detail/TitleDetailsView.tsx";
import { StreamSelectorModal } from "../components/player/StreamSelectorModal.tsx";
import { viewCache } from "../state/viewCache.ts";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const sampleAnime = {
  ref: { canonicalId: "m-1", domain: "MEDIA_DOMAIN_ANIME" as const },
  metadata: {
    domain: "MEDIA_DOMAIN_ANIME" as const,
    titles: [{ language: "en", value: "Frieren: Beyond Journey's End" }],
    releaseYear: 2023,
    totalEpisodes: 28,
    backdropUrl: "/img/backdrop.svg",
    artwork: [{ kind: "poster", url: "/img/poster.svg" }],
  },
};

const sampleEp = {
  episodeRef: {
    canonicalMediaId: "m-1",
    canonicalEpisodeId: "ep-1",
    seasonNumber: 1,
    episodeNumber: 1,
  },
  titles: [{ language: "en", value: "The Journey's End" }],
};

describe("Visual stability, mode-aware Play/Versions & frosted Versions sheet", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    viewCache.clearAll();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    viewCache.clearAll();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("returns stable singleton references from domainPlacement", () => {
    expect(domainPlacement("home")).toBe(domainPlacement("home"));
    expect(domainPlacement("anime")).toBe(domainPlacement("anime"));
    expect(domainPlacement("shows")).toBe(domainPlacement("shows"));
    expect(domainPlacement("movies")).toBe(domainPlacement("movies"));
  });

  it("keeps HeroSpotlight mounted when Continue Watching arrives before GetLayout and avoids duplicate GetLayout calls", async () => {
    const layoutDef = deferred<Response>();
    let layoutCalls = 0;
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/GetLayout")) {
        layoutCalls += 1;
        return layoutDef.promise;
      }
      if (url.endsWith("/ListLibraryEntries")) {
        return Response.json({
          entries: [],
          media: [
            {
              ...sampleAnime,
              profileEntry: {
                profileId: "p-1",
                status: "WATCH_STATUS_WATCHING",
                progressCount: 2,
              },
            },
          ],
        });
      }
      return Response.json({});
    });
    const client = new SuyoriConnectClient({ fetchImpl });

    await act(async () => {
      root.render(
        <HomeView
          client={client}
          profileId="p-1"
          placement={domainPlacement("home")}
          onSelectMedia={() => {}}
          onPlayMedia={() => {}}
          onOpenSearch={() => {}}
          onOpenSettings={() => {}}
        />,
      );
    });

    // CW has resolved while GetLayout is still pending -> Hero MUST stay visible!
    expect(host.querySelector(".hero-spotlight")).not.toBeNull();
    expect(host.querySelector(".hero-title")?.textContent).toBe(
      "Frieren: Beyond Journey's End",
    );
    expect(layoutCalls).toBe(1);

    // Resolve GetLayout now -> shelves appear cleanly and GetLayout was only called once.
    await act(async () => {
      layoutDef.resolve(
        Response.json({
          shelves: [
            {
              shelfId: "trending",
              title: "Trending",
              items: [sampleAnime],
            },
          ],
        }),
      );
    });
    expect(host.querySelector(".hero-spotlight")).not.toBeNull();
    expect(host.textContent).toContain("Trending");
    expect(layoutCalls).toBe(1);
  });

  it("suppresses skeletons for fast requests (< 150ms) and reveals them after 150ms", async () => {
    vi.useFakeTimers();
    const layoutDef = deferred<Response>();
    const cwDef = deferred<Response>();
    const client = new SuyoriConnectClient({
      fetchImpl: vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/GetLayout")) return layoutDef.promise;
        return cwDef.promise;
      }),
    });

    await act(async () => {
      root.render(
        <HomeView
          client={client}
          profileId="p-fast"
          placement={domainPlacement("home")}
          onSelectMedia={() => {}}
          onPlayMedia={() => {}}
          onOpenSearch={() => {}}
          onOpenSettings={() => {}}
        />,
      );
    });
    expect(host.querySelectorAll(".skeleton")).toHaveLength(0);

    await act(async () => {
      vi.advanceTimersByTime(160);
    });
    expect(host.querySelectorAll(".skeleton").length).toBeGreaterThan(0);

    await act(async () => {
      layoutDef.resolve(Response.json({ shelves: [] }));
      cwDef.resolve(Response.json({ entries: [], media: [] }));
    });
    expect(host.querySelectorAll(".skeleton")).toHaveLength(0);
  });

  it("renders mode-aware Play/Versions controls on HeroSpotlight and TitleDetailsView", async () => {
    const onPlay = vi.fn();
    const onOpenVersions = vi.fn();
    const client = new SuyoriConnectClient({
      fetchImpl: vi.fn(async () => Response.json({ conflicts: [] })),
    });

    // AUTO_PLAY on HeroSpotlight shows split-chevron
    await act(async () => {
      root.render(
        <HeroSpotlight
          items={[sampleAnime]}
          alwaysChoose={false}
          onPlay={onPlay}
          onOpenVersions={onOpenVersions}
          onOpenDetails={() => {}}
        />,
      );
    });
    expect(host.querySelector('[data-testid="hero-versions-chevron"]')).not.toBeNull();
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="hero-versions-chevron"]')!.click();
    });
    expect(onOpenVersions).toHaveBeenCalledTimes(1);

    // ALWAYS_CHOOSE on HeroSpotlight hides split-chevron
    await act(async () => {
      root.render(
        <HeroSpotlight
          items={[sampleAnime]}
          alwaysChoose
          onPlay={onPlay}
          onOpenVersions={onOpenVersions}
          onOpenDetails={() => {}}
        />,
      );
    });
    expect(host.querySelector('[data-testid="hero-versions-chevron"]')).toBeNull();

    // ALWAYS_CHOOSE on TitleDetailsView hides standalone detail & episode versions buttons
    await act(async () => {
      root.render(
        <TitleDetailsView
          client={client}
          profileId="p-1"
          media={sampleAnime}
          episodes={[sampleEp]}
          selectedEpisode={sampleEp}
          relations={[]}
          status="ready"
          alwaysChoose
          onBack={() => {}}
          onRetry={() => {}}
          onSelectRelation={() => {}}
          onPlay={onPlay}
          onOpenVersions={onOpenVersions}
          onEntryUpdated={() => {}}
          onToast={() => {}}
        />,
      );
    });
    expect(host.querySelector('[data-testid="detail-versions-button"]')).toBeNull();
    expect(host.querySelector('[data-testid="detail-versions-chevron"]')).toBeNull();
    expect(host.querySelector('[data-testid="episode-versions-button"]')).toBeNull();

    // AUTO_PLAY on TitleDetailsView shows split-chevron, no standalone Versions button
    await act(async () => {
      root.render(
        <TitleDetailsView
          client={client}
          profileId="p-1"
          media={sampleAnime}
          episodes={[sampleEp]}
          selectedEpisode={sampleEp}
          relations={[]}
          status="ready"
          alwaysChoose={false}
          onBack={() => {}}
          onRetry={() => {}}
          onSelectRelation={() => {}}
          onPlay={onPlay}
          onOpenVersions={onOpenVersions}
          onEntryUpdated={() => {}}
          onToast={() => {}}
        />,
      );
    });
    expect(host.querySelector('[data-testid="detail-versions-button"]')).toBeNull();
    expect(host.querySelector('[data-testid="detail-versions-chevron"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="episode-versions-button"]')).toBeNull();
  });

  it("renders a clean frosted StreamSelectorModal header without clipped backdrop artwork", async () => {
    const client = new SuyoriConnectClient({
      fetchImpl: vi.fn(async () =>
        Response.json({
          options: [
            {
              optionId: "opt-1",
              releaseTitle: "Show.S01E01.1080p.HEVC.mkv",
              height: 1080,
              availability: "AVAILABILITY_STATE_INSTANT_CACHED",
            },
          ],
        }),
      ),
    });

    await act(async () => {
      root.render(
        <StreamSelectorModal
          open
          client={client}
          profileId="p-1"
          media={sampleAnime}
          episode={sampleEp}
          onClose={() => {}}
          onSelectOption={() => {}}
        />,
      );
    });

    expect(host.querySelector(".stream-modal-backdrop-art")).toBeNull();
    expect(host.querySelector(".stream-modal-backdrop-fade")).toBeNull();
    expect(host.querySelector(".modal-surface-frosted")).not.toBeNull();
    expect(host.querySelector(".stream-modal-header")).not.toBeNull();
    expect(host.querySelector('button[aria-label="Refresh versions"]')).not.toBeNull();
    expect(host.querySelector('button[aria-label="Close"]')).not.toBeNull();
  });

  it("renders InlineLibraryBar immediately while loading to prevent action row shift", async () => {
    const client = new SuyoriConnectClient({
      fetchImpl: vi.fn(async () => Response.json({ conflicts: [] })),
    });
    await act(async () => {
      root.render(
        <TitleDetailsView
          client={client}
          profileId="p-1"
          media={sampleAnime}
          episodes={[]}
          relations={[]}
          status="loading"
          alwaysChoose
          onBack={() => {}}
          onRetry={() => {}}
          onSelectRelation={() => {}}
          onPlay={() => {}}
          onOpenVersions={() => {}}
          onEntryUpdated={() => {}}
          onToast={() => {}}
        />,
      );
    });
    const statusBtn = host.querySelector<HTMLButtonElement>(
      '[data-testid="detail-status-button"]',
    );
    expect(statusBtn).not.toBeNull();
    expect(statusBtn?.disabled).toBe(true);
  });
});
