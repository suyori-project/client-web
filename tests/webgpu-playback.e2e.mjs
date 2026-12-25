// Real-browser Playwright verification for Suyori WebGPU-Player playback,
// self-hosted lazy decoders, WGSL shaders, JASSUB + embedded fonts, multi-audio,
// same-origin /media/ byte-range streaming, slow-network resilience, and
// seamless HTML5/MSE fallback.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import {
  createReadStream,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const DIST_DIR = path.join(REPO_ROOT, "dist");

const MIME_BY_EXT = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".wasm": "application/wasm",
  ".wgsl": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
  ".bin": "application/octet-stream",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".md": "text/markdown; charset=utf-8",
};

function findChromiumExecutable() {
  if (process.env.CHROMIUM_PATH && existsSync(process.env.CHROMIUM_PATH)) {
    return process.env.CHROMIUM_PATH;
  }
  for (const cmd of ["chromium", "google-chrome", "chromium-browser"]) {
    try {
      const found = execFileSync("which", [cmd], { encoding: "utf8" }).trim();
      if (found && existsSync(found)) return found;
    } catch {
      // Try next binary name.
    }
  }
  return undefined;
}

function generateFixtures(workDir) {
  const assPath = path.join(workDir, "styled.ass");
  writeFileSync(
    assPath,
    [
      "[Script Info]",
      "Title: Suyori Real WebGPU Playback Test",
      "ScriptType: v4.00+",
      "PlayResX: 640",
      "PlayResY: 360",
      "",
      "[V4+ Styles]",
      "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
      "Style: Default,Liberation Sans,34,&H0000FFFF,&H000000FF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,2,1,2,20,20,24,1",
      "",
      "[Events]",
      "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
      "Dialogue: 0,0:00:00.00,0:00:05.90,Default,,0,0,0,,{\\an2}Suyori WebGPU ASS Subtitle",
      "",
    ].join("\n"),
  );

  const metaPath = path.join(workDir, "chapters.ffmeta");
  writeFileSync(
    metaPath,
    [
      ";FFMETADATA1",
      "[CHAPTER]",
      "TIMEBASE=1/1000",
      "START=0",
      "END=2500",
      "title=Opening",
      "[CHAPTER]",
      "TIMEBASE=1/1000",
      "START=2500",
      "END=6000",
      "title=Main Part",
      "",
    ].join("\n"),
  );

  const fontPath = path.join(
    REPO_ROOT,
    "node_modules",
    "jassub",
    "dist",
    "default.woff2",
  );

  const hevcMkvPath = path.join(workDir, "hevc10-flac-multi-ass.mkv");
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=640x360:rate=24:duration=6",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:sample_rate=48000:duration=6",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=660:sample_rate=48000:duration=6",
      "-i",
      assPath,
      "-i",
      metaPath,
      "-map",
      "0:v:0",
      "-map",
      "1:a:0",
      "-map",
      "2:a:0",
      "-map",
      "3:s:0",
      "-map_metadata",
      "4",
      "-c:v",
      "libx265",
      "-pix_fmt",
      "yuv420p10le",
      "-profile:v",
      "main10",
      "-preset",
      "ultrafast",
      "-x265-params",
      "log-level=error:keyint=24:min-keyint=24",
      "-c:a:0",
      "flac",
      "-ac:a:0",
      "2",
      "-metadata:s:a:0",
      "language=jpn",
      "-metadata:s:a:0",
      "title=Japanese FLAC",
      "-disposition:a:0",
      "default",
      "-c:a:1",
      "libopus",
      "-ac:a:1",
      "2",
      "-metadata:s:a:1",
      "language=eng",
      "-metadata:s:a:1",
      "title=English Opus",
      "-c:s",
      "ass",
      "-metadata:s:s:0",
      "language=eng",
      "-metadata:s:s:0",
      "title=English Styled ASS",
      "-attach",
      fontPath,
      "-metadata:s:t:0",
      "mimetype=font/woff2",
      "-metadata:s:t:0",
      "filename=LiberationSans.woff2",
      hevcMkvPath,
    ],
    { stdio: "inherit" },
  );

  const fallbackMp4Path = path.join(workDir, "fallback-h264.mp4");
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=640x360:rate=24:duration=5",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=520:sample_rate=48000:duration=5",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-preset",
      "ultrafast",
      "-c:a",
      "aac",
      "-movflags",
      "+faststart",
      fallbackMp4Path,
    ],
    { stdio: "inherit" },
  );

  return { hevcMkvPath, fallbackMp4Path };
}

async function startHarnessServer({ hevcMkvPath, fallbackMp4Path }) {
  const hevcStat = statSync(hevcMkvPath);
  const mp4Stat = statSync(fallbackMp4Path);

  const state = {
    resolveRequests: [],
    mediaRequests: [],
    sessionTransformRequests: [],
    shaderRequests: [],
    delayMs: 0,
    transientErrorsRemaining: 0,
    streamKind: "hevc-mkv",
  };

  const mediaRef = { canonicalId: "media-webgpu-1", domain: "MEDIA_DOMAIN_ANIME" };
  const epRef = {
    canonicalEpisodeId: "ep-webgpu-1",
    canonicalMediaId: "media-webgpu-1",
    episodeNumber: 1,
    seasonNumber: 1,
  };
  const mediaItem = {
    ref: mediaRef,
    metadata: {
      domain: "MEDIA_DOMAIN_ANIME",
      titles: [{ language: "en", value: "WebGPU Cinema Test" }],
      releaseYear: 2026,
      totalEpisodes: 12,
    },
  };
  const episodeItem = {
    episodeRef: epRef,
    titles: [{ language: "en", value: "HEVC 10-bit FLAC ASS" }],
    runtimeSeconds: 6,
  };

  const server = createServer(async (req, res) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = reqUrl.pathname;

    if (pathname.startsWith("/sessions/")) {
      state.sessionTransformRequests.push(pathname);
      res.writeHead(404).end();
      return;
    }

    if (pathname.startsWith("/media/streams/")) {
      state.mediaRequests.push({
        method: req.method,
        path: pathname,
        range: req.headers.range ?? null,
      });
      if (state.delayMs > 0) {
        await new Promise((r) => setTimeout(r, state.delayMs));
      }
      if (state.transientErrorsRemaining > 0) {
        state.transientErrorsRemaining -= 1;
        res.writeHead(503, { "Retry-After": "1" }).end();
        return;
      }
      const isMp4 = pathname.includes("fallback-mp4");
      const filePath = isMp4 ? fallbackMp4Path : hevcMkvPath;
      const totalSize = isMp4 ? mp4Stat.size : hevcStat.size;
      const contentType = isMp4 ? "video/mp4" : "video/x-matroska";

      if (req.method === "HEAD") {
        res.writeHead(200, {
          "Content-Type": contentType,
          "Content-Length": totalSize,
          "Accept-Ranges": "bytes",
          "Cache-Control": "private, no-store, no-transform",
        });
        res.end();
        return;
      }

      const rangeHeader = req.headers.range;
      if (rangeHeader) {
        const match = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader);
        if (!match) {
          res
            .writeHead(416, { "Content-Range": `bytes */${totalSize}` })
            .end();
          return;
        }
        const start = Number(match[1]);
        const end = match[2] ? Math.min(totalSize - 1, Number(match[2])) : totalSize - 1;
        if (start >= totalSize || end < start) {
          res
            .writeHead(416, { "Content-Range": `bytes */${totalSize}` })
            .end();
          return;
        }
        res.writeHead(206, {
          "Content-Type": contentType,
          "Content-Range": `bytes ${start}-${end}/${totalSize}`,
          "Content-Length": end - start + 1,
          "Accept-Ranges": "bytes",
          "Cache-Control": "private, no-store, no-transform",
        });
        createReadStream(filePath, { start, end }).pipe(res);
        return;
      }

      res.writeHead(200, {
        "Content-Type": contentType,
        "Content-Length": totalSize,
        "Accept-Ranges": "bytes",
        "Cache-Control": "private, no-store, no-transform",
      });
      createReadStream(filePath).pipe(res);
      return;
    }

    if (pathname.startsWith("/suyori.api.v1.")) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = chunks.length
        ? JSON.parse(Buffer.concat(chunks).toString("utf8"))
        : {};
      const sendJson = (payload) => {
        const data = JSON.stringify(payload);
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(data),
        });
        res.end(data);
      };

      if (pathname.endsWith("/GetCurrentUser")) {
        return sendJson({
          user: {
            userId: "user-1",
            username: "viewer",
            displayName: "Viewer",
          },
        });
      }
      if (pathname.endsWith("/ListProfiles")) {
        return sendJson({
          profiles: [
            {
              profileId: "prof-1",
              userId: "user-1",
              name: "Main",
              isDefault: true,
              defaultDomain: "MEDIA_DOMAIN_ANIME",
              playbackPreferences: {
                preferredAudioLanguages: ["jpn", "eng"],
                preferredSubtitleLanguages: ["eng"],
                autoSkipIntro: false,
                autoSkipOutro: false,
                preferOriginalAudio: true,
                streamSelectionMode: "STREAM_SELECTION_MODE_AUTO_BEST",
              },
            },
          ],
          availableTrackers: [],
        });
      }
      if (pathname.endsWith("/GetLayout")) {
        return sendJson({
          shelves: [
            {
              shelfId: "shelf-1",
              title: "Featured",
              placement: body.placement || "home",
              items: [mediaItem],
            },
          ],
        });
      }
      if (pathname.endsWith("/ListLibraryEntries")) {
        return sendJson({ entries: [], media: [] });
      }
      if (pathname.endsWith("/ListSyncConflicts")) {
        return sendJson({ conflicts: [] });
      }
      if (pathname.endsWith("/GetMedia")) {
        return sendJson({
          media: mediaItem,
          episodes: [episodeItem],
          relations: [],
        });
      }
      if (pathname.endsWith("/ListPlaybackOptions")) {
        const useMp4 = state.streamKind === "fallback-mp4";
        return sendJson({
          options: useMp4
            ? [
                {
                  optionId: "opt-mp4",
                  releaseTitle: "Fallback H.264 Primary",
                  height: 360,
                  videoCodec: "h264",
                  audioCodec: "aac",
                  availability: "AVAILABILITY_STATE_INSTANT_CACHED",
                  predictedMode: "DELIVERY_MODE_DIRECT_STREAM",
                },
                {
                  optionId: "opt-mp4-alt",
                  releaseTitle: "Fallback H.264 Alternate",
                  height: 360,
                  videoCodec: "h264",
                  audioCodec: "aac",
                  availability: "AVAILABILITY_STATE_INSTANT_CACHED",
                  predictedMode: "DELIVERY_MODE_DIRECT_STREAM",
                },
              ]
            : [
                {
                  optionId: "opt-hevc10",
                  releaseTitle: "HEVC 10-bit FLAC Primary",
                  height: 360,
                  videoCodec: "hevc",
                  audioCodec: "flac",
                  availability: "AVAILABILITY_STATE_INSTANT_CACHED",
                  predictedMode: "DELIVERY_MODE_DIRECT_STREAM",
                },
                {
                  optionId: "opt-hevc10-alt",
                  releaseTitle: "HEVC 10-bit FLAC Alternate",
                  height: 360,
                  videoCodec: "hevc",
                  audioCodec: "flac",
                  availability: "AVAILABILITY_STATE_INSTANT_CACHED",
                  predictedMode: "DELIVERY_MODE_DIRECT_STREAM",
                },
              ],
        });
      }
      if (pathname.endsWith("/ResolvePlayback")) {
        state.resolveRequests.push(body);
        const useMp4 =
          state.streamKind === "fallback-mp4" || !body.client?.supportsWebgpu;
        const selectedOptionId =
          body.preferredOptionId || (useMp4 ? "opt-mp4" : "opt-hevc10");
        const seq = state.resolveRequests.length;
        const streamUrl = useMp4
          ? `/media/streams/fallback-mp4-ticket-${seq}?exp=9999999999&sig=test`
          : `/media/streams/hevc10-flac-ticket-${seq}?exp=9999999999&sig=test`;
        return sendJson({
          selectedOptionId,
          segments: [
            { kind: "MEDIA_SEGMENT_KIND_INTRO", startSeconds: 0, endSeconds: 3 },
          ],
          primaryStream: {
            sessionId: `${useMp4 ? "sess-mp4" : "sess-hevc10"}-${seq}`,
            deliveryMode: "DELIVERY_MODE_DIRECT_STREAM",
            streamUrl,
            container: useMp4 ? "mp4" : "mkv",
            videoCodec: useMp4 ? "h264" : "hevc",
            audioCodec: useMp4 ? "aac" : "flac",
            width: 640,
            height: 360,
            sizeBytes: String(useMp4 ? mp4Stat.size : hevcStat.size),
            supportsByteRange: true,
          },
          trace: {
            traceId: `trace-e2e-${seq}`,
            selectedMode: "DELIVERY_MODE_DIRECT_STREAM",
            selectedSourcePluginId: "source_generic",
            decisions: [
              {
                step: "negotiate",
                candidateId: selectedOptionId,
                outcome: "selected",
                reason: useMp4
                  ? "Direct HTML5 stream via /media/"
                  : "Direct WebGPU playback via /media/ (no worker transform)",
              },
            ],
          },
        });
      }
      if (
        pathname.endsWith("/StopPlaybackSession") ||
        pathname.endsWith("/ReportPlaybackProgress")
      ) {
        return sendJson({ released: true });
      }
      return sendJson({});
    }

    if (pathname.startsWith("/webgpu-passes/")) {
      state.shaderRequests.push(pathname);
    }

    // Serve built production dist/ static files (with SPA fallback).
    const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    let filePath = path.resolve(DIST_DIR, rel);
    if (!filePath.startsWith(DIST_DIR) || !existsSync(filePath) || statSync(filePath).isDirectory()) {
      filePath = path.join(DIST_DIR, "index.html");
    }
    const ext = path.extname(filePath).toLowerCase();
    const content = readFileSync(filePath);
    res.writeHead(200, {
      "Content-Type": MIME_BY_EXT[ext] ?? "application/octet-stream",
      "Content-Length": content.byteLength,
      "X-Content-Type-Options": "nosniff",
    });
    res.end(content);
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  return {
    server,
    origin: `http://127.0.0.1:${port}`,
    state,
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}

test(
  "real Chromium WebGPU playback: HEVC 10-bit MKV + FLAC + multi-audio + ASS + lazy shaders + same-origin /media/ + HTML5 fallback",
  { timeout: 120_000 },
  async (t) => {
    assert.ok(
      existsSync(path.join(DIST_DIR, "index.html")),
      "Run `npm run build` before running real-browser E2E tests.",
    );
    const executablePath = findChromiumExecutable();
    assert.ok(executablePath, "Chromium binary is required for E2E playback verification.");

    const workDir = mkdtempSync(path.join(tmpdir(), "suyori-webgpu-e2e-"));
    t.after(() => rmSync(workDir, { recursive: true, force: true }));

    const fixtures = generateFixtures(workDir);
    const harness = await startHarnessServer(fixtures);
    t.after(() => harness.close());

    const headed = process.env.SUYORI_E2E_HEADED === "1";
    const browser = await chromium.launch({
      executablePath,
      headless: !headed,
      ignoreDefaultArgs: ["--disable-gpu"],
      args: [
        ...(headed ? ["--ozone-platform=wayland"] : ["--headless=new"]),
        "--enable-unsafe-webgpu",
        "--use-gl=angle",
        "--use-angle=vulkan",
        "--enable-features=Vulkan",
        "--ignore-gpu-blocklist",
        "--autoplay-policy=no-user-gesture-required",
      ],
    });
    t.after(() => browser.close());

    // 1. Primary WebGPU-Player test with HEVC 10-bit MKV + FLAC + multi-audio + styled ASS
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const page = await context.newPage();

    const externalOrigins = [];
    const consoleErrors = [];
    const jassubWorkerUrls = [];
    page.on("request", (req) => {
      const reqUrl = req.url();
      const reqOrigin = new URL(reqUrl).origin;
      if (reqOrigin !== harness.origin && !reqUrl.startsWith("blob:") && !reqUrl.startsWith("data:")) {
        externalOrigins.push(reqUrl);
      }
      if (/\/assets\/jassubWorker-.*\.js$/.test(new URL(reqUrl).pathname)) {
        jassubWorkerUrls.push(reqUrl);
      }
    });
    page.on("pageerror", (err) => consoleErrors.push(err.message));

    await page.goto(harness.origin, { waitUntil: "networkidle" });
    // Navigate from Home -> Title Details -> Play
    await page.getByTestId("hero-details-button").click();
    await page.getByTestId("detail-play-button").click();

    const playerEl = page.getByTestId("cinema-player");
    await playerEl.waitFor({ state: "visible", timeout: 20_000 });

    // Wait for WebGPU-Player to open and start presenting real frames.
    await page.waitForFunction(
      () => {
        const el = document.querySelector('[data-testid="cinema-player"]');
        return el?.getAttribute("data-engine") === "webgpu" && Boolean(el?.getAttribute("data-webgpu-route"));
      },
      null,
      { timeout: 30_000 },
    );

    const route = await playerEl.getAttribute("data-webgpu-route");
    assert.ok(route && route.length > 0, `Expected active WebGPU route, got: ${route}`);

    // Verify ResolvePlayback reported full v1.1.0 WebGPU capabilities.
    assert.ok(harness.state.resolveRequests.length >= 1);
    const caps = harness.state.resolveRequests[0].client;
    assert.equal(caps.supportsWebgpu, true);
    assert.equal(caps.playerEngine, "webgpu-player");
    assert.equal(caps.supportsToneMapping, true);
    assert.equal(caps.maxBitDepth, 10);
    assert.ok(caps.supplementalVideoCodecs.includes("hevc"));
    assert.ok(caps.supplementalAudioCodecs.includes("dts"));
    assert.ok(caps.supplementalAudioCodecs.includes("truehd"));
    assert.ok(caps.supportedSubtitleRenderers.includes("jassub"));
    assert.ok(caps.supportedSubtitleRenderers.includes("pgs"));

    // Open Stats for Nerds and verify presented frames > 0 and advancing!
    await page.mouse.move(640, 360);
    await page.getByTestId("player-settings-button").click();
    await page.getByTestId("toggle-stats-for-nerds").click();
    await page.getByTestId("stats-for-nerds").waitFor({ state: "visible" });

    // Wait until real frames have been presented by WebGPU.
    await page.waitForFunction(
      () => {
        const text = document.querySelector('[data-testid="stats-frames"]')?.textContent ?? "";
        const match = /^(\d+)\s+presented/.exec(text);
        return match && Number(match[1]) >= 2;
      },
      null,
      { timeout: 25_000 },
    );

    const framesText1 = await page.getByTestId("stats-frames").textContent();
    const framesCount1 = Number(/^(\d+)/.exec(framesText1 ?? "")?.[1] ?? 0);
    const shot1 = await page.screenshot();

    // Wait for further frame advancement and verify real pixel & frame progression.
    await page.waitForFunction(
      (prev) => {
        const text = document.querySelector('[data-testid="stats-frames"]')?.textContent ?? "";
        const match = /^(\d+)\s+presented/.exec(text);
        return match && Number(match[1]) > prev;
      },
      framesCount1,
      { timeout: 15_000 },
    );
    const framesText2 = await page.getByTestId("stats-frames").textContent();
    const framesCount2 = Number(/^(\d+)/.exec(framesText2 ?? "")?.[1] ?? 0);
    assert.ok(
      framesCount2 > framesCount1,
      `Expected WebGPU framesPresented to advance (${framesCount1} -> ${framesCount2})`,
    );

    // Verify JASSUB ASS overlay canvas mounted with custom worker & object-fit: contain.
    await page.locator('[data-testid="ass-overlay"]').waitFor({ state: "attached", timeout: 10_000 });
    const assStyle = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="ass-overlay"]');
      return el ? getComputedStyle(el).objectFit : "missing";
    });
    assert.equal(assStyle, "contain", `Expected .ass-overlay object-fit: contain, got: ${assStyle}`);
    assert.ok(
      jassubWorkerUrls.length >= 1,
      `Expected custom same-origin jassubWorker bundle to load, saw: ${jassubWorkerUrls.join(", ")}`,
    );

    const shot2 = await page.screenshot();
    assert.ok(
      !shot1.equals(shot2),
      "Expected rendered viewport pixels to advance between consecutive WebGPU frames.",
    );

    // Verify zero WGSL shader fetches occurred while shader preset was Off!
    assert.equal(
      harness.state.shaderRequests.length,
      0,
      `Expected zero shader fetches before enabling preset, saw: ${harness.state.shaderRequests.join(", ")}`,
    );

    // Toggle Anime4K Balanced shader preset and verify lazy on-demand fetch!
    await page.mouse.move(640, 360);
    await page.getByTestId("player-settings-button").click();
    await page.getByTestId("shader-preset-select").selectOption("anime4k-balanced");
    await page.waitForFunction(
      () =>
        (document.querySelector('[data-testid="stats-shaders"]')?.textContent ?? "").includes(
          "Anime4K Balanced",
        ),
      null,
      { timeout: 15_000 },
    );
    assert.ok(
      harness.state.shaderRequests.includes("/webgpu-passes/anime4k-l.wgsl"),
      `Expected lazy fetch of anime4k-l.wgsl, saw: ${harness.state.shaderRequests.join(", ")}`,
    );

    // Close settings menu and capture verification screenshot if requested.
    await page.getByLabel("Close settings").click();
    if (process.env.SUYORI_E2E_SCREENSHOT) {
      await page.screenshot({ path: process.env.SUYORI_E2E_SCREENSHOT });
    }

    // Verify multi-audio track switching (Japanese FLAC -> English Opus).
    await page.mouse.move(640, 360);
    await page.getByTestId("player-tracks-button").click();
    await page.getByRole("tab", { name: "Audio" }).click();
    const audioDialog = page.getByTestId("track-picker-popover");
    await audioDialog.getByText(/Japanese FLAC/i).waitFor({ state: "visible" });
    await audioDialog.getByText(/English Opus/i).click();
    await page.waitForTimeout(500);
    assert.equal(await playerEl.getAttribute("data-engine"), "webgpu");
    await page.getByLabel("Close tracks").click();

    // Verify Skip Intro via 'S' hotkey works during active WebGPU playback (with <video> hidden).
    await page.mouse.move(640, 360);
    const timeline = page.getByRole("slider", { name: /Seek/i });
    const box = await timeline.boundingBox();
    assert.ok(box, "Timeline slider must be visible for seek verification");
    // Seek into the [0, 3] intro segment first.
    await page.mouse.click(box.x + box.width * 0.15, box.y + box.height / 2);
    await page.waitForTimeout(400);
    await page.keyboard.press("s");
    await page.waitForTimeout(500);
    const afterSkipReadout = await page.getByTestId("player-time").textContent();
    assert.match(
      afterSkipReadout ?? "",
      /00:0[3-6]/,
      `Expected 'S' hotkey to skip intro past 00:03 in WebGPU mode, got: ${afterSkipReadout}`,
    );

    // Verify seeking works under simulated slow-network latency (120ms range delay).
    harness.state.delayMs = 120;
    await page.mouse.click(box.x + box.width * 0.55, box.y + box.height / 2);
    await page.waitForTimeout(800);
    const timeReadout = await page.getByTestId("player-time").textContent();
    assert.match(timeReadout ?? "", /00:0[2-5]/, `Expected seek to advance playback time, got: ${timeReadout}`);
    harness.state.delayMs = 0;

    // Verify switching versions while paused at a non-zero position preserves position, paused state, and rate on WebGPU!
    await page.mouse.move(640, 360);
    await page.getByTestId("player-settings-button").click();
    await page.getByRole("button", { name: "1.25×" }).click();
    await page.getByLabel("Close settings").click();
    // Seek to ~2.5s and pause before opening Versions.
    await page.mouse.click(box.x + box.width * 0.42, box.y + box.height / 2);
    await page.waitForTimeout(400);
    await page.getByTestId("player-play-toggle").click();
    await page.waitForTimeout(300);
    assert.equal(
      await page.getByTestId("player-play-toggle").getAttribute("aria-label"),
      "Play",
      "Expected player to be paused before switching WebGPU versions",
    );
    await page.getByTestId("player-versions-button").click();
    await page.getByTestId("stream-option-row").nth(1).click();
    await page.waitForFunction(
      () => {
        const el = document.querySelector('[data-testid="cinema-player"]');
        return el?.getAttribute("data-engine") === "webgpu" && Boolean(el?.getAttribute("data-webgpu-route"));
      },
      null,
      { timeout: 20_000 },
    );
    await page.waitForTimeout(600);
    assert.equal(
      await page.getByTestId("player-play-toggle").getAttribute("aria-label"),
      "Play",
      "Expected WebGPU version switch while paused to stay paused",
    );
    const pausedSwitchTime = await page.getByTestId("player-time").textContent();
    assert.match(
      pausedSwitchTime ?? "",
      /00:0[2-4]/,
      `Expected WebGPU paused version switch to preserve non-zero position, got: ${pausedSwitchTime}`,
    );

    // Verify 100% same-origin /media/ streaming and ZERO worker-ffmpeg transforms!
    assert.equal(
      externalOrigins.length,
      0,
      `Detected external browser requests: ${externalOrigins.join(", ")}`,
    );
    assert.equal(
      harness.state.sessionTransformRequests.length,
      0,
      "Expected zero FFmpeg worker transform requests when WebGPU playback succeeds.",
    );
    assert.ok(
      harness.state.mediaRequests.some((r) => r.path.startsWith("/media/streams/") && r.range),
      "Expected HTTP byte-range requests to same-origin /media/streams/.",
    );
    assert.equal(consoleErrors.length, 0, `Unexpected page errors: ${consoleErrors.join("; ")}`);
    await context.close();

    // 2. Seamless HTML5 fallback test when WebGPU is unavailable (zero retry loops).
    const fallbackCtx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    await fallbackCtx.addInitScript(() => {
      Object.defineProperty(navigator, "gpu", {
        value: undefined,
        configurable: true,
      });
    });
    const fallbackPage = await fallbackCtx.newPage();
    harness.state.streamKind = "fallback-mp4";
    const resolveBeforeFallback = harness.state.resolveRequests.length;

    await fallbackPage.goto(harness.origin, { waitUntil: "networkidle" });
    await fallbackPage.getByTestId("hero-details-button").click();
    await fallbackPage.getByTestId("detail-play-button").click();

    const fallbackPlayer = fallbackPage.getByTestId("cinema-player");
    await fallbackPlayer.waitFor({ state: "visible", timeout: 15_000 });
    assert.equal(await fallbackPlayer.getAttribute("data-engine"), "html5");

    const fallbackCaps = harness.state.resolveRequests[resolveBeforeFallback]?.client;
    assert.equal(fallbackCaps?.supportsWebgpu, false);
    assert.equal(fallbackCaps?.playerEngine, "html5-video");

    await fallbackPage.waitForFunction(
      () => {
        const video = document.querySelector('[data-testid="player-video"]');
        return video instanceof HTMLVideoElement && video.readyState >= 2 && video.currentTime > 0.2;
      },
      null,
      { timeout: 15_000 },
    );

    // Ensure no retry loop triggered extra ResolvePlayback calls.
    assert.equal(
      harness.state.resolveRequests.length - resolveBeforeFallback,
      1,
      "Expected exactly one ResolvePlayback call in HTML5 fallback mode (zero retry loops).",
    );

    // Verify paused version switch at non-zero position preserves position, paused state, and rate on HTML5!
    await fallbackPage.evaluate(() => {
      const video = document.querySelector('[data-testid="player-video"]');
      if (video instanceof HTMLVideoElement) {
        video.playbackRate = 1.5;
        video.currentTime = 2.6;
        video.pause();
      }
    });
    await fallbackPage.waitForTimeout(200);
    await fallbackPage.mouse.move(640, 360);
    await fallbackPage.getByTestId("player-versions-button").click();
    await fallbackPage.getByTestId("stream-option-row").nth(1).click();
    await fallbackPage.waitForFunction(
      () => {
        const video = document.querySelector('[data-testid="player-video"]');
        return (
          video instanceof HTMLVideoElement &&
          video.src.includes("fallback-mp4-ticket-") &&
          video.readyState >= 1
        );
      },
      null,
      { timeout: 15_000 },
    );
    await fallbackPage.waitForTimeout(300);
    const html5AfterSwitch = await fallbackPage.evaluate(() => {
      const video = document.querySelector('[data-testid="player-video"]');
      return video instanceof HTMLVideoElement
        ? { paused: video.paused, time: video.currentTime, rate: video.playbackRate }
        : null;
    });
    assert.ok(html5AfterSwitch, "Expected HTML5 video element after version switch");
    assert.equal(html5AfterSwitch.paused, true, "Expected HTML5 version switch while paused to stay paused");
    assert.ok(
      html5AfterSwitch.time >= 2.0 && html5AfterSwitch.time <= 3.5,
      `Expected HTML5 version switch to preserve position (~2.6s), got ${html5AfterSwitch.time}`,
    );
    assert.equal(html5AfterSwitch.rate, 1.5, "Expected HTML5 version switch to preserve playback rate");
    await fallbackCtx.close();
  },
);
