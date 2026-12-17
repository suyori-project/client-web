import type { ClientCapabilities, HdrProfile } from "../api/types.ts";

export type RendererMode = "webgpu" | "html5_video_jassub";

export interface GpuDeviceLike {
  importExternalTexture?: (descriptor: { source: unknown }) => unknown;
  pushErrorScope?: (filter: "validation" | "out-of-memory" | "internal") => void;
  popErrorScope?: () => Promise<{ message?: string } | null>;
  destroy?: () => void;
}

export interface GpuAdapterLike {
  requestDevice: () => Promise<GpuDeviceLike | null>;
}

export interface GpuNavigatorLike {
  requestAdapter: () => Promise<GpuAdapterLike | null>;
}

export interface VideoDecoderCtorLike {
  isConfigSupported: (config: {
    codec: string;
    codedWidth?: number;
    codedHeight?: number;
  }) => Promise<{ supported?: boolean }>;
}

export interface AudioDecoderCtorLike {
  isConfigSupported: (config: {
    codec: string;
    sampleRate: number;
    numberOfChannels: number;
  }) => Promise<{ supported?: boolean }>;
}

export interface VideoElementProbeLike {
  canPlayType: (mimeType: string) => "" | "maybe" | "probably";
}

export interface CapabilityProbeEnv {
  clientId?: string;
  gpu?: GpuNavigatorLike | null;
  videoDecoder?: VideoDecoderCtorLike | null;
  audioDecoder?: AudioDecoderCtorLike | null;
  videoFrameAvailable?: boolean;
  createVideoElement?: () => VideoElementProbeLike | null;
  createExternalTextureSource?: () => unknown;
  matchMedia?: (query: string) => { matches: boolean };
  screenHeight?: number;
  maxAudioChannels?: number;
}

export interface CapabilityDiagnostics {
  webGpuAvailable: boolean;
  webGpuExternalTextureSupported: boolean;
  webCodecsVideoAvailable: boolean;
  webCodecsAudioAvailable: boolean;
  fallbackReason?: string;
}

export interface BrowserCapabilityResult {
  rendererMode: RendererMode;
  capabilities: ClientCapabilities;
  diagnostics: CapabilityDiagnostics;
}

const WEBCODECS_VIDEO_PROBES: ReadonlyArray<{
  canonical: string;
  codecString: string;
}> = [
  { canonical: "h264", codecString: "avc1.640028" },
  { canonical: "hevc", codecString: "hvc1.1.6.L120.90" },
  { canonical: "av1", codecString: "av01.0.08M.08" },
  { canonical: "vp9", codecString: "vp09.00.41.08" },
];

const WEBCODECS_AUDIO_PROBES: ReadonlyArray<{
  canonical: string;
  codecString: string;
}> = [
  { canonical: "aac", codecString: "mp4a.40.2" },
  { canonical: "opus", codecString: "opus" },
  { canonical: "flac", codecString: "flac" },
  { canonical: "eac3", codecString: "ec-3" },
  { canonical: "ac3", codecString: "ac-3" },
];

const HTML_CONTAINER_PROBES: ReadonlyArray<{
  container: string;
  mimes: string[];
}> = [
  { container: "mp4", mimes: ['video/mp4; codecs="avc1.640028, mp4a.40.2"', "video/mp4"] },
  { container: "webm", mimes: ['video/webm; codecs="vp9, opus"', "video/webm"] },
  { container: "mkv", mimes: ['video/x-matroska; codecs="avc1.640028, mp4a.40.2"'] },
];

const HTML_VIDEO_CODEC_PROBES: ReadonlyArray<{
  canonical: string;
  mimes: string[];
}> = [
  { canonical: "h264", mimes: ['video/mp4; codecs="avc1.640028"'] },
  { canonical: "hevc", mimes: ['video/mp4; codecs="hvc1.1.6.L120.90"', 'video/mp4; codecs="hev1.1.6.L120.90"'] },
  { canonical: "av1", mimes: ['video/mp4; codecs="av01.0.08M.08"', 'video/webm; codecs="av01.0.08M.08"'] },
  { canonical: "vp9", mimes: ['video/webm; codecs="vp09.00.41.08"', 'video/webm; codecs="vp9"'] },
];

const HTML_AUDIO_CODEC_PROBES: ReadonlyArray<{
  canonical: string;
  mimes: string[];
}> = [
  { canonical: "aac", mimes: ['audio/mp4; codecs="mp4a.40.2"'] },
  { canonical: "opus", mimes: ['audio/webm; codecs="opus"'] },
  { canonical: "flac", mimes: ['audio/flac', 'audio/mp4; codecs="flac"'] },
  { canonical: "eac3", mimes: ['audio/mp4; codecs="ec-3"'] },
  { canonical: "ac3", mimes: ['audio/mp4; codecs="ac-3"'] },
];

function defaultEnv(): CapabilityProbeEnv {
  const nav =
    typeof navigator !== "undefined"
      ? (navigator as Navigator & { gpu?: GpuNavigatorLike })
      : undefined;
  const g = globalThis as unknown as {
    VideoDecoder?: VideoDecoderCtorLike;
    AudioDecoder?: AudioDecoderCtorLike;
    VideoFrame?: unknown;
    document?: Document;
    window?: Window;
  };

  return {
    clientId: "suyori-client-web",
    gpu: nav?.gpu ?? null,
    videoDecoder: g.VideoDecoder ?? null,
    audioDecoder: g.AudioDecoder ?? null,
    videoFrameAvailable: typeof g.VideoFrame !== "undefined",
    createVideoElement: () =>
      typeof g.document !== "undefined" ? g.document.createElement("video") : null,
    matchMedia:
      typeof g.window !== "undefined" && typeof g.window.matchMedia === "function"
        ? (q: string) => g.window!.matchMedia(q)
        : undefined,
    screenHeight:
      typeof g.window !== "undefined" && g.window.screen
        ? Math.round(
            g.window.screen.height * (g.window.devicePixelRatio || 1),
          )
        : 1080,
    maxAudioChannels: 2,
  };
}

/**
 * Safely tests whether a WebGPU device supports zero-copy `importExternalTexture`
 * without leaking unhandled GPU validation errors onto the browser console.
 */
async function probeWebGpuExternalTexture(
  env: CapabilityProbeEnv,
): Promise<{
  webGpuAvailable: boolean;
  externalTextureSupported: boolean;
  reason?: string;
}> {
  if (!env.gpu) {
    return {
      webGpuAvailable: false,
      externalTextureSupported: false,
      reason: "navigator.gpu is unavailable in this browser",
    };
  }

  let device: GpuDeviceLike | null = null;
  try {
    const adapter = await env.gpu.requestAdapter();
    if (!adapter) {
      return {
        webGpuAvailable: false,
        externalTextureSupported: false,
        reason: "WebGPU adapter request returned null",
      };
    }

    device = await adapter.requestDevice();
    if (!device) {
      return {
        webGpuAvailable: false,
        externalTextureSupported: false,
        reason: "WebGPU device request returned null",
      };
    }

    if (typeof device.importExternalTexture !== "function") {
      return {
        webGpuAvailable: true,
        externalTextureSupported: false,
        reason: "WebGPU device lacks importExternalTexture support",
      };
    }

    if (!env.videoFrameAvailable && !env.createExternalTextureSource) {
      return {
        webGpuAvailable: true,
        externalTextureSupported: false,
        reason: "WebCodecs VideoFrame is unavailable for zero-copy WebGPU externalTexture",
      };
    }

    // If a testable external texture source is provided (for example a tiny offscreen
    // VideoFrame or test stub), run a validation-scoped probe so unsupported GPU drivers
    // degrade gracefully without throwing uncaptured validation errors.
    if (env.createExternalTextureSource) {
      const source = env.createExternalTextureSource();
      device.pushErrorScope?.("validation");
      try {
        const ext = device.importExternalTexture({ source });
        const validationError = device.popErrorScope
          ? await device.popErrorScope()
          : null;
        if (validationError || !ext) {
          return {
            webGpuAvailable: true,
            externalTextureSupported: false,
            reason:
              validationError?.message ??
              "WebGPU externalTexture probe returned empty texture",
          };
        }
      } catch (err) {
        if (device.popErrorScope) {
          await device.popErrorScope().catch(() => null);
        }
        return {
          webGpuAvailable: true,
          externalTextureSupported: false,
          reason:
            err instanceof Error
              ? err.message
              : "WebGPU importExternalTexture threw an exception",
        };
      }
    }

    return {
      webGpuAvailable: true,
      externalTextureSupported: true,
    };
  } catch (err) {
    return {
      webGpuAvailable: false,
      externalTextureSupported: false,
      reason:
        err instanceof Error ? err.message : "WebGPU initialization failed",
    };
  } finally {
    try {
      device?.destroy?.();
    } catch {
      // Ignore cleanup errors on already-lost devices.
    }
  }
}

function probeHdrProfiles(env: CapabilityProbeEnv): HdrProfile[] {
  const profiles: HdrProfile[] = ["HDR_PROFILE_SDR"];
  if (!env.matchMedia) {
    return profiles;
  }
  try {
    const highDynamicRange = env.matchMedia("(dynamic-range: high)").matches;
    const wideGamut =
      env.matchMedia("(color-gamut: rec2020)").matches ||
      env.matchMedia("(color-gamut: p3)").matches;
    if (highDynamicRange && wideGamut) {
      profiles.push("HDR_PROFILE_HDR10", "HDR_PROFILE_HLG");
    }
  } catch {
    // Keep SDR-only baseline when media queries are unsupported.
  }
  return profiles;
}

/**
 * Probes browser WebGPU, WebCodecs (`VideoDecoder`, `AudioDecoder`), and
 * `HTMLVideoElement.canPlayType`, returning both the safe renderer mode and the exact
 * `ClientCapabilities` payload for `PlaybackService.ResolvePlayback`.
 */
export async function probeBrowserCapabilities(
  overrideEnv?: CapabilityProbeEnv,
): Promise<BrowserCapabilityResult> {
  const env: CapabilityProbeEnv = { ...defaultEnv(), ...overrideEnv };

  const containers = new Set<string>();
  const videoCodecs = new Set<string>();
  const audioCodecs = new Set<string>();

  // 1. Probe HTMLVideoElement.canPlayType baseline.
  const videoEl = env.createVideoElement?.() ?? null;
  if (videoEl) {
    for (const probe of HTML_CONTAINER_PROBES) {
      if (probe.mimes.some((mime) => videoEl.canPlayType(mime) !== "")) {
        containers.add(probe.container);
      }
    }
    for (const probe of HTML_VIDEO_CODEC_PROBES) {
      if (probe.mimes.some((mime) => videoEl.canPlayType(mime) !== "")) {
        videoCodecs.add(probe.canonical);
      }
    }
    for (const probe of HTML_AUDIO_CODEC_PROBES) {
      if (probe.mimes.some((mime) => videoEl.canPlayType(mime) !== "")) {
        audioCodecs.add(probe.canonical);
      }
    }
  }

  // 2. Probe WebCodecs VideoDecoder / AudioDecoder when present.
  let webCodecsVideoAvailable = false;
  if (env.videoDecoder && typeof env.videoDecoder.isConfigSupported === "function") {
    webCodecsVideoAvailable = true;
    for (const probe of WEBCODECS_VIDEO_PROBES) {
      try {
        const res = await env.videoDecoder.isConfigSupported({
          codec: probe.codecString,
          codedWidth: 1920,
          codedHeight: 1080,
        });
        if (res.supported) {
          videoCodecs.add(probe.canonical);
        }
      } catch {
        // Ignore individual unsupported codec strings.
      }
    }
  }

  let webCodecsAudioAvailable = false;
  if (env.audioDecoder && typeof env.audioDecoder.isConfigSupported === "function") {
    webCodecsAudioAvailable = true;
    for (const probe of WEBCODECS_AUDIO_PROBES) {
      try {
        const res = await env.audioDecoder.isConfigSupported({
          codec: probe.codecString,
          sampleRate: 48000,
          numberOfChannels: 2,
        });
        if (res.supported) {
          audioCodecs.add(probe.canonical);
        }
      } catch {
        // Ignore individual unsupported codec strings.
      }
    }
  }

  // 3. Probe WebGPU + zero-copy externalTexture safely.
  const gpuProbe = await probeWebGpuExternalTexture(env);
  const useWebGpu =
    gpuProbe.webGpuAvailable &&
    gpuProbe.externalTextureSupported &&
    webCodecsVideoAvailable;

  let fallbackReason = gpuProbe.reason;
  if (!useWebGpu && !fallbackReason && !webCodecsVideoAvailable) {
    fallbackReason = "WebCodecs VideoDecoder is unavailable; using HTML5 <video> + JASSUB";
  }

  // Ensure safe baseline container/codecs when probing in minimal headless environments.
  if (containers.size === 0) {
    containers.add("mp4");
  }
  if (videoCodecs.size === 0) {
    videoCodecs.add("h264");
  }
  if (audioCodecs.size === 0) {
    audioCodecs.add("aac");
  }

  const rendererMode: RendererMode = useWebGpu ? "webgpu" : "html5_video_jassub";
  const maxHeight = Math.max(720, Math.min(4320, env.screenHeight ?? 1080));

  const capabilities: ClientCapabilities = {
    clientId: env.clientId ?? "suyori-client-web",
    platform: "web",
    playerEngine: useWebGpu ? "webgpu-webcodecs" : "html5-video-jassub",
    directContainers: Array.from(containers),
    videoCodecs: Array.from(videoCodecs),
    audioCodecs: Array.from(audioCodecs),
    subtitleFormats: ["ass", "webvtt", "srt"],
    hdrProfiles: probeHdrProfiles(env),
    maxHeight,
    maxAudioChannels: env.maxAudioChannels ?? 2,
    supportsEmbeddedFonts: true,
    supportsChapters: true,
    supportsDirectRedirect: true,
  };

  return {
    rendererMode,
    capabilities,
    diagnostics: {
      webGpuAvailable: gpuProbe.webGpuAvailable,
      webGpuExternalTextureSupported: gpuProbe.externalTextureSupported,
      webCodecsVideoAvailable,
      webCodecsAudioAvailable,
      fallbackReason: useWebGpu ? undefined : fallbackReason,
    },
  };
}
