// Patch OffscreenCanvas.prototype.getContext unconditionally before evaluating
// JASSUB's worker so every WebGL2/WebGL1/2D overlay context keeps alpha
// compositing synchronized even on unnamed workers.
// Keep pure static imports so Vite emits a single classic-worker-safe bundle
// without top-level await or dynamic import() chunk splits.
import "./applyJassubContextPatch.ts";
import "jassub/dist/worker/worker.js";
