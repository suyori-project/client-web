import {
  fetchMediaAsset,
  MediaAssetHttpError,
  readAssetBytes,
} from "./mediaAssets.ts";
import type JASSUB from "jassub";
import defaultFont from "jassub/dist/default.woff2?url";
import jassubWorkerUrl from "./jassubWorker.ts?worker&url";
import type { EmbeddedTrack } from "./matroska/embedded.ts";

export interface ExternalAssClock {
  getTimeSeconds: () => number;
  getPresentedTimeSeconds?: () => number | null;
  getVideoSize: () => { width: number; height: number };
  subscribeTime: (cb: (seconds: number) => void) => () => void;
}

export interface AssRenderTarget {
  mountOverlayCanvas: (canvas: HTMLCanvasElement) => () => void;
  getTimeSeconds: () => number;
  getPresentedTimeSeconds?: () => number | null;
  getVideoSize: () => { width: number; height: number };
  subscribeTime: (cb: () => void) => () => void;
  subscribeSeeked: (cb: () => void) => () => void;
  getNativeVideoElement?: () => HTMLVideoElement | null;
}

export interface AssMountHandle {
  setDelaySeconds: (delaySeconds: number) => void;
  updateTrackContent: (subContent: string) => Promise<void>;
}

const MAX_SINGLE_FONT_BYTES = 32 * 1024 * 1024;
const MAX_TOTAL_FONT_BYTES = 256 * 1024 * 1024;
const MAX_FONT_URLS = 64;
const MAX_BUSY_RETRIES = 120;

let cachedFontSessionKey: string | null = null;
let cachedFontTotalBytes = 0;
const sessionFontCache = new Map<string, Uint8Array>();

export function clearSessionFontCache(): void {
  cachedFontSessionKey = null;
  cachedFontTotalBytes = 0;
  sessionFontCache.clear();
}

function getSessionFontCache(sessionKey: string): Map<string, Uint8Array> {
  if (cachedFontSessionKey !== sessionKey) {
    sessionFontCache.clear();
    cachedFontTotalBytes = 0;
    cachedFontSessionKey = sessionKey;
  }
  return sessionFontCache;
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

async function loadFonts(
  urls: string[],
  signal: AbortSignal,
  sessionId?: string,
) {
  // Fetch before dispatching to the worker so failed requests cannot log
  // signed URLs via the worker's font diagnostics. Individual font failures or
  // oversize attachments are skipped cleanly rather than aborting ASS rendering.
  const cacheKey = sessionId?.trim() || null;
  const cache = cacheKey ? getSessionFontCache(cacheKey) : null;
  const fonts: Uint8Array[] = [];
  const seenUrls = new Set<string>();
  let remaining = MAX_TOTAL_FONT_BYTES;
  for (const url of Array.from(new Set(urls)).slice(0, MAX_FONT_URLS)) {
    signal.throwIfAborted();
    if (remaining <= 0) break;
    let cacheUrl = url;
    try {
      cacheUrl = new URL(url, document.baseURI).href;
    } catch {
      // Invalid URLs will be rejected by fetchMediaAsset below.
    }
    if (seenUrls.has(cacheUrl)) continue;
    seenUrls.add(cacheUrl);

    const limit = Math.min(MAX_SINGLE_FONT_BYTES, remaining);
    const cached =
      cache && cachedFontSessionKey === cacheKey
        ? cache.get(cacheUrl)
        : undefined;
    if (cached) {
      if (cached.byteLength <= limit) {
        remaining -= cached.byteLength;
        fonts.push(cached);
      }
      continue;
    }
    try {
      const response = await fetchMediaAsset(url, signal);
      const declaredLength = Number(response.headers.get("content-length"));
      if (Number.isFinite(declaredLength) && declaredLength > limit) {
        await response.body?.cancel();
        continue;
      }
      const data = await readAssetBytes(response, limit);
      remaining -= data.byteLength;
      fonts.push(data);
      if (
        cache &&
        cachedFontSessionKey === cacheKey &&
        !cache.has(cacheUrl) &&
        cachedFontTotalBytes + data.byteLength <= MAX_TOTAL_FONT_BYTES
      ) {
        cache.set(cacheUrl, data);
        cachedFontTotalBytes += data.byteLength;
      }
    } catch (err) {
      if (
        signal.aborted ||
        (err instanceof MediaAssetHttpError && err.status === 410)
      ) {
        throw err;
      }
    }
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
    sessionId?: string;
  },
): Promise<AssMountHandle | void> {
  if (!supportsStyledSubtitles())
    throw new Error("Styled subtitles unavailable.");
  const [{ default: Renderer }, fonts] = await Promise.all([
    import("jassub"),
    loadFonts(fontUrls, signal, options?.sessionId),
  ]);
  signal.throwIfAborted();

  let currentDelaySeconds = options?.delaySeconds ?? 0;
  let lastSubContent = subContent;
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
    if (externalClock) {
      const presented = externalClock.getPresentedTimeSeconds?.();
      if (presented !== null && presented !== undefined && Number.isFinite(presented)) {
        return presented;
      }
      return externalClock.getTimeSeconds();
    }
    if (!isVideoElement(target)) {
      const presented = target.getPresentedTimeSeconds?.();
      if (presented !== null && presented !== undefined && Number.isFinite(presented)) {
        return presented;
      }
      return target.getTimeSeconds();
    }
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
  // Mount the overlay canvas in the DOM BEFORE JASSUB calls
  // transferControlToOffscreen() in its constructor so Firefox/Gecko and
  // OffscreenCanvas compositors bind the canvas to the active document layer
  // tree immediately on first paint.
  let unmountCanvas: (() => void) | undefined;
  if (isVideoElement(target)) {
    target.insertAdjacentElement("afterend", canvas);
    unmountCanvas = () => canvas.remove();
  } else {
    unmountCanvas = target.mountOverlayCanvas(canvas);
  }
  // Attach the video after worker initialization. A failed worker must
  // fall back to WebVTT without leaving a pending video-frame callback.
  // Loading the default lazily misses the first cue when seeking while paused.
  let renderer: JASSUB;
  try {
    renderer = new Renderer({
      canvas,
      workerUrl: new URL(jassubWorkerUrl, document.baseURI).href,
      subContent,
      timeOffset: -currentDelaySeconds,
      fonts: [
        ...(embedded?.fonts ?? []),
        ...fonts,
        new URL(defaultFont, document.baseURI).href,
      ],
      queryFonts: false,
    });
  } catch {
    if (unmountCanvas) unmountCanvas();
    else canvas.remove();
    if (!signal.aborted) onFailure();
    return;
  }
  let closed = false;
  let initialized = false;
  let unsubscribeCues: (() => void) | undefined;
  let unsubscribeClock: (() => void) | undefined;
  let unsubscribeSeek: (() => void) | undefined;
  let resizeObserver: ResizeObserver | undefined;
  let rafId: number | null = null;
  let busyRetryRafId: number | null = null;
  let busyRetryTimerId: number | null = null;
  let busyRetryCount = 0;
  let lastRafMediaTime = Number.NaN;
  const startupTimer = window.setTimeout(fail, 15_000);

  const rawResize =
    typeof renderer.resize === "function"
      ? renderer.resize.bind(renderer)
      : null;
  if (rawResize) {
    renderer.resize = (...args: Parameters<JASSUB["resize"]>) => {
      if (closed) return Promise.resolve();
      const [, renderWidth, renderHeight] = args;
      const { width, height } = readSize();
      if ((width <= 0 || height <= 0) && (!renderWidth || !renderHeight)) {
        return Promise.resolve();
      }
      return rawResize(...args);
    };
  }

  function clearBusyRetry() {
    if (busyRetryRafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(busyRetryRafId);
      busyRetryRafId = null;
    }
    if (busyRetryTimerId !== null) {
      window.clearTimeout(busyRetryTimerId);
      busyRetryTimerId = null;
    }
  }

  function scheduleBusyRetry() {
    if (closed || busyRetryRafId !== null || busyRetryTimerId !== null) return;
    if (busyRetryCount >= MAX_BUSY_RETRIES) return;
    busyRetryCount += 1;
    const retry = () => {
      busyRetryRafId = null;
      busyRetryTimerId = null;
      if (!closed && (pendingForce || pendingTick)) {
        repaint(false);
      }
    };
    if (typeof requestAnimationFrame === "function") {
      busyRetryRafId = requestAnimationFrame(retry);
    } else {
      busyRetryTimerId = window.setTimeout(retry, 16);
    }
  }

  function onVideoEvent() {
    repaint(true);
  }

  function onViewportChange() {
    if (closed) return;
    const { width, height } = readSize();
    if (width <= 0 || height <= 0) return;
    if (typeof renderer.resize === "function") {
      void renderer.resize(true).catch(() => {});
    }
    repaint(true);
  }

  function close() {
    if (closed) return;
    closed = true;
    clearBusyRetry();
    if (rafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    unsubscribeCues?.();
    unsubscribeClock?.();
    unsubscribeSeek?.();
    resizeObserver?.disconnect();
    window.removeEventListener("orientationchange", onViewportChange);
    window.removeEventListener("resize", onViewportChange);
    window.visualViewport?.removeEventListener("resize", onViewportChange);
    document.removeEventListener("fullscreenchange", onViewportChange);
    window.clearTimeout(startupTimer);
    signal.removeEventListener("abort", close);
    nativeVideo?.removeEventListener("loadeddata", onVideoEvent);
    nativeVideo?.removeEventListener("loadedmetadata", onViewportChange);
    nativeVideo?.removeEventListener("resize", onViewportChange);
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
    if (force) {
      pendingForce = true;
      busyRetryCount = 0;
    }
    if (rendering || renderer.busy) {
      pendingTick = true;
      if (!rendering && renderer.busy) {
        scheduleBusyRetry();
      }
      return;
    }
    clearBusyRetry();
    busyRetryCount = 0;
    const { width, height } = readSize();
    if (width <= 0 || height <= 0) return;
    const sizeChanged = width !== lastWidth || height !== lastHeight;
    lastWidth = width;
    lastHeight = height;
    const shouldForce = pendingForce || sizeChanged;
    pendingForce = false;
    pendingTick = false;
    rendering = true;
    const mediaTime = Math.max(0, readTime() - currentDelaySeconds);
    lastRafMediaTime = mediaTime;
    void renderer
      .manualRender(
        {
          mediaTime,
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

    if (useExternalClock) {
      unsubscribeClock = externalClock
        ? externalClock.subscribeTime(() => repaint(false))
        : !isVideoElement(target)
          ? target.subscribeTime(() => repaint(false))
          : undefined;
      unsubscribeSeek = !isVideoElement(target)
        ? target.subscribeSeeked(() => repaint(true))
        : undefined;
      if (typeof requestAnimationFrame === "function") {
        const tick = () => {
          if (closed) return;
          const nextTime = Math.max(0, readTime() - currentDelaySeconds);
          if (
            !Number.isFinite(lastRafMediaTime) ||
            Math.abs(nextTime - lastRafMediaTime) >= 0.004
          ) {
            repaint(false);
          }
          rafId = requestAnimationFrame(tick);
        };
        rafId = requestAnimationFrame(tick);
      }
    } else if (nativeVideo) {
      await renderer.setVideo(nativeVideo);
      if (closed) return;
      nativeVideo.addEventListener("loadeddata", onVideoEvent);
      nativeVideo.addEventListener("loadedmetadata", onViewportChange);
      nativeVideo.addEventListener("resize", onViewportChange);
      nativeVideo.addEventListener("seeked", onVideoEvent);
    }
    if (typeof ResizeObserver !== "undefined") {
      const observed = canvas.parentElement ?? nativeVideo;
      if (observed) {
        resizeObserver = new ResizeObserver(() => onViewportChange());
        resizeObserver.observe(observed);
      }
    }
    window.addEventListener("orientationchange", onViewportChange);
    window.addEventListener("resize", onViewportChange);
    window.visualViewport?.addEventListener("resize", onViewportChange);
    document.addEventListener("fullscreenchange", onViewportChange);
    unsubscribeCues = embedded?.subscribe(({ data, start, duration }) => {
      void renderer.renderer
        .processChunk(data, start, duration)
        .then(() => {
          const time = Math.max(0, readTime() - currentDelaySeconds) * 1000;
          if (time >= start && time < start + duration) repaint(true);
        })
        .catch(fail);
    });
    window.clearTimeout(startupTimer);
    repaint(true);
    return {
      setDelaySeconds(nextDelay: number) {
        if (closed || nextDelay === currentDelaySeconds) return;
        currentDelaySeconds = nextDelay;
        renderer.timeOffset = -nextDelay;
        repaint(true);
      },
      async updateTrackContent(nextSubContent: string) {
        if (closed || nextSubContent === lastSubContent) return;
        const canProcessDelta =
          lastSubContent.length > 0 &&
          nextSubContent.startsWith(lastSubContent) &&
          typeof renderer.renderer?.processData === "function";
        if (canProcessDelta) {
          const delta = nextSubContent.slice(lastSubContent.length);
          if (delta.length > 0) {
            await renderer.renderer.processData(delta);
          }
        } else {
          await renderer.renderer.setTrack(nextSubContent);
        }
        lastSubContent = nextSubContent;
        if (!closed) repaint(true);
      },
    };
  } catch {
    fail();
  }
}
