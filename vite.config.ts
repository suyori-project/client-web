import { cpSync, createReadStream, existsSync, statSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { createRequire } from "node:module";
import path from "node:path";
import { pipeline } from "node:stream";
import type { Connect, Plugin } from "vite";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

const WEBGPU_MOUNT = "/webgpu-player/";
const MIME_BY_EXT: Record<string, string> = {
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".wasm": "application/wasm",
  ".bin": "application/octet-stream",
  ".txt": "text/plain; charset=utf-8",
  ".wgsl": "text/plain; charset=utf-8",
};

function resolveWebGpuLibrariesDir(): string {
  const require = createRequire(import.meta.url);
  const pkgPath = require.resolve("@aiostreams/webgpu-player/package.json");
  return path.join(path.dirname(pkgPath), "libraries");
}

// Serve the prebuilt WebGPU-Player engine assets, workers, and lazy WASM
// decoder packages unmodified from the same origin (zero runtime CDN fetches).
function webgpuPlayerAssets(): Plugin {
  const librariesDir = resolveWebGpuLibrariesDir();
  let outDir = "dist";

  const serveAsset: Connect.NextHandleFunction = (req, res, next) => {
    const rawUrl = req.url;
    if (!rawUrl || !rawUrl.startsWith(WEBGPU_MOUNT)) return next();
    const pathname = rawUrl.split("?", 1)[0]!;
    const rel = pathname.slice(WEBGPU_MOUNT.length);
    if (!rel || rel.includes("..") || rel.includes("\0")) {
      return res.writeHead(400).end();
    }
    const target = path.resolve(librariesDir, rel);
    if (!target.startsWith(librariesDir + path.sep) || !existsSync(target)) {
      return res.writeHead(404).end();
    }
    const stats = statSync(target);
    if (!stats.isFile()) return res.writeHead(404).end();
    const ext = path.extname(target).toLowerCase();
    res.writeHead(200, {
      "Content-Type": MIME_BY_EXT[ext] ?? "application/octet-stream",
      "Content-Length": stats.size,
      "X-Content-Type-Options": "nosniff",
    });
    if (req.method === "HEAD") return res.end();
    pipeline(createReadStream(target), res, () => {});
  };

  function install({ middlewares }: { middlewares: Connect.Server }) {
    middlewares.use(serveAsset);
  }

  return {
    name: "suyori-webgpu-player-assets",
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    configureServer: install,
    configurePreviewServer: install,
    writeBundle() {
      const dest = path.join(outDir, "webgpu-player");
      cpSync(librariesDir, dest, { recursive: true });
    },
  };
}

// Vite's built-in proxy logs the full URL on upstream errors. Handle same-origin
// /media/ requests before that proxy so signed tickets stay out of logs, and
// reject legacy /plugins/ paths with 404.
function mediaRelayProxy(): Plugin {
  const pending = new WeakMap<Connect.IncomingMessage, string>();

  // Vite's timing logger and CORS preflight run before plugin middleware.
  // Mask signed media paths first, leaving host validation and CORS in place.
  const redact: Connect.NextHandleFunction = (req, res, next) => {
    const reqUrl = req.url;
    if (reqUrl?.startsWith("/plugins/")) {
      req.originalUrl = req.url = "/plugins/";
      pending.set(req, "/plugins/");
    } else if (reqUrl?.startsWith("/media/")) {
      req.originalUrl = req.url = "/media/";
      if (reqUrl.includes("#")) return res.writeHead(400).end();
      pending.set(req, reqUrl);
    }
    next();
  };

  const mediaRoute: Connect.NextHandleFunction = (req, res, next) => {
    const rawPath = pending.get(req);
    if (!rawPath) return next();
    if (rawPath === "/plugins/") {
      return res.writeHead(404).end();
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      return res.writeHead(403).end();
    }

    const fail = () => {
      if (res.headersSent) res.destroy();
      else res.writeHead(502).end();
    };

    try {
      const target = new URL(
        process.env.SUYORI_MEDIA_RELAY_TARGET ?? "http://127.0.0.1:8082",
      );
      if (target.username || target.password) return fail();
      const request = target.protocol === "https:" ? httpsRequest : httpRequest;
      const headers: Record<string, string> = {};
      for (const name of [
        "range",
        "if-range",
        "if-none-match",
        "if-modified-since",
        "x-suyori-subtitle-progressive",
      ]) {
        const value = req.headers[name];
        if (typeof value === "string") headers[name] = value;
      }
      const upstream = request(
        target,
        {
          method: req.method,
          path: target.pathname.replace(/\/$/, "") + rawPath,
          headers,
        },
        (media) => {
          delete media.headers["set-cookie"];
          res.writeHead(media.statusCode ?? 502, media.headers);
          pipeline(media, res, () => upstream.destroy());
        },
      );
      upstream.on("error", fail);
      upstream.setTimeout(60_000, () => upstream.destroy());
      res.once("close", () => upstream.destroy());
      upstream.end();
    } catch {
      fail();
    }
  };

  function install({ middlewares }: { middlewares: Connect.Server }) {
    middlewares.stack.unshift({ route: "", handle: redact });
    middlewares.use(mediaRoute);
  }

  return {
    name: "suyori-media-relay-proxy",
    apply: "serve",
    configureServer: install,
    configurePreviewServer: install,
  };
}

export default defineConfig({
  plugins: [react(), webgpuPlayerAssets(), mediaRelayProxy()],
  // Vite resolves JASSUB's relative worker, font and WebAssembly URLs.
  optimizeDeps: { exclude: ["jassub"] },
  worker: { format: "es" },
  build: { license: { fileName: "licenses.md" } },
  server: {
    port: 5173,
    proxy: {
      "/suyori.api.v1.": {
        target: process.env.SUYORI_API_TARGET ?? "http://127.0.0.1:8080",
        changeOrigin: true,
      },
      "/ws/watch-together/": {
        target: process.env.SUYORI_API_TARGET ?? "http://127.0.0.1:8080",
        ws: true,
      },
      "/sessions/": {
        target: process.env.SUYORI_WORKER_TARGET ?? "http://127.0.0.1:8081",
        changeOrigin: true,
        headers: { Cookie: "", Authorization: "" },
      },
    },
  },
  test: {
    environment: "node",
    include: ["src/__tests__/**/*.test.{ts,tsx}"],
  },
});
