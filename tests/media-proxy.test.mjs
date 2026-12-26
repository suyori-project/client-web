import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import test from "node:test";

// Run against the Vite middleware by default. In the image test the media-relay
// fixture and the production proxy share an isolated loopback interface.
const image = process.env.SUYORI_TEST_MEDIA_IMAGE === "1";
const host = "127.0.0.1";
async function listen(server, port = 0) {
  server.listen(port, host);
  await once(server, "listening");
  return `http://${host}:${server.address().port}`;
}

function stop(server) {
  server.close();
  server.closeAllConnections();
}

async function gateway(t, target, logs) {
  if (image) return `http://${host}:8080`;
  process.env.SUYORI_MEDIA_RELAY_TARGET = target;
  const { createServer: createViteServer, createLogger } = await import("vite");
  const logger = createLogger("silent");
  for (const level of ["info", "warn", "warnOnce", "error"]) {
    logger[level] = (message) => logs.push(message);
  }
  const vite = await createViteServer({
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    customLogger: logger,
  });
  const proxy = createServer((req, res) => {
    // Exercise the same late URL read as the optional Vite timing logger.
    res.once("finish", () => logs.push(req.url ?? "", req.originalUrl ?? ""));
    vite.middlewares(req, res);
  });
  t.after(async () => {
    stop(proxy);
    await vite.close();
  });
  return listen(proxy);
}

test(
  "generic /media/ relay is read-only, strips credentials, and blocks /plugins/ routes",
  { timeout: 20_000 },
  async (t) => {
    const streamTicket = `${randomUUID()}_${randomBytes(16).toString("base64url")}`;
    const assetTicket = `${randomUUID()}_${randomBytes(16).toString("base64url")}`;
    const query = `?exp=${Math.floor(Date.now() / 1000) + 180}&sig=${randomBytes(16).toString("base64url")}`;
    const streamPath = `/media/streams/${streamTicket}${query}`;
    const assetPath = `/media/assets/${assetTicket}${query}`;
    const bytes = Buffer.from("0123456789abcdef");
    const calls = [];
    const logs = [];
    const relay = createServer((req, res) => {
      const {
        range,
        "if-range": ifRange,
        "x-suyori-subtitle-progressive": progressive,
      } = req.headers;
      const sensitive = [
        "authorization",
        "cookie",
        "proxy-authorization",
        "x-api-key",
      ].some((key) => Boolean(req.headers[key]));
      const exact = req.url === streamPath || req.url === assetPath;
      calls.push({
        exact,
        sensitive,
        method: req.method,
        range,
        ifRange,
        progressive,
      });
      if (!exact) return res.writeHead(403).end();
      res.setHeader("Set-Cookie", "should-not-reach-the-browser=1");
      res.setHeader("Content-Type", "video/x-matroska");
      res.setHeader("Accept-Ranges", "bytes");
      res.setHeader("Cache-Control", "private, no-store, no-transform");
      if (req.method === "GET" && range && !ifRange) {
        if (range !== "bytes=5-12") {
          return res.writeHead(416, { "Content-Range": "bytes */16" }).end();
        }
        return res
          .writeHead(206, {
            "Content-Range": "bytes 5-12/16",
            "Content-Length": 8,
          })
          .end(bytes.subarray(5, 13));
      }
      res.writeHead(200, { "Content-Length": bytes.length }).end(bytes);
    });
    t.after(() => stop(relay));
    const target = await listen(relay, image ? 4031 : 0);
    const origin = await gateway(t, target, logs);

    function read(route, method = "GET", headers = {}) {
      return fetch(origin + route, {
        method,
        headers,
        redirect: "manual",
        signal: AbortSignal.timeout(4000),
      });
    }

    const response = await read(streamPath, "GET", {
      Cookie: "session=fixture",
      Authorization: "Bearer fixture",
      "Proxy-Authorization": "Basic fixture",
      "X-Api-Key": "fixture",
      Range: "bytes=5-12",
    });
    assert.equal(response.status, 206);
    assert.equal(response.headers.get("content-range"), "bytes 5-12/16");
    assert.equal(response.headers.get("content-length"), "8");
    assert.equal(response.headers.get("accept-ranges"), "bytes");
    assert.equal(
      response.headers.get("cache-control"),
      "private, no-store, no-transform",
    );
    assert.equal(response.headers.has("set-cookie"), false);
    assert.equal(await response.text(), "56789abc");
    assert.deepEqual(calls, [
      {
        method: "GET",
        exact: true,
        sensitive: false,
        range: "bytes=5-12",
        ifRange: undefined,
        progressive: undefined,
      },
    ]);

    const head = await read(streamPath, "HEAD");
    assert.equal(head.status, 200);
    assert.equal(head.headers.get("content-length"), "16");
    assert.equal(await head.text(), "");
    assert.equal(calls.at(-1).method, "HEAD");

    const conditional = await read(streamPath, "GET", {
      Range: "bytes=5-12",
      "If-Range": '"version"',
    });
    assert.equal(conditional.status, 200);
    assert.equal(await conditional.text(), bytes.toString());
    assert.equal(calls.at(-1).ifRange, '"version"');

    const outside = await read(streamPath, "GET", { Range: "bytes=99-" });
    assert.equal(outside.status, 416);
    assert.equal(outside.headers.get("content-range"), "bytes */16");
    assert.equal((await read(streamPath + "x")).status, 403);
    assert.equal(calls.at(-1).exact, false);

    const asset = await read(assetPath, "GET", {
      Range: "bytes=5-12",
      Cookie: "fixture=1",
      Authorization: "Bearer fixture",
      "X-Suyori-Subtitle-Progressive": "1",
    });
    assert.equal(asset.status, 206);
    assert.equal(asset.headers.has("set-cookie"), false);
    assert.equal(await asset.text(), "56789abc");
    assert.equal(calls.at(-1).sensitive, false);
    assert.equal(calls.at(-1).progressive, "1");

    const count = calls.length;
    for (const method of ["POST", "PUT", "DELETE"]) {
      assert.equal((await read(streamPath, method)).status, 403);
    }
    // Vite handles preflight locally before its plugin middleware.
    assert.equal((await read(streamPath, "OPTIONS")).status, image ? 403 : 204);

    // Legacy plugin routes must never be proxied.
    for (const legacy of [
      "/plugins/storage_local/files/sample.webm",
      "/plugins/source_nntp/streams/abc123",
      "/plugins/source_nntp/healthz",
      "/plugins/other/streams/abc123",
    ]) {
      assert.equal((await read(legacy + query)).status, 404);
    }
    assert.equal(calls.length, count);

    // Self-hosted WebGPU-Player engine, decoder WASM, and WGSL shaders are served same-origin.
    const embedRes = await read("/webgpu-player/webgpu-player/EmbeddedPlayer.js");
    assert.equal(embedRes.status, 200);
    assert.match(embedRes.headers.get("content-type") ?? "", /javascript/i);
    await embedRes.body?.cancel();

    const wasmRes = await read("/webgpu-player/wgpud/hevc.wasm", "HEAD");
    assert.equal(wasmRes.status, 200);
    assert.match(wasmRes.headers.get("content-type") ?? "", /application\/wasm/i);

    const wgslRes = await read("/webgpu-passes/anime4k-l.wgsl");
    assert.equal(wgslRes.status, 200);
    assert.match(await wgslRes.text(), /^\/\/!/m);

    stop(relay);
    assert.equal((await read(streamPath)).status, 502);
    assert.equal(
      logs.some(
        (line) =>
          line.includes(streamTicket) ||
          line.includes(assetTicket) ||
          line.includes("sig="),
      ),
      false,
    );
  },
);
