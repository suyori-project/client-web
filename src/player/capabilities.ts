import type { ClientCapabilities, HdrProfile } from "../api/types.ts";

import { supportsStyledSubtitles } from "./assRenderer.ts";
import { probeDemuxSupport, type DemuxSupport } from "./matroska/support.ts";
import {
  isWebGpuRuntimeMarkedIncompatible,
  probeWebGpuRuntime,
  registerWebGpuCacheReset,
} from "./webgpu/loader.ts";
import {
  WEBGPU_AUDIO_CODECS,
  WEBGPU_DIRECT_CONTAINERS,
  WEBGPU_SUPPLEMENTAL_AUDIO_CODECS,
  WEBGPU_SUPPLEMENTAL_VIDEO_CODECS,
  WEBGPU_VIDEO_CODECS,
} from "./webgpu/types.ts";

export type RendererMode = "webgpu" | "html5";

export interface VideoElementProbeLike {
  canPlayType: (mimeType: string) => "" | "maybe" | "probably";
}

export interface CapabilityProbeEnv {
  clientId?: string;
  createVideoElement?: () => VideoElementProbeLike | null;
  decodingInfo?: MediaCapabilities["decodingInfo"];
  matchMedia?: (query: string) => { matches: boolean };
  screenHeight?: number;
  maxAudioChannels?: number;
  styledSubtitles?: boolean;
  demuxSupport?: DemuxSupport;
  webgpuSupported?: boolean;
  hlsSupported?: boolean;
}

export interface CapabilityDiagnostics {
  webgpuAvailable: boolean;
  html5VideoAvailable: boolean;
  hdrDisplaySupported: boolean;
  demux: DemuxSupport;
  supplementalVideoCodecs: string[];
  supplementalAudioCodecs: string[];
}

export interface BrowserCapabilityResult {
  rendererMode: RendererMode;
  capabilities: ClientCapabilities;
  diagnostics: CapabilityDiagnostics;
}

const HTML_CONTAINER_PROBES: ReadonlyArray<{
  container: string;
  mimes: string[];
}> = [
  {
    container: "mp4",
    mimes: [
      'video/mp4; codecs="avc1.640028, mp4a.40.2"',
      'video/mp4; codecs="av01.0.08M.08, opus"',
      "video/mp4",
    ],
  },
  {
    container: "webm",
    mimes: [
      'video/webm; codecs="vp9, opus"',
      'video/webm; codecs="av01.0.08M.08, opus"',
      "video/webm",
    ],
  },
];

const HTML_VIDEO_CODEC_PROBES: ReadonlyArray<{
  canonical: string;
  mimes: string[];
}> = [
  { canonical: "h264", mimes: ['video/mp4; codecs="avc1.640028"'] },
  {
    canonical: "hevc",
    mimes: [
      'video/mp4; codecs="hvc1.1.6.L120.90"',
      'video/mp4; codecs="hev1.1.6.L120.90"',
    ],
  },
  {
    canonical: "vp9",
    mimes: ['video/webm; codecs="vp09.00.41.08"', 'video/webm; codecs="vp9"'],
  },
  {
    canonical: "av1",
    mimes: [
      'video/mp4; codecs="av01.0.08M.08"',
      'video/webm; codecs="av01.0.08M.08"',
    ],
  },
];

const HTML_AUDIO_CODEC_PROBES: ReadonlyArray<{
  canonical: string;
  mimes: string[];
}> = [
  { canonical: "aac", mimes: ['audio/mp4; codecs="mp4a.40.2"'] },
  {
    canonical: "opus",
    mimes: ['audio/webm; codecs="opus"', 'audio/mp4; codecs="opus"'],
  },
  { canonical: "flac", mimes: ["audio/flac", 'audio/mp4; codecs="flac"'] },
  { canonical: "eac3", mimes: ['audio/mp4; codecs="ec-3"'] },
  { canonical: "ac3", mimes: ['audio/mp4; codecs="ac-3"'] },
];

function defaultEnv(): CapabilityProbeEnv {
  const g = globalThis as unknown as {
    document?: Document;
    window?: Window;
  };

  return {
    clientId: "suyori-client-web",
    createVideoElement: () =>
      typeof g.document !== "undefined"
        ? g.document.createElement("video")
        : null,
    // Read the optional API inside the guarded probe. Access itself can throw.
    decodingInfo: (config) => navigator.mediaCapabilities.decodingInfo(config),
    matchMedia:
      typeof g.window !== "undefined" &&
      typeof g.window.matchMedia === "function"
        ? (q: string) => g.window!.matchMedia(q)
        : undefined,
    screenHeight:
      typeof g.window !== "undefined" && g.window.screen
        ? Math.round(g.window.screen.height * (g.window.devicePixelRatio || 1))
        : 1080,
    maxAudioChannels: 2,
    styledSubtitles: supportsStyledSubtitles(),
  };
}

function probeHdrProfiles(env: CapabilityProbeEnv): {
  profiles: HdrProfile[];
  hdrDisplaySupported: boolean;
} {
  const profiles: HdrProfile[] = ["HDR_PROFILE_SDR"];
  if (!env.matchMedia) {
    return { profiles, hdrDisplaySupported: false };
  }
  try {
    const highDynamicRange = env.matchMedia("(dynamic-range: high)").matches;
    const wideGamut =
      env.matchMedia("(color-gamut: rec2020)").matches ||
      env.matchMedia("(color-gamut: p3)").matches;
    if (highDynamicRange && wideGamut) {
      profiles.push("HDR_PROFILE_HDR10", "HDR_PROFILE_HLG");
      return { profiles, hdrDisplaySupported: true };
    }
  } catch {
    // Keep SDR-only baseline when media queries are unsupported.
  }
  return { profiles, hdrDisplaySupported: false };
}

function playability(video: VideoElementProbeLike, mime: string) {
  try {
    const answer = video.canPlayType(mime);
    return answer === "probably" || answer === "maybe" ? answer : "";
  } catch {
    return "";
  }
}

const HEVC_MAIN_10 = 'video/mp4; codecs="hvc1.2.4.L120.B0"';
const AV1_10_MP4 = 'video/mp4; codecs="av01.0.08M.10"';
const AV1_10_WEBM = 'video/webm; codecs="av01.0.08M.10"';
const VP9_10_WEBM = 'video/webm; codecs="vp09.02.41.10"';

// Core receives one ceiling for the device. Cross-check AV1 and VP9 before
// raising it for Main 10. The AVC probe covers the 8-bit High profile only.
async function probeBitDepth(
  video: VideoElementProbeLike | null,
  decode: CapabilityProbeEnv["decodingInfo"],
  containers: ReadonlySet<string>,
  codecs: ReadonlySet<string>,
  demux: DemuxSupport,
): Promise<8 | 10> {
  if (!video || !decode || !containers.has("mp4") || !codecs.has("hevc")) {
    return 8;
  }
  const files = [HEVC_MAIN_10];
  const mse: string[] = [];
  if (codecs.has("av1")) {
    files.push(AV1_10_MP4);
    if (containers.has("webm")) files.push(AV1_10_WEBM);
    if (containers.has("mkv") && demux.mseCodecs.includes("av1")) {
      mse.push(AV1_10_WEBM);
    }
  }
  if (codecs.has("vp9")) {
    files.push(VP9_10_WEBM);
    if (containers.has("mkv") && demux.mseCodecs.includes("vp9")) {
      mse.push(VP9_10_WEBM);
    }
  }
  if (files.some((mime) => playability(video, mime) !== "probably")) return 8;

  const confirm = async (type: MediaDecodingType, contentType: string) => {
    const response = decode({
      type,
      video: {
        contentType,
        width: 1920,
        height: 1080,
        bitrate: 8_000_000,
        framerate: 30,
      },
    });
    if (typeof response?.then !== "function") return false;
    const info = await response;
    return (
      info?.supported === true &&
      info.smooth === true &&
      typeof info.powerEfficient === "boolean" &&
      info.keySystemAccess === null
    );
  };

  // One deadline for the whole batch so an unresponsive decoder cannot
  // block the user's playback request.
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const results = await Promise.race([
      Promise.all([
        ...files.map((mime) => confirm("file", mime)),
        ...mse.map((mime) => confirm("media-source", mime)),
      ]),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 300);
      }),
    ]);
    return results?.every(Boolean) ? 10 : 8;
  } catch {
    return 8;
  } finally {
    clearTimeout(timer);
  }
}

let defaultProbeCache: Promise<BrowserCapabilityResult> | null = null;
let defaultProbeCacheWasIncompatible = false;

/** Resets cached default browser capability probes (used on WebGPU fallback and in unit tests). */
export function resetCapabilityProbeCache(): void {
  defaultProbeCache = null;
  defaultProbeCacheWasIncompatible = false;
}

registerWebGpuCacheReset(resetCapabilityProbeCache);

/**
 * Probe WebGPU-Player readiness, HTML5 containers/codecs, supplemental WASM/WGSL
 * decoders, subtitle renderers, HDR tone mapping, and 10-bit depth before
 * resolving playback.
 */
export async function probeBrowserCapabilities(
  overrideEnv?: CapabilityProbeEnv,
): Promise<BrowserCapabilityResult> {
  const incompatible = isWebGpuRuntimeMarkedIncompatible();
  if (!overrideEnv && defaultProbeCache) {
    if (!incompatible || defaultProbeCacheWasIncompatible) {
      return defaultProbeCache;
    }
    defaultProbeCache = null;
  }
  const run = probeBrowserCapabilitiesUncached(overrideEnv);
  if (!overrideEnv) {
    defaultProbeCacheWasIncompatible = incompatible;
    defaultProbeCache = run.catch((err) => {
      defaultProbeCache = null;
      defaultProbeCacheWasIncompatible = false;
      throw err;
    });
  }
  return run;
}

async function probeBrowserCapabilitiesUncached(
  overrideEnv?: CapabilityProbeEnv,
): Promise<BrowserCapabilityResult> {
  const env: CapabilityProbeEnv = { ...defaultEnv(), ...overrideEnv };

  const containers = new Set<string>();
  const videoCodecs = new Set<string>();
  const audioCodecs = new Set<string>();

  const videoEl = env.createVideoElement?.() ?? null;
  const html5VideoAvailable = videoEl !== null;
  if (videoEl) {
    for (const probe of HTML_CONTAINER_PROBES) {
      if (probe.mimes.some((mime) => playability(videoEl, mime) !== "")) {
        containers.add(probe.container);
      }
    }
    for (const probe of HTML_VIDEO_CODEC_PROBES) {
      if (probe.mimes.some((mime) => playability(videoEl, mime) !== "")) {
        videoCodecs.add(probe.canonical);
      }
    }
    for (const probe of HTML_AUDIO_CODEC_PROBES) {
      if (probe.mimes.some((mime) => playability(videoEl, mime) !== "")) {
        audioCodecs.add(probe.canonical);
      }
    }
  }

  const demux = env.demuxSupport ?? (await probeDemuxSupport());
  const g = globalThis as unknown as {
    isSecureContext?: boolean;
    navigator?: { gpu?: { requestAdapter?: unknown } };
    VideoDecoder?: unknown;
    AudioWorkletNode?: unknown;
    MediaSource?: { isTypeSupported?: (mime: string) => boolean };
    ManagedMediaSource?: { isTypeSupported?: (mime: string) => boolean };
  };
  const hasNativeHls = Boolean(
    videoEl &&
      (playability(videoEl, "application/vnd.apple.mpegurl") !== "" ||
        playability(videoEl, "application/x-mpegurl") !== ""),
  );
  const hasMseHls = Boolean(
    (typeof g.MediaSource !== "undefined" &&
      typeof g.MediaSource?.isTypeSupported === "function") ||
      (typeof g.ManagedMediaSource !== "undefined" &&
        typeof g.ManagedMediaSource?.isTypeSupported === "function"),
  );
  if (env.hlsSupported ?? (hasMseHls || hasNativeHls)) {
    containers.add("hls");
  }
  const hasWebGpuGlobals =
    Boolean(g.isSecureContext) &&
    typeof g.navigator?.gpu?.requestAdapter === "function" &&
    typeof g.VideoDecoder === "function" &&
    typeof g.AudioWorkletNode === "function";
  const webgpuAvailable =
    env.webgpuSupported !== undefined
      ? env.webgpuSupported
      : hasWebGpuGlobals && !isWebGpuRuntimeMarkedIncompatible()
        ? await probeWebGpuRuntime()
        : false;

  if (
    env.styledSubtitles &&
    containers.has("webm") &&
    audioCodecs.has("opus") &&
    demux.mseCodecs.some((codec) => videoCodecs.has(codec))
  ) {
    containers.add("mkv");
  }

  const hdr = probeHdrProfiles(env);
  const hdrProfiles = new Set<HdrProfile>(hdr.profiles);
  const supplementalVideoCodecs: string[] = [];
  const supplementalAudioCodecs: string[] = [];

  if (webgpuAvailable) {
    for (const container of WEBGPU_DIRECT_CONTAINERS) containers.add(container);
    for (const codec of WEBGPU_VIDEO_CODECS) videoCodecs.add(codec);
    for (const codec of WEBGPU_AUDIO_CODECS) audioCodecs.add(codec);
    supplementalVideoCodecs.push(...WEBGPU_SUPPLEMENTAL_VIDEO_CODECS);
    supplementalAudioCodecs.push(...WEBGPU_SUPPLEMENTAL_AUDIO_CODECS);
    hdrProfiles.add("HDR_PROFILE_HDR10");
    hdrProfiles.add("HDR_PROFILE_HDR10_PLUS");
    hdrProfiles.add("HDR_PROFILE_HLG");
    hdrProfiles.add("HDR_PROFILE_DOLBY_VISION");
  }

  const subtitleFormats = env.styledSubtitles
    ? webgpuAvailable
      ? ["webvtt", "vtt", "srt", "ass", "ssa", "pgs"]
      : ["webvtt", "vtt", "srt", "ass", "ssa"]
    : webgpuAvailable
      ? ["webvtt", "vtt", "srt", "pgs"]
      : ["webvtt", "vtt", "srt"];

  const supportedSubtitleRenderers = [
    ...(env.styledSubtitles ? ["jassub"] : []),
    ...(webgpuAvailable ? ["pgs"] : []),
    "webvtt",
  ];

  // Modern browsers decode at least 1080p streams and scale cleanly in the compositor
  // even when the display or viewport height is 720p/768p.
  const maxHeight = Math.max(1080, Math.min(4320, env.screenHeight ?? 1080));
  const rendererMode: RendererMode = webgpuAvailable ? "webgpu" : "html5";

  const maxBitDepth = webgpuAvailable
    ? 10
    : await probeBitDepth(
        videoEl,
        env.decodingInfo,
        containers,
        videoCodecs,
        demux,
      );

  const capabilities: ClientCapabilities = {
    clientId: env.clientId ?? "suyori-client-web",
    platform: "web",
    playerEngine: webgpuAvailable ? "webgpu-player" : "html5-video",
    directContainers: Array.from(containers),
    videoCodecs: Array.from(videoCodecs),
    audioCodecs: Array.from(audioCodecs),
    subtitleFormats,
    hdrProfiles: Array.from(hdrProfiles),
    maxHeight,
    maxAudioChannels: webgpuAvailable
      ? Math.max(6, env.maxAudioChannels ?? 2)
      : (env.maxAudioChannels ?? 2),
    supportsEmbeddedFonts: Boolean(env.styledSubtitles),
    supportsChapters: true,
    supportsDirectRedirect: false,
    supportsCustomHeaders: false,
    maxBitDepth,
    supportsWebgpu: webgpuAvailable,
    supplementalVideoCodecs,
    supplementalAudioCodecs,
    supportedSubtitleRenderers,
    supportsToneMapping: webgpuAvailable,
  };

  return {
    rendererMode,
    capabilities,
    diagnostics: {
      webgpuAvailable,
      html5VideoAvailable,
      hdrDisplaySupported: hdr.hdrDisplaySupported,
      demux,
      supplementalVideoCodecs,
      supplementalAudioCodecs,
    },
  };
}
