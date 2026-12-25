// Patch OffscreenCanvas.prototype.getContext unconditionally before evaluating
// JASSUB's worker so every WebGL2/WebGL1/2D overlay context keeps alpha
// compositing synchronized even on unnamed module workers.
import { patchOffscreenCanvasGetContext } from "./jassubContextPatch.ts";

patchOffscreenCanvasGetContext();

await import("jassub/dist/worker/worker.js");
