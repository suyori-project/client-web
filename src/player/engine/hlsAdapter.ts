import type { BrowserAudioTrack } from "../../components/player/TrackPickerPopover.tsx";
import { isHlsStream } from "../sessionHelpers.ts";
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

export interface HlsInstanceLike {
  audioTracks: readonly HlsTrackLike[];
  audioTrack: number;
  loadSource(url: string): void;
  attachMedia(video: HTMLVideoElement): void;
  startLoad(startPosition?: number): void;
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
    ERROR: string;
  };
  ErrorTypes: {
    NETWORK_ERROR: string;
    MEDIA_ERROR: string;
  };
  new (config?: Record<string, unknown>): HlsInstanceLike;
}

export type HlsModuleLoader = () => Promise<{ default: HlsConstructorLike } | HlsConstructorLike>;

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

function defaultLoadHlsModule(): Promise<{ default: HlsConstructorLike }> {
  return import("hls.js") as unknown as Promise<{ default: HlsConstructorLike }>;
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
 * multi-audio synchronization, and native Safari HLS fallback when MSE is absent.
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
    const mod = await (options?.loadHlsModule ?? defaultLoadHlsModule)();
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
      startPosition,
      enableWorker: true,
      lowLatencyMode: false,
      backBufferLength: 90,
    });

    let destroyed = false;
    let appliedPreferredAudio = false;
    let networkRetries = 0;
    let mediaRetries = 0;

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
          hls.audioTrack = idx;
          callbacks.onAudioTracks(mapHlsAudioTracks(hls.audioTracks ?? [], idx));
          return;
        }
        appliedPreferredAudio = true;
      }
      callbacks.onAudioTracks(mapped);
    };

    hls.on(HlsCtor.Events.MANIFEST_PARSED, () => {
      if (destroyed || signal?.aborted) return;
      syncTracks();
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
    hls.on(HlsCtor.Events.AUDIO_TRACK_SWITCHED, syncTracks);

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
        hls.audioTrack = idx;
        callbacks.onAudioTracks(mapHlsAudioTracks(list, idx));
        return true;
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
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
