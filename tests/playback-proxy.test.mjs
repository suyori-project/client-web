// Only the transport is under test here. The packaged gateway talks to
// this temporary upstream on the same loopback interface as Nginx.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";

const host = "127.0.0.1";
const origin = `http://${host}:8080`;
const service = "/suyori.api.v1.PlaybackService/";
const resolve = service + "ResolvePlayback";
const replace = service + "ReportPlaybackFailure";
const marker = "?probe=playback-log-check";
const headers = {
  "Content-Type": "application/json",
  "Connect-Protocol-Version": "1",
};

test(
  "only file preparation can outlast the default Core read timeout",
  {
    timeout: 90_000,
  },
  async (t) => {
    const profileId = randomUUID();
    const slow = [
      {
        path: resolve,
        cookie: "session=playback-cookie-check",
        body: { profileId, canonicalMediaId: randomUUID() },
      },
      {
        path: replace + marker,
        auth: "ProxyTest playback-auth-check",
        body: {
          profileId,
          playbackSessionId: randomUUID(),
          reason: "PLAYBACK_FAILURE_REASON_TRANSPORT",
        },
      },
    ];
    const controls = [
      service + "ListPlaybackOptions",
      service + "ReportPlaybackProgress",
      resolve + "Extra",
      replace + "/",
      "/suyori.api.v1.ProfileService/ListProfiles",
    ];
    const routes = [...slow, ...controls.map((path) => ({ path, body: {} }))];
    let unexpected = 0;
    const calls = new Set();
    const upstream = createServer((req, res) => {
      const route = routes.find((item) => item.path === req.url);
      const h = req.headers;
      if (!route) {
        unexpected++;
        return res.writeHead(404).end();
      }
      if (slow.includes(route) && !h.cookie && !h.authorization) {
        req.resume();
        return res.writeHead(401, headers).end('{"code":"unauthenticated"}');
      }
      let body = "";
      req.setEncoding("utf8");
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        if (
          req.method !== "POST" ||
          h.authorization !== route.auth ||
          h.cookie !== route.cookie ||
          h.host !== host + ":8080" ||
          h["x-forwarded-for"] !== host ||
          h["x-forwarded-proto"] !== "http" ||
          h["connect-protocol-version"] !== "1" ||
          h["content-type"] !== "application/json" ||
          body !== JSON.stringify(route.body) ||
          calls.has(route)
        ) {
          unexpected++;
          return res.writeHead(400).end();
        }
        calls.add(route);
        // Send no headers or body during preparation. A normal 60s timeout
        // must close the upstream connection before it can return a result.
        const timer = setTimeout(() => {
          res.writeHead(200, headers).end('{"selectedOptionId":"prepared"}');
        }, 65_000);
        res.once("close", () => clearTimeout(timer));
      });
    });
    upstream.listen(4032, host);
    await once(upstream, "listening");
    t.after(() => {
      upstream.close();
      upstream.closeAllConnections();
    });

    const post = ({ path, body = {}, auth, cookie }) =>
      fetch(origin + path, {
        method: "POST",
        headers: {
          ...headers,
          ...(auth && { Authorization: auth }),
          ...(cookie && { Cookie: cookie }),
        },
        body: JSON.stringify(body),
        redirect: "manual",
        signal: AbortSignal.timeout(80_000),
      });
    for (const { path } of slow) {
      const denied = await post({ path });
      assert.equal(denied.status, 401);
      assert.equal((await denied.json()).code, "unauthenticated");
    }
    for (const path of [
      service + "%52esolvePlayback" + marker,
      service + "/ReportPlaybackFailure" + marker,
    ]) {
      const denied = await post({ path });
      assert.equal(denied.status, 404);
      await denied.body.cancel();
    }
    assert.equal(unexpected, 0);
    await Promise.all(
      routes.map(async (route) => {
        const start = performance.now();
        const response = await post(route);
        const elapsed = performance.now() - start;
        if (slow.includes(route)) {
          assert.equal(response.status, 200);
          assert.ok(elapsed > 60_000);
          assert.equal((await response.json()).selectedOptionId, "prepared");
        } else {
          assert.equal(response.status, 504);
          assert.ok(elapsed >= 59_000);
          await response.body.cancel();
        }
      }),
    );
    assert.equal(calls.size, routes.length);
    assert.equal(unexpected, 0);
  },
);
