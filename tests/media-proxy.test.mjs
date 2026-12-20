import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import test from "node:test";

// Run against the Vite middleware by default. In the image test the runner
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
  process.env.SUYORI_PLUGIN_RUNNER_TARGET = target;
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
  "signed media is read-only and isolated from other plugin routes",
  { timeout: 20_000 },
  async (t) => {
    const id = randomUUID();
    const signature = randomBytes(32).toString("base64url");
    const path = `/plugins/source_nntp/streams/${id}`;
    const query = `?exp=${Math.floor(Date.now() / 1000) + 180}&sig=${signature}`;
    const issued = path + query;
    const local = "/plugins/storage_local/files/sample.webm" + query;
    const bytes = Buffer.from("0123456789abcdef");
    const calls = [];
    const logs = [];
    const runner = createServer((req, res) => {
      const { range, "if-range": ifRange } = req.headers;
      const sensitive = [
        "authorization",
        "cookie",
        "proxy-authorization",
        "x-api-key",
      ].some((key) => Boolean(req.headers[key]));
      const exact = req.url === issued || req.url === local;
      calls.push({ exact, sensitive, method: req.method, range, ifRange });
      if (!exact) return res.writeHead(403).end();
      res.setHeader("Set-Cookie", "should-not-reach-the-browser=1");
      res.setHeader("Content-Type", "video/webm");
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
    t.after(() => stop(runner));
    const target = await listen(runner, image ? 4031 : 0);
    const origin = await gateway(t, target, logs);
    function read(route, method = "GET", headers = {}) {
      return fetch(origin + route, {
        method,
        headers,
        redirect: "manual",
        signal: AbortSignal.timeout(4000),
      });
    }

    const response = await read(issued, "GET", {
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
      },
    ]);

    const head = await read(issued, "HEAD");
    assert.equal(head.status, 200);
    assert.equal(head.headers.get("content-length"), "16");
    assert.equal(await head.text(), "");
    assert.equal(calls.at(-1).method, "HEAD");

    const conditional = await read(issued, "GET", {
      Range: "bytes=5-12",
      "If-Range": '"version"',
    });
    assert.equal(conditional.status, 200);
    assert.equal(await conditional.text(), bytes.toString());
    assert.equal(calls.at(-1).ifRange, '"version"');
    const outside = await read(issued, "GET", { Range: "bytes=99-" });
    assert.equal(outside.status, 416);
    assert.equal(outside.headers.get("content-range"), "bytes */16");
    assert.equal((await read(issued + "x")).status, 403);
    assert.equal(calls.at(-1).exact, false);

    const file = await read(local, "GET", {
      Range: "bytes=5-12",
      Cookie: "fixture=1",
      Authorization: "Bearer fixture",
    });
    assert.equal(file.status, 206);
    assert.equal(file.headers.has("set-cookie"), false);
    assert.equal(await file.text(), "56789abc");
    assert.equal(calls.at(-1).sensitive, false);

    const count = calls.length;
    for (const method of ["POST", "PUT", "DELETE"]) {
      assert.equal((await read(issued, method)).status, 403);
    }
    // Vite handles preflight locally before its plugin middleware.
    assert.equal((await read(issued, "OPTIONS")).status, image ? 403 : 204);
    for (const other of [
      "/plugins/source_nntp/healthz",
      "/plugins/source_nntp/suyori.plugin.v1.PluginService/HealthCheck",
      "/plugins/source_nntp/streams",
      "/plugins/source_nntp/streams/",
      path + "/extra",
      "/plugins/other/streams/" + id,
    ]) {
      assert.equal((await read(other + query)).status, 404);
    }
    assert.equal(calls.length, count);

    stop(runner);
    assert.equal((await read(issued)).status, 502);
    assert.equal(
      logs.some((line) => line.includes(id) || line.includes(signature)),
      false,
    );
  },
);
