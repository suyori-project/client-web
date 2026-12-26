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
  LibraryEntry,
  ReportPlaybackProgressRequest,
  ResolvePlaybackResponse,
} from "../api/types.ts";
import { HomeView, domainPlacement } from "../components/browse/HomeView.tsx";
import { LibraryView } from "../components/browse/LibraryView.tsx";
import { TitleDetailsView } from "../components/detail/TitleDetailsView.tsx";
import { PlayerView } from "../components/PlayerView.tsx";
import {
  DISCOVERY_PREWARM_DEBOUNCE_MS,
  DISCOVERY_PREWARM_TTL_MS,
  resetDiscoveryPrewarmCache,
} from "../hooks/useDiscoveryPrewarm.ts";
import { pickInitialEpisode, useMediaDetail } from "../hooks/useMediaDetail.ts";
import {
  probeBrowserCapabilities,
  resetCapabilityProbeCache,
} from "../player/capabilities.ts";
import { WebGpuPlaybackEngine } from "../player/engine/WebGpuPlaybackEngine.ts";
import { createProgressQueue } from "../player/progressQueue.ts";
import {
  isWebGpuRuntimeMarkedIncompatible,
  markWebGpuRuntimeIncompatible,
  probeWebGpuRuntime,
  resetWebGpuLoaderCache,
} from "../player/webgpu/loader.ts";
import type { WebGpuEmbeddedModule } from "../player/webgpu/types.ts";
import { viewCache } from "../state/viewCache.ts";
import { isEpisodeWatched } from "../ui/mediaHelpers.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const SRC_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

function makeEpisodes(mediaId: string, count: number): EpisodeMetadata[] {
  return Array.from({ length: count }, (_, idx) => {
    const num = idx + 1;
    return {
      episodeRef: {
        canonicalMediaId: mediaId,
        canonicalEpisodeId: `ep-${num}`,
        episodeNumber: num,
      },
      titles: [{ language: "en", value: `Episode ${num}` }],
      runtimeSeconds: 1440,
    };
  });
}

function makeAnime(
  id: string,
  entry?: LibraryEntry,
  totalEpisodes = 11,
): CanonicalMedia {
  return {
    ref: { canonicalId: id, domain: "MEDIA_DOMAIN_ANIME" },
    metadata: {
      domain: "MEDIA_DOMAIN_ANIME",
      titles: [{ language: "en", value: "Bocchi the Rock!" }],
      releaseYear: 2022,
      totalEpisodes,
      backdropUrl: "/fixtures/backdrop.svg",
      artwork: [{ kind: "poster", url: "/fixtures/poster.svg" }],
    },
    profileEntry: entry,
  };
}

function makePlayback(sessionId = "sess-m20"): ResolvePlaybackResponse {
  return {
    selectedOptionId: "opt-m20",
    primaryStream: {
      sessionId,
      streamUrl: "https://media.example.org/m20.mp4",
      deliveryMode: "DELIVERY_MODE_DIRECT_STREAM",
      container: "mp4",
      videoCodec: "h264",
      audioCodec: "aac",
      width: 1920,
      height: 1080,
    },
    subtitles: [],
  };
}

describe("M20: WGSL texture_external probe, discovery prewarm, tracker-synced episode state, instant scrobbling & ASS 1:1 lock", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    resetWebGpuLoaderCache();
    resetCapabilityProbeCache();
    resetDiscoveryPrewarmCache();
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
    resetWebGpuLoaderCache();
    resetCapabilityProbeCache();
    resetDiscoveryPrewarmCache();
    viewCache.clearAll();
    sessionStorage.clear();
    localStorage.clear();
    vi.restoreAllMocks();
  });

  describe("1. WGSL texture_external capability probe & session WebGPU fallback memory", () => {
    it("returns false and destroys device when WGSL texture_external compilation reports an error", async () => {
      const destroy = vi.fn();
      const createShaderModule = vi.fn(({ code }: { code: string }) => {
        expect(code).toContain("texture_external");
        return {
          getCompilationInfo: async () => ({
            messages: [
              {
                type: "error",
                message: "Capabilities(TEXTURE_EXTERNAL) is required",
              },
            ],
          }),
        };
      });

      const ok = await probeWebGpuRuntime({
        isSecureContext: true,
        hasVideoDecoder: true,
        hasAudioWorklet: true,
        gpu: {
          requestAdapter: async () => ({
            requestDevice: async () => ({
              importExternalTexture: vi.fn(),
              createShaderModule,
              destroy,
            }),
          }),
        },
      });

      expect(ok).toBe(false);
      expect(createShaderModule).toHaveBeenCalledOnce();
      expect(destroy).toHaveBeenCalledOnce();
    });

    it("returns false and destroys device when importExternalTexture is missing", async () => {
      const destroy = vi.fn();
      const ok = await probeWebGpuRuntime({
        isSecureContext: true,
        hasVideoDecoder: true,
        hasAudioWorklet: true,
        gpu: {
          requestAdapter: async () => ({
            requestDevice: async () => ({
              createShaderModule: vi.fn(),
              destroy,
            }),
          }),
        },
      });

      expect(ok).toBe(false);
      expect(destroy).toHaveBeenCalledOnce();
    });

    it("returns true and destroys device when importExternalTexture and WGSL texture_external compile cleanly", async () => {
      const destroy = vi.fn();
      const ok = await probeWebGpuRuntime({
        isSecureContext: true,
        hasVideoDecoder: true,
        hasAudioWorklet: true,
        gpu: {
          requestAdapter: async () => ({
            requestDevice: async () => ({
              importExternalTexture: vi.fn(),
              createShaderModule: () => ({
                getCompilationInfo: async () => ({
                  messages: [{ type: "warning", message: "unused" }],
                }),
              }),
              destroy,
            }),
          }),
        },
      });

      expect(ok).toBe(true);
      expect(destroy).toHaveBeenCalledOnce();
    });

    it("honors explicit supportsExternalTexture: false override", async () => {
      const requestAdapter = vi.fn(async () => ({}));
      const ok = await probeWebGpuRuntime({
        isSecureContext: true,
        hasVideoDecoder: true,
        hasAudioWorklet: true,
        supportsExternalTexture: false,
        gpu: { requestAdapter },
      });

      expect(ok).toBe(false);
      expect(requestAdapter).not.toHaveBeenCalled();
    });

    it("persists markWebGpuRuntimeIncompatible in sessionStorage, skips future probes, and invalidates capabilities cache", async () => {
      const requestAdapter = vi.fn(async () => ({
        requestDevice: async () => ({
          importExternalTexture: vi.fn(),
          createShaderModule: () => ({
            getCompilationInfo: async () => ({ messages: [] }),
          }),
          destroy: vi.fn(),
        }),
      }));

      vi.stubGlobal("isSecureContext", true);
      vi.stubGlobal("VideoDecoder", function VideoDecoder() {});
      vi.stubGlobal("AudioWorkletNode", function AudioWorkletNode() {});
      Object.defineProperty(navigator, "gpu", {
        configurable: true,
        value: { requestAdapter },
      });

      try {
        const before = await probeBrowserCapabilities();
        expect(before.rendererMode).toBe("webgpu");
        expect(before.capabilities.supportsWebgpu).toBe(true);
        expect(requestAdapter).toHaveBeenCalledTimes(1);

        markWebGpuRuntimeIncompatible("pipeline-creation-failed");
        expect(isWebGpuRuntimeMarkedIncompatible()).toBe(true);
        expect(sessionStorage.getItem("suyori:webgpu-incompatible")).toBe(
          "pipeline-creation-failed",
        );

        // Immediately short-circuits without touching navigator.gpu again.
        expect(await probeWebGpuRuntime()).toBe(false);
        expect(requestAdapter).toHaveBeenCalledTimes(1);

        // defaultProbeCache in capabilities.ts was invalidated automatically.
        const after = await probeBrowserCapabilities();
        expect(after.rendererMode).toBe("html5");
        expect(after.capabilities.supportsWebgpu).toBe(false);
        expect(requestAdapter).toHaveBeenCalledTimes(1);

        // resetWebGpuLoaderCache clears both sessionStorage and capability cache.
        resetWebGpuLoaderCache();
        expect(isWebGpuRuntimeMarkedIncompatible()).toBe(false);
        expect(sessionStorage.getItem("suyori:webgpu-incompatible")).toBeNull();
        const recovered = await probeBrowserCapabilities();
        expect(recovered.rendererMode).toBe("webgpu");
        expect(requestAdapter).toHaveBeenCalledTimes(2);
      } finally {
        Reflect.deleteProperty(navigator, "gpu");
      }
    });

    it("marks WebGPU permanently incompatible from WebGpuPlaybackEngine only on permanent runtime/GPU errors", async () => {
      const stage = document.createElement("div");
      const video = document.createElement("video");

      const makeEngineForReason = (reason: string) => {
        const mod: WebGpuEmbeddedModule = {
          isEmbeddedPlayerSupported: () => true,
          warmUp: async () => {},
          createEmbeddedPlayer: () => ({
            open: async () => ({ eligible: false, reason }),
            play: () => {},
            pause: () => {},
            seek: () => {},
            setVolume: () => {},
            setMuted: () => {},
            setRate: () => {},
            setPasses: async () => ({ activePasses: [] }),
            setHDROutput: async () => {},
            pictureStream: () => null,
            setPictureInPicture: () => {},
            setAudio: async () => ({ eligible: false, reason }),
            presentedMs: () => null,
            stats: () => null,
            destroy: () => {},
          }),
        };
        const onFallback = vi.fn();
        const engine = new WebGpuPlaybackEngine({
          onFallback,
          loadEngineModule: async () => mod,
        });
        engine.bindSurface(stage, video);
        engine.load({
          streamUrl: "https://media.example.org/test.mkv",
          container: "mkv",
          startSeconds: 0,
          paused: false,
          playbackRate: 1,
          volume: 1,
          muted: false,
          shaderPreset: "off",
          hdrOutput: false,
          hdrDisplaySupported: false,
        });
        return { engine, onFallback };
      };

      // Transient / stream-specific fallback must NOT permanently disable WebGPU.
      const transient = makeEngineForReason("codec-unsupported");
      await vi.waitFor(() => expect(transient.onFallback).toHaveBeenCalledOnce());
      expect(isWebGpuRuntimeMarkedIncompatible()).toBe(false);
      transient.engine.destroy();

      // Permanent GPU/pipeline errors DO persist session incompatibility.
      for (const permanentReason of [
        "pipeline-creation-failed",
        "gpu-unavailable",
        "device-lost",
      ]) {
        resetWebGpuLoaderCache();
        const perm = makeEngineForReason(permanentReason);
        await vi.waitFor(() => expect(perm.onFallback).toHaveBeenCalledOnce());
        expect(isWebGpuRuntimeMarkedIncompatible()).toBe(true);
        expect(sessionStorage.getItem("suyori:webgpu-incompatible")).toBe(
          permanentReason,
        );
        perm.engine.destroy();
      }

      // Missing WebGPU engine module (`webgpu-engine-unavailable`) also persists.
      resetWebGpuLoaderCache();
      const missingFallback = vi.fn();
      const missingEngine = new WebGpuPlaybackEngine({
        onFallback: missingFallback,
        loadEngineModule: async () => null,
      });
      missingEngine.bindSurface(stage, video);
      missingEngine.load({
        streamUrl: "https://media.example.org/test.mkv",
        container: "mkv",
        startSeconds: 0,
        paused: false,
        playbackRate: 1,
        volume: 1,
        muted: false,
        shaderPreset: "off",
        hdrOutput: false,
        hdrDisplaySupported: false,
      });
      await vi.waitFor(() => expect(missingFallback).toHaveBeenCalledOnce());
      expect(isWebGpuRuntimeMarkedIncompatible()).toBe(true);
      expect(sessionStorage.getItem("suyori:webgpu-incompatible")).toBe(
        "webgpu-engine-unavailable",
      );
      missingEngine.destroy();
    });
  });

  describe("2. Title Details debounced read-only discovery prewarm", () => {
    it("debounces 300ms, dedupes within 2-minute TTL, preserves dispatched RPC across unmount, cancels pending debounce on early unmount, and ignores errors silently", async () => {
      vi.useFakeTimers();
      const client = new SuyoriConnectClient({
        fetchImpl: vi.fn(async () => Response.json({ conflicts: [] })),
      });
      const signals: AbortSignal[] = [];
      const listSpy = vi
        .spyOn(client.playback, "listPlaybackOptions")
        .mockImplementation(async (_req, signal) => {
          if (signal) signals.push(signal);
          return { options: [] };
        });

      const episodes = makeEpisodes("anime-prewarm", 3);
      const media = makeAnime("anime-prewarm");

      const renderDetail = (
        status: "loading" | "ready" | "failed",
        selectedEpisode?: EpisodeMetadata,
      ) =>
        act(async () => {
          root.render(
            <TitleDetailsView
              client={client}
              profileId="p1"
              media={media}
              episodes={episodes}
              selectedEpisode={selectedEpisode}
              relations={[]}
              status={status}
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

      // While still loading, prewarm must NOT fire even after 300ms.
      await renderDetail("loading", episodes[0]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(DISCOVERY_PREWARM_DEBOUNCE_MS + 100);
      });
      expect(listSpy).not.toHaveBeenCalled();

      // Once ready, prewarm waits for the 300ms debounce.
      await renderDetail("ready", episodes[0]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(DISCOVERY_PREWARM_DEBOUNCE_MS - 1);
      });
      expect(listSpy).not.toHaveBeenCalled();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(listSpy).toHaveBeenCalledTimes(1);
      expect(listSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          profileId: "p1",
          canonicalMediaId: "anime-prewarm",
          canonicalEpisodeId: "ep-1",
          client: expect.objectContaining({ platform: "web" }),
        }),
        expect.any(AbortSignal),
      );

      // Unmounting after dispatch preserves the in-flight RPC so Core's cache/singleflight
      // warms, and revisiting within the 2-minute TTL does NOT re-request.
      await act(async () => root.render(null));
      expect(signals[0]?.aborted).toBe(false);
      await renderDetail("ready", episodes[0]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(DISCOVERY_PREWARM_DEBOUNCE_MS + 50);
      });
      expect(listSpy).toHaveBeenCalledTimes(1);

      // After the 2-minute TTL expires, revisiting prewarms again and errors stay silent.
      listSpy.mockRejectedValueOnce(new Error("transient discovery error"));
      await act(async () => root.render(null));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(DISCOVERY_PREWARM_TTL_MS + 100);
      });
      await renderDetail("ready", episodes[0]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(DISCOVERY_PREWARM_DEBOUNCE_MS + 10);
      });
      expect(listSpy).toHaveBeenCalledTimes(2);
      expect(host.querySelector('[role="alert"]')).toBeNull();

      // Unmounting before 300ms cancels the debounce cleanly (0 extra RPC calls).
      resetDiscoveryPrewarmCache();
      await act(async () => root.render(null));
      await renderDetail("ready", episodes[0]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(150);
      });
      await act(async () => root.render(null));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      expect(listSpy).toHaveBeenCalledTimes(2);
      // Standalone movie prewarms with canonicalEpisodeId: undefined.
      resetDiscoveryPrewarmCache();
      const movieMedia: CanonicalMedia = {
        ref: { canonicalId: "movie-1", domain: "MEDIA_DOMAIN_MOVIE" },
        metadata: {
          domain: "MEDIA_DOMAIN_MOVIE",
          titles: [{ language: "en", value: "Spirited Away" }],
        },
      };
      await act(async () => {
        root.render(
          <TitleDetailsView
            client={client}
            profileId="p1"
            media={movieMedia}
            episodes={[]}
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
      await act(async () => {
        await vi.advanceTimersByTimeAsync(DISCOVERY_PREWARM_DEBOUNCE_MS + 10);
      });
      expect(listSpy).toHaveBeenCalledTimes(3);
      expect(listSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          profileId: "p1",
          canonicalMediaId: "movie-1",
          canonicalEpisodeId: undefined,
        }),
        expect.any(AbortSignal),
      );
    });
  });

  describe("3. Tracker-synced episode watched state & pickInitialEpisode", () => {
    it("marks Eps 1-7 watched and picks Ep 8 when progressCount = 7 and watchedEpisodeIds = [ep-1]", async () => {
      const episodes = makeEpisodes("anime-tracker", 11);
      const entry: LibraryEntry = {
        profileId: "p1",
        status: "WATCH_STATUS_WATCHING",
        progressCount: 7,
        watchedEpisodeIds: ["ep-1"],
      };

      const watchedFlags = episodes.map((ep, idx) =>
        isEpisodeWatched(ep, entry, idx),
      );
      expect(watchedFlags).toEqual([
        true,
        true,
        true,
        true,
        true,
        true,
        true,
        false,
        false,
        false,
        false,
      ]);

      const picked = pickInitialEpisode(episodes, entry);
      expect(picked?.episodeRef?.canonicalEpisodeId).toBe("ep-8");
      expect(picked?.episodeRef?.episodeNumber).toBe(8);

      // Specials and Episode 0 are NOT implicitly marked watched by progressCount,
      // and pickInitialEpisode skips unwatched specials to pick the next regular episode.
      const specialEp: EpisodeMetadata = {
        episodeRef: {
          canonicalMediaId: "anime-tracker",
          canonicalEpisodeId: "ep-sp-0",
          kind: "EPISODE_KIND_SPECIAL",
          seasonNumber: 0,
          episodeNumber: 0,
        },
        titles: [{ language: "en", value: "Prologue Special" }],
      };
      expect(isEpisodeWatched(specialEp, entry, 0)).toBe(false);
      expect(
        pickInitialEpisode([specialEp, ...episodes], entry)?.episodeRef
          ?.canonicalEpisodeId,
      ).toBe("ep-8");

      // Explicitly watched specials still count as watched.
      expect(
        isEpisodeWatched(
          specialEp,
          { ...entry, watchedEpisodeIds: ["ep-1", "ep-sp-0"] },
          0,
        ),
      ).toBe(true);

      // Render TitleDetailsView to confirm UI badges and primary CTA show "Resume Ep 8".
      const client = new SuyoriConnectClient({
        fetchImpl: vi.fn(async () => Response.json({ conflicts: [] })),
      });
      const media = makeAnime("anime-tracker", entry, 11);

      await act(async () => {
        root.render(
          <TitleDetailsView
            client={client}
            profileId="p1"
            media={media}
            episodes={episodes}
            selectedEpisode={picked}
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

      const playBtn = host.querySelector<HTMLButtonElement>(
        '[data-testid="detail-play-button"]',
      );
      expect(playBtn?.textContent).toContain("Resume Ep 8");

      const watchedNums = Array.from(
        host.querySelectorAll(".episode-card.watched"),
      ).map((el) => Number(el.getAttribute("data-episode-number")));
      expect(watchedNums).toEqual([1, 2, 3, 4, 5, 6, 7]);

      const nextUp = host.querySelector(".episode-card.next-up");
      expect(nextUp?.getAttribute("data-episode-number")).toBe("8");
    });
  });

  describe("4. Immediate 85% completion trigger, in-app Back flush & live Home/Library viewCache sync", () => {
    it("triggers immediate progress report once upon crossing 85% without waiting 10s, and flushes visible Back unmount via progressQueue", async () => {
      vi.useFakeTimers();
      let vis: DocumentVisibilityState = "visible";
      vi.spyOn(document, "visibilityState", "get").mockImplementation(() => vis);

      const client = new SuyoriConnectClient();
      vi.spyOn(client.playback, "resolvePlayback").mockResolvedValue(
        makePlayback("sess-85"),
      );
      vi.spyOn(client.playback, "stopPlaybackSession").mockResolvedValue({
        released: true,
      });
      vi.spyOn(client.playback, "listPlaybackOptions").mockResolvedValue({
        options: [],
      });
      const keepaliveSpy = vi
        .spyOn(client.playback, "reportPlaybackProgressKeepalive")
        .mockResolvedValue({});

      const onWatched = vi.fn();
      const reportRpcSpy = vi
        .spyOn(client.playback, "reportPlaybackProgress")
        .mockImplementation(async (req) => ({
          autoMarkedWatched: req.positionSeconds / req.durationSeconds >= 0.85,
        }));
      const queue = createProgressQueue({
        client,
        userId: "u1",
        profileId: "p1",
        serverBaseUrl: "http://localhost:3000",
        onChange: () => {},
        onWatched,
      });

      const events: ReportPlaybackProgressRequest[] = [];
      const episodes = makeEpisodes("anime-85", 11);
      const media = makeAnime("anime-85");

      await act(async () => {
        root.render(
          <PlayerView
            client={client}
            profileId="p1"
            media={media}
            episode={episodes[7]}
            onProgress={(ev) => {
              events.push(ev);
              queue.enqueue(ev);
            }}
          />,
        );
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      const video = host.querySelector<HTMLVideoElement>(
        '[data-testid="player-video"]',
      )!;
      Object.defineProperties(video, {
        duration: { configurable: true, value: 1000 },
        paused: { configurable: true, writable: true, value: false },
        readyState: { configurable: true, value: 4 },
      });

      // Start playing at 0s -> initial start progress report fires.
      await act(async () => {
        video.dispatchEvent(new Event("loadedmetadata"));
        video.dispatchEvent(new Event("playing"));
      });
      expect(events).toHaveLength(1);
      expect(events[0]?.positionSeconds).toBe(0);
      expect(onWatched).not.toHaveBeenCalled();

      // Advance to 84% -> still below 85%, no extra report before 10s heartbeat.
      video.currentTime = 840;
      await act(async () => {
        video.dispatchEvent(new Event("timeupdate"));
      });
      expect(events).toHaveLength(1);

      // Cross 85% (850 / 1000) -> fires IMMEDIATELY without advancing the 10s timer!
      video.currentTime = 850;
      await act(async () => {
        video.dispatchEvent(new Event("timeupdate"));
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(events).toHaveLength(2);
      expect(events[1]?.positionSeconds).toBe(850);
      expect(events[1]?.paused).toBe(false);
      expect(onWatched).toHaveBeenCalledWith("anime-85");

      // Subsequent timeupdates past 85% do NOT spam extra completion reports.
      video.currentTime = 860;
      await act(async () => {
        video.dispatchEvent(new Event("timeupdate"));
      });
      video.currentTime = 880;
      await act(async () => {
        video.dispatchEvent(new Event("timeupdate"));
      });
      expect(events).toHaveLength(2);

      // Clicking Back (visible unmount) flushes final paused position via onProgress/progressQueue, NOT keepalive!
      video.currentTime = 890;
      await act(async () => {
        video.dispatchEvent(new Event("timeupdate"));
      });
      await act(async () => {
        root.render(null);
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(events).toHaveLength(3);
      expect(events[2]).toMatchObject({
        canonicalMediaId: "anime-85",
        canonicalEpisodeId: "ep-8",
        positionSeconds: 890,
        paused: true,
      });
      expect(keepaliveSpy).not.toHaveBeenCalled();
      expect(reportRpcSpy).toHaveBeenCalledTimes(3);
      queue.dispose();
    });

    it("patches Home, Continue Watching, and Library viewCache entries live when detail.refresh() updates profileEntry", async () => {
      const episodes = makeEpisodes("anime-sync", 11);
      const initialEntry: LibraryEntry = {
        profileId: "p1",
        media: { canonicalId: "anime-sync", domain: "MEDIA_DOMAIN_ANIME" },
        status: "WATCH_STATUS_WATCHING",
        progressCount: 7,
        watchedEpisodeIds: ["ep-1"],
      };
      const updatedEntry: LibraryEntry = {
        ...initialEntry,
        progressCount: 8,
        watchedEpisodeIds: ["ep-1", "ep-8"],
      };
      const initialMedia = makeAnime("anime-sync", initialEntry, 11);
      const updatedMedia = makeAnime("anime-sync", updatedEntry, 11);

      // Pre-populate cached Home layout, Continue Watching, and Library snapshots.
      viewCache.setLayout("p1", "home", {
        shelves: [
          {
            shelfId: "trending",
            title: "Trending",
            placement: "home",
            items: [initialMedia],
          },
        ],
        updatedAt: Date.now(),
      });
      viewCache.setContinueWatching("p1", undefined, [initialMedia]);
      viewCache.setLibrary("p1", [initialMedia]);

      let getMediaCalls = 0;
      const client = new SuyoriConnectClient({
        fetchImpl: vi.fn(async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url.endsWith("/GetMedia")) {
            getMediaCalls += 1;
            return Response.json({
              media: getMediaCalls === 1 ? initialMedia : updatedMedia,
              episodes,
              episodeProgress: [],
              relations: [],
            });
          }
          if (url.endsWith("/GetLayout")) {
            return Response.json({
              shelves: [
                {
                  shelfId: "trending",
                  title: "Trending",
                  placement: "home",
                  items: [initialMedia],
                },
              ],
            });
          }
          if (url.endsWith("/ListLibraryEntries")) {
            return Response.json({ entries: [initialEntry], media: [initialMedia] });
          }
          return Response.json({ conflicts: [] });
        }),
      });

      let detailHandle!: ReturnType<typeof useMediaDetail>;
      function Harness() {
        detailHandle = useMediaDetail(client, "p1");
        return null;
      }

      await act(async () => {
        root.render(<Harness />);
      });
      await act(async () => {
        await detailHandle.load(initialMedia);
      });
      expect(detailHandle.media?.profileEntry?.progressCount).toBe(7);

      // Simulate autoMarkedWatched triggering detail.refresh(mediaId).
      await act(async () => {
        detailHandle.refresh("anime-sync");
      });
      await vi.waitFor(() =>
        expect(detailHandle.media?.profileEntry?.progressCount).toBe(8),
      );

      // All three viewCache surfaces reflect 8/11 immediately without reloading!
      expect(viewCache.getLibrary("p1")?.[0]?.profileEntry?.progressCount).toBe(8);
      expect(
        viewCache.getContinueWatching("p1", undefined)?.[0]?.profileEntry
          ?.progressCount,
      ).toBe(8);
      expect(
        viewCache.getLayout("p1", "home")?.shelves?.[0]?.items?.[0]?.profileEntry
          ?.progressCount,
      ).toBe(8);

      // Navigating to LibraryView and HomeView immediately renders 8 / 11 and Ep 9 of 11.
      const pendingClient = new SuyoriConnectClient({
        fetchImpl: vi.fn(() => new Promise<Response>(() => {})),
      });
      await act(async () => {
        root.render(
          <LibraryView
            client={pendingClient}
            profileId="p1"
            onSelectMedia={() => {}}
            onOpenDiscover={() => {}}
            onOpenSettings={() => {}}
            onToast={() => {}}
          />,
        );
      });
      expect(host.textContent).toContain("8 / 11");

      await act(async () => {
        root.render(
          <HomeView
            client={pendingClient}
            profileId="p1"
            placement={domainPlacement("home")}
            onSelectMedia={() => {}}
            onPlayMedia={() => {}}
            onOpenSearch={() => {}}
            onOpenSettings={() => {}}
          />,
        );
      });
      expect(host.textContent).toContain("Ep 9 of 11");
    });
  });

  describe("5. ASS/PGS 1:1 video frame coordinate lock", () => {
    it("locks .ass-overlay 1:1 to video frame without hover-shift overrides while preserving plain-text VTT hud-up lift", () => {
      const playbackCss = readFileSync(
        path.join(SRC_ROOT, "styles/playback.css"),
        "utf8",
      );
      const timelineCss = readFileSync(
        path.join(SRC_ROOT, "styles/player-timeline.css"),
        "utf8",
      );

      const assBlock = playbackCss.match(/\.ass-overlay\s*\{[^}]*\}/)?.[0] ?? "";
      expect(assBlock).toContain("position: absolute;");
      expect(assBlock).toContain("inset: 0;");
      expect(assBlock).toContain("width: 100%;");
      expect(assBlock).toContain("max-width: 100%;");
      expect(assBlock).toContain("height: 100%;");
      expect(assBlock).toContain("max-height: 100%;");
      expect(assBlock).toContain("object-fit: contain;");
      expect(assBlock).toContain("pointer-events: none;");
      expect(assBlock).toContain("z-index: 3;");

      // Zero hover-shrink or popover-gutter overrides on .ass-overlay.
      expect(playbackCss).not.toMatch(/data-hud-visible[^\n]*\.ass-overlay/);
      expect(playbackCss).not.toMatch(/data-popover-open[^\n]*\.ass-overlay/);

      // Dual scrims stay below .ass-overlay (z-index 2 < 3).
      expect(playbackCss).toMatch(/\.cinema-scrims\s*\{[\s\S]*?z-index:\s*2;/);

      // Plain text VTT/SRT captions still lift above visible HUD.
      expect(timelineCss).toMatch(
        /\.subtitle-cue-banner\.hud-up\s*\{[\s\S]*?bottom:\s*calc\(108px/,
      );
    });
  });
});
