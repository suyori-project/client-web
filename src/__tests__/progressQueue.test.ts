// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectRpcError, SuyoriConnectClient } from "../api/connectClient.ts";
import {
  createProgressQueue,
  discardProgress,
} from "../player/progressQueue.ts";

const event = {
  profileId: "profile-a",
  canonicalMediaId: "media-a",
  canonicalEpisodeId: "episode-a",
  playbackSessionId: "session-a",
  durationSeconds: 60,
  positionSeconds: 59,
  paused: true,
  idempotencyKey: "progress-1",
  recordedAt: "2026-01-01T00:00:00.000Z",
};

describe("offline progress", () => {
  const client = new SuyoriConnectClient();
  const defaults = {
    client,
    profileId: event.profileId,
    userId: "viewer-a",
    serverBaseUrl: "https://media.example.org/",
    onChange: vi.fn(),
    onWatched: vi.fn(),
  };
  const queues: Array<ReturnType<typeof createProgressQueue>> = [];
  function start(changes: Partial<typeof defaults> = {}) {
    const queue = createProgressQueue({ ...defaults, ...changes });
    queues.push(queue);
    return queue;
  }
  let online = true;

  beforeEach(() => {
    online = true;
    vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
  });

  afterEach(() => {
    for (const queue of queues.splice(0)) queue.dispose();
    vi.unstubAllGlobals();
    localStorage.clear();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it("performs a durable write before sending and retries the original event after reload and reconnect", async () => {
    const rpc = vi
      .spyOn(client.playback, "reportPlaybackProgress")
      .mockRejectedValueOnce(new ConnectRpcError("unavailable", "down", 503))
      .mockResolvedValue({ autoMarkedWatched: true });
    const queue = start();
    const extra = {
      ...event,
      streamUrl: "https://example.org/?sig=private",
      accessToken: "sensitive",
    };
    queue.enqueue(extra);
    expect(localStorage.length).toBe(1);
    expect(JSON.parse(localStorage.getItem(localStorage.key(0)!)!)).toEqual(
      event,
    );
    await vi.waitFor(() =>
      expect(defaults.onChange).toHaveBeenLastCalledWith({ count: 1 }),
    );
    queue.dispose();
    online = false;
    start();
    expect(rpc).toHaveBeenCalledTimes(1);
    online = true;
    window.dispatchEvent(new Event("online"));
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(localStorage.length).toBe(0));
    expect(rpc.mock.calls.map(([body]) => body)).toEqual([event, event]);
    expect(defaults.onWatched).toHaveBeenCalledExactlyOnceWith(
      event.canonicalMediaId,
    );
    expect(defaults.onChange).toHaveBeenLastCalledWith({ count: 0 });
  });

  it("isolates offline entries by server, viewer and profile, ignoring malformed or mismatched payloads", async () => {
    const rpc = vi
      .spyOn(client.playback, "reportPlaybackProgress")
      .mockResolvedValue({});
    online = false;
    const queue = start();
    queue.enqueue(event);
    queue.enqueue({
      ...event,
      idempotencyKey: "progress-2",
      recordedAt: "2026-01-01T00:00:01.000Z",
    });
    queue.dispose();
    expect(localStorage.length).toBe(2);
    const key = localStorage.key(0)!;
    localStorage.setItem(key + "-bad", "{");
    localStorage.setItem(
      key + "-wrong",
      JSON.stringify({ ...event, profileId: "profile-b" }),
    );
    online = true;
    start({ profileId: "profile-b" }).dispose();
    start({ userId: "viewer-b" }).dispose();
    start({ serverBaseUrl: "https://other.example.org/" }).dispose();
    expect(rpc).not.toHaveBeenCalled();
    start();
    await vi.waitFor(() => expect(rpc).toHaveBeenCalledTimes(2));
    expect(rpc.mock.calls.map(([body]) => body.idempotencyKey)).toEqual([
      "progress-1",
      "progress-2",
    ]);
  });

  it("discards only the confirmed profile's own local events", () => {
    online = false;
    start().enqueue(event);
    start({ userId: "other" }).enqueue(event);
    start({ profileId: "profile-b" }).enqueue({
      ...event,
      profileId: "profile-b",
    });
    start({ serverBaseUrl: "https://other.example.org" }).enqueue(event);
    expect(localStorage.length).toBe(4);
    expect(discardProgress(defaults)).toBe(true);
    expect(localStorage.length).toBe(3);
    expect(discardProgress(defaults)).toBe(true);
    expect(localStorage.length).toBe(3);
  });

  it("aborts an in-flight replay on profile change and retains unconfirmed progress", async () => {
    const rpc = vi
      .spyOn(client.playback, "reportPlaybackProgress")
      .mockImplementation(async (_body, signal) => {
        await new Promise<void>((resolve) =>
          signal!.addEventListener("abort", () => resolve()),
        );
        return { autoMarkedWatched: true };
      });
    const queue = start();
    queue.enqueue(event);
    queue.dispose();
    await Promise.resolve();
    expect(rpc.mock.calls[0]![1]!.aborted).toBe(true);
    expect(localStorage.length).toBe(1);
    expect(defaults.onWatched).not.toHaveBeenCalled();
  });

  it("retries transient HTTP failures without waiting for an online event", async () => {
    const rpc = vi
      .spyOn(client.playback, "reportPlaybackProgress")
      .mockRejectedValueOnce(new ConnectRpcError("unavailable", "later", 503))
      .mockResolvedValue({});
    start().enqueue(event);
    await vi.waitFor(() => expect(localStorage.length).toBe(0), {
      timeout: 2500,
    });
    expect(rpc.mock.calls.map(([body]) => body)).toEqual([event, event]);
  });

  it("honors a reconnect during an outstanding network failure", async () => {
    const rpc = vi
      .spyOn(client.playback, "reportPlaybackProgress")
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValue({});
    start().enqueue(event);
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(rpc).toHaveBeenCalledTimes(2), {
      timeout: 500,
    });
    expect(localStorage.length).toBe(0);
  });

  it("keeps the queue usable with a storage quota failure", async () => {
    const rpc = vi
      .spyOn(client.playback, "reportPlaybackProgress")
      .mockResolvedValue({});
    vi.stubGlobal("localStorage", {
      length: 0,
      setItem() {
        throw new Error("quota");
      },
      removeItem() {},
    });
    online = false;
    start().enqueue(event);
    expect(defaults.onChange).toHaveBeenLastCalledWith({
      count: 1,
      warning: expect.stringContaining("only available in this tab"),
    });
    online = true;
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(rpc).toHaveBeenCalledOnce());
  });
});
