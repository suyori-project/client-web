import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import { json } from "node:stream/consumers";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { SuyoriConnectClient } from "../api/connectClient.ts";
import { probeBrowserCapabilities } from "../player/capabilities.ts";

const resolvePath = "/suyori.api.v1.PlaybackService/ResolvePlayback";
const stopPath = "/suyori.api.v1.PlaybackService/StopPlaybackSession";
const logoutPath = "/suyori.api.v1.AuthService/Logout";
const stream = (sessionId: string) =>
  JSON.stringify({ primaryStream: { sessionId, streamUrl: "/video" } });

// Use native fetch. A stub that ignores AbortSignal can still return the
// session ID after cancellation even when a browser would lose the response.
async function openPlayback() {
  const paths: string[] = [];
  const stops: unknown[] = [];
  let first!: ServerResponse;
  const server = createServer(async (req, res) => {
    const body = await json(req);
    paths.push(req.url ?? "");
    res.setHeader("Content-Type", "application/json");
    if (req.url === resolvePath) {
      if (!first) {
        first = res;
        return;
      }
      res.end(stream("new"));
    } else if (req.url === stopPath) {
      stops.push(body);
      res.end(JSON.stringify({ released: true }));
    } else {
      res.end("{}");
    }
  });
  onTestFinished(() => {
    server.close();
    server.closeAllConnections();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No TCP port");
  const fetchImpl = vi.fn(fetch);
  const client = new SuyoriConnectClient({
    baseUrl: `http://127.0.0.1:${address.port}`,
    fetchImpl,
  });
  const request = {
    profileId: "day",
    canonicalMediaId: "title",
    client: (await probeBrowserCapabilities()).capabilities,
  };
  const controller = new AbortController();
  const pending = client.playback.resolvePlayback(request, controller.signal);
  await vi.waitFor(() => expect(first).toBeDefined());
  return { client, request, controller, pending, first, paths, stops, fetchImpl };
}

describe("playback over HTTP", () => {
  it("skips a request cancelled before dispatch", async () => {
    const fetchImpl = vi.fn(fetch);
    const client = new SuyoriConnectClient({ fetchImpl });
    const request = {
      profileId: "day",
      canonicalMediaId: "title",
      client: (await probeBrowserCapabilities()).capabilities,
    };
    await expect(
      client.playback.resolvePlayback(request, AbortSignal.abort()),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("cancels immediately and releases only the superseded session", async () => {
    const { client, request, controller, pending, first, stops, fetchImpl } =
      await openPlayback();
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    const next = await client.playback.resolvePlayback({
      ...request,
      preferredOptionId: "another",
    });
    expect(next.primaryStream?.sessionId).toBe("new");
    first.end(stream("old"));
    await vi.waitFor(() =>
      expect(stops).toEqual([{ profileId: "day", playbackSessionId: "old" }]),
    );
    expect(fetchImpl.mock.calls.at(-1)?.[1]).toMatchObject({
      credentials: "include",
      keepalive: true,
    });
  });

  it("finishes a cancelled response body and releases it before logout", async () => {
    const { client, controller, pending, first, paths, stops, fetchImpl } =
      await openPlayback();
    const body = stream("late");
    first.write(body.slice(0, 5));
    // The fetch has resolved but the client is still reading the body.
    await fetchImpl.mock.results[0]!.value;
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    const logout = client.auth.logout();
    first.end(body.slice(5));
    await logout;
    expect(paths).toEqual([resolvePath, stopPath, logoutPath]);
    expect(stops).toEqual([{ profileId: "day", playbackSessionId: "late" }]);
  });

  it("does not stop anything for an unsuccessful response", async () => {
    const { client, controller, pending, first, paths } = await openPlayback();
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    first.writeHead(503).end("{}");
    await client.auth.logout();
    expect(paths).toEqual([resolvePath, logoutPath]);
  });

  it("bounds logout on a stalled response and lets the next request run", async () => {
    const { client, request, controller, pending, first, paths } =
      await openPlayback();
    const closed = once(first, "close");
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    const deadline = new AbortController();
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValueOnce(deadline.signal);
    onTestFinished(() => timeout.mockRestore());
    const logout = client.auth.logout();
    expect(timeout).toHaveBeenCalledWith(2500);
    deadline.abort();
    await Promise.all([logout, closed]);
    const next = await client.playback.resolvePlayback({
      ...request,
      profileId: "night",
    });
    expect(next.primaryStream?.sessionId).toBe("new");
    expect(paths).toEqual([resolvePath, logoutPath, resolvePath]);
  });
});
