import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { pipeline } from "node:stream";
import type { Connect, Plugin } from "vite";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// Vite's built-in proxy logs the full URL on upstream errors. Handle signed
// media before that proxy so credentials and signed paths stay out of logs.
function signedMedia(): Plugin {
  const pending = new WeakMap<Connect.IncomingMessage, string>();
  // Vite's timing logger and CORS preflight run before plugin middleware.
  // Mask signed URLs first, leaving host validation and CORS in place.
  const redact: Connect.NextHandleFunction = (req, res, next) => {
    const path = req.url;
    if (path?.startsWith("/plugins/")) {
      req.originalUrl = req.url = "/plugins/";
      if (path.includes("#")) return res.writeHead(400).end();
      pending.set(req, path);
    }
    next();
  };
  const mediaRoute: Connect.NextHandleFunction = (req, res, next) => {
    const path = pending.get(req);
    if (!path) return next();
    const local = path.startsWith("/plugins/storage_local/files/");
    const nntp =
      /^\/plugins\/source_nntp\/streams\/[A-Za-z0-9_-]+(?:\?|$)/.test(path);
    if (!local && !nntp) return res.writeHead(404).end();
    if (req.method !== "GET" && req.method !== "HEAD") {
      return res.writeHead(403).end();
    }

    const fail = () => {
      if (res.headersSent) res.destroy();
      else res.writeHead(502).end();
    };

    try {
      const target = new URL(
        process.env.SUYORI_PLUGIN_RUNNER_TARGET ?? "http://127.0.0.1:50051",
      );
      if (target.username || target.password) return fail();
      const request = target.protocol === "https:" ? httpsRequest : httpRequest;
      const headers: Record<string, string> = {};
      for (const name of ["range", "if-range"]) {
        const value = req.headers[name];
        if (typeof value === "string") headers[name] = value;
      }
      const upstream = request(
        target,
        {
          method: req.method,
          path: target.pathname.replace(/\/$/, "") + path,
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
    name: "suyori-signed-media",
    apply: "serve",
    configureServer: install,
    configurePreviewServer: install,
  };
}

export default defineConfig({
  plugins: [react(), signedMedia()],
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
