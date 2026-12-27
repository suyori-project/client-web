import type { BrowserAudioTrack } from "../../components/player/TrackPickerPopover.tsx";
import { computeBufferedEnd, isHlsStream } from "../sessionHelpers.ts";
import { matchAudioTrack, type EngineLoadRequest } from "./types.ts";

export type HlsRouteLabel = "HLS.js (MSE)" | "HLS (Native)";

export interface HlsTrackLike {
  id?: number;
  name?: string;
  lang?: string;
  default?: boolean;
}

export interface HlsErrorDataLike {
  type?: string;
  details?: string;
  fatal?: boolean;
}

export interface HlsLevelUpdatedDataLike {
  details?: {
    live?: boolean;
    totalduration?: number;
  };
}

export interface HlsFragLoadedDataLike {
  frag?: {
    sn?: number | string;
    type?: string;
    byteLength?: number | null;
    stats?: {
      loaded?: number;
      total?: number;
    };
  };
  payload?: {
    byteLength?: number;
  } | null;
  stats?: {
    loaded?: number;
    total?: number;
  };
}

export interface HlsManifestParsedDataLike {
  audioTracks?: readonly HlsTrackLike[];
}

export interface HlsInstanceLike {
  audioTracks: readonly HlsTrackLike[];
  allAudioTracks?: readonly HlsTrackLike[];
  audioTrack: number;
  setAudioOption?(option: HlsTrackLike): unknown;
  loadSource(url: string): void;
  attachMedia(video: HTMLVideoElement): void;
  startLoad(startPosition?: number): void;
  stopLoad?(): void;
  recoverMediaError(): void;
  on(event: string, listener: (event: string, data: unknown) => void): void;
  destroy(): void;
}

export interface HlsConstructorLike {
  isSupported(): boolean;
  Events: {
    MANIFEST_PARSED: string;
    LEVEL_UPDATED: string;
    AUDIO_TRACKS_UPDATED: string;
    AUDIO_TRACK_SWITCHED: string;
    FRAG_LOADED?: string;
    ERROR: string;
  };
  ErrorTypes: {
    NETWORK_ERROR: string;
    MEDIA_ERROR: string;
  };
  new (config?: Record<string, unknown>): HlsInstanceLike;
}

export type HlsModuleResult = { default: HlsConstructorLike } | HlsConstructorLike;
export type HlsModuleLoader = () => Promise<HlsModuleResult>;

export interface HlsAdapterCallbacks {
  onRoute: (route: HlsRouteLabel) => void;
  onDuration: (duration: number) => void;
  onAudioTracks: (tracks: BrowserAudioTrack[]) => void;
  onManifestReady?: () => void;
  onFatalError: (message: string) => void;
}

export interface HlsSessionHandle {
  readonly route: HlsRouteLabel;
  readonly managesMse: boolean;
  selectAudioTrack(id: string): boolean;
  destroy(): void;
}

const MAX_FATAL_NETWORK_RETRIES = 2;
const MAX_FATAL_MEDIA_RETRIES = 2;

export const HLS_TINY_FRAG_MAX_BYTES = 64;
export const HLS_FRAG_LOOP_WINDOW_MS = 2_000;
export const HLS_FRAG_LOOP_THRESHOLD = 6;
export const HLS_EMPTY_FRAG_RETRY_BACKOFF_MS = 1_000;
export const HLS_MAX_EMPTY_FRAG_RETRIES = 2;
export const HLS_EMPTY_SEGMENT_ERROR_MESSAGE =
  "Stream segment data is temporarily unavailable. Please retry.";

export function isMseHlsSupported(): boolean {
  const g = globalThis as unknown as {
    MediaSource?: { isTypeSupported?: (mime: string) => boolean };
    ManagedMediaSource?: { isTypeSupported?: (mime: string) => boolean };
  };
  return Boolean(
    (typeof g.MediaSource !== "undefined" &&
      typeof g.MediaSource?.isTypeSupported === "function") ||
      (typeof g.ManagedMediaSource !== "undefined" &&
        typeof g.ManagedMediaSource?.isTypeSupported === "function"),
  );
}

export function canPlayNativeHls(video: HTMLVideoElement): boolean {
  try {
    return Boolean(
      video.canPlayType("application/vnd.apple.mpegurl") ||
        video.canPlayType("application/x-mpegurl"),
    );
  } catch {
    return false;
  }
}

/**
 * Returns false when an HLS stream will be owned by hls.js over MSE so
 * <video src> stays unbound and never competes with MSE attachment.
 */
export function shouldBindDirectHtml5Src(
  container?: string,
  streamUrl?: string,
): boolean {
  if (!isHlsStream(container, streamUrl)) return true;
  return !isMseHlsSupported();
}

export function mapHlsAudioTracks(
  tracks: readonly HlsTrackLike[],
  activeIndex: number,
): BrowserAudioTrack[] {
  return tracks.map((track, idx) => ({
    id: String(idx),
    label: track.name || (track.lang ? track.lang.toUpperCase() : `Audio ${idx + 1}`),
    language: track.lang ?? "",
    enabled: idx === activeIndex,
  }));
}

function defaultImportHlsModule(): Promise<HlsModuleResult> {
  return import("hls.js") as unknown as Promise<{ default: HlsConstructorLike }>;
}

let cachedHlsModulePromise: Promise<HlsModuleResult> | null = null;
let hlsModuleImporter: HlsModuleLoader = defaultImportHlsModule;

function loadCachedHlsModule(): Promise<HlsModuleResult> {
  if (!cachedHlsModulePromise) {
    const promise = hlsModuleImporter().catch((err) => {
      if (cachedHlsModulePromise === promise) {
        cachedHlsModulePromise = null;
      }
      throw err;
    });
    cachedHlsModulePromise = promise;
  }
  return cachedHlsModulePromise;
}

/**
 * Memoized preloader for the hls.js dynamic chunk. Starts loading when MSE is
 * available so the bundle downloads and parses in parallel with ResolvePlayback.
 * Rejections are swallowed and evicted so subsequent loads can retry cleanly.
 */
export function preloadHlsModule(): Promise<HlsModuleResult | null> {
  if (!isMseHlsSupported()) {
    return Promise.resolve(null);
  }
  return loadCachedHlsModule().catch(() => null);
}

/** Resets memoized hls.js preload state (used by unit tests). */
export function resetHlsModulePreloadCache(customImporter?: HlsModuleLoader): void {
  cachedHlsModulePromise = null;
  hlsModuleImporter = customImporter ?? defaultImportHlsModule;
}

function readFragLoadedBytes(
  data: HlsFragLoadedDataLike | undefined,
): number | null {
  if (!data) return null;
  if (
    typeof data.payload?.byteLength === "number" &&
    Number.isFinite(data.payload.byteLength)
  ) {
    return data.payload.byteLength;
  }
  const fragLoaded = data.frag?.stats?.loaded;
  if (typeof fragLoaded === "number" && Number.isFinite(fragLoaded)) {
    return fragLoaded;
  }
  const topLoaded = data.stats?.loaded;
  if (typeof topLoaded === "number" && Number.isFinite(topLoaded)) {
    return topLoaded;
  }
  const fragByteLength = data.frag?.byteLength;
  if (typeof fragByteLength === "number" && Number.isFinite(fragByteLength)) {
    return fragByteLength;
  }
  return null;
}

function formatHlsFatalError(data: HlsErrorDataLike | undefined): string {
  const detail = data?.details ? ` (${data.details})` : "";
  if (data?.type === "networkError") {
    return `Unable to load HLS stream segments${detail}.`;
  }
  if (data?.type === "mediaError") {
    return `Unable to decode HLS media stream${detail}.`;
  }
  return `HLS playback failed${detail}.`;
}

/**
 * Lazy-loads hls.js for VOD HLS playback over MSE with bounded fatal recovery,
 * empty-segment / rapid-reload loop protection, multi-audio synchronization,
 * and native Safari HLS fallback when MSE is absent.
 */
export async function attachHlsStream(
  video: HTMLVideoElement,
  request: EngineLoadRequest,
  callbacks: HlsAdapterCallbacks,
  options?: {
    signal?: AbortSignal;
    loadHlsModule?: HlsModuleLoader;
  },
): Promise<HlsSessionHandle | null> {
  const signal = options?.signal;
  let HlsCtor: HlsConstructorLike | null = null;
  try {
    const mod = await (options?.loadHlsModule
      ? options.loadHlsModule()
      : loadCachedHlsModule());
    if (signal?.aborted) return null;
    HlsCtor = "default" in mod ? mod.default : mod;
  } catch {
    if (signal?.aborted) return null;
    HlsCtor = null;
  }

  if (HlsCtor && HlsCtor.isSupported()) {
    // Keep <video src> unbound while hls.js owns MSE.
    if (video.hasAttribute("src")) {
      video.removeAttribute("src");
    }

    const startPosition =
      Number.isFinite(request.startSeconds) && request.startSeconds > 0
        ? request.startSeconds
        : -1;
    const hls = new HlsCtor({
      autoStartLoad: false,
      startPosition,
      enableWorker: true,
      lowLatencyMode: false,
      backBufferLength: 90,
    });

    let destroyed = false;
    let appliedPreferredAudio = false;
    let networkRetries = 0;
    let mediaRetries = 0;
    let emptyFragRetries = 0;
    let emptyBackoffActive = false;
    let emptyRetryTimer: ReturnType<typeof globalThis.setTimeout> | null = null;

    const tinyFragsByType = new Map<
      string,
      { timestamps: number[]; baselineBufferedEnd: number }
    >();
    const sameSnByType = new Map<
      string,
      { sn: string; timestamps: number[]; baselineBufferedEnd: number }
    >();

    const clearEmptyRetryTimer = () => {
      if (emptyRetryTimer !== null) {
        globalThis.clearTimeout(emptyRetryTimer);
        emptyRetryTimer = null;
      }
      emptyBackoffActive = false;
    };

    const onSignalAbort = () => {
      clearEmptyRetryTimer();
    };
    signal?.addEventListener("abort", onSignalAbort, { once: true });

    const cleanupSession = () => {
      clearEmptyRetryTimer();
      signal?.removeEventListener("abort", onSignalAbort);
    };

    const triggerEmptySegmentLoopGuard = () => {
      tinyFragsByType.clear();
      sameSnByType.clear();
      hls.stopLoad?.();

      if (emptyFragRetries < HLS_MAX_EMPTY_FRAG_RETRIES) {
        emptyFragRetries += 1;
        emptyBackoffActive = true;
        emptyRetryTimer = globalThis.setTimeout(() => {
          emptyRetryTimer = null;
          if (destroyed || signal?.aborted) return;
          emptyBackoffActive = false;
          hls.startLoad();
        }, HLS_EMPTY_FRAG_RETRY_BACKOFF_MS);
        return;
      }

      destroyed = true;
      cleanupSession();
      hls.destroy();
      callbacks.onFatalError(HLS_EMPTY_SEGMENT_ERROR_MESSAGE);
    };

    const clearAudioLoopGuardState = () => {
      tinyFragsByType.delete("audio");
      sameSnByType.delete("audio");
    };

    const syncTracks = () => {
      if (destroyed || signal?.aborted) return;
      const mapped = mapHlsAudioTracks(hls.audioTracks ?? [], hls.audioTrack);
      if (
        !appliedPreferredAudio &&
        request.preferredAudioTrack &&
        mapped.length > 1
      ) {
        const matched = matchAudioTrack(mapped, request.preferredAudioTrack);
        const idx = matched ? Number(matched.id) : NaN;
        if (matched && !matched.enabled && Number.isInteger(idx) && idx >= 0) {
          appliedPreferredAudio = true;
          clearAudioLoopGuardState();
          hls.audioTrack = idx;
          callbacks.onAudioTracks(mapHlsAudioTracks(hls.audioTracks ?? [], idx));
          return;
        }
        appliedPreferredAudio = true;
      }
      callbacks.onAudioTracks(mapped);
    };

    hls.on(HlsCtor.Events.MANIFEST_PARSED, (_ev, rawData) => {
      if (destroyed || signal?.aborted) return;
      const manifestData = rawData as HlsManifestParsedDataLike | undefined;
      const manifestTracks = manifestData?.audioTracks ?? hls.allAudioTracks ?? [];
      if (
        !appliedPreferredAudio &&
        request.preferredAudioTrack &&
        (hls.audioTracks?.length ?? 0) === 0 &&
        manifestTracks.length > 1 &&
        typeof hls.setAudioOption === "function"
      ) {
        const mappedManifest = mapHlsAudioTracks(manifestTracks, -1);
        const matched = matchAudioTrack(mappedManifest, request.preferredAudioTrack);
        const idx = matched ? Number(matched.id) : NaN;
        if (Number.isInteger(idx) && idx >= 0 && manifestTracks[idx]) {
          hls.setAudioOption(manifestTracks[idx]!);
        }
      }
      syncTracks();
      if (destroyed || signal?.aborted) return;
      hls.startLoad(startPosition);
      callbacks.onManifestReady?.();
    });

    hls.on(HlsCtor.Events.LEVEL_UPDATED, (_ev, rawData) => {
      if (destroyed || signal?.aborted) return;
      const details = (rawData as HlsLevelUpdatedDataLike | undefined)?.details;
      if (
        details &&
        !details.live &&
        typeof details.totalduration === "number" &&
        Number.isFinite(details.totalduration) &&
        details.totalduration > 0
      ) {
        callbacks.onDuration(details.totalduration);
      }
    });

    hls.on(HlsCtor.Events.AUDIO_TRACKS_UPDATED, syncTracks);
    hls.on(HlsCtor.Events.AUDIO_TRACK_SWITCHED, () => {
      clearAudioLoopGuardState();
      syncTracks();
    });

    if (HlsCtor.Events.FRAG_LOADED) {
      hls.on(HlsCtor.Events.FRAG_LOADED, (_ev, rawData) => {
        if (destroyed || signal?.aborted || emptyBackoffActive) return;
        const data = rawData as HlsFragLoadedDataLike | undefined;
        const fragType = data?.frag?.type ?? "main";
        // WebVTT subtitle fragments legitimately carry tiny cue-less payloads.
        if (fragType === "subtitle") return;

        const now = Date.now();
        const cutoff = now - HLS_FRAG_LOOP_WINDOW_MS;
        const currentBufferedEnd = computeBufferedEnd(video);
        const loadedBytes = readFragLoadedBytes(data);
        const isTiny =
          loadedBytes !== null && loadedBytes <= HLS_TINY_FRAG_MAX_BYTES;
        const rawSn = data?.frag?.sn;
        const snKey = rawSn !== undefined ? String(rawSn) : null;

        let tripped = false;

        if (isTiny) {
          const tinyState = tinyFragsByType.get(fragType);
          if (
            !tinyState ||
            currentBufferedEnd > tinyState.baselineBufferedEnd + 0.01
          ) {
            if (
              tinyState &&
              currentBufferedEnd > tinyState.baselineBufferedEnd + 0.01
            ) {
              emptyFragRetries = 0;
            }
            tinyFragsByType.set(fragType, {
              timestamps: [now],
              baselineBufferedEnd: currentBufferedEnd,
            });
          } else {
            const recent = tinyState.timestamps.filter((ts) => ts >= cutoff);
            recent.push(now);
            tinyState.timestamps = recent;
            if (recent.length >= HLS_FRAG_LOOP_THRESHOLD) {
              tripped = true;
            }
          }
        } else if (loadedBytes !== null) {
          const prevTiny = tinyFragsByType.get(fragType);
          if (
            prevTiny &&
            currentBufferedEnd > prevTiny.baselineBufferedEnd + 0.01
          ) {
            emptyFragRetries = 0;
          }
          tinyFragsByType.delete(fragType);
        }

        if (snKey !== null) {
          const sameState = sameSnByType.get(fragType);
          if (
            !sameState ||
            sameState.sn !== snKey ||
            currentBufferedEnd > sameState.baselineBufferedEnd + 0.01
          ) {
            if (
              sameState &&
              (currentBufferedEnd > sameState.baselineBufferedEnd + 0.01 ||
                (!isTiny && loadedBytes !== null && sameState.sn !== snKey))
            ) {
              emptyFragRetries = 0;
            }
            sameSnByType.set(fragType, {
              sn: snKey,
              timestamps: [now],
              baselineBufferedEnd: currentBufferedEnd,
            });
          } else {
            const recent = sameState.timestamps.filter((ts) => ts >= cutoff);
            recent.push(now);
            sameState.timestamps = recent;
            if (recent.length >= HLS_FRAG_LOOP_THRESHOLD) {
              tripped = true;
            }
          }
        }

        if (tripped) {
          triggerEmptySegmentLoopGuard();
        }
      });
    }

    hls.on(HlsCtor.Events.ERROR, (_ev, rawData) => {
      if (destroyed || signal?.aborted) return;
      const data = rawData as HlsErrorDataLike | undefined;
      if (!data?.fatal) return;

      if (
        data.type === HlsCtor.ErrorTypes.NETWORK_ERROR &&
        networkRetries < MAX_FATAL_NETWORK_RETRIES
      ) {
        networkRetries += 1;
        hls.startLoad();
        return;
      }
      if (
        data.type === HlsCtor.ErrorTypes.MEDIA_ERROR &&
        mediaRetries < MAX_FATAL_MEDIA_RETRIES
      ) {
        mediaRetries += 1;
        hls.recoverMediaError();
        return;
      }

      destroyed = true;
      cleanupSession();
      hls.destroy();
      callbacks.onFatalError(formatHlsFatalError(data));
    });

    callbacks.onRoute("HLS.js (MSE)");
    hls.loadSource(request.streamUrl);
    hls.attachMedia(video);

    return {
      route: "HLS.js (MSE)",
      managesMse: true,
      selectAudioTrack(id: string) {
        if (destroyed) return false;
        const idx = Number(id);
        const list = hls.audioTracks ?? [];
        if (!Number.isInteger(idx) || idx < 0 || idx >= list.length) {
          return false;
        }
        clearAudioLoopGuardState();
        hls.audioTrack = idx;
        callbacks.onAudioTracks(mapHlsAudioTracks(list, idx));
        return true;
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        cleanupSession();
        hls.destroy();
      },
    };
  }

  if (canPlayNativeHls(video)) {
    callbacks.onRoute("HLS (Native)");
    if (video.getAttribute("src") !== request.streamUrl) {
      video.src = request.streamUrl;
      if (typeof video.load === "function") {
        video.load();
      }
    }
    return {
      route: "HLS (Native)",
      managesMse: false,
      selectAudioTrack: () => false,
      destroy: () => {},
    };
  }

  callbacks.onFatalError("HLS playback is not supported in this browser.");
  return null;
}
