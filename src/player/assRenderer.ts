import { fetchMediaAsset, readAssetBytes } from "./mediaAssets.ts";
import type JASSUB from "jassub";
import defaultFont from "jassub/dist/default.woff2?url";
import type { EmbeddedTrack } from "./matroska/embedded.ts";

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
) {
  if (!supportsStyledSubtitles())
    throw new Error("Styled subtitles unavailable.");
  const [{ default: Renderer }, fonts] = await Promise.all([
    import("jassub"),
    loadFonts(fontUrls, signal),
  ]);
  signal.throwIfAborted();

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
    fonts: [
      ...(embedded?.fonts ?? []),
      ...fonts,
      new URL(defaultFont, document.baseURI).href,
    ],
    queryFonts: false,
  });
  let closed = false;
  let initialized = false;
  let unsubscribe: (() => void) | undefined;
  const startupTimer = window.setTimeout(fail, 15_000);

  function close() {
    if (closed) return;
    closed = true;
    unsubscribe?.();
    window.clearTimeout(startupTimer);
    signal.removeEventListener("abort", close);
    video.removeEventListener("loadeddata", repaint);
    video.removeEventListener("seeked", repaint);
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

  function repaint() {
    if (closed || !video.videoWidth || !video.videoHeight) return;
    void renderer
      .manualRender(
        {
          mediaTime: video.currentTime,
          expectedDisplayTime: performance.now(),
          width: video.videoWidth,
          height: video.videoHeight,
        },
        true,
      )
      .catch(fail);
  }

  signal.addEventListener("abort", close, { once: true });
  renderer._worker.addEventListener("error", fail);
  try {
    await renderer.ready;
    if (closed) return;
    initialized = true;
    video.insertAdjacentElement("afterend", canvas);
    await renderer.setVideo(video);
    if (closed) return;
    unsubscribe = embedded?.subscribe(({ data, start, duration }) => {
      void renderer.renderer
        .processChunk(data, start, duration)
        .then(() => {
          const time = video.currentTime * 1000;
          if (time >= start && time < start + duration) repaint();
        })
        .catch(fail);
    });
    window.clearTimeout(startupTimer);
    video.addEventListener("loadeddata", repaint);
    video.addEventListener("seeked", repaint);
    repaint();
  } catch {
    fail();
  }
}
