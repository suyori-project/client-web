// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SuyoriConnectClient } from "../api/connectClient.ts";
import type {
  CanonicalMedia,
  EpisodeMetadata,
  LibraryEntry,
  ResolvePlaybackResponse,
} from "../api/types.ts";
import { domainPlacement, HomeView } from "../components/browse/HomeView.tsx";
import { TitleDetailsView } from "../components/detail/TitleDetailsView.tsx";
import { PlayerView } from "../components/PlayerView.tsx";
import {
  DISCOVERY_PREWARM_DEBOUNCE_MS,
  DISCOVERY_PREWARM_TIMEOUT_MS,
  HOME_DISCOVERY_PREWARM_DELAY_MS,
  prewarmPlaybackOptions,
  resetDiscoveryPrewarmCache,
} from "../hooks/useDiscoveryPrewarm.ts";
import { resetCapabilityProbeCache } from "../player/capabilities.ts";
import {
  attachHlsStream,
  HLS_EMPTY_FRAG_RETRY_BACKOFF_MS,
  HLS_EMPTY_SEGMENT_ERROR_MESSAGE,
  HLS_FRAG_LOOP_THRESHOLD,
  HLS_FRAG_LOOP_WINDOW_MS,
  HLS_MAX_EMPTY_FRAG_RETRIES,
  preloadHlsModule,
  resetHlsModulePreloadCache,
  type HlsConstructorLike,
  type HlsInstanceLike,
} from "../player/engine/hlsAdapter.ts";
import { viewCache } from "../state/viewCache.ts";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeEpisodes(mediaId: string, count: number): EpisodeMetadata[] {
  return Array.from({ length: count }, (_, idx) => {
    const num = idx + 1;
    return {
      episodeRef: {
        canonicalMediaId: mediaId,
        canonicalEpisodeId: `${mediaId}-ep-${num}`,
        episodeNumber: num,
      },
      titles: [{ language: "en", value: `Episode ${num}` }],
      runtimeSeconds: 1440,
    };
  });
}

function makeSeries(
  id: string,
  title: string,
  entry?: LibraryEntry,
  totalEpisodes = 12,
): CanonicalMedia {
  return {
    ref: { canonicalId: id, domain: "MEDIA_DOMAIN_ANIME" },
    metadata: {
      domain: "MEDIA_DOMAIN_ANIME",
      titles: [{ language: "en", value: title }],
      releaseYear: 2024,
      totalEpisodes,
      backdropUrl: "/fixtures/backdrop.svg",
      artwork: [{ kind: "poster", url: "/fixtures/poster.svg" }],
    },
    profileEntry: entry,
  };
}

function makeMovie(
  id: string,
  title: string,
  entry?: LibraryEntry,
): CanonicalMedia {
  return {
    ref: { canonicalId: id, domain: "MEDIA_DOMAIN_MOVIE" },
    metadata: {
      domain: "MEDIA_DOMAIN_MOVIE",
      titles: [{ language: "en", value: title }],
      releaseYear: 2023,
      backdropUrl: "/fixtures/backdrop.svg",
      artwork: [{ kind: "poster", url: "/fixtures/poster.svg" }],
    },
    profileEntry: entry,
  };
}

function setBufferedRanges(
  video: HTMLVideoElement,
  ranges: Array<[number, number]>,
) {
  Object.defineProperty(video, "buffered", {
    configurable: true,
    value: {
      length: ranges.length,
      start: (i: number) => ranges[i]![0],
      end: (i: number) => ranges[i]![1],
    },
  });
}

interface FakeHlsHarness {
  ctor: HlsConstructorLike;
  sources: string[];
  startLoadCalls: number;
  stopLoadCalls: number;
  destroyed: boolean;
  emit: (event: string, data?: unknown) => void;
}

function makeFakeHls(options?: {
  includeFragLoaded?: boolean;
  includeStopLoad?: boolean;
}): FakeHlsHarness {
  const includeFragLoaded = options?.includeFragLoaded ?? true;
  const includeStopLoad = options?.includeStopLoad ?? true;
  const listeners = new Map<string, Array<(ev: string, data: unknown) => void>>();

  const harness: FakeHlsHarness = {
    ctor: null as unknown as HlsConstructorLike,
    sources: [],
    startLoadCalls: 0,
    stopLoadCalls: 0,
    destroyed: false,
    emit(event, data) {
      for (const fn of listeners.get(event) ?? []) {
        fn(event, data);
      }
    },
  };

  const events: HlsConstructorLike["Events"] = {
    MANIFEST_PARSED: "hlsManifestParsed",
    LEVEL_UPDATED: "hlsLevelUpdated",
    AUDIO_TRACKS_UPDATED: "hlsAudioTracksUpdated",
    AUDIO_TRACK_SWITCHED: "hlsAudioTrackSwitched",
    ...(includeFragLoaded ? { FRAG_LOADED: "hlsFragLoaded" } : {}),
    ERROR: "hlsError",
  };

  class FakeHls implements HlsInstanceLike {
    static isSupported = () => true;
    static Events = events;
    static ErrorTypes = {
      NETWORK_ERROR: "networkError",
      MEDIA_ERROR: "mediaError",
    };

    audioTracks = [];
    audioTrack = 0;

    loadSource(url: string) {
      harness.sources.push(url);
    }
    attachMedia(_video: HTMLVideoElement) {}
    startLoad() {
      harness.startLoadCalls += 1;
    }
    recoverMediaError() {}
    on(event: string, listener: (ev: string, data: unknown) => void) {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
    }
    destroy() {
      harness.destroyed = true;
    }
  }

  if (includeStopLoad) {
    (FakeHls.prototype as HlsInstanceLike).stopLoad = () => {
      harness.stopLoadCalls += 1;
    };
  }

  harness.ctor = FakeHls as unknown as HlsConstructorLike;
  return harness;
}

describe("M21: In-flight prewarm preservation, Home/hover prewarm, hls.js preload & empty-segment loop guard", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    resetDiscoveryPrewarmCache();
    resetCapabilityProbeCache();
    resetHlsModulePreloadCache();
    viewCache.clearAll();
    sessionStorage.clear();
    localStorage.clear();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    await act(async () => root.unmount());
    host.remove();
    resetDiscoveryPrewarmCache();
    resetCapabilityProbeCache();
    resetHlsModulePreloadCache();
    viewCache.clearAll();
    sessionStorage.clear();
    localStorage.clear();
    vi.restoreAllMocks();
  });

  describe("1. useDiscoveryPrewarm & imperative prewarmPlaybackOptions lifecycle", () => {
    it("cancels pending debounce on unmount before 300ms (0 RPCs) but preserves already-dispatched RPC across unmount", async () => {
      vi.useFakeTimers();
      const client = new SuyoriConnectClient({
        fetchImpl: vi.fn(async () => Response.json({ conflicts: [] })),
      });
      const inFlight = createDeferred<{ options: [] }>();
      const capturedSignals: Array<AbortSignal | undefined> = [];
      const listSpy = vi
        .spyOn(client.playback, "listPlaybackOptions")
        .mockImplementation(async (_req, signal) => {
          capturedSignals.push(signal);
          return inFlight.promise;
        });

      const episodes = makeEpisodes("series-inflight", 4);
      const media = makeSeries("series-inflight", "Starlight Chronicle");

      const renderDetail = () =>
        act(async () => {
          root.render(
            <TitleDetailsView
              client={client}
              profileId="p1"
              media={media}
              episodes={episodes}
              selectedEpisode={episodes[0]}
              relations={[]}
              status="ready"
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

      // Unmount BEFORE 300ms -> timer cleared, 0 RPC calls.
      await renderDetail();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(DISCOVERY_PREWARM_DEBOUNCE_MS - 50);
      });
      await act(async () => root.render(null));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      expect(listSpy).not.toHaveBeenCalled();

      // Remount, let 300ms timer dispatch RPC, then unmount while RPC is STILL in-flight!
      await renderDetail();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(DISCOVERY_PREWARM_DEBOUNCE_MS + 10);
      });
      expect(listSpy).toHaveBeenCalledTimes(1);
      expect(capturedSignals[0]?.aborted).toBe(false);

      // Simulate clicking Play -> TitleDetailsView unmounts while discovery is in-flight.
      await act(async () => root.render(null));
      expect(capturedSignals[0]?.aborted).toBe(false);

      // In-flight RPC completes cleanly without abort.
      inFlight.resolve({ options: [] });
      await act(async () => {
        await Promise.resolve();
      });
      expect(capturedSignals[0]?.aborted).toBe(false);
    });

    it("dedupes imperative prewarmPlaybackOptions with useDiscoveryPrewarm and aborts hung requests on standalone timeout", async () => {
      vi.useFakeTimers();
      const client = new SuyoriConnectClient({
        fetchImpl: vi.fn(async () => Response.json({ conflicts: [] })),
      });
      const signals: Array<AbortSignal | undefined> = [];
      const listSpy = vi
        .spyOn(client.playback, "listPlaybackOptions")
        .mockImplementation((_req, signal) => {
          signals.push(signal);
          return new Promise((_resolve, reject) => {
            signal?.addEventListener("abort", () =>
              reject(new DOMException("Aborted", "AbortError")),
            );
          });
        });

      expect(
        prewarmPlaybackOptions(client, {
          profileId: "p1",
          canonicalMediaId: "movie-timeout",
        }),
      ).toBe(true);
      // Immediate second call is deduped.
      expect(
        prewarmPlaybackOptions(client, {
          profileId: "p1",
          canonicalMediaId: "movie-timeout",
        }),
      ).toBe(false);

      await act(async () => {
        await Promise.resolve();
      });
      expect(listSpy).toHaveBeenCalledTimes(1);
      expect(signals[0]?.aborted).toBe(false);

      // Standalone timeout aborts hung request and evicts cache entry so retry works.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(DISCOVERY_PREWARM_TIMEOUT_MS + 10);
      });
      expect(signals[0]?.aborted).toBe(true);

      expect(
        prewarmPlaybackOptions(client, {
          profileId: "p1",
          canonicalMediaId: "movie-timeout",
        }),
      ).toBe(true);
    });
  });

  describe("2. TitleDetailsView hover/focus & HomeView polite idle / hover prewarm", () => {
    it("immediately prewarms on TitleDetailsView Play hover and EpisodeGrid hover/focus without duplicating on debounce", async () => {
      vi.useFakeTimers();
      const client = new SuyoriConnectClient({
        fetchImpl: vi.fn(async () => Response.json({ conflicts: [] })),
      });
      const listSpy = vi
        .spyOn(client.playback, "listPlaybackOptions")
        .mockResolvedValue({ options: [] });

      const episodes = makeEpisodes("anime-hover", 4);
      const media = makeSeries("anime-hover", "Skyward Blade", {
        profileId: "p1",
        status: "WATCH_STATUS_WATCHING",
        progressCount: 1,
      });

      await act(async () => {
        root.render(
          <TitleDetailsView
            client={client}
            profileId="p1"
            media={media}
            episodes={episodes}
            selectedEpisode={episodes[1]}
            relations={[]}
            status="ready"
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

      // Hover Play button at t = 0ms (well before 300ms debounce).
      const playBtn = host.querySelector<HTMLButtonElement>(
        '[data-testid="detail-play-button"]',
      )!;
      await act(async () => {
        playBtn.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
        await Promise.resolve();
      });
      expect(listSpy).toHaveBeenCalledTimes(1);
      expect(listSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          profileId: "p1",
          canonicalMediaId: "anime-hover",
          canonicalEpisodeId: "anime-hover-ep-2",
        }),
        expect.any(AbortSignal),
      );

      // Focus + debounce firing at 300ms MUST NOT duplicate the ep-2 prewarm.
      await act(async () => {
        playBtn.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
        await vi.advanceTimersByTimeAsync(DISCOVERY_PREWARM_DEBOUNCE_MS + 100);
      });
      expect(listSpy).toHaveBeenCalledTimes(1);

      // Focusing Episode 4 in EpisodeGrid immediately prewarms ep-4 once.
      const ep4Btn = host.querySelector<HTMLButtonElement>(
        '[data-episode-id="anime-hover-ep-4"] .episode-main-btn',
      )!;
      await act(async () => {
        ep4Btn.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
        await Promise.resolve();
      });
      expect(listSpy).toHaveBeenCalledTimes(2);
      expect(listSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          profileId: "p1",
          canonicalMediaId: "anime-hover",
          canonicalEpisodeId: "anime-hover-ep-4",
        }),
        expect.any(AbortSignal),
      );

      // Hovering Episode 4 again is deduped.
      await act(async () => {
        ep4Btn.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
        await Promise.resolve();
      });
      expect(listSpy).toHaveBeenCalledTimes(2);
    });

    it("politely prewarms top Continue Watching series on Home after 800ms via GetMedia + exact next episode without duplicates", async () => {
      vi.useFakeTimers();
      const entry: LibraryEntry = {
        profileId: "p1",
        status: "WATCH_STATUS_WATCHING",
        progressCount: 2,
      };
      const topSeries = makeSeries("cw-series-1", "Aurora Drift", entry, 12);
      const episodes = makeEpisodes("cw-series-1", 12);

      const client = new SuyoriConnectClient({
        fetchImpl: vi.fn(async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url.endsWith("/GetLayout")) {
            return Response.json({
              shelves: [
                {
                  shelfId: "trending",
                  title: "Trending",
                  placement: "home",
                  items: [topSeries],
                },
              ],
            });
          }
          if (url.endsWith("/ListLibraryEntries")) {
            return Response.json({ entries: [entry], media: [topSeries] });
          }
          if (url.endsWith("/GetMedia")) {
            return Response.json({
              media: topSeries,
              episodes,
              episodeProgress: [],
              relations: [],
            });
          }
          return Response.json({ options: [] });
        }),
      });
      const getMediaSpy = vi.spyOn(client.media, "getMedia");
      const listSpy = vi.spyOn(client.playback, "listPlaybackOptions");

      await act(async () => {
        root.render(
          <HomeView
            client={client}
            profileId="p1"
            placement={domainPlacement("home")}
            onSelectMedia={() => {}}
            onPlayMedia={() => {}}
            onOpenSearch={() => {}}
            onOpenSettings={() => {}}
          />,
        );
      });

      // Immediately after initial Home load, polite delay has not elapsed -> 0 prewarm RPCs.
      expect(getMediaSpy).not.toHaveBeenCalled();
      expect(listSpy).not.toHaveBeenCalled();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(HOME_DISCOVERY_PREWARM_DELAY_MS - 50);
      });
      expect(getMediaSpy).not.toHaveBeenCalled();
      expect(listSpy).not.toHaveBeenCalled();

      // After 800ms polite delay -> fetches GetMedia once, caches in viewCache, prewarms Ep 3!
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60);
      });
      expect(getMediaSpy).toHaveBeenCalledTimes(1);
      expect(viewCache.getMediaDetail("p1", "cw-series-1")?.episodes).toHaveLength(12);
      expect(listSpy).toHaveBeenCalledTimes(1);
      expect(listSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          profileId: "p1",
          canonicalMediaId: "cw-series-1",
          canonicalEpisodeId: "cw-series-1-ep-3",
        }),
        expect.any(AbortSignal),
      );

      // Hovering ContinueWatchingCard & HeroSpotlight Play buttons does NOT duplicate calls.
      const cwBtn = host.querySelector<HTMLButtonElement>(
        '[data-testid="cw-play-button"]',
      )!;
      const heroBtn = host.querySelector<HTMLButtonElement>(
        '[data-testid="hero-play-button"]',
      )!;
      await act(async () => {
        cwBtn.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
        heroBtn.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
        await Promise.resolve();
      });
      expect(getMediaSpy).toHaveBeenCalledTimes(1);
      expect(listSpy).toHaveBeenCalledTimes(1);
    });

    it("prewarms movie spotlight directly on Home without GetMedia, cancels early unmount, reuses warm viewCache, and never sends undefined episodeId for series with no episodes", async () => {
      vi.useFakeTimers();
      const movie = makeMovie("spotlight-movie", "Glass Horizon");
      const emptySeries = makeSeries("empty-series", "Unreleased Saga");
      const cachedSeries = makeSeries("warm-series", "Warm Series", {
        profileId: "p1",
        status: "WATCH_STATUS_WATCHING",
        progressCount: 1,
      });

      let currentCw: CanonicalMedia[] = [];
      let currentShelfItems: CanonicalMedia[] = [movie];

      const client = new SuyoriConnectClient({
        fetchImpl: vi.fn(async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url.endsWith("/GetLayout")) {
            return Response.json({
              shelves: [
                {
                  shelfId: "trending",
                  title: "Trending",
                  placement: "home",
                  items: currentShelfItems,
                },
              ],
            });
          }
          if (url.endsWith("/ListLibraryEntries")) {
            return Response.json({ entries: [], media: currentCw });
          }
          if (url.endsWith("/GetMedia")) {
            return Response.json({
              media: emptySeries,
              episodes: [],
              episodeProgress: [],
              relations: [],
            });
          }
          return Response.json({ options: [] });
        }),
      });
      const getMediaSpy = vi.spyOn(client.media, "getMedia");
      const listSpy = vi.spyOn(client.playback, "listPlaybackOptions");

      // Unmounting HomeView before 800ms cancels polite prewarm cleanly (0 RPCs).
      await act(async () => {
        root.render(
          <HomeView
            client={client}
            profileId="p1"
            placement={domainPlacement("home")}
            onSelectMedia={() => {}}
            onPlayMedia={() => {}}
            onOpenSearch={() => {}}
            onOpenSettings={() => {}}
          />,
        );
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(HOME_DISCOVERY_PREWARM_DELAY_MS - 100);
      });
      await act(async () => root.render(null));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      expect(getMediaSpy).not.toHaveBeenCalled();
      expect(listSpy).not.toHaveBeenCalled();

      // Movie spotlight prewarms directly after 800ms with 0 GetMedia calls.
      await act(async () => {
        root.render(
          <HomeView
            client={client}
            profileId="p1"
            placement={domainPlacement("home")}
            onSelectMedia={() => {}}
            onPlayMedia={() => {}}
            onOpenSearch={() => {}}
            onOpenSettings={() => {}}
          />,
        );
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(HOME_DISCOVERY_PREWARM_DELAY_MS + 10);
      });
      expect(getMediaSpy).not.toHaveBeenCalled();
      expect(listSpy).toHaveBeenCalledTimes(1);
      expect(listSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          profileId: "p1",
          canonicalMediaId: "spotlight-movie",
          canonicalEpisodeId: undefined,
        }),
        expect.any(AbortSignal),
      );

      // Now verify series with warm viewCache uses 0 GetMedia calls on CW hover.
      await act(async () => root.render(null));
      resetDiscoveryPrewarmCache();
      viewCache.clearAll();
      currentCw = [cachedSeries];
      currentShelfItems = [cachedSeries];
      const warmEps = makeEpisodes("warm-series", 5);
      viewCache.setMediaDetail("p1", "warm-series", {
        media: cachedSeries,
        episodes: warmEps,
        episodeProgress: [],
        relations: [],
        updatedAt: Date.now(),
      });

      await act(async () => {
        root.render(
          <HomeView
            client={client}
            profileId="p1"
            placement={domainPlacement("home")}
            onSelectMedia={() => {}}
            onPlayMedia={() => {}}
            onOpenSearch={() => {}}
            onOpenSettings={() => {}}
          />,
        );
      });

      // Hovering cw-play-button prewarms Ep 2 immediately with 0 GetMedia calls.
      const cwBtn = host.querySelector<HTMLButtonElement>(
        '[data-testid="cw-play-button"]',
      )!;
      expect(cwBtn).not.toBeNull();
      await act(async () => {
        cwBtn.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
        await Promise.resolve();
      });
      expect(getMediaSpy).not.toHaveBeenCalled();
      expect(listSpy).toHaveBeenCalledTimes(2);
      expect(listSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          profileId: "p1",
          canonicalMediaId: "warm-series",
          canonicalEpisodeId: "warm-series-ep-2",
        }),
        expect.any(AbortSignal),
      );

      // Letting the 800ms Home idle timer elapse afterwards MUST NOT duplicate.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(HOME_DISCOVERY_PREWARM_DELAY_MS + 10);
      });
      expect(getMediaSpy).not.toHaveBeenCalled();
      expect(listSpy).toHaveBeenCalledTimes(2);

      // Series whose GetMedia returns 0 episodes MUST NOT send ListPlaybackOptions with undefined episodeId.
      await act(async () => root.render(null));
      resetDiscoveryPrewarmCache();
      viewCache.clearAll();
      currentCw = [emptySeries];
      currentShelfItems = [emptySeries];
      await act(async () => {
        root.render(
          <HomeView
            client={client}
            profileId="p1"
            placement={domainPlacement("home")}
            onSelectMedia={() => {}}
            onPlayMedia={() => {}}
            onOpenSearch={() => {}}
            onOpenSettings={() => {}}
          />,
        );
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(HOME_DISCOVERY_PREWARM_DELAY_MS + 10);
      });
      expect(getMediaSpy).toHaveBeenCalledTimes(1);
      expect(listSpy).toHaveBeenCalledTimes(2);
    });
  });

  describe("3. Memoized preloadHlsModule() on PlayerView mount", () => {
    it("preloads hls.js once on PlayerView mount while ResolvePlayback is pending and reuses the promise in attachHlsStream", async () => {
      vi.stubGlobal("MediaSource", { isTypeSupported: () => true });
      const fakeHls = makeFakeHls();
      const importer = vi.fn(async () => ({ default: fakeHls.ctor }));
      resetHlsModulePreloadCache(importer);

      const resolveDeferred = createDeferred<ResolvePlaybackResponse>();
      const client = new SuyoriConnectClient();
      vi.spyOn(client.playback, "resolvePlayback").mockReturnValue(
        resolveDeferred.promise,
      );
      vi.spyOn(client.playback, "stopPlaybackSession").mockResolvedValue({
        released: true,
      });

      const movie = makeMovie("movie-hls-preload", "Midnight Run");

      await act(async () => {
        root.render(
          <PlayerView client={client} profileId="p1" media={movie} />,
        );
      });

      // Preload started immediately on mount while ResolvePlayback is still pending!
      expect(importer).toHaveBeenCalledTimes(1);

      // Calling preloadHlsModule again or remounting PlayerView reuses the memoized promise.
      await preloadHlsModule();
      expect(importer).toHaveBeenCalledTimes(1);

      // attachHlsStream (using default loader) also reuses the exact preloaded promise.
      const video = document.createElement("video");
      const handle = await attachHlsStream(
        video,
        {
          streamUrl: "/media/sessions/s1/master.m3u8",
          container: "hls",
          startSeconds: 0,
          paused: false,
          playbackRate: 1,
          volume: 1,
          muted: false,
          shaderPreset: "off",
          hdrOutput: false,
          hdrDisplaySupported: false,
        },
        {
          onRoute: vi.fn(),
          onDuration: vi.fn(),
          onAudioTracks: vi.fn(),
          onFatalError: vi.fn(),
        },
      );
      expect(handle?.route).toBe("HLS.js (MSE)");
      expect(importer).toHaveBeenCalledTimes(1);
      handle?.destroy();
    });

    it("skips preloading when MSE is unsupported and evicts transient import failures so retries succeed", async () => {
      const fakeHls = makeFakeHls();
      const importer = vi
        .fn()
        .mockRejectedValueOnce(new Error("chunk network error"))
        .mockResolvedValueOnce({ default: fakeHls.ctor });
      resetHlsModulePreloadCache(importer);

      // Without MediaSource / ManagedMediaSource -> skips without calling importer.
      expect(await preloadHlsModule()).toBeNull();
      expect(importer).not.toHaveBeenCalled();

      // With MSE enabled -> first rejection is swallowed and cache evicted.
      vi.stubGlobal("MediaSource", { isTypeSupported: () => true });
      expect(await preloadHlsModule()).toBeNull();
      expect(importer).toHaveBeenCalledTimes(1);

      // Next call retries and succeeds, then memoizes.
      const loaded = await preloadHlsModule();
      expect(loaded).toEqual({ default: fakeHls.ctor });
      expect(importer).toHaveBeenCalledTimes(2);
      expect(await preloadHlsModule()).toEqual({ default: fakeHls.ctor });
      expect(importer).toHaveBeenCalledTimes(2);
    });
  });

  describe("4. hlsAdapter rapid empty-segment & identical-sn reload loop guard", () => {
    it("stops 24-byte empty-segment reload storm, retries with bounded 1000ms backoff up to 2 times, then surfaces fatal error", async () => {
      vi.useFakeTimers();
      const fakeHls = makeFakeHls();
      const video = document.createElement("video");
      setBufferedRanges(video, []);

      const fatalErrors: string[] = [];
      const handle = await attachHlsStream(
        video,
        {
          streamUrl: "/media/sessions/empty/master.m3u8",
          container: "hls",
          startSeconds: 0,
          paused: false,
          playbackRate: 1,
          volume: 1,
          muted: false,
          shaderPreset: "off",
          hdrOutput: false,
          hdrDisplaySupported: false,
        },
        {
          onRoute: vi.fn(),
          onDuration: vi.fn(),
          onAudioTracks: vi.fn(),
          onFatalError: (msg) => fatalErrors.push(msg),
        },
        { loadHlsModule: async () => ({ default: fakeHls.ctor }) },
      );

      expect(handle?.route).toBe("HLS.js (MSE)");

      const emitEmptyBurst = (startSn = 0) => {
        for (let i = 0; i < HLS_FRAG_LOOP_THRESHOLD; i += 1) {
          fakeHls.emit(fakeHls.ctor.Events.FRAG_LOADED!, {
            frag: { sn: startSn + i, type: "main", stats: { loaded: 24 } },
            payload: new ArrayBuffer(24),
          });
        }
      };

      // Burst 1 (incrementing sn 0..5, all 24-byte empty) -> trips guard -> stopLoad + retry #1 after 1000ms.
      emitEmptyBurst(0);
      expect(fakeHls.stopLoadCalls).toBe(1);
      expect(fakeHls.startLoadCalls).toBe(0);
      expect(fakeHls.destroyed).toBe(false);
      expect(fatalErrors).toHaveLength(0);

      // Stray in-flight FRAG_LOADED during backoff is ignored cleanly.
      emitEmptyBurst(10);
      expect(fakeHls.stopLoadCalls).toBe(1);

      vi.advanceTimersByTime(HLS_EMPTY_FRAG_RETRY_BACKOFF_MS - 1);
      expect(fakeHls.startLoadCalls).toBe(0);
      vi.advanceTimersByTime(1);
      expect(fakeHls.startLoadCalls).toBe(1);

      // Burst 2 -> stopLoad + retry #2 after 1000ms.
      emitEmptyBurst(0);
      expect(fakeHls.stopLoadCalls).toBe(2);
      expect(fakeHls.destroyed).toBe(false);
      vi.advanceTimersByTime(HLS_EMPTY_FRAG_RETRY_BACKOFF_MS);
      expect(fakeHls.startLoadCalls).toBe(2);

      // Burst 3 (exceeds HLS_MAX_EMPTY_FRAG_RETRIES = 2) -> stops, destroys, reports fatal error.
      emitEmptyBurst(0);
      expect(fakeHls.stopLoadCalls).toBe(HLS_MAX_EMPTY_FRAG_RETRIES + 1);
      expect(fakeHls.destroyed).toBe(true);
      expect(fatalErrors).toEqual([HLS_EMPTY_SEGMENT_ERROR_MESSAGE]);
    });

    it("guards repeated identical frag.sn reloads (>64B) without bufferedEnd advancing, and recovers cleanly when real segments advance buffer", async () => {
      vi.useFakeTimers();
      const fakeHls = makeFakeHls();
      const video = document.createElement("video");
      setBufferedRanges(video, [[0, 12]]);

      const fatalErrors: string[] = [];
      const handle = await attachHlsStream(
        video,
        {
          streamUrl: "/media/sessions/stuck-sn/master.m3u8",
          container: "hls",
          startSeconds: 0,
          paused: false,
          playbackRate: 1,
          volume: 1,
          muted: false,
          shaderPreset: "off",
          hdrOutput: false,
          hdrDisplaySupported: false,
        },
        {
          onRoute: vi.fn(),
          onDuration: vi.fn(),
          onAudioTracks: vi.fn(),
          onFatalError: (msg) => fatalErrors.push(msg),
        },
        { loadHlsModule: async () => ({ default: fakeHls.ctor }) },
      );

      // 6 loads of identical sn=3 with 256-byte payloads while bufferedEnd stays frozen at 12s -> trips guard.
      for (let i = 0; i < HLS_FRAG_LOOP_THRESHOLD; i += 1) {
        fakeHls.emit(fakeHls.ctor.Events.FRAG_LOADED!, {
          frag: { sn: 3, type: "main" },
          payload: new ArrayBuffer(256),
        });
      }
      expect(fakeHls.stopLoadCalls).toBe(1);
      expect(fakeHls.destroyed).toBe(false);

      // Backoff finishes -> server recovers with real segments advancing bufferedEnd!
      vi.advanceTimersByTime(HLS_EMPTY_FRAG_RETRY_BACKOFF_MS);
      expect(fakeHls.startLoadCalls).toBe(1);

      setBufferedRanges(video, [[0, 18]]);
      fakeHls.emit(fakeHls.ctor.Events.FRAG_LOADED!, {
        frag: { sn: 3, type: "main" },
        payload: new ArrayBuffer(250_000),
      });
      setBufferedRanges(video, [[0, 24]]);
      fakeHls.emit(fakeHls.ctor.Events.FRAG_LOADED!, {
        frag: { sn: 4, type: "main" },
        payload: new ArrayBuffer(250_000),
      });
      setBufferedRanges(video, [[0, 30]]);
      fakeHls.emit(fakeHls.ctor.Events.FRAG_LOADED!, {
        frag: { sn: 5, type: "main" },
        payload: new ArrayBuffer(250_000),
      });

      expect(fakeHls.stopLoadCalls).toBe(1);
      expect(fakeHls.destroyed).toBe(false);
      expect(fatalErrors).toHaveLength(0);
      handle?.destroy();
    });

    it("never trips on normal playback, subtitle fragments, slow loads outside 2000ms window, and cancels pending backoff on destroy()", async () => {
      vi.useFakeTimers();
      const fakeHls = makeFakeHls();
      const video = document.createElement("video");
      setBufferedRanges(video, []);

      const fatalErrors: string[] = [];
      const handle = await attachHlsStream(
        video,
        {
          streamUrl: "/media/sessions/normal/master.m3u8",
          container: "hls",
          startSeconds: 0,
          paused: false,
          playbackRate: 1,
          volume: 1,
          muted: false,
          shaderPreset: "off",
          hdrOutput: false,
          hdrDisplaySupported: false,
        },
        {
          onRoute: vi.fn(),
          onDuration: vi.fn(),
          onAudioTracks: vi.fn(),
          onFatalError: (msg) => fatalErrors.push(msg),
        },
        { loadHlsModule: async () => ({ default: fakeHls.ctor }) },
      );

      // Normal sequential >64B segments loaded rapidly during initial prebuffer.
      for (let sn = 0; sn < 12; sn += 1) {
        fakeHls.emit(fakeHls.ctor.Events.FRAG_LOADED!, {
          frag: { sn, type: "main" },
          payload: new ArrayBuffer(512_000),
        });
      }
      // Tiny WebVTT subtitle fragments (8 bytes) never trip the media loop guard.
      for (let i = 0; i < 12; i += 1) {
        fakeHls.emit(fakeHls.ctor.Events.FRAG_LOADED!, {
          frag: { sn: i, type: "subtitle" },
          payload: new ArrayBuffer(8),
        });
      }
      // Spaced-out tiny loads (> 2000ms apart) stay below window threshold.
      for (let i = 0; i < 5; i += 1) {
        fakeHls.emit(fakeHls.ctor.Events.FRAG_LOADED!, {
          frag: { sn: 20, type: "main" },
          payload: new ArrayBuffer(24),
        });
        vi.advanceTimersByTime(HLS_FRAG_LOOP_WINDOW_MS + 100);
      }

      expect(fakeHls.stopLoadCalls).toBe(0);
      expect(fakeHls.destroyed).toBe(false);
      expect(fatalErrors).toHaveLength(0);

      // Trip backoff once, then destroy() before 1000ms -> startLoad must NOT fire after destroy!
      for (let i = 0; i < HLS_FRAG_LOOP_THRESHOLD; i += 1) {
        fakeHls.emit(fakeHls.ctor.Events.FRAG_LOADED!, {
          frag: { sn: 30, type: "main" },
          payload: new ArrayBuffer(24),
        });
      }
      expect(fakeHls.stopLoadCalls).toBe(1);
      handle?.destroy();
      vi.advanceTimersByTime(HLS_EMPTY_FRAG_RETRY_BACKOFF_MS * 2);
      expect(fakeHls.startLoadCalls).toBe(0);
      expect(fatalErrors).toHaveLength(0);
    });

    it("works seamlessly with legacy HlsConstructorLike mocks omitting FRAG_LOADED and stopLoad", async () => {
      const legacyHls = makeFakeHls({
        includeFragLoaded: false,
        includeStopLoad: false,
      });
      const video = document.createElement("video");
      const routes: string[] = [];

      const handle = await attachHlsStream(
        video,
        {
          streamUrl: "/media/sessions/legacy/master.m3u8",
          container: "hls",
          startSeconds: 0,
          paused: false,
          playbackRate: 1,
          volume: 1,
          muted: false,
          shaderPreset: "off",
          hdrOutput: false,
          hdrDisplaySupported: false,
        },
        {
          onRoute: (r) => routes.push(r),
          onDuration: vi.fn(),
          onAudioTracks: vi.fn(),
          onFatalError: vi.fn(),
        },
        { loadHlsModule: async () => ({ default: legacyHls.ctor }) },
      );

      expect(handle?.route).toBe("HLS.js (MSE)");
      expect(routes).toEqual(["HLS.js (MSE)"]);
      handle?.destroy();
      expect(legacyHls.destroyed).toBe(true);
    });
  });
});
