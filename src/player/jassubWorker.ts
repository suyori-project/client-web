// Patch OffscreenCanvas.prototype.getContext before evaluating JASSUB's worker
// so every WebGL2/WebGL1/2D overlay context keeps alpha compositing synchronized.
import "./jassubContextPatch.ts";
import "jassub/dist/worker/worker.js";
