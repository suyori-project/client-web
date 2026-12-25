// Automated Playwright Web Vitals, visual-stability, mode-aware Play/Versions,
// and frosted Versions sheet regression suite across mobile (390x844), desktop
// (1440x900), and ultrawide (2560x1080) viewports under delayed and out-of-order
// API responses.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { chromium } from "playwright-core";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const DIST_DIR = path.join(REPO_ROOT, "dist");
const SCREENSHOT_DIR = process.env.SUYORI_UX_SCREENSHOT_DIR || "";
const SCREENSHOT_SUFFIX = process.env.SUYORI_UX_SCREENSHOT_SUFFIX || "";

const VIEWPORTS = [
  { name: "mobile", width: 390, height: 844 },
  { name: "desktop", width: 1440, height: 900 },
  { name: "ultrawide", width: 2560, height: 1080 },
];

const MIME_BY_EXT = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".wasm": "application/wasm",
  ".wgsl": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".json": "application/json",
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
  const bundled = chromium.executablePath();
  if (bundled && existsSync(bundled)) return bundled;
  return undefined;
}

function makeArtworkSvg(kind, hueA, hueB, label) {
  const [w, h] = kind === "poster" ? [400, 600] : [1280, 720];
  const escaped = label.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="hsl(${hueA} 38% 22%)"/>
      <stop offset="52%" stop-color="hsl(${hueB} 44% 12%)"/>
      <stop offset="100%" stop-color="#0b0c10"/>
    </linearGradient>
    <radialGradient id="glow" cx="72%" cy="28%" r="55%">
      <stop offset="0%" stop-color="hsl(${hueA} 72% 58%)" stop-opacity="0.34"/>
      <stop offset="100%" stop-color="hsl(${hueB} 60% 18%)" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="${w}" height="${h}" fill="url(#bg)"/>
  <rect width="${w}" height="${h}" fill="url(#glow)"/>
  <circle cx="${Math.round(w * 0.72)}" cy="${Math.round(h * 0.34)}" r="${Math.round(Math.min(w, h) * 0.24)}" fill="hsl(${hueA} 70% 62%)" opacity="0.16"/>
  <circle cx="${Math.round(w * 0.28)}" cy="${Math.round(h * 0.68)}" r="${Math.round(Math.min(w, h) * 0.18)}" fill="hsl(${hueB} 65% 58%)" opacity="0.12"/>
  <text x="${Math.round(w * 0.08)}" y="${Math.round(h * 0.88)}" fill="#f4f4f6" opacity="0.18" font-family="system-ui, sans-serif" font-weight="700" font-size="${kind === "poster" ? 28 : 44}">${escaped}</text>
</svg>`;
}

const TITLES = [
  {
    id: "title-1",
    domain: "MEDIA_DOMAIN_ANIME",
    name: "Frieren: Beyond Journey's End — Extended Director's Edition",
    orig: "Sousou no Frieren",
    year: 2023,
    score: 91,
    totalEpisodes: 28,
    progress: 3,
    genres: ["Adventure", "Drama", "Fantasy"],
    studios: ["Madhouse"],
    hueA: 206,
    hueB: 252,
    synopsis:
      "After a ten-year quest to defeat the Demon King alongside her party of heroes, the elf mage Frieren bids farewell to her aging companions and sets out on a quiet northern journey to understand humanity and memory.",
  },
  {
    id: "title-2",
    domain: "MEDIA_DOMAIN_ANIME",
    name: "Dungeon Meshi",
    orig: "Delicious in Dungeon",
    year: 2024,
    score: 86,
    totalEpisodes: 24,
    progress: 6,
    genres: ["Adventure", "Comedy", "Fantasy"],
    studios: ["Trigger"],
    hueA: 34,
    hueB: 18,
    synopsis:
      "When Laios's sister is lost deep inside a sprawling dungeon, his broke adventuring party resolves to descend again by cooking and surviving off the monsters along the way.",
  },
  {
    id: "title-3",
    domain: "MEDIA_DOMAIN_SHOW",
    name: "Severance",
    orig: "",
    year: 2022,
    score: 88,
    totalEpisodes: 19,
    progress: 0,
    genres: ["Sci-Fi", "Thriller", "Drama"],
    studios: ["Fifth Season"],
    hueA: 194,
    hueB: 222,
    synopsis:
      "Employees undergo a surgical procedure to separate work memories from personal memories, uncovering unsettling truths behind their employer's pristine corridors.",
  },
  {
    id: "title-4",
    domain: "MEDIA_DOMAIN_MOVIE",
    name: "Dune: Part Two",
    orig: "",
    year: 2024,
    score: 87,
    totalEpisodes: 1,
    progress: 0,
    genres: ["Sci-Fi", "Adventure"],
    studios: ["Legendary"],
    hueA: 28,
    hueB: 12,
    synopsis:
      "Paul Atreides unites with Chani and the Fremen across the vast deserts of Arrakis while seeking revenge against the conspirators who destroyed his family.",
  },
  {
    id: "title-5",
    domain: "MEDIA_DOMAIN_ANIME",
    name: "Pluto",
    orig: "",
    year: 2023,
    score: 85,
    totalEpisodes: 8,
    progress: 0,
    genres: ["Mystery", "Sci-Fi"],
    studios: ["Studio M2"],
    hueA: 170,
    hueB: 215,
    synopsis:
      "An android detective investigates a string of mysterious deaths targeting the world's most advanced robots and the humans behind them.",
  },
  {
    id: "title-6",
    domain: "MEDIA_DOMAIN_ANIME",
    name: "Apothecary Diaries",
    orig: "Kusuriya no Hitorigoto",
    year: 2023,
    score: 89,
    totalEpisodes: 24,
    progress: 0,
    genres: ["Drama", "Mystery"],
    studios: ["OLM"],
    hueA: 342,
    hueB: 292,
    synopsis:
      "A sharp-tongued herbalist abducted into the imperial rear palace solves courtly mysteries using poison lore and keen deduction.",
  },
];

function toMedia(item, includeEntry = false) {
  return {
    ref: { canonicalId: item.id, domain: item.domain },
    metadata: {
      domain: item.domain,
      titles: [
        { language: "en", value: item.name },
        ...(item.orig ? [{ language: "ja-Latn", value: item.orig }] : []),
      ],
      synopses: [{ language: "en", value: item.synopsis }],
      releaseYear: item.year,
      releaseStatus: "RELEASE_STATUS_FINISHED",
      communityScore: item.score,
      totalEpisodes: item.totalEpisodes,
      genres: item.genres,
      studios: item.studios,
      backdropUrl: `/fixtures/${item.id}-backdrop.svg`,
      artwork: [
        { kind: "poster", url: `/fixtures/${item.id}-poster.svg` },
        { kind: "backdrop", url: `/fixtures/${item.id}-backdrop.svg` },
      ],
    },
    ...(includeEntry
      ? {
          profileEntry: {
            profileId: "prof-1",
            media: { canonicalId: item.id, domain: item.domain },
            status: "WATCH_STATUS_WATCHING",
            progressCount: item.progress,
            scoreNormalized: item.score,
            watchedEpisodeIds: Array.from(
              { length: item.progress },
              (_, i) => `${item.id}-ep-${i + 1}`,
            ),
          },
        }
      : {}),
  };
}

function makeEpisodes(item) {
  const count = Math.min(8, Math.max(4, item.totalEpisodes));
  return Array.from({ length: count }, (_, idx) => ({
    episodeRef: {
      canonicalMediaId: item.id,
      canonicalEpisodeId: `${item.id}-ep-${idx + 1}`,
      seasonNumber: 1,
      episodeNumber: idx + 1,
    },
    titles: [
      {
        language: "en",
        value:
          idx === 0
            ? "The Journey's End"
            : idx === 1
              ? "It Didn't Have to Be Magic"
              : idx === 2
                ? "Killing Magic"
                : `Chapter ${idx + 1}`,
      },
    ],
    synopses: [
      {
        language: "en",
        value:
          "The party sets out beyond the capital wall as quiet memories surface along the northern road.",
      },
    ],
    runtimeSeconds: 1440,
    airedAt: new Date(Date.UTC(2023, 8, 29 + idx * 7)).toISOString(),
    stillUrl: `/fixtures/${item.id}-backdrop.svg`,
  }));
}

const STREAM_OPTIONS = [
  {
    optionId: "opt-4k-remux",
    releaseTitle:
      "Frieren.Beyond.Journeys.End.S01E04.2160p.UHD.BluRay.REMUX.DV.HDR10.HEVC.TrueHD.7.1.Atmos-Group.mkv",
    height: 2160,
    sourceTier: "remux",
    videoCodec: "hevc",
    bitDepth: 10,
    hdrProfile: "HDR_PROFILE_DOLBY_VISION",
    dolbyVisionProfile: "DOLBY_VISION_PROFILE_DV_HDR10",
    audioCodec: "truehd",
    audioChannels: 8,
    audioLanguages: ["jpn", "eng"],
    subtitleLanguages: ["eng"],
    dualAudio: true,
    releaseGroup: "GroupA",
    availability: "AVAILABILITY_STATE_INSTANT_CACHED",
    predictedMode: "DELIVERY_MODE_DIRECT_STREAM",
    sizeBytes: "8200000000",
    bitrateKbps: 42500,
    badges: ["ASS"],
  },
  {
    optionId: "opt-1080p-hevc",
    releaseTitle:
      "Frieren.Beyond.Journeys.End.S01E04.1080p.WEB-DL.HEVC.10bit.FLAC.2.0.Dual-Audio-SubTeam.mkv",
    height: 1080,
    sourceTier: "web-dl",
    videoCodec: "hevc",
    bitDepth: 10,
    hdrProfile: "HDR_PROFILE_HDR10",
    audioCodec: "flac",
    audioChannels: 2,
    audioLanguages: ["jpn", "eng"],
    subtitleLanguages: ["eng"],
    dualAudio: true,
    releaseGroup: "SubTeam",
    availability: "AVAILABILITY_STATE_INSTANT_CACHED",
    predictedMode: "DELIVERY_MODE_DIRECT_STREAM",
    sizeBytes: "1820000000",
    bitrateKbps: 10100,
    badges: ["ASS"],
  },
  {
    optionId: "opt-1080p-avc",
    releaseTitle:
      "Frieren.Beyond.Journeys.End.S01E04.1080p.WEB-DL.AVC.AAC.2.0-Fansub.mkv",
    height: 1080,
    sourceTier: "web-dl",
    videoCodec: "h264",
    bitDepth: 8,
    audioCodec: "aac",
    audioChannels: 2,
    audioLanguages: ["jpn"],
    subtitleLanguages: ["eng"],
    releaseGroup: "Fansub",
    availability: "AVAILABILITY_STATE_INSTANT_CACHED",
    predictedMode: "DELIVERY_MODE_DIRECT_STREAM",
    sizeBytes: "1250000000",
    bitrateKbps: 6900,
    badges: ["ASS"],
  },
  {
    optionId: "opt-1080p-alt",
    releaseTitle:
      "Frieren.Beyond.Journeys.End.S01E04.1080p.BluRay.HEVC.Opus.2.0-Archive.mkv",
    height: 1080,
    sourceTier: "bluray",
    videoCodec: "hevc",
    bitDepth: 10,
    audioCodec: "opus",
    audioChannels: 2,
    audioLanguages: ["jpn"],
    subtitleLanguages: ["eng", "spa"],
    releaseGroup: "Archive",
    availability: "AVAILABILITY_STATE_INSTANT_CACHED",
    predictedMode: "DELIVERY_MODE_DIRECT_STREAM",
    sizeBytes: "1080000000",
    bitrateKbps: 5900,
    badges: ["ASS"],
  },
  {
    optionId: "opt-720p",
    releaseTitle:
      "Frieren.Beyond.Journeys.End.S01E04.720p.WEB-DL.AAC.2.0-Mini.mkv",
    height: 720,
    sourceTier: "web-dl",
    videoCodec: "h264",
    bitDepth: 8,
    audioCodec: "aac",
    audioChannels: 2,
    audioLanguages: ["jpn"],
    subtitleLanguages: ["eng"],
    releaseGroup: "Mini",
    availability: "AVAILABILITY_STATE_INSTANT_CACHED",
    predictedMode: "DELIVERY_MODE_DIRECT_STREAM",
    sizeBytes: "420000000",
    bitrateKbps: 2300,
  },
  {
    optionId: "opt-1080p-b",
    releaseTitle:
      "Frieren.Beyond.Journeys.End.S01E04.1080p.BluRay.HEVC.FLAC.2.0-ReleaseB.mkv",
    height: 1080,
    sourceTier: "bluray",
    videoCodec: "hevc",
    bitDepth: 10,
    audioCodec: "flac",
    audioChannels: 2,
    audioLanguages: ["jpn"],
    subtitleLanguages: ["eng"],
    releaseGroup: "ReleaseB",
    availability: "AVAILABILITY_STATE_INSTANT_CACHED",
    predictedMode: "DELIVERY_MODE_DIRECT_STREAM",
    sizeBytes: "1620000000",
    bitrateKbps: 8800,
    badges: ["ASS"],
  },
];

async function startServer() {
  const state = {
    mode: "STREAM_SELECTION_MODE_ALWAYS_CHOOSE",
    delays: {
      layout: 0,
      cw: 0,
      media: 0,
      conflicts: 0,
      options: 0,
    },
    counts: {
      layout: 0,
      resolve: 0,
      options: 0,
    },
    withConflict: false,
  };

  const sleep = (ms) =>
    ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = url.pathname;

    if (pathname.startsWith("/fixtures/")) {
      const match = /^\/fixtures\/(title-\d+)-(poster|backdrop)\.svg$/.exec(pathname);
      const item = match && TITLES.find((t) => t.id === match[1]);
      if (item && match) {
        const svg = makeArtworkSvg(match[2], item.hueA, item.hueB, item.name);
        res.writeHead(200, {
          "Content-Type": "image/svg+xml; charset=utf-8",
          "Cache-Control": "public, max-age=3600",
        });
        res.end(svg);
        return;
      }
      res.writeHead(404).end();
      return;
    }

    if (pathname.startsWith("/suyori.api.v1.")) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = chunks.length
        ? JSON.parse(Buffer.concat(chunks).toString("utf8"))
        : {};
      const send = (payload) => {
        const raw = JSON.stringify(payload);
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(raw),
        });
        res.end(raw);
      };

      if (pathname.endsWith("/GetCurrentUser")) {
        return send({ user: { userId: "user-1", displayName: "Viewer" } });
      }
      if (pathname.endsWith("/ListProfiles")) {
        return send({
          profiles: [
            {
              profileId: "prof-1",
              userId: "user-1",
              name: "Main",
              isDefault: true,
              playbackPreferences: {
                preferredAudioLanguages: ["jpn", "eng"],
                preferredSubtitleLanguages: ["eng"],
                autoSkipIntro: false,
                autoSkipOutro: false,
                preferOriginalAudio: true,
                streamSelectionMode: state.mode,
              },
            },
          ],
          availableTrackers: [],
        });
      }
      if (pathname.endsWith("/GetLayout")) {
        state.counts.layout += 1;
        await sleep(state.delays.layout);
        const all = TITLES.map((t) => toMedia(t, t.progress > 0));
        return send({
          shelves: [
            {
              shelfId: "trending",
              title: "Trending Now",
              placement: body.placement || "home",
              items: all,
            },
            {
              shelfId: "acclaimed",
              title: "Critically Acclaimed",
              placement: body.placement || "home",
              items: [...all].reverse(),
            },
            {
              shelfId: "fresh",
              title: "Recently Added",
              placement: body.placement || "home",
              items: all,
            },
          ],
        });
      }
      if (pathname.endsWith("/ListLibraryEntries")) {
        await sleep(state.delays.cw);
        const cw = TITLES.filter((t) => t.progress > 0).map((t) =>
          toMedia(t, true),
        );
        return send({
          entries: cw.map((m) => m.profileEntry),
          media: cw,
        });
      }
      if (pathname.endsWith("/ListSyncConflicts")) {
        await sleep(state.delays.conflicts);
        if (!state.withConflict) return send({ conflicts: [] });
        return send({
          conflicts: [
            {
              conflictId: "conflict-1",
              profileId: "prof-1",
              media: { canonicalId: "title-1", domain: "MEDIA_DOMAIN_ANIME" },
              pluginId: "tracker_demo",
              pluginDisplayName: "Remote Tracker",
              fieldName: "progressCount",
              localValue: "3",
              remoteValue: "4",
            },
          ],
        });
      }
      if (pathname.endsWith("/GetMedia")) {
        await sleep(state.delays.media);
        const item =
          TITLES.find((t) => t.id === body.canonicalMediaId) ?? TITLES[0];
        return send({
          media: toMedia(item, item.progress > 0),
          episodes: makeEpisodes(item),
          relations: [
            {
              relationType: "RELATION_TYPE_SEQUEL",
              target: { canonicalId: TITLES[1].id, domain: item.domain },
              titles: [{ language: "en", value: TITLES[1].name }],
            },
          ],
        });
      }
      if (pathname.endsWith("/ListPlaybackOptions")) {
        state.counts.options += 1;
        await sleep(state.delays.options);
        return send({ options: STREAM_OPTIONS });
      }
      if (pathname.endsWith("/ResolvePlayback")) {
        state.counts.resolve += 1;
        return send({
          selectedOptionId: "opt-1080p-hevc",
          primaryStream: {
            sessionId: "sess-ux-1",
            deliveryMode: "DELIVERY_MODE_DIRECT_STREAM",
            streamUrl: "/media/streams/demo",
          },
        });
      }
      return send({});
    }

    const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    let filePath = path.resolve(DIST_DIR, rel);
    if (
      !filePath.startsWith(DIST_DIR) ||
      !existsSync(filePath) ||
      statSync(filePath).isDirectory()
    ) {
      filePath = path.join(DIST_DIR, "index.html");
    }
    const ext = path.extname(filePath).toLowerCase();
    const content = readFileSync(filePath);
    res.writeHead(200, {
      "Content-Type": MIME_BY_EXT[ext] ?? "application/octet-stream",
      "Content-Length": content.byteLength,
    });
    res.end(content);
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  return {
    origin: `http://127.0.0.1:${port}`,
    state,
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}

async function installPerfObservers(page) {
  await page.addInitScript(() => {
    window.__suyoriVitals = {
      cls: 0,
      lcp: 0,
      inp: 0,
      inpProcessing: 0,
      inpDetail: "",
      inpProcessingDetail: "",
      sawSkeleton: false,
      heroMinHeight: Infinity,
      heroDisappeared: false,
    };

    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (!entry.hadRecentInput) {
            window.__suyoriVitals.cls += entry.value;
          }
        }
      }).observe({ type: "layout-shift", buffered: true });
    } catch {
      // Older engine fallback
    }

    try {
      new PerformanceObserver((list) => {
        const entries = list.getEntries();
        const last = entries[entries.length - 1];
        if (last) window.__suyoriVitals.lcp = last.startTime;
      }).observe({ type: "largest-contentful-paint", buffered: true });
    } catch {
      // Older engine fallback
    }

    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          // Official INP spec counts only discrete user interactions (interactionId > 0).
          if (!entry.interactionId) continue;
          const cls =
            typeof entry.target?.className === "string"
              ? entry.target.className
              : (entry.target?.className?.baseVal ?? "");
          const detail = `${entry.name}(${entry.target?.tagName ?? "?"}:${entry.target?.getAttribute?.("data-testid") ?? cls})`;
          if (entry.duration > window.__suyoriVitals.inp) {
            window.__suyoriVitals.inp = entry.duration;
            window.__suyoriVitals.inpDetail = detail;
          }
          const proc = entry.processingEnd - entry.processingStart;
          if (proc > window.__suyoriVitals.inpProcessing) {
            window.__suyoriVitals.inpProcessing = proc;
            window.__suyoriVitals.inpProcessingDetail = detail;
          }
        }
      }).observe({ type: "event", buffered: true, durationThreshold: 16 });
    } catch {
      // Older engine fallback
    }

    const obs = new MutationObserver(() => {
      if (document.querySelector(".skeleton")) {
        window.__suyoriVitals.sawSkeleton = true;
      }
      const hero = document.querySelector(".hero-spotlight, .hero-spotlight-slot");
      if (hero) {
        const h = hero.getBoundingClientRect().height;
        if (h < window.__suyoriVitals.heroMinHeight) {
          window.__suyoriVitals.heroMinHeight = h;
        }
        if (h === 0) window.__suyoriVitals.heroDisappeared = true;
      }
    });
    document.addEventListener("DOMContentLoaded", () => {
      obs.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
      });
    });
  });
}

function rectsOverlap(a, b) {
  return (
    a.x < b.x + b.width - 0.5 &&
    a.x + a.width > b.x + 0.5 &&
    a.y < b.y + b.height - 0.5 &&
    a.y + a.height > b.y + 0.5
  );
}

test("built jassubWorker asset is a single classic-worker-safe script without top-level await", () => {
  const assetsDir = path.join(DIST_DIR, "assets");
  assert.ok(
    existsSync(assetsDir),
    "Run `npm run build` before verifying built worker assets.",
  );
  const workerFile = readdirSync(assetsDir).find(
    (name) => /^jassubWorker-.*\.js$/.test(name),
  );
  assert.ok(workerFile, "Expected built dist/assets/jassubWorker-*.js asset");
  const code = readFileSync(path.join(assetsDir, workerFile), "utf8");
  // Classic Worker scripts (`new Worker(url)`) throw SyntaxError on top-level
  // await, static ESM import/export, or module syntax. vm.Script parses strictly
  // as a classic script.
  assert.doesNotThrow(
    () => new vm.Script(code, { filename: workerFile }),
    `Built ${workerFile} must parse cleanly as a classic Worker script`,
  );
  assert.match(
    code,
    /suyori\.jassub\.desynchronizedFalsePatch/,
    `Built ${workerFile} must inline the OffscreenCanvas desynchronized:false patch`,
  );
  assert.doesNotMatch(
    code,
    /await\s+import\s*\(\s*[`'"]\.\/worker-/,
    `Built ${workerFile} must not split JASSUB's worker body behind a top-level await import()`,
  );
});

test(
  "Web Vitals, zero-CLS out-of-order stability, cached back-nav, mode-aware Play/Versions & frosted Versions sheet",
  { timeout: 120_000 },
  async (t) => {
    assert.ok(
      existsSync(path.join(DIST_DIR, "index.html")),
      "Run `npm run build` before running UX stability E2E tests.",
    );
    const executablePath = findChromiumExecutable();
    assert.ok(executablePath, "Chromium binary is required for UX stability E2E tests.");

    if (SCREENSHOT_DIR) {
      mkdirSync(SCREENSHOT_DIR, { recursive: true });
    }

    const harness = await startServer();
    t.after(() => harness.close());

    const browser = await chromium.launch({
      executablePath,
      headless: true,
      args: ["--headless=new"],
    });
    t.after(() => browser.close());

    const metricsSummary = [];

    for (const vp of VIEWPORTS) {
      // 1. Out-of-order Case A: Continue Watching (40ms) BEFORE GetLayout (380ms)
      harness.state.mode = "STREAM_SELECTION_MODE_ALWAYS_CHOOSE";
      harness.state.delays = { layout: 380, cw: 40, media: 240, conflicts: 360, options: 220 };
      harness.state.counts = { layout: 0, resolve: 0, options: 0 };
      harness.state.withConflict = true;

      const ctxA = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
      });
      const pageA = await ctxA.newPage();
      await installPerfObservers(pageA);

      await pageA.goto(harness.origin, { waitUntil: "networkidle" });
      await pageA.getByText("Trending Now").waitFor({ state: "visible" });
      await pageA.waitForTimeout(150);

      assert.equal(
        harness.state.counts.layout,
        1,
        `[${vp.name}] Expected exactly 1 GetLayout call (no abort loop), got ${harness.state.counts.layout}`,
      );

      const vitalsA = await pageA.evaluate(() => ({
        cls: window.__suyoriVitals.cls,
        lcp: window.__suyoriVitals.lcp,
        heroDisappeared: window.__suyoriVitals.heroDisappeared,
        heroMinHeight: window.__suyoriVitals.heroMinHeight,
      }));
      assert.equal(vitalsA.heroDisappeared, false, `[${vp.name}] Hero disappeared during out-of-order load`);
      assert.ok(
        vitalsA.heroMinHeight >= 450,
        `[${vp.name}] Hero collapsed below reserved height: ${vitalsA.heroMinHeight}`,
      );
      assert.ok(vitalsA.cls < 0.01, `[${vp.name}] Case A CLS ${vitalsA.cls.toFixed(4)} >= 0.01`);
      assert.ok(vitalsA.lcp < 1500, `[${vp.name}] Case A LCP ${Math.round(vitalsA.lcp)}ms >= 1500ms`);

      // Verify Continue Watching card titles never overflow their card bounds
      const cwOverflow = await pageA.evaluate(() => {
        const cards = Array.from(document.querySelectorAll(".cw-card"));
        return cards
          .map((card) => {
            const title = card.querySelector(".cw-title");
            if (!title) return null;
            const cBox = card.getBoundingClientRect();
            const tBox = title.getBoundingClientRect();
            return tBox.right > cBox.right + 1
              ? { text: title.textContent, cardRight: cBox.right, titleRight: tBox.right }
              : null;
          })
          .filter(Boolean);
      });
      assert.equal(
        cwOverflow.length,
        0,
        `[${vp.name}] Continue Watching title overflowed card bounds: ${JSON.stringify(cwOverflow)}`,
      );

      // Verify Continue Watching remaining label includes explicit episode units
      const cwRemainingText = await pageA.locator(".cw-remaining").first().textContent();
      assert.match(
        cwRemainingText ?? "",
        /^\d+\s+eps?\s+left$/,
        `[${vp.name}] Expected explicit episode unit in Continue Watching remaining label, got: ${cwRemainingText}`,
      );

      // Verify MobileBottomBar preserves real backdrop-filter blur in built dist/
      if (vp.name === "mobile") {
        const navBlur = await pageA.evaluate(() => {
          const el = document.querySelector(".mobile-bottom-bar");
          return el ? getComputedStyle(el).backdropFilter : "missing";
        });
        assert.ok(
          navBlur && navBlur !== "none" && navBlur !== "missing",
          `[${vp.name}] Expected active backdrop-filter on .mobile-bottom-bar, got: ${navBlur}`,
        );
      }

      if (SCREENSHOT_DIR) {
        await pageA.screenshot({
          path: path.join(SCREENSHOT_DIR, `home-${vp.name}${SCREENSHOT_SUFFIX}.png`),
        });
      }

      // Verify scroll restoration & < 50ms cached back-navigation with zero skeleton flash
      await pageA.evaluate(() => window.scrollTo(0, 420));
      await pageA.waitForTimeout(80);
      const scrollBefore = await pageA.evaluate(() => window.scrollY);
      assert.ok(scrollBefore >= 300, `[${vp.name}] Expected page to scroll before opening detail`);

      // Reset CLS & skeleton tracker for Title Details open; settle one idle frame
      // so cold Chromium JIT/layout on throttled CI runners doesn't spike into the first click.
      await pageA.evaluate(
        () =>
          new Promise((resolve) => {
            requestAnimationFrame(() =>
              requestAnimationFrame(() => {
                window.__suyoriVitals.cls = 0;
                window.__suyoriVitals.sawSkeleton = false;
                resolve();
              }),
            );
          }),
      );
      await pageA.locator('[data-testid="media-card"]').first().click();
      await pageA.getByTestId("detail-play-button").waitFor({ state: "visible" });
      await pageA.getByTestId("media-conflict-banner").waitFor({ state: "visible" });
      await pageA.locator('[data-testid="episode-button"]').first().waitFor({ state: "visible" });
      await pageA.waitForTimeout(200);

      // Verify ALWAYS_CHOOSE hides standalone Versions buttons
      assert.equal(await pageA.getByTestId("detail-versions-button").count(), 0);
      assert.equal(await pageA.getByTestId("detail-versions-chevron").count(), 0);
      assert.equal(await pageA.getByTestId("episode-versions-button").count(), 0);

      const detailCls = await pageA.evaluate(() => window.__suyoriVitals.cls);
      assert.ok(
        detailCls < 0.01,
        `[${vp.name}] Title Details CLS (delayed GetMedia + conflict) ${detailCls.toFixed(4)} >= 0.01`,
      );

      // Verify episode ⋯ menu contains "Choose version"
      await pageA.locator('button[aria-label^="More actions for episode"]').first().click();
      await pageA.getByRole("menuitem", { name: "Choose version" }).waitFor({ state: "visible" });
      await pageA.keyboard.press("Escape");

      // Verify untruncated synopsis does NOT render a no-op "More" button
      const synopsisState = await pageA.evaluate(() => {
        const p = document.querySelector(".detail-synopsis");
        const more = document.querySelector(".detail-more-link");
        if (!p) return { overflows: false, hasMore: Boolean(more) };
        return {
          overflows: p.scrollHeight > p.clientHeight + 1,
          hasMore: Boolean(more),
        };
      });
      assert.equal(
        synopsisState.hasMore,
        synopsisState.overflows,
        `[${vp.name}] Synopsis "More" toggle mismatch: overflows=${synopsisState.overflows}, hasMore=${synopsisState.hasMore}`,
      );

      if (SCREENSHOT_DIR) {
        await pageA.evaluate(() => window.scrollTo(0, 0));
        await pageA.waitForTimeout(60);
        await pageA.screenshot({
          path: path.join(SCREENSHOT_DIR, `detail-always-choose-${vp.name}${SCREENSHOT_SUFFIX}.png`),
        });
      }

      // Open frosted Versions sheet directly via Play in ALWAYS_CHOOSE mode
      await pageA.getByTestId("detail-play-button").click();
      await pageA.locator('[data-testid="stream-option-row"]').first().waitFor({ state: "visible" });
      await pageA.waitForTimeout(180);

      // Verify clean frosted header: no clipped backdrop banner, zero button overlap, real backdrop-filter
      assert.equal(await pageA.locator(".stream-modal-backdrop-art").count(), 0);
      assert.equal(await pageA.locator(".stream-modal-backdrop-fade").count(), 0);
      const modalBlurs = await pageA.evaluate(() => {
        const backdrop = document.querySelector(".modal-backdrop");
        const surface = document.querySelector(".modal-surface-frosted");
        return {
          backdrop: backdrop ? getComputedStyle(backdrop).backdropFilter : "missing",
          surface: surface ? getComputedStyle(surface).backdropFilter : "missing",
        };
      });
      assert.ok(
        modalBlurs.backdrop && modalBlurs.backdrop !== "none" && modalBlurs.backdrop !== "missing",
        `[${vp.name}] Expected active backdrop-filter on .modal-backdrop, got: ${modalBlurs.backdrop}`,
      );
      assert.ok(
        modalBlurs.surface && modalBlurs.surface !== "none" && modalBlurs.surface !== "missing",
        `[${vp.name}] Expected active backdrop-filter on .modal-surface-frosted, got: ${modalBlurs.surface}`,
      );
      // Verify REMUX is not duplicated in both badge pill and spec line
      const firstSpecText = await pageA.locator(".stream-row-specs").first().textContent();
      assert.doesNotMatch(
        firstSpecText ?? "",
        /\bREMUX\b/i,
        `[${vp.name}] Expected REMUX deduplicated from spec line, got: ${firstSpecText}`,
      );

      const headerBox = await pageA.locator(".stream-modal-header").boundingBox();
      const refreshBox = await pageA.getByRole("button", { name: "Refresh versions" }).boundingBox();
      const closeBox = await pageA.getByRole("button", { name: "Close" }).boundingBox();
      assert.ok(headerBox && refreshBox && closeBox, `[${vp.name}] Missing Versions sheet header elements`);
      assert.equal(
        rectsOverlap(refreshBox, closeBox),
        false,
        `[${vp.name}] Refresh and Close buttons overlap in Versions sheet`,
      );
      assert.ok(
        closeBox.x + closeBox.width <= headerBox.x + headerBox.width + 1,
        `[${vp.name}] Close button clipped outside header`,
      );
      assert.ok(
        refreshBox.x >= headerBox.x,
        `[${vp.name}] Refresh button clipped outside header`,
      );

      // Verify sticky header remains pinned when scrolling stream rows
      const headerTopBefore = headerBox.y;
      await pageA.locator(".modal-body").evaluate((el) => {
        el.scrollTop = 260;
      });
      await pageA.waitForTimeout(60);
      const headerTopAfter = (await pageA.locator(".stream-modal-header").boundingBox()).y;
      assert.ok(
        Math.abs(headerTopAfter - headerTopBefore) <= 1,
        `[${vp.name}] Sticky header drifted when scrolling (${headerTopBefore} -> ${headerTopAfter})`,
      );

      if (SCREENSHOT_DIR) {
        await pageA.locator(".modal-body").evaluate((el) => {
          el.scrollTop = 0;
        });
        await pageA.waitForTimeout(60);
        await pageA.screenshot({
          path: path.join(SCREENSHOT_DIR, `versions-sheet-${vp.name}${SCREENSHOT_SUFFIX}.png`),
        });
      }

      // Close Versions sheet and let its frosted backdrop dismissal finish painting
      // before timing < 50ms cached back-navigation (matches the idle-frame settle above).
      await pageA.getByRole("button", { name: "Close" }).click();
      await pageA.locator('[role="dialog"]').waitFor({ state: "detached" });
      await pageA.evaluate(
        () =>
          new Promise((resolve) => {
            requestAnimationFrame(() =>
              requestAnimationFrame(() => {
                window.__suyoriVitals.sawSkeleton = false;
                window.__suyoriVitals.cls = 0;
                resolve();
              }),
            );
          }),
      );

      const backNavMs = await pageA.evaluate(
        () =>
          new Promise((resolve) => {
            const btn = document.querySelector('button[aria-label="Back"]');
            if (!btn) {
              resolve(-1);
              return;
            }
            const t0 = performance.now();
            btn.click();
            requestAnimationFrame(() => {
              const check = () => {
                if (document.body.textContent?.includes("Trending Now")) {
                  resolve(Math.round(performance.now() - t0));
                } else {
                  requestAnimationFrame(check);
                }
              };
              check();
            });
          }),
      );
      await pageA.getByText("Trending Now").waitFor({ state: "visible" });
      const scrollAfter = await pageA.evaluate(() => window.scrollY);
      const backSawSkeleton = await pageA.evaluate(() => window.__suyoriVitals.sawSkeleton);
      const backCls = await pageA.evaluate(() => window.__suyoriVitals.cls);
      const inpInfo = await pageA.evaluate(() => ({
        inp: window.__suyoriVitals.inp,
        processing: window.__suyoriVitals.inpProcessing,
        detail: window.__suyoriVitals.inpDetail,
        processingDetail: window.__suyoriVitals.inpProcessingDetail,
      }));
      const inp = inpInfo.inp;
      const inpBudgetMs = process.env.CI ? 200 : 100;

      assert.ok(
        backNavMs >= 0 && backNavMs < 50,
        `[${vp.name}] Expected < 50ms cached back-nav, took ${backNavMs}ms`,
      );
      assert.ok(
        Math.abs(scrollAfter - scrollBefore) <= 4,
        `[${vp.name}] Scroll not restored (${scrollBefore} -> ${scrollAfter})`,
      );
      assert.equal(
        backSawSkeleton,
        false,
        `[${vp.name}] Skeleton flashed during cached back-navigation`,
      );
      assert.ok(backCls < 0.01, `[${vp.name}] Back-nav CLS ${backCls.toFixed(4)} >= 0.01`);
      assert.ok(
        inpInfo.processing < inpBudgetMs,
        `[${vp.name}] Interaction processing time ${Math.round(inpInfo.processing)}ms >= ${inpBudgetMs}ms (${inpInfo.processingDetail || inpInfo.detail})`,
      );
      assert.ok(
        inp < inpBudgetMs,
        `[${vp.name}] INP ${Math.round(inp)}ms >= ${inpBudgetMs}ms (${inpInfo.detail})`,
      );

      // Verify Library has no horizontal page overflow (regression for mobile .status-tab-row)
      await pageA.getByRole("button", { name: "Library", exact: true }).click();
      await pageA.getByRole("tablist", { name: "Library status" }).waitFor({ state: "visible" });
      await pageA.getByTestId("library-conflicts-pill").waitFor({ state: "visible" });
      await pageA.waitForTimeout(100);

      const libLayout = await pageA.evaluate(() => {
        const doc = document.documentElement;
        const row = document.querySelector(".status-tab-row");
        const bar = document.querySelector(".status-tab-bar");
        const rowRect = row ? row.getBoundingClientRect() : null;
        let barScrolled = false;
        let barOverflow = false;
        if (bar) {
          barOverflow = bar.scrollWidth > bar.clientWidth;
          bar.scrollLeft = bar.scrollWidth;
          barScrolled = bar.scrollLeft > 0;
          bar.scrollLeft = 0;
        }
        return {
          docScrollWidth: doc.scrollWidth,
          docClientWidth: doc.clientWidth,
          rowRight: rowRect ? rowRect.right : 0,
          barOverflow,
          barScrolled,
        };
      });
      assert.ok(
        libLayout.docScrollWidth <= libLayout.docClientWidth,
        `[${vp.name}] Library horizontal overflow: scrollWidth=${libLayout.docScrollWidth} > clientWidth=${libLayout.docClientWidth}`,
      );
      assert.ok(
        libLayout.rowRight <= libLayout.docClientWidth + 1,
        `[${vp.name}] .status-tab-row exceeded viewport: right=${libLayout.rowRight} > clientWidth=${libLayout.docClientWidth}`,
      );
      if (vp.name === "mobile") {
        assert.ok(
          libLayout.barOverflow && libLayout.barScrolled,
          `[${vp.name}] Expected .status-tab-bar to scroll horizontally within viewport (overflow=${libLayout.barOverflow}, scrolled=${libLayout.barScrolled})`,
        );
      }

      if (SCREENSHOT_DIR) {
        await pageA.screenshot({
          path: path.join(SCREENSHOT_DIR, `library-${vp.name}${SCREENSHOT_SUFFIX}.png`),
        });
      }

      await ctxA.close();

      // 2. Out-of-order Case B: GetLayout (40ms) BEFORE Continue Watching (380ms) + AUTO_PLAY + fast load check
      harness.state.mode = "STREAM_SELECTION_MODE_AUTO_BEST";
      harness.state.delays = { layout: 40, cw: 380, media: 40, conflicts: 40, options: 40 };
      harness.state.counts = { layout: 0, resolve: 0, options: 0 };
      harness.state.withConflict = false;

      const ctxB = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
      });
      const pageB = await ctxB.newPage();
      await installPerfObservers(pageB);

      await pageB.goto(harness.origin, { waitUntil: "networkidle" });
      await pageB.getByText("Continue Watching").waitFor({ state: "visible" });
      await pageB.waitForTimeout(120);

      const vitalsB = await pageB.evaluate(() => ({
        cls: window.__suyoriVitals.cls,
        lcp: window.__suyoriVitals.lcp,
      }));
      assert.ok(vitalsB.cls < 0.01, `[${vp.name}] Case B CLS ${vitalsB.cls.toFixed(4)} >= 0.01`);
      assert.ok(vitalsB.lcp < 1500, `[${vp.name}] Case B LCP ${Math.round(vitalsB.lcp)}ms >= 1500ms`);

      // Verify AUTO_PLAY split-chevron on Home Hero & Title Details (no skeleton on < 150ms load!)
      await pageB.getByTestId("hero-versions-chevron").waitFor({ state: "visible" });
      await pageB.evaluate(() => {
        window.__suyoriVitals.sawSkeleton = false;
      });
      await pageB.getByTestId("hero-details-button").click();
      await pageB.getByTestId("detail-versions-chevron").waitFor({ state: "visible" });
      await pageB.locator('[data-testid="episode-button"]').first().waitFor({ state: "visible" });
      await pageB.waitForTimeout(100);

      assert.equal(await pageB.getByTestId("detail-versions-button").count(), 0);
      assert.equal(await pageB.getByTestId("episode-versions-button").count(), 0);
      assert.equal(
        await pageB.evaluate(() => window.__suyoriVitals.sawSkeleton),
        false,
        `[${vp.name}] Skeleton flashed on < 150ms Title Details load`,
      );

      if (SCREENSHOT_DIR) {
        await pageB.screenshot({
          path: path.join(SCREENSHOT_DIR, `detail-auto-play-${vp.name}${SCREENSHOT_SUFFIX}.png`),
        });
      }

      // Clicking split-chevron opens Versions sheet; closing it keeps detail visible
      await pageB.getByTestId("detail-versions-chevron").click();
      await pageB.locator('[data-testid="stream-option-row"]').first().waitFor({ state: "visible" });
      await pageB.getByRole("button", { name: "Close" }).click();

      // Verify zero forbidden internal jargon anywhere in visible text
      const bodyText = await pageB.evaluate(() => document.body.innerText);
      assert.doesNotMatch(
        bodyText,
        /\b(PKCE|Server Public API URL|canonical library|FallbackTrace)\b/i,
        `[${vp.name}] Forbidden internal jargon leaked into UI copy`,
      );

      await ctxB.close();

      metricsSummary.push(
        `${vp.name}: CLS(A)=${vitalsA.cls.toFixed(4)} CLS(B)=${vitalsB.cls.toFixed(4)} LCP=${Math.round(Math.max(vitalsA.lcp, vitalsB.lcp))}ms INP=${Math.round(inp)}ms backNav=${backNavMs}ms`,
      );
    }

    console.log("UX Stability Metrics:\n  " + metricsSummary.join("\n  "));
  },
);
