import {
  SHADER_PRESETS,
  type ShaderPresetId,
  type WebGpuEmbeddedModule,
} from "./types.ts";

const EMBEDDED_MODULE_PATH = "/webgpu-player/webgpu-player/EmbeddedPlayer.js";
const ADAPTER_PROBE_TIMEOUT_MS = 5_000;
const WEBGPU_INCOMPATIBLE_STORAGE_KEY = "suyori:webgpu-incompatible";
const EXTERNAL_TEXTURE_PROBE_WGSL = `@group(0) @binding(0) var ext_tex: texture_external;
@fragment fn fs() -> @location(0) vec4<f32> { return vec4<f32>(0.0); }`;

const PERMANENT_WEBGPU_RUNTIME_ERROR_PATTERN =
  /pipeline-creation-failed|color-pipeline-unavailable|gpu-unavailable|gpu-api-unavailable|adapter-unavailable|device-unavailable|device-request-failed|webgpu-engine-unavailable|webgpu-unavailable|device-lost|texture_external/i;

interface GpuCompilationMessageLike {
  type?: string;
  message?: string;
}

interface GpuShaderModuleLike {
  getCompilationInfo?: () => Promise<{
    messages?: ReadonlyArray<GpuCompilationMessageLike>;
  }>;
}

interface GpuDeviceLike {
  importExternalTexture?: unknown;
  createShaderModule?: (descriptor: { code: string }) => GpuShaderModuleLike;
  pushErrorScope?: (filter: string) => void;
  popErrorScope?: () => Promise<unknown>;
  destroy?: () => void;
}

interface GpuAdapterLike {
  requestDevice?: () => Promise<GpuDeviceLike | null>;
}

export interface WebGpuRuntimeProbeEnv {
  isSecureContext?: boolean;
  gpu?: { requestAdapter: () => Promise<unknown> } | null;
  hasVideoDecoder?: boolean;
  hasAudioWorklet?: boolean;
  supportsExternalTexture?: boolean;
}

let cachedAdapterPromise: Promise<boolean> | null = null;
let cachedEnginePromise: Promise<WebGpuEmbeddedModule | null> | null = null;
let webgpuIncompatibleReason: string | null = null;
const shaderSourceCache = new Map<string, Promise<string>>();
const cacheResetListeners = new Set<() => void>();

/** Registers a callback invoked whenever WebGPU capability caches are reset. */
export function registerWebGpuCacheReset(listener: () => void): void {
  cacheResetListeners.add(listener);
}

function notifyCacheReset(): void {
  for (const listener of cacheResetListeners) {
    try {
      listener();
    } catch {
      // Ignore cache reset listener errors.
    }
  }
}

/**
 * Identifies permanent browser/GPU capability failures that mean WebGPU video
 * presentation cannot succeed during the current browser session.
 */
export function isPermanentWebGpuRuntimeError(reason: string): boolean {
  return PERMANENT_WEBGPU_RUNTIME_ERROR_PATTERN.test(reason);
}

/** Returns true if WebGPU has been marked incompatible for the current session. */
export function isWebGpuRuntimeMarkedIncompatible(): boolean {
  if (webgpuIncompatibleReason !== null) return true;
  try {
    const stored = globalThis.sessionStorage?.getItem(
      WEBGPU_INCOMPATIBLE_STORAGE_KEY,
    );
    if (stored) {
      webgpuIncompatibleReason = stored;
      return true;
    }
  } catch {
    // Ignore unavailable or restricted sessionStorage.
  }
  return false;
}

/**
 * Persists a permanent WebGPU runtime incompatibility verdict for the current
 * browser session and invalidates cached capability probes so subsequent
 * episodes skip straight to HTML5/HLS without repeating a WebGPU failure.
 */
export function markWebGpuRuntimeIncompatible(reason: string): void {
  const normalized = reason.trim() || "webgpu-incompatible";
  webgpuIncompatibleReason = normalized;
  cachedAdapterPromise = null;
  warmUpPromise = null;
  try {
    globalThis.sessionStorage?.setItem(
      WEBGPU_INCOMPATIBLE_STORAGE_KEY,
      normalized,
    );
  } catch {
    // Ignore unavailable or restricted sessionStorage.
  }
  notifyCacheReset();
}

function readDefaultProbeEnv(): WebGpuRuntimeProbeEnv {
  const g = globalThis as unknown as {
    isSecureContext?: boolean;
    navigator?: { gpu?: { requestAdapter: () => Promise<unknown> } };
    VideoDecoder?: unknown;
    AudioWorkletNode?: unknown;
  };
  return {
    isSecureContext: Boolean(g.isSecureContext),
    gpu: g.navigator?.gpu ?? null,
    hasVideoDecoder: typeof g.VideoDecoder === "function",
    hasAudioWorklet: typeof g.AudioWorkletNode === "function",
  };
}

function raceWithTimeout<T>(
  promise: Promise<T>,
  remainingMs: () => number,
  fallback: T,
): Promise<T> {
  const ms = remainingMs();
  if (ms <= 0) return Promise.resolve(fallback);
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<T>((resolve) => {
      timer = setTimeout(() => resolve(fallback), ms);
    }),
  ]).finally(() => {
    clearTimeout(timer);
  });
}

async function validateExternalTextureSupport(
  adapter: unknown,
  remainingMs: () => number,
): Promise<{ supported: boolean; permanent: boolean }> {
  const adapterLike = adapter as GpuAdapterLike;
  if (typeof adapterLike.requestDevice !== "function") {
    return { supported: true, permanent: false };
  }

  let timedOut = false;
  let device: GpuDeviceLike | null = null;
  try {
    const devicePromise = Promise.resolve()
      .then(() => adapterLike.requestDevice!())
      .then((dev) => {
        if (timedOut && dev) {
          try {
            dev.destroy?.();
          } catch {
            // Ignore late cleanup errors.
          }
        }
        return dev ?? null;
      })
      .catch(() => null);

    device = await raceWithTimeout(devicePromise, remainingMs, null);
    if (!device) {
      timedOut = true;
      return { supported: false, permanent: false };
    }

    if (typeof device.importExternalTexture !== "function") {
      return { supported: false, permanent: true };
    }

    if (typeof device.createShaderModule === "function") {
      const hasErrorScope =
        typeof device.pushErrorScope === "function" &&
        typeof device.popErrorScope === "function";
      if (hasErrorScope) {
        try {
          device.pushErrorScope!("validation");
        } catch {
          // Proceed with compilation info inspection if error scopes are unsupported.
        }
      }

      let shaderOk = true;
      try {
        const mod = device.createShaderModule({
          code: EXTERNAL_TEXTURE_PROBE_WGSL,
        });
        if (typeof mod?.getCompilationInfo === "function") {
          const info = await raceWithTimeout(
            mod.getCompilationInfo().catch(() => null),
            remainingMs,
            null,
          );
          if (!info) {
            return { supported: false, permanent: false };
          }
          if (info.messages?.some((m) => m.type === "error")) {
            shaderOk = false;
          }
        }
      } catch {
        shaderOk = false;
      } finally {
        if (hasErrorScope) {
          const validationError = await raceWithTimeout(
            device.popErrorScope!().catch(() => null),
            remainingMs,
            null,
          );
          if (validationError) shaderOk = false;
        }
      }

      if (!shaderOk) {
        return { supported: false, permanent: true };
      }
    }

    return { supported: true, permanent: false };
  } catch {
    return { supported: false, permanent: false };
  } finally {
    timedOut = true;
    try {
      device?.destroy?.();
    } catch {
      // Ignore cleanup errors.
    }
  }
}

/**
 * Probes real browser WebGPU, WGSL `texture_external`, WebCodecs, and
 * AudioWorklet readiness without fabricating support or User-Agent sniffing.
 * When called without overrides, caches the adapter probe result for the
 * current document session.
 */
export async function probeWebGpuRuntime(
  overrideEnv?: WebGpuRuntimeProbeEnv,
): Promise<boolean> {
  if (isWebGpuRuntimeMarkedIncompatible()) {
    return false;
  }

  const env = overrideEnv
    ? { ...readDefaultProbeEnv(), ...overrideEnv }
    : readDefaultProbeEnv();

  if (
    !env.isSecureContext ||
    !env.gpu ||
    typeof env.gpu.requestAdapter !== "function" ||
    !env.hasVideoDecoder ||
    !env.hasAudioWorklet ||
    env.supportsExternalTexture === false
  ) {
    return false;
  }

  const runProbe = async (
    gpu: { requestAdapter: () => Promise<unknown> },
  ): Promise<boolean> => {
    const attempt = async (): Promise<{
      supported: boolean;
      permanent: boolean;
    }> => {
      const deadline = Date.now() + ADAPTER_PROBE_TIMEOUT_MS;
      const remainingMs = () => Math.max(0, deadline - Date.now());
      try {
        const adapter = await raceWithTimeout(
          gpu.requestAdapter().catch(() => null),
          remainingMs,
          null,
        );
        if (!adapter) return { supported: false, permanent: false };
        if (env.supportsExternalTexture === true) {
          return { supported: true, permanent: false };
        }
        return await validateExternalTextureSupport(adapter, remainingMs);
      } catch {
        return { supported: false, permanent: false };
      }
    };

    const first = await attempt();
    if (first.supported) return true;
    if (first.permanent) {
      if (!overrideEnv) {
        markWebGpuRuntimeIncompatible("texture-external-unsupported");
      }
      return false;
    }
    // On cold browser startup the GPU process may still be initializing on the
    // very first requestAdapter() call; retry once briefly unless overridden.
    if (!overrideEnv) {
      await new Promise((resolve) => setTimeout(resolve, 150));
      const second = await attempt();
      if (second.supported) return true;
      if (second.permanent) {
        markWebGpuRuntimeIncompatible("texture-external-unsupported");
      }
    }
    return false;
  };

  if (overrideEnv) {
    return runProbe(env.gpu);
  }
  if (!cachedAdapterPromise) {
    const pending = runProbe(env.gpu).then((ok) => {
      if (!ok) cachedAdapterPromise = null;
      return ok;
    });
    cachedAdapterPromise = pending;
  }
  return cachedAdapterPromise;
}

/** Resets cached probes, loaders, and session incompatibility state (used by unit tests). */
export function resetWebGpuLoaderCache(): void {
  cachedAdapterPromise = null;
  cachedEnginePromise = null;
  warmUpPromise = null;
  webgpuIncompatibleReason = null;
  shaderSourceCache.clear();
  try {
    globalThis.sessionStorage?.removeItem(WEBGPU_INCOMPATIBLE_STORAGE_KEY);
  } catch {
    // Ignore unavailable or restricted sessionStorage.
  }
  notifyCacheReset();
}

/**
 * Lazily loads the self-hosted WebGPU-Player ESM module from the same origin.
 * Never fetches from third-party CDNs and returns null when unsupported.
 */
export function loadWebGpuEngine(): Promise<WebGpuEmbeddedModule | null> {
  if (cachedEnginePromise) return cachedEnginePromise;
  if (typeof document === "undefined") return Promise.resolve(null);

  const moduleUrl = new URL(EMBEDDED_MODULE_PATH, document.baseURI).href;
  cachedEnginePromise = (
    import(/* @vite-ignore */ moduleUrl) as Promise<WebGpuEmbeddedModule>
  )
    .then((mod) =>
      typeof mod?.isEmbeddedPlayerSupported === "function" &&
      mod.isEmbeddedPlayerSupported()
        ? mod
        : null,
    )
    .catch(() => {
      cachedEnginePromise = null;
      return null;
    });
  return cachedEnginePromise;
}

let warmUpPromise: Promise<void> | null = null;

/**
 * Warms up the self-hosted WebGPU-Player engine during browser idle time so
 * worker/shader initialization completes before playback starts.
 */
export function warmUpWebGpuEngine(
  isPlaybackActive: () => boolean = () => false,
): Promise<void> {
  if (warmUpPromise) return warmUpPromise;
  warmUpPromise = (async () => {
    const supported = await probeWebGpuRuntime();
    if (!supported) return;
    const mod = await loadWebGpuEngine();
    if (!mod || typeof mod.warmUp !== "function") return;
    await mod.warmUp(isPlaybackActive);
  })().catch(() => {
    warmUpPromise = null;
  });
  return warmUpPromise;
}

/**
 * Lazily fetches self-hosted WGSL shader pass sources for the selected preset.
 * Returns an empty array without any network requests when preset is "off".
 */
export async function loadShaderPassSources(
  presetId: ShaderPresetId,
  signal?: AbortSignal,
): Promise<string[]> {
  const preset = SHADER_PRESETS.find((item) => item.id === presetId);
  if (!preset || preset.files.length === 0) return [];

  const sources = await Promise.all(
    preset.files.map((file) => {
      let pending = shaderSourceCache.get(file);
      if (!pending) {
        const url =
          typeof document !== "undefined"
            ? new URL(file, document.baseURI).href
            : file;
        pending = fetch(url, {
          credentials: "same-origin",
          referrerPolicy: "no-referrer",
        }).then(async (res) => {
          if (!res.ok) {
            shaderSourceCache.delete(file);
            throw new Error(`Shader asset unavailable (${res.status})`);
          }
          return res.text();
        });
        pending.catch(() => {
          shaderSourceCache.delete(file);
        });
        shaderSourceCache.set(file, pending);
      }
      return pending;
    }),
  );
  signal?.throwIfAborted();
  return sources;
}

export function getShaderPresetLabel(presetId: ShaderPresetId): string {
  return SHADER_PRESETS.find((item) => item.id === presetId)?.label ?? "Off";
}
