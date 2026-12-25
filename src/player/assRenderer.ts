import { fetchMediaAsset, readAssetBytes } from "./mediaAssets.ts";
import type JASSUB from "jassub";
import defaultFont from "jassub/dist/default.woff2?url";
import jassubWorkerUrl from "./jassubWorker.ts?worker&url";
import type { EmbeddedTrack } from "./matroska/embedded.ts";

export interface ExternalAssClock {
  getTimeSeconds: () => number;
  getVideoSize: () => { width: number; height: number };
  subscribeTime: (cb: (seconds: number) => void) => () => void;
}

export interface AssRenderTarget {
  mountOverlayCanvas: (canvas: HTMLCanvasElement) => () => void;
  getTimeSeconds: () => number;
  getVideoSize: () => { width: number; height: number };
  subscribeTime: (cb: () => void) => () => void;
  subscribeSeeked: (cb: () => void) => () => void;
  getNativeVideoElement?: () => HTMLVideoElement | null;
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

function isVideoElement(
  target: HTMLVideoElement | AssRenderTarget,
): target is HTMLVideoElement {
  return typeof HTMLVideoElement !== "undefined" && target instanceof HTMLVideoElement;
}

/** A transferred canvas can be used only once. Each selection owns one
 * worker and one overlay, even if it is cancelled during initialization. */
export async function mountAss(
  target: HTMLVideoElement | AssRenderTarget,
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
  const nativeVideo = isVideoElement(target)
    ? target
    : (target.getNativeVideoElement?.() ?? null);
  const useExternalClock = Boolean(externalClock) || !nativeVideo;

  const readSize = () => {
    if (externalClock) return externalClock.getVideoSize();
    if (!isVideoElement(target)) return target.getVideoSize();
    return { width: target.videoWidth, height: target.videoHeight };
  };

  const readTime = () => {
    if (externalClock) return externalClock.getTimeSeconds();
    if (!isVideoElement(target)) return target.getTimeSeconds();
    return target.currentTime;
  };

  const canvas = document.createElement("canvas");
  canvas.dataset.testid = "ass-overlay";
  canvas.className = "ass-overlay";
  canvas.setAttribute("aria-hidden", "true");
  // Match the video's display aspect ratio before transferControlToOffscreen so
  // CSS `object-fit: contain` frames subtitles accurately from the first paint.
  const initialSize = readSize();
  if (initialSize.width > 0 && initialSize.height > 0) {
    canvas.width = initialSize.width;
    canvas.height = initialSize.height;
  }
  // Attach the video after worker initialization. A failed worker must
  // fall back to WebVTT without leaving a pending video-frame callback.
  // Loading the default lazily misses the first cue when seeking while paused.
  const renderer: JASSUB = new Renderer({
    canvas,
    workerUrl: new URL(jassubWorkerUrl, document.baseURI).href,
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
  let unmountCanvas: (() => void) | undefined;
  let unsubscribeCues: (() => void) | undefined;
  let unsubscribeClock: (() => void) | undefined;
  let unsubscribeSeek: (() => void) | undefined;
  let resizeObserver: ResizeObserver | undefined;
  const startupTimer = window.setTimeout(fail, 15_000);

  function onVideoEvent() {
    repaint(true);
  }

  function close() {
    if (closed) return;
    closed = true;
    unsubscribeCues?.();
    unsubscribeClock?.();
    unsubscribeSeek?.();
    resizeObserver?.disconnect();
    window.clearTimeout(startupTimer);
    signal.removeEventListener("abort", close);
    nativeVideo?.removeEventListener("loadeddata", onVideoEvent);
    nativeVideo?.removeEventListener("seeked", onVideoEvent);
    renderer._worker.removeEventListener("error", fail);
    if (unmountCanvas) unmountCanvas();
    else canvas.remove();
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
    if (isVideoElement(target)) {
      target.insertAdjacentElement("afterend", canvas);
      unmountCanvas = () => canvas.remove();
    } else {
      unmountCanvas = target.mountOverlayCanvas(canvas);
    }

    if (useExternalClock) {
      unsubscribeClock = externalClock
        ? externalClock.subscribeTime(() => repaint(false))
        : !isVideoElement(target)
          ? target.subscribeTime(() => repaint(false))
          : undefined;
      unsubscribeSeek = !isVideoElement(target)
        ? target.subscribeSeeked(() => repaint(true))
        : undefined;
      if (typeof ResizeObserver !== "undefined" && canvas.parentElement) {
        resizeObserver = new ResizeObserver(() => repaint(true));
        resizeObserver.observe(canvas.parentElement);
      }
    } else if (nativeVideo) {
      await renderer.setVideo(nativeVideo);
      if (closed) return;
      nativeVideo.addEventListener("loadeddata", onVideoEvent);
      nativeVideo.addEventListener("seeked", onVideoEvent);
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
