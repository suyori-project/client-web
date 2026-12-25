import {
  SHADER_PRESETS,
  type ShaderPresetId,
  type WebGpuEmbeddedModule,
} from "./types.ts";

const EMBEDDED_MODULE_PATH = "/webgpu-player/webgpu-player/EmbeddedPlayer.js";
const ADAPTER_PROBE_TIMEOUT_MS = 5_000;

export interface WebGpuRuntimeProbeEnv {
  isSecureContext?: boolean;
  gpu?: { requestAdapter: () => Promise<unknown> } | null;
  hasVideoDecoder?: boolean;
  hasAudioWorklet?: boolean;
}

let cachedAdapterPromise: Promise<boolean> | null = null;
let cachedEnginePromise: Promise<WebGpuEmbeddedModule | null> | null = null;
const shaderSourceCache = new Map<string, Promise<string>>();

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

/**
 * Probes real browser WebGPU, WebCodecs, and AudioWorklet readiness without
 * fabricating support. When called without overrides, caches the adapter probe
 * result for the current document session.
 */
export async function probeWebGpuRuntime(
  overrideEnv?: WebGpuRuntimeProbeEnv,
): Promise<boolean> {
  const env = overrideEnv
    ? { ...readDefaultProbeEnv(), ...overrideEnv }
    : readDefaultProbeEnv();

  if (
    !env.isSecureContext ||
    !env.gpu ||
    typeof env.gpu.requestAdapter !== "function" ||
    !env.hasVideoDecoder ||
    !env.hasAudioWorklet
  ) {
    return false;
  }

  const runProbe = async (
    gpu: { requestAdapter: () => Promise<unknown> },
  ): Promise<boolean> => {
    const attempt = async (): Promise<boolean> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const adapter = await Promise.race([
          gpu.requestAdapter().catch(() => null),
          new Promise<null>((resolve) => {
            timer = setTimeout(() => resolve(null), ADAPTER_PROBE_TIMEOUT_MS);
          }),
        ]);
        return Boolean(adapter);
      } catch {
        return false;
      } finally {
        clearTimeout(timer);
      }
    };
    if (await attempt()) return true;
    // On cold browser startup the GPU process may still be initializing on the
    // very first requestAdapter() call; retry once briefly unless overridden.
    if (!overrideEnv) {
      await new Promise((resolve) => setTimeout(resolve, 150));
      return attempt();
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

/** Resets cached probes and loaders (used by unit tests). */
export function resetWebGpuLoaderCache(): void {
  cachedAdapterPromise = null;
  cachedEnginePromise = null;
  shaderSourceCache.clear();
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
