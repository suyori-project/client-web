// Transport fixture for the release proxy. Core owns archive validation.
// The test container and Nginx share only an isolated loopback network.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer, request } from "node:http";
import { buffer } from "node:stream/consumers";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

const host = "127.0.0.1";
const service = "/suyori.api.v1.DataPortabilityService/";
const upload = service + "ImportUserData";
const download = service + "ExportUserData";
const mb = 1024 * 1024;
const transfer = "application/connect+json";
const marker = "?probe=transfer-log-check";
const headers = {
  "Content-Type": transfer,
  "Connect-Protocol-Version": "1",
  Authorization: "ProxyTest transport",
  Cookie: "transport=check",
};

function frame(data, flags = 0) {
  const body = Buffer.from(JSON.stringify(data));
  const prefix = Buffer.alloc(5);
  prefix[0] = flags;
  prefix.writeUInt32BE(body.length, 1);
  return Buffer.concat([prefix, body]);
}

async function upstream(t, handle) {
  const calls = [];
  const server = createServer((req, res) => {
    const h = req.headers;
    // Record booleans only. No headers, paths or payloads in test output.
    calls.push({
      auth: h.authorization === headers.Authorization,
      cookie: h.cookie === headers.Cookie,
      connect:
        h["content-type"] === transfer && h["connect-protocol-version"] === "1",
      forwarded:
        h.host === host + ":8080" &&
        h["x-forwarded-for"] === host &&
        h["x-forwarded-proto"] === "http",
      post: req.method === "POST",
      chunked: h["transfer-encoding"] === "chunked",
    });
    handle(req, res);
  });
  server.listen(4032, host);
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  return calls;
}

function exchange(t, path, fields = headers, method = "POST") {
  const client = request({
    host,
    port: 8080,
    method,
    path,
    agent: false,
    headers: fields,
    signal: AbortSignal.timeout(20_000),
  });
  t.after(() => client.destroy());
  const response = once(client, "response").then(([message]) => message);
  return { client, response };
}

async function arrived(signal, done) {
  // Never finish sending until the other side has observed the first frame.
  const early = await Promise.race([
    signal.promise,
    done.then(() => false),
    delay(5000, false, { ref: false }),
  ]);
  assert.equal(early, true, "first frame must arrive before end of stream");
}

const forwarded = {
  auth: true,
  cookie: true,
  connect: true,
  forwarded: true,
  post: true,
};

for (const chunked of [true, false]) {
  const name = chunked
    ? "chunked 34 MiB in 4,096 frames"
    : "fixed length 2 MiB";
  test(
    "import streams " + name + " and preserves the body and session",
    async (t) => {
      const first = frame({
        options: {
          dryRun: true,
          mergePolicy: "IMPORT_MERGE_POLICY_KEEP_EXISTING",
        },
      });
      const count = chunked ? 4096 : 2;
      const data = Buffer.alloc(chunked ? (34 * mb) / count : mb, 0x41);
      const part = (index) => {
        data.writeUInt32BE(index);
        return frame({ archiveChunk: data.toString("base64") });
      };
      const length = first.length + count * part(0).length;
      const seen = Promise.withResolvers();
      const expected = createHash("sha256");
      const received = createHash("sha256");
      let size = 0;
      const reply = Buffer.concat([frame({ dryRun: true }), frame({}, 2)]);
      const calls = await upstream(t, (req, res) => {
        if (req.url !== upload) return res.writeHead(404).end();
        req.on("data", (chunk) => {
          size += chunk.length;
          received.update(chunk);
          if (size >= first.length) seen.resolve(true);
        });
        req.on("end", () =>
          res.writeHead(200, { "Content-Type": transfer }).end(reply),
        );
      });
      const { client, response } = exchange(
        t,
        upload,
        chunked ? headers : { ...headers, "Content-Length": length },
      );
      expected.update(first);
      client.write(first);
      await arrived(seen, response);
      for (let i = 0; i < count; i++) {
        const message = part(i);
        expected.update(message);
        if (!client.write(message)) await once(client, "drain");
      }
      client.end();
      const res = await response;
      assert.equal(res.statusCode, 200);
      assert.ok((await buffer(res)).equals(reply));
      assert.equal(size, length);
      assert.ok(received.digest().equals(expected.digest()));
      assert.deepEqual(calls, [{ ...forwarded, chunked }]);
    },
  );
}

test("export delivers the first frame before the upstream finishes", async (t) => {
  const seen = Promise.withResolvers();
  const release = Promise.withResolvers();
  t.after(() => release.resolve());
  const first = frame({ archiveChunk: "AQ==" });
  const last = frame({
    archiveChunk: Buffer.alloc(65536, 2).toString("base64"),
  });
  const rest = Buffer.concat([last, frame({}, 2)]);
  const calls = await upstream(t, (req, res) => {
    if (req.url !== download + marker) return res.writeHead(404).end();
    req.resume();
    req.on("end", () => {
      res.writeHead(200, {
        "Content-Type": transfer,
        "Cache-Control": "private, no-store",
        "X-Accel-Buffering": "yes",
      });
      res.write(first);
      release.promise.then(() => res.end(rest));
    });
  });
  const { client, response } = exchange(t, download + marker);
  client.end(frame({}));
  const read = response.then(async (res) => {
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers["content-type"], transfer);
    assert.equal(res.headers["cache-control"], "private, no-store");
    const chunks = [];
    let length = 0;
    for await (const chunk of res) {
      chunks.push(chunk);
      length += chunk.length;
      if (length >= first.length) seen.resolve(true);
    }
    return Buffer.concat(chunks);
  });
  await arrived(seen, read);
  release.resolve();
  assert.ok((await read).equals(Buffer.concat([first, rest])));
  assert.deepEqual(calls, [{ ...forwarded, chunked: false }]);
});

test("only canonical transfer POSTs get through and only import exceeds 1 MiB", async (t) => {
  const calls = await upstream(t, (req, res) => {
    req.resume();
    res.writeHead(req.headers.authorization ? 204 : 401).end();
  });

  async function rejectSize(path, length) {
    const { client, response } = exchange(t, path, {
      ...headers,
      "Content-Length": length,
      Expect: "100-continue",
    });
    const status = await Promise.race([
      once(client, "continue").then(() => 100),
      response.then((res) => {
        res.resume();
        return res.statusCode;
      }),
    ]);
    assert.equal(status, 413);
  }
  await rejectSize(upload + marker, 48 * mb + 1);
  for (const path of [
    download,
    upload + "Extra",
    upload + "/",
    service + "Other",
    "/suyori.api.v1.LibraryService/ListLibraryEntries",
  ]) {
    await rejectSize(path, mb + 1);
  }

  async function status(path, method = "POST", fields = headers) {
    const { client, response } = exchange(t, path, fields, method);
    client.end();
    const res = await response;
    res.resume();
    return res.statusCode;
  }
  for (const path of [upload, download]) {
    for (const method of ["GET", "PUT", "DELETE", "OPTIONS"]) {
      assert.equal(await status(path + marker, method), 403);
    }
  }
  for (const path of [
    service + "%49mportUserData",
    service + "/ImportUserData",
  ]) {
    assert.equal(await status(path + marker), 404);
  }
  // An unrelated namespace must never reach the public upstream.
  assert.equal(
    await status("/suyori.ops.v1.DataPortabilityService/ImportUserData"),
    405,
  );
  assert.equal(calls.length, 0);
  assert.equal(
    await status("/suyori.api.v1.LibraryService/ListLibraryEntries"),
    204,
  );
  assert.equal(await status(upload + marker, "POST", {}), 401);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].auth || calls[1].cookie, false);
});

test("over-limit chunked upload terminates the upstream stream without replay", async (t) => {
  let bytes = 0;
  const closed = Promise.withResolvers();
  const calls = await upstream(t, (req, res) => {
    req.on("data", (chunk) => {
      bytes += chunk.length;
    });
    req.on("close", () => closed.resolve(req.complete));
    req.on("end", () => res.writeHead(204).end());
  });
  const { client, response } = exchange(t, upload + marker);
  const chunk = Buffer.alloc(mb);
  for (let i = 0; i < 48; i++) {
    if (!client.write(chunk)) await once(client, "drain");
  }
  client.end(Buffer.alloc(1));
  const res = await response;
  res.resume();
  assert.equal(res.statusCode, 413);
  assert.equal(
    await Promise.race([
      closed.promise,
      delay(5000, "timeout", { ref: false }),
    ]),
    false,
  );
  assert.equal(calls.length, 1);
  assert.ok(bytes > 0 && bytes <= 48 * mb);
});
