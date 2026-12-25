import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

function collectSourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir).sort()) {
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      if (entry === "__tests__") continue;
      collectSourceFiles(full, acc);
    } else if (/\.(ts|tsx)$/.test(entry)) {
      acc.push(full);
    }
  }
  return acc;
}

describe("PlaybackEngine architectural boundaries", () => {
  it("forbids direct videoRef usage anywhere outside src/player/engine/", () => {
    const violations: string[] = [];
    for (const file of collectSourceFiles(SRC_ROOT)) {
      const rel = path.relative(SRC_ROOT, file).split(path.sep).join("/");
      if (rel.startsWith("player/engine/")) continue;
      const content = readFileSync(file, "utf8");
      if (/\bvideoRef\b/.test(content)) {
        violations.push(rel);
      }
    }
    expect(violations).toEqual([]);
  });

  it("forbids direct HTMLVideoElement access in migrated player feature modules", () => {
    const migratedFiles = [
      "components/SkipSegment.tsx",
      "hooks/usePlayerHotkeys.ts",
      "hooks/usePlayerControls.ts",
      "components/player/WatchTogetherPopover.tsx",
      "player/liveRoom.ts",
      "player/useSubtitleTrack.ts",
      "player/usePlaybackSession.ts",
      "player/usePlayerController.ts",
      "player/usePlayerProgress.ts",
      "player/sessionCommit.ts",
      "components/PlayerView.tsx",
      "components/player/PlayerOverlays.tsx",
    ];
    for (const rel of migratedFiles) {
      const content = readFileSync(path.join(SRC_ROOT, rel), "utf8");
      expect(content, `${rel} must not reference HTMLVideoElement`).not.toMatch(
        /\bHTMLVideoElement\b/,
      );
      expect(content, `${rel} must not reference videoRef`).not.toMatch(
        /\bvideoRef\b/,
      );
    }
  });

  it("keeps PlayerView.tsx decomposed at or below 400 lines", () => {
    const content = readFileSync(
      path.join(SRC_ROOT, "components/PlayerView.tsx"),
      "utf8",
    );
    const lineCount = content.split(/\r?\n/).length;
    expect(lineCount).toBeLessThanOrEqual(400);
  });

  it("keeps jassubWorker.ts free of top-level await and dynamic import() so Vite emits a classic-worker-safe bundle", () => {
    const workerSrc = readFileSync(
      path.join(SRC_ROOT, "player/jassubWorker.ts"),
      "utf8",
    );
    const patchEntrySrc = readFileSync(
      path.join(SRC_ROOT, "player/applyJassubContextPatch.ts"),
      "utf8",
    );
    const workerCode = workerSrc
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    expect(workerCode).not.toMatch(/\bawait\b/);
    expect(workerCode).not.toMatch(/\bimport\s*\(/);
    const patchImportIdx = workerCode.indexOf('import "./applyJassubContextPatch');
    const jassubImportIdx = workerCode.indexOf('import "jassub/dist/worker/worker.js"');
    expect(patchImportIdx).toBeGreaterThanOrEqual(0);
    expect(jassubImportIdx).toBeGreaterThan(patchImportIdx);
    expect(patchEntrySrc).toMatch(/\bpatchOffscreenCanvasGetContext\s*\(\s*\)/);
  });
});
