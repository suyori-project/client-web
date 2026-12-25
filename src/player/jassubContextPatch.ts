/**
 * Forces `desynchronized: false` on OffscreenCanvas context requests while
 * preserving alpha compositing attributes (`alpha`, `premultipliedAlpha`, etc.).
 *
 * On mobile Chromium browsers, requesting `desynchronized: true` promotes a
 * WebGL2/WebGL1 OffscreenCanvas to an opaque low-latency hardware overlay plane
 * that paints solid black over the WebGPU video canvas underneath.
 */
export interface OffscreenCanvasLike {
  getContext(
    contextId: string,
    options?: Record<string, unknown>,
  ): unknown;
}

const PATCHED = Symbol.for("suyori.jassub.desynchronizedFalsePatch");
const CONTEXTS_WITH_DESYNCHRONIZED = new Set([
  "2d",
  "webgl",
  "webgl2",
  "experimental-webgl",
]);

export function patchOffscreenCanvasGetContext(
  prototype: OffscreenCanvasLike | undefined =
    typeof OffscreenCanvas !== "undefined"
      ? (OffscreenCanvas.prototype as unknown as OffscreenCanvasLike)
      : undefined,
): boolean {
  if (!prototype || typeof prototype.getContext !== "function") return false;
  const target = prototype as OffscreenCanvasLike & { [PATCHED]?: boolean };
  if (target[PATCHED]) return false;

  const originalGetContext = prototype.getContext;
  prototype.getContext = function patchedGetContext(
    contextId: string,
    options?: Record<string, unknown>,
  ) {
    const hasOptionsObj = Boolean(options && typeof options === "object");
    if (
      CONTEXTS_WITH_DESYNCHRONIZED.has(contextId) ||
      (hasOptionsObj && "desynchronized" in (options as Record<string, unknown>))
    ) {
      const nextOptions: Record<string, unknown> = hasOptionsObj
        ? { ...(options as Record<string, unknown>), desynchronized: false }
        : { desynchronized: false };
      return originalGetContext.call(this, contextId, nextOptions);
    }
    return originalGetContext.call(this, contextId, options);
  };
  target[PATCHED] = true;
  return true;
}

if (typeof self !== "undefined" && self.name === "jassub-worker") {
  patchOffscreenCanvasGetContext();
}
