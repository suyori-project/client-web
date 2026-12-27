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
import {
  TrackPickerPopover,
  type BrowserAudioTrack,
} from "../components/player/TrackPickerPopover.tsx";
import * as capabilities from "../player/capabilities.ts";
import {
  buildProfileAudioPreference,
  canonicalizeLanguageCode,
  inferLanguageFromLabel,
  normalizeLanguageTag,
} from "../player/engine/audioLanguage.ts";
import {
  attachHlsStream,
  HLS_FRAG_LOOP_THRESHOLD,
  resetHlsModulePreloadCache,
  type HlsConstructorLike,
  type HlsInstanceLike,
  type HlsTrackLike,
} from "../player/engine/hlsAdapter.ts";
import { matchAudioTrack } from "../player/engine/types.ts";
import { UnifiedPlaybackEngine } from "../player/engine/UnifiedPlaybackEngine.ts";
import * as webgpuLoader from "../player/webgpu/loader.ts";
import type {
  WebGpuEmbeddedModule,
  WebGpuEmbeddedPlayer,
  WebGpuStats,
} from "../player/webgpu/types.ts";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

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

function makeOrderedFakeHls(options?: {
  initialTracks?: HlsTrackLike[];
  initialActiveTrack?: number;
  allTracks?: HlsTrackLike[];
  supportSetAudioOption?: boolean;
}) {
  const listeners = new Map<string, Array<(ev: string, data: unknown) => void>>();
  let tracks: HlsTrackLike[] = [...(options?.initialTracks ?? [])];
  let allTracks: HlsTrackLike[] = [...(options?.allTracks ?? tracks)];
  let activeTrack = options?.initialActiveTrack ?? 0;

  const harness = {
    configs: [] as Array<Record<string, unknown> | undefined>,
    callLog: [] as string[],
    startLoadArgs: [] as Array<number | undefined>,
    selectedAudioOptions: [] as HlsTrackLike[],
    stopLoadCalls: 0,
    destroyed: false,
    instance: null as HlsInstanceLike | null,
    get audioTrack() {
      return activeTrack;
    },
    setAudioTracks(nextTracks: HlsTrackLike[], active = activeTrack) {
      tracks = [...nextTracks];
      activeTrack = active;
    },
    setAllAudioTracks(nextTracks: HlsTrackLike[]) {
      allTracks = [...nextTracks];
    },
    emit(event: string, data?: unknown) {
      for (const fn of listeners.get(event) ?? []) {
        fn(event, data);
      }
    },
    ctor: null as unknown as HlsConstructorLike,
  };

  class FakeHls implements HlsInstanceLike {
    static isSupported = () => true;
    static Events = {
      MANIFEST_PARSED: "hlsManifestParsed",
      LEVEL_UPDATED: "hlsLevelUpdated",
      AUDIO_TRACKS_UPDATED: "hlsAudioTracksUpdated",
      AUDIO_TRACK_SWITCHED: "hlsAudioTrackSwitched",
      FRAG_LOADED: "hlsFragLoaded",
      ERROR: "hlsError",
    };
    static ErrorTypes = {
      NETWORK_ERROR: "networkError",
      MEDIA_ERROR: "mediaError",
    };

    constructor(config?: Record<string, unknown>) {
      harness.configs.push(config);
      harness.instance = this;
    }

    get audioTracks() {
      return tracks;
    }
    get allAudioTracks() {
      return allTracks;
    }
    get audioTrack() {
      return activeTrack;
    }
    set audioTrack(idx: number) {
      activeTrack = idx;
      harness.callLog.push(`setAudioTrack:${idx}`);
      harness.emit(FakeHls.Events.AUDIO_TRACK_SWITCHED, { id: idx });
    }
    loadSource(url: string) {
      harness.callLog.push(`loadSource:${url}`);
    }
    attachMedia() {
      harness.callLog.push("attachMedia");
    }
    startLoad(startPosition?: number) {
      harness.startLoadArgs.push(startPosition);
      harness.callLog.push(`startLoad:${startPosition ?? "default"}`);
    }
    stopLoad() {
      harness.stopLoadCalls += 1;
      harness.callLog.push("stopLoad");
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

  if (options?.supportSetAudioOption) {
    (FakeHls.prototype as HlsInstanceLike).setAudioOption = (
      opt: HlsTrackLike,
    ) => {
      harness.selectedAudioOptions.push(opt);
      harness.callLog.push(`setAudioOption:${opt.lang ?? opt.name ?? ""}`);
      return opt;
    };
  }

  harness.ctor = FakeHls as unknown as HlsConstructorLike;
  return harness;
}

describe("M24: Profile audio preferences, ISO-639-1/2 normalization, and pre-start HLS audio selection", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    capabilities.resetCapabilityProbeCache();
    resetHlsModulePreloadCache();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    await act(async () => root.unmount());
    host.remove();
    capabilities.resetCapabilityProbeCache();
    resetHlsModulePreloadCache();
    vi.restoreAllMocks();
  });

  describe("1. ISO-639-1/2 language normalization and matchAudioTrack()", () => {
    it("canonicalizes ISO-639-2/B & T codes, BCP-47 tags, and display names cleanly", () => {
      expect(canonicalizeLanguageCode("jpn")).toBe("ja");
      expect(canonicalizeLanguageCode("ENG")).toBe("en");
      expect(canonicalizeLanguageCode("ger")).toBe("de");
      expect(canonicalizeLanguageCode("deu")).toBe("de");
      expect(canonicalizeLanguageCode("fre")).toBe("fr");
      expect(canonicalizeLanguageCode("fra")).toBe("fr");
      expect(canonicalizeLanguageCode("chi")).toBe("zh");
      expect(canonicalizeLanguageCode("zho")).toBe("zh");
      expect(canonicalizeLanguageCode("dut")).toBe("nl");
      expect(canonicalizeLanguageCode("nld")).toBe("nl");
      expect(canonicalizeLanguageCode("nor")).toBe("no");
      expect(canonicalizeLanguageCode("nob")).toBe("no");
      expect(canonicalizeLanguageCode("nno")).toBe("no");
      expect(canonicalizeLanguageCode("cze")).toBe("cs");
      expect(canonicalizeLanguageCode("ces")).toBe("cs");
      expect(canonicalizeLanguageCode("rum")).toBe("ro");
      expect(canonicalizeLanguageCode("ron")).toBe("ro");
      expect(canonicalizeLanguageCode("gre")).toBe("el");
      expect(canonicalizeLanguageCode("ell")).toBe("el");
      expect(canonicalizeLanguageCode("may")).toBe("ms");
      expect(canonicalizeLanguageCode("msa")).toBe("ms");

      expect(normalizeLanguageTag("pt_BR")).toEqual({ tag: "pt-br", base: "pt" });
      expect(normalizeLanguageTag("por_BR")).toEqual({ tag: "pt-br", base: "pt" });
      expect(normalizeLanguageTag("ja-JP")).toEqual({ tag: "ja-jp", base: "ja" });
      expect(normalizeLanguageTag("jpn")).toEqual({ tag: "ja", base: "ja" });

      expect(inferLanguageFromLabel("Japanese (FLAC · 2ch)")).toBe("ja");
      expect(inferLanguageFromLabel("Brazilian Portuguese")).toBe("pt");
      expect(inferLanguageFromLabel("Turkish Stereo")).toBe("tr");
      expect(inferLanguageFromLabel("Audio 1")).toBe("");
    });

    it("matches ordered preferredLanguages across ISO-639-1/2, prioritizes exact BCP-47 over base, deprioritizes commentary, and uses label fallback only when track language is empty", () => {
      // ISO-639-1 <-> ISO-639-2 bidirectional matching & preference ordering.
      const dualTracks: BrowserAudioTrack[] = [
        { id: "0", label: "English", language: "eng", enabled: true },
        { id: "1", label: "Japanese", language: "jpn", enabled: false },
      ];
      expect(
        matchAudioTrack(dualTracks, { preferredLanguages: ["ja", "en"] })?.id,
      ).toBe("1");
      expect(
        matchAudioTrack(dualTracks, { preferredLanguages: ["fr", "en"] })?.id,
      ).toBe("0");

      // Exact BCP-47 tag match ("pt-BR") beats base ("pt"), and "pt-BR" falls back to "pt"/"por" when absent.
      const portugueseTracks: BrowserAudioTrack[] = [
        { id: "0", label: "Portuguese (EU)", language: "pt", enabled: true },
        { id: "1", label: "Portuguese (Brazil)", language: "pt_BR", enabled: false },
      ];
      expect(
        matchAudioTrack(portugueseTracks, { preferredLanguages: ["pt-BR", "en"] })
          ?.id,
      ).toBe("1");
      expect(
        matchAudioTrack(
          [{ id: "0", label: "Portuguese", language: "por", enabled: true }],
          { preferredLanguages: ["pt-BR"] },
        )?.id,
      ).toBe("0");

      // Non-commentary beats commentary in exact, base, and label fallback tiers; commentary still matches when alone.
      const commentaryTracks: BrowserAudioTrack[] = [
        { id: "0", label: "Japanese Commentary", language: "jpn", enabled: true },
        { id: "1", label: "Japanese", language: "ja", enabled: false },
      ];
      expect(
        matchAudioTrack(commentaryTracks, { preferredLanguages: ["ja"] })?.id,
      ).toBe("1");
      expect(
        matchAudioTrack(
          [
            { id: "0", label: "Director's Commentary", language: "ja-JP", enabled: false },
            { id: "1", label: "Japanese Stereo", language: "ja-JP", enabled: false },
          ],
          { preferredLanguages: ["ja"] },
        )?.id,
      ).toBe("1");
      expect(
        matchAudioTrack(
          [{ id: "0", label: "Japanese Commentary", language: "jpn", enabled: false }],
          { preferredLanguages: ["ja"] },
        )?.id,
      ).toBe("0");

      // Display-name label fallback applies when language is empty/und, deprioritizes commentary, and never overrides explicit non-matching language.
      const labelFallbackTracks: BrowserAudioTrack[] = [
        { id: "0", label: "Japanese Dub", language: "en", enabled: true },
        { id: "1", label: "Japanese Commentary", language: "", enabled: false },
        { id: "2", label: "Japanese Stereo", language: "", enabled: false },
      ];
      expect(
        matchAudioTrack(labelFallbackTracks, { preferredLanguages: ["ja"] })?.id,
      ).toBe("2");
      expect(
        matchAudioTrack(
          [{ id: "0", label: "Japanese Dub", language: "en", enabled: true }],
          { preferredLanguages: ["ja"] },
        ),
      ).toBeUndefined();

      // Explicit selection preserves user's explicit commentary track via canonical language + exact label match.
      expect(
        matchAudioTrack(commentaryTracks, {
          id: "99",
          language: "ja",
          label: "Japanese Commentary",
        })?.id,
      ).toBe("0");
    });

    it("builds profile audio preferences with anime preferOriginalAudio fallback when preferredAudioLanguages is empty", () => {
      expect(
        buildProfileAudioPreference(
          { preferredAudioLanguages: [" ja ", "", "en"], preferOriginalAudio: true },
          "MEDIA_DOMAIN_ANIME",
        ),
      ).toEqual({ preferredLanguages: ["ja", "en"] });

      expect(
        buildProfileAudioPreference(
          { preferredAudioLanguages: [], preferOriginalAudio: true },
          "MEDIA_DOMAIN_ANIME",
        ),
      ).toEqual({ preferredLanguages: ["ja"] });

      expect(
        buildProfileAudioPreference(
          { preferredAudioLanguages: ["   "], preferOriginalAudio: true },
          "MEDIA_DOMAIN_ANIME",
        ),
      ).toEqual({ preferredLanguages: ["ja"] });

      expect(
        buildProfileAudioPreference(
          { preferredAudioLanguages: [], preferOriginalAudio: true },
          "MEDIA_DOMAIN_MOVIE",
        ),
      ).toBeUndefined();

      expect(
        buildProfileAudioPreference(
          { preferredAudioLanguages: [], preferOriginalAudio: false },
          "MEDIA_DOMAIN_ANIME",
        ),
      ).toBeUndefined();

      expect(
        buildProfileAudioPreference(
          { preferredAudioLanguages: ["en"], preferOriginalAudio: true },
          "MEDIA_DOMAIN_ANIME",
        ),
      ).toEqual({ preferredLanguages: ["en"] });

      expect(
        buildProfileAudioPreference(undefined, "MEDIA_DOMAIN_ANIME"),
      ).toBeUndefined();
    });
  });

  describe("2. attachHlsStream pre-start audio selection & audio switch loop-guard safety", () => {
    it("configures autoStartLoad: false and selects preferred Japanese track BEFORE calling hls.startLoad(startPosition)", async () => {
      const fakeHls = makeOrderedFakeHls({
        initialTracks: [
          { id: 0, name: "English", lang: "en", default: true },
          { id: 1, name: "Japanese", lang: "ja", default: false },
        ],
        initialActiveTrack: 0,
      });
      const video = document.createElement("video");
      const audioUpdates: BrowserAudioTrack[][] = [];
      const onManifestReady = vi.fn();

      const handle = await attachHlsStream(
        video,
        {
          streamUrl: "/media/sessions/multi/master.m3u8",
          container: "hls",
          startSeconds: 42,
          paused: false,
          playbackRate: 1,
          volume: 1,
          muted: false,
          preferredAudioTrack: { preferredLanguages: ["ja", "en"] },
          shaderPreset: "off",
          hdrOutput: false,
          hdrDisplaySupported: false,
        },
        {
          onRoute: vi.fn(),
          onDuration: vi.fn(),
          onAudioTracks: (tracks) => audioUpdates.push(tracks),
          onManifestReady,
          onFatalError: vi.fn(),
        },
        { loadHlsModule: async () => ({ default: fakeHls.ctor }) },
      );

      expect(fakeHls.configs[0]).toMatchObject({
        autoStartLoad: false,
        startPosition: 42,
      });
      expect(fakeHls.startLoadArgs).toEqual([]);
      expect(fakeHls.audioTrack).toBe(0);

      fakeHls.emit(fakeHls.ctor.Events.MANIFEST_PARSED, {});

      expect(fakeHls.audioTrack).toBe(1);
      expect(fakeHls.startLoadArgs).toEqual([42]);
      expect(onManifestReady).toHaveBeenCalledOnce();

      const setAudioIdx = fakeHls.callLog.indexOf("setAudioTrack:1");
      const startLoadIdx = fakeHls.callLog.indexOf("startLoad:42");
      expect(setAudioIdx).toBeGreaterThan(-1);
      expect(startLoadIdx).toBeGreaterThan(setAudioIdx);

      expect(audioUpdates.at(-1)).toEqual([
        { id: "0", label: "English", language: "en", enabled: false },
        { id: "1", label: "Japanese", language: "ja", enabled: true },
      ]);
      handle?.destroy();
    });

    it("pre-selects via setAudioOption before startLoad when hls.js populates audioTracks on AUDIO_TRACKS_UPDATED", async () => {
      const enTrack: HlsTrackLike = { id: 0, name: "English", lang: "eng", default: true };
      const jaTrack: HlsTrackLike = { id: 1, name: "Japanese", lang: "jpn", default: false };
      const fakeHls = makeOrderedFakeHls({
        initialTracks: [],
        initialActiveTrack: -1,
        allTracks: [enTrack, jaTrack],
        supportSetAudioOption: true,
      });
      const video = document.createElement("video");

      const handle = await attachHlsStream(
        video,
        {
          streamUrl: "/media/sessions/multi-v17/master.m3u8",
          container: "hls",
          startSeconds: 0,
          paused: false,
          playbackRate: 1,
          volume: 1,
          muted: false,
          preferredAudioTrack: { preferredLanguages: ["ja", "en"] },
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
        { loadHlsModule: async () => ({ default: fakeHls.ctor }) },
      );

      fakeHls.emit(fakeHls.ctor.Events.MANIFEST_PARSED, {
        audioTracks: [enTrack, jaTrack],
      });
      expect(fakeHls.selectedAudioOptions).toEqual([jaTrack]);
      expect(fakeHls.callLog.indexOf("setAudioOption:jpn")).toBeLessThan(
        fakeHls.callLog.indexOf("startLoad:-1"),
      );

      // Simulate hls.js switchLevel populating tracksInGroup and emitting AUDIO_TRACKS_UPDATED before loading playlist.
      fakeHls.setAudioTracks([enTrack, jaTrack], -1);
      fakeHls.emit(fakeHls.ctor.Events.AUDIO_TRACKS_UPDATED, {
        audioTracks: [enTrack, jaTrack],
      });
      expect(fakeHls.audioTrack).toBe(1);
      handle?.destroy();
    });

    it("clears audio-type loop-guard counters on selectAudioTrack and AUDIO_TRACK_SWITCHED without affecting main video loop protection", async () => {
      vi.useFakeTimers();
      const fakeHls = makeOrderedFakeHls({
        initialTracks: [
          { id: 0, name: "English", lang: "en", default: true },
          { id: 1, name: "Japanese", lang: "ja", default: false },
        ],
        initialActiveTrack: 1,
      });
      const video = document.createElement("video");
      setBufferedRanges(video, [[0, 20]]);

      const audioUpdates: BrowserAudioTrack[][] = [];
      const fatalErrors: string[] = [];
      const handle = await attachHlsStream(
        video,
        {
          streamUrl: "/media/sessions/switch-safe/master.m3u8",
          container: "hls",
          startSeconds: 0,
          paused: false,
          playbackRate: 1,
          volume: 1,
          muted: false,
          preferredAudioTrack: { preferredLanguages: ["ja", "en"] },
          shaderPreset: "off",
          hdrOutput: false,
          hdrDisplaySupported: false,
        },
        {
          onRoute: vi.fn(),
          onDuration: vi.fn(),
          onAudioTracks: (tracks) => audioUpdates.push(tracks),
          onFatalError: (msg) => fatalErrors.push(msg),
        },
        { loadHlsModule: async () => ({ default: fakeHls.ctor }) },
      );
      fakeHls.emit(fakeHls.ctor.Events.MANIFEST_PARSED, {});

      // Accumulate threshold - 1 loads of identical audio sn=4 (and tiny audio frags).
      for (let i = 0; i < HLS_FRAG_LOOP_THRESHOLD - 1; i += 1) {
        fakeHls.emit(fakeHls.ctor.Events.FRAG_LOADED!, {
          frag: { sn: 4, type: "audio", stats: { loaded: 32 } },
          payload: new ArrayBuffer(32),
        });
      }
      // Also accumulate threshold - 1 tiny loads on main video track.
      for (let i = 0; i < HLS_FRAG_LOOP_THRESHOLD - 1; i += 1) {
        fakeHls.emit(fakeHls.ctor.Events.FRAG_LOADED!, {
          frag: { sn: 10 + i, type: "main", stats: { loaded: 24 } },
          payload: new ArrayBuffer(24),
        });
      }

      // Switch audio track mid-playback -> clears audio loop-guard counters and updates tracks cleanly.
      expect(handle?.selectAudioTrack("0")).toBe(true);
      expect(fakeHls.audioTrack).toBe(0);
      expect(audioUpdates.at(-1)).toEqual([
        { id: "0", label: "English", language: "en", enabled: true },
        { id: "1", label: "Japanese", language: "ja", enabled: false },
      ]);

      // Emit threshold - 1 more loads at sn=4 on the newly selected audio track -> must NOT trip guard!
      for (let i = 0; i < HLS_FRAG_LOOP_THRESHOLD - 1; i += 1) {
        fakeHls.emit(fakeHls.ctor.Events.FRAG_LOADED!, {
          frag: { sn: 4, type: "audio", stats: { loaded: 32 } },
          payload: new ArrayBuffer(32),
        });
      }
      expect(fakeHls.stopLoadCalls).toBe(0);
      expect(fakeHls.destroyed).toBe(false);
      expect(fatalErrors).toHaveLength(0);

      // Meanwhile, 1 more tiny main-track fragment still completes the main-track burst and trips the guard.
      fakeHls.emit(fakeHls.ctor.Events.FRAG_LOADED!, {
        frag: { sn: 99, type: "main", stats: { loaded: 24 } },
        payload: new ArrayBuffer(24),
      });
      expect(fakeHls.stopLoadCalls).toBe(1);
      handle?.destroy();
    });
  });

  describe("3. TrackPickerPopover audio language meta deduplication", () => {
    it("omits duplicate uppercase language meta when label matches language code, while keeping it for descriptive labels", async () => {
      await act(async () => {
        root.render(
          <TrackPickerPopover
            subtitles={[]}
            selectedSubtitleId=""
            onSelectSubtitle={vi.fn()}
            assStyling={true}
            onToggleAssStyling={vi.fn()}
            subtitleDelay={0}
            onChangeSubtitleDelay={vi.fn()}
            audioTracks={[
              { id: "0", label: "JA", language: "ja", enabled: true },
              { id: "1", label: "English", language: "en", enabled: false },
              { id: "2", label: "", language: "de", enabled: false },
            ]}
            onSelectAudioTrack={vi.fn()}
            onOpenVersions={vi.fn()}
            onClose={vi.fn()}
          />,
        );
      });

      const audioTab = Array.from(
        host.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
      ).find((b) => b.textContent === "Audio")!;
      await act(async () => audioTab.click());

      const items = Array.from(
        host.querySelectorAll<HTMLButtonElement>(".popover-item"),
      );
      expect(items).toHaveLength(3);

      // "JA" / "ja" -> no duplicate meta line.
      expect(items[0]!.querySelector(".popover-item-meta")).toBeNull();
      expect(items[0]!.textContent).toBe("JA");

      // "English" / "en" -> keeps "EN" meta line.
      expect(items[1]!.querySelector(".popover-item-meta")?.textContent).toBe(
        "EN",
      );

      // "" / "de" -> display label falls back to "de", no duplicate "DE" meta line.
      expect(items[2]!.querySelector(".popover-item-meta")).toBeNull();
      expect(items[2]!.textContent).toBe("de");
    });
  });

  describe("4. PlayerView profile audio preference wiring & manual override preservation", () => {
    const animeMedia: CanonicalMedia = {
      ref: { canonicalId: "anime-pref-1", domain: "MEDIA_DOMAIN_ANIME" },
      metadata: {
        domain: "MEDIA_DOMAIN_ANIME",
        titles: [{ language: "en", value: "Preference Test Series" }],
      },
    };
    const episode: EpisodeMetadata = {
      episodeRef: {
        canonicalMediaId: "anime-pref-1",
        canonicalEpisodeId: "ep-1",
        seasonNumber: 1,
        episodeNumber: 1,
      },
      titles: [{ language: "en", value: "Episode 1" }],
    };

    function makePlayback(id: string, container = "mp4"): ResolvePlaybackResponse {
      return {
        selectedOptionId: `opt-${id}`,
        primaryStream: {
          sessionId: `sess-${id}`,
          streamUrl: `/media/sessions/${id}/stream.${container}`,
          deliveryMode: "DELIVERY_MODE_DIRECT_STREAM",
          container,
          videoCodec: "h264",
          audioCodec: "aac",
          width: 1280,
          height: 720,
        },
        subtitles: [],
      };
    }

    it("wires profile preferredAudioLanguages into engine.load(), selects Japanese on initial load, and preserves user's manual switch to English across version switch", async () => {
      const client = new SuyoriConnectClient();
      vi.spyOn(client.playback, "stopPlaybackSession").mockResolvedValue({
        released: true,
      });
      vi.spyOn(client.playback, "listPlaybackOptions").mockResolvedValue({
        options: [
          {
            optionId: "opt-v1",
            releaseTitle: "Release v1",
            availability: "AVAILABILITY_STATE_INSTANT_CACHED",
          },
          {
            optionId: "opt-v2",
            releaseTitle: "Release v2",
            availability: "AVAILABILITY_STATE_INSTANT_CACHED",
          },
        ],
      });
      vi.spyOn(client.playback, "resolvePlayback")
        .mockResolvedValueOnce(makePlayback("v1", "mp4"))
        .mockResolvedValueOnce(makePlayback("v2", "mp4"));

      const loadSpy = vi.spyOn(UnifiedPlaybackEngine.prototype, "load");

      await act(async () => {
        root.render(
          <PlayerView
            client={client}
            profileId="p1"
            media={animeMedia}
            episode={episode}
            preferences={{
              preferredAudioLanguages: ["ja", "en"],
              preferredSubtitleLanguages: ["en"],
              preferOriginalAudio: true,
              autoSkipIntro: false,
              autoSkipOutro: false,
            }}
          />,
        );
      });

      expect(loadSpy).toHaveBeenCalledTimes(1);
      expect(loadSpy.mock.calls[0]![1].preferredAudioTrack).toEqual({
        preferredLanguages: ["ja", "en"],
      });

      const video = host.querySelector<HTMLVideoElement>(
        '[data-testid="player-video"]',
      )!;
      const tracksV1 = [
        { id: "a0", label: "English", language: "eng", enabled: true },
        { id: "a1", label: "Japanese", language: "jpn", enabled: false },
      ];
      Object.defineProperties(video, {
        duration: { configurable: true, value: 1440 },
        paused: { configurable: true, writable: true, value: true },
        audioTracks: { configurable: true, writable: true, value: tracksV1 },
      });
      vi.spyOn(video, "play").mockImplementation(async () => {
        Object.defineProperty(video, "paused", {
          configurable: true,
          writable: true,
          value: false,
        });
        video.dispatchEvent(new Event("playing"));
      });

      // Initial metadata load honors profile preference ["ja", "en"] and switches to Japanese ("jpn").
      await act(async () => video.dispatchEvent(new Event("loadedmetadata")));
      expect(tracksV1[0]!.enabled).toBe(false);
      expect(tracksV1[1]!.enabled).toBe(true);

      // User manually switches to English in TrackPickerPopover.
      await act(async () => {
        host
          .querySelector<HTMLButtonElement>('[data-testid="player-tracks-button"]')!
          .click();
      });
      const audioTab = Array.from(
        host.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
      ).find((b) => b.textContent === "Audio")!;
      await act(async () => audioTab.click());
      const engBtn = Array.from(
        host.querySelectorAll<HTMLButtonElement>(".popover-item"),
      ).find((b) => b.textContent?.includes("English"))!;
      await act(async () => engBtn.click());
      expect(tracksV1[0]!.enabled).toBe(true);
      expect(tracksV1[1]!.enabled).toBe(false);

      // Switch to Release v2 -> explicit English choice must take precedence over profile ["ja", "en"]!
      await act(async () => {
        host
          .querySelector<HTMLButtonElement>('[data-testid="player-versions-button"]')!
          .click();
      });
      const rows = host.querySelectorAll<HTMLButtonElement>(
        '[data-testid="stream-option-row"]',
      );
      await act(async () => rows[1]!.click());

      expect(loadSpy).toHaveBeenCalledTimes(2);
      expect(loadSpy.mock.calls[1]![1].preferredAudioTrack).toEqual({
        id: "a0",
        language: "eng",
        label: "English",
      });

      const tracksV2 = [
        { id: "b0", label: "Japanese", language: "ja", enabled: true },
        { id: "b1", label: "English", language: "en", enabled: false },
      ];
      Object.defineProperty(video, "audioTracks", {
        configurable: true,
        writable: true,
        value: tracksV2,
      });
      await act(async () => video.dispatchEvent(new Event("loadedmetadata")));
      expect(tracksV2[0]!.enabled).toBe(false);
      expect(tracksV2[1]!.enabled).toBe(true);
    });

    it("applies anime preferOriginalAudio fallback to WebGPU initial load when preferredAudioLanguages is empty", async () => {
      const audioSwitches: number[] = [];
      const webgpuTracks = [
        { ordinal: 0, codec: "aac", channels: 2, language: "eng", title: "English", isDefault: true },
        { ordinal: 1, codec: "flac", channels: 2, language: "jpn", title: "Japanese", isDefault: false },
      ];
      const fakeStats: WebGpuStats = {
        route: "gpu frame-pool, audio decoded-pcm",
        video: null,
        audio: null,
        dolbyVisionProfile: null,
        toneMapped: false,
        audioOutputLayout: "stereo",
        audioObjects: null,
        audioUnderflows: 0,
        framesPresented: 1,
        framesDropped: 0,
        passes: [],
        framesLate: 0,
        videoAheadMs: 1000,
        audioAheadMs: 1000,
        clockMs: 0,
        presentedMs: 0,
      };
      const fakeMod: WebGpuEmbeddedModule = {
        isEmbeddedPlayerSupported: () => true,
        warmUp: async () => {},
        createEmbeddedPlayer: () => {
          const player: WebGpuEmbeddedPlayer = {
            open: async () => ({
              eligible: true,
              audio: webgpuTracks,
              audioOrdinal: 0,
              width: 1280,
              height: 720,
              durationMs: 1_200_000,
              route: fakeStats.route,
            }),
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
            setAudio: async (ordinal) => {
              audioSwitches.push(ordinal);
              return {
                eligible: true,
                audio: webgpuTracks,
                audioOrdinal: ordinal,
                width: 1280,
                height: 720,
                durationMs: 1_200_000,
                route: fakeStats.route,
              };
            },
            presentedMs: () => 0,
            stats: () => ({ ...fakeStats }),
            destroy: () => {},
          };
          return player;
        },
      };

      vi.spyOn(webgpuLoader, "loadWebGpuEngine").mockResolvedValue(fakeMod);
      const probed = await capabilities.probeBrowserCapabilities({
        webgpuSupported: true,
      });
      vi.spyOn(capabilities, "probeBrowserCapabilities").mockResolvedValue(
        probed,
      );

      const client = new SuyoriConnectClient();
      vi.spyOn(client.playback, "stopPlaybackSession").mockResolvedValue({
        released: true,
      });
      vi.spyOn(client.playback, "resolvePlayback").mockResolvedValueOnce(
        makePlayback("wg-pref", "mp4"),
      );

      await act(async () => {
        root.render(
          <PlayerView
            client={client}
            profileId="p1"
            media={animeMedia}
            episode={episode}
            preferences={{
              preferredAudioLanguages: [],
              preferredSubtitleLanguages: ["en"],
              preferOriginalAudio: true,
              autoSkipIntro: false,
              autoSkipOutro: false,
            }}
          />,
        );
      });
      await vi.waitFor(() => expect(audioSwitches).toEqual([1]));
    });
  });
});
