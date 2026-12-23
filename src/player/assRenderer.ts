import { fetchMediaAsset, readAssetBytes } from "./mediaAssets.ts";
import type JASSUB from "jassub";
import defaultFont from "jassub/dist/default.woff2?url";
import type { EmbeddedTrack } from "./matroska/embedded.ts";

export interface ExternalAssClock {
  getTimeSeconds: () => number;
  getVideoSize: () => { width: number; height: number };
  subscribeTime: (cb: (seconds: number) => void) => () => void;
}

export function supportsStyledSubtitles(): boolean {
  return (
    typeof Worker !== "undefined" &&
    typeof WebAssembly !== "undefined" &&
    typeof OffscreenCanvas !== "undefined" &&
    typeof ResizeObserver !== "undefined" &&
    typeof HTMLCanvasElement !== "undefined" &&
    typeof HTMLCanvasElement.prototype.transferControlToOffscreen === "function"
  );
}

async function loadFonts(urls: string[], signal: AbortSignal) {
  // Fetch before dispatching to the worker so failed requests cannot log
  // signed URLs via the worker's font diagnostics.
  const fonts: Uint8Array[] = [];
  let remaining = 32 * 1024 * 1024;
  for (const url of new Set(urls.slice(0, 32))) {
    signal.throwIfAborted();
    const response = await fetchMediaAsset(url, signal);
    const limit = Math.min(8 * 1024 * 1024, remaining);
    if (Number(response.headers.get("content-length")) > limit) {
      await response.body?.cancel();
      throw new Error("Font attachment too large.");
    }
    const data = await readAssetBytes(response, limit);
    remaining -= data.length;
    fonts.push(data);
  }
  return fonts;
}

/** A transferred canvas can be used only once. Each selection owns one
 * worker and one overlay, even if it is cancelled during initialization. */
export async function mountAss(
  video: HTMLVideoElement,
  subContent: string,
  fontUrls: string[],
  signal: AbortSignal,
  onFailure: () => void,
  embedded?: EmbeddedTrack,
  options?: {
    delaySeconds?: number;
    externalClock?: ExternalAssClock;
  },
) {
  if (!supportsStyledSubtitles())
    throw new Error("Styled subtitles unavailable.");
  const [{ default: Renderer }, fonts] = await Promise.all([
    import("jassub"),
    loadFonts(fontUrls, signal),
  ]);
  signal.throwIfAborted();

  const delaySeconds = options?.delaySeconds ?? 0;
  const externalClock = options?.externalClock;

  const canvas = document.createElement("canvas");
  canvas.dataset.testid = "ass-overlay";
  canvas.className = "ass-overlay";
  canvas.setAttribute("aria-hidden", "true");
  // Attach the video after worker initialization. A failed worker must
  // fall back to WebVTT without leaving a pending video-frame callback.
  // Loading the default lazily misses the first cue when seeking while paused.
  const renderer: JASSUB = new Renderer({
    canvas,
    subContent,
    timeOffset: -delaySeconds,
    fonts: [
      ...(embedded?.fonts ?? []),
      ...fonts,
      new URL(defaultFont, document.baseURI).href,
    ],
    queryFonts: false,
  });
  let closed = false;
  let initialized = false;
  let unsubscribeCues: (() => void) | undefined;
  let unsubscribeClock: (() => void) | undefined;
  let resizeObserver: ResizeObserver | undefined;
  const startupTimer = window.setTimeout(fail, 15_000);

  function readSize() {
    if (externalClock) return externalClock.getVideoSize();
    return { width: video.videoWidth, height: video.videoHeight };
  }

  function readTime() {
    return externalClock ? externalClock.getTimeSeconds() : video.currentTime;
  }

  function onVideoEvent() {
    repaint(true);
  }

  function close() {
    if (closed) return;
    closed = true;
    unsubscribeCues?.();
    unsubscribeClock?.();
    resizeObserver?.disconnect();
    window.clearTimeout(startupTimer);
    signal.removeEventListener("abort", close);
    video.removeEventListener("loadeddata", onVideoEvent);
    video.removeEventListener("seeked", onVideoEvent);
    renderer._worker.removeEventListener("error", fail);
    canvas.remove();
    void renderer.destroy().catch(() => {});
    // destroy() awaits ready, which never resolves if a worker script fails.
    if (!initialized) renderer._worker.terminate();
  }

  function fail() {
    if (closed) return;
    close();
    if (!signal.aborted) onFailure();
  }

  let rendering = false;
  let pendingForce = false;
  let pendingTick = false;
  let lastWidth = 0;
  let lastHeight = 0;

  function repaint(force = true) {
    if (closed) return;
    if (force) pendingForce = true;
    if (rendering || renderer.busy) {
      pendingTick = true;
      return;
    }
    const { width, height } = readSize();
    if (!width || !height) return;
    const sizeChanged = width !== lastWidth || height !== lastHeight;
    lastWidth = width;
    lastHeight = height;
    const shouldForce = pendingForce || sizeChanged;
    pendingForce = false;
    pendingTick = false;
    rendering = true;
    void renderer
      .manualRender(
        {
          mediaTime: Math.max(0, readTime() - delaySeconds),
          expectedDisplayTime: performance.now(),
          width,
          height,
        },
        shouldForce,
      )
      .then(() => {
        rendering = false;
        if ((pendingForce || pendingTick) && !closed) repaint(false);
      })
      .catch((err) => {
        rendering = false;
        fail();
        void err;
      });
  }

  signal.addEventListener("abort", close, { once: true });
  renderer._worker.addEventListener("error", fail);
  try {
    await renderer.ready;
    if (closed) return;
    initialized = true;
    video.insertAdjacentElement("afterend", canvas);
    if (externalClock) {
      unsubscribeClock = externalClock.subscribeTime(() => repaint(false));
      if (typeof ResizeObserver !== "undefined" && video.parentElement) {
        resizeObserver = new ResizeObserver(() => repaint(true));
        resizeObserver.observe(video.parentElement);
      }
    } else {
      await renderer.setVideo(video);
      if (closed) return;
      video.addEventListener("loadeddata", onVideoEvent);
      video.addEventListener("seeked", onVideoEvent);
    }
    unsubscribeCues = embedded?.subscribe(({ data, start, duration }) => {
      void renderer.renderer
        .processChunk(data, start, duration)
        .then(() => {
          const time = Math.max(0, readTime() - delaySeconds) * 1000;
          if (time >= start && time < start + duration) repaint(true);
        })
        .catch(fail);
    });
    window.clearTimeout(startupTimer);
    repaint(true);
  } catch {
    fail();
  }
}
