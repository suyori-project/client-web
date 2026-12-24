// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SuyoriConnectClient } from "../api/connectClient.ts";
import type { WatchTogetherRoom } from "../api/types.ts";
import { Html5PlaybackEngine } from "../player/engine/Html5PlaybackEngine.ts";
import { connectLiveRoom, projectedPosition } from "../player/liveRoom.ts";

const anchor = "2026-01-01T00:00:00.000Z";
const base = {
  hostProfileId: "host",
  roomId: "room",
  stateTimestamp: anchor,
  revision: "9007199254740993",
  positionSeconds: 2,
  playbackRate: 1.5,
};

function setup(profileId: string) {
  const client = new SuyoriConnectClient();
  const api = client.watchTogether;
  const video = document.createElement("video");
  let paused = true;
  Object.defineProperties(video, {
    paused: { get: () => paused },
    readyState: { value: 4 },
    duration: { value: 100 },
  });
  video.play = vi.fn(async () => {
    paused = false;
    video.dispatchEvent(new Event("play"));
  });
  video.pause = vi.fn(() => {
    paused = true;
    video.dispatchEvent(new Event("pause"));
  });
  const socket = {
    readyState: WebSocket.OPEN,
    close: vi.fn(),
    send: vi.fn(),
    onmessage: null as WebSocket["onmessage"],
    onclose: null as WebSocket["onclose"],
  };
  const onRoom = vi.fn();
  const onStatus = vi.fn();
  const onClosed = vi.fn();
  vi.spyOn(api, "connect").mockReturnValue(socket as unknown as WebSocket);
  vi.spyOn(api, "getServerTime").mockResolvedValue({ serverTime: anchor });
  const engine = new Html5PlaybackEngine();
  engine.bindVideoElement(video);
  const live = connectLiveRoom({
    api,
    binding: { profileId, roomId: "room" },
    engine,
    onRoom,
    onStatus,
    onClosed,
  });
  function event(kind: string, room?: WatchTogetherRoom) {
    const data = JSON.stringify({
      event: { kind: "WATCH_TOGETHER_EVENT_KIND_" + kind, room },
    });
    socket.onmessage?.call(
      socket as unknown as WebSocket,
      new MessageEvent("message", { data }),
    );
  }
  return { live, socket, event, video, api, onRoom, onStatus, onClosed };
}

describe("Live Watch Together", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse(anchor) - 300_000);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("only projects playing snapshots, respecting clock skew and playback rate", () => {
    expect(projectedPosition(base, Date.parse(anchor) + 5000)).toBe(2);
    expect(
      projectedPosition({ ...base, playing: true }, Date.parse(anchor) + 5000),
    ).toBe(9.5);
    expect(
      projectedPosition({ ...base, playing: true }, Date.parse(anchor) - 5000),
    ).toBe(2);
  });

  it("applies guest play, seek and pause at server time without sending an echo", async () => {
    const { live, event, video, socket, onClosed } = setup("guest");
    await vi.advanceTimersByTimeAsync(2000);
    event("SNAPSHOT", { ...base, playing: true });
    expect(video.currentTime).toBe(5);
    expect(video.playbackRate).toBe(1.5);
    expect(video.play).toHaveBeenCalledOnce();
    event("SEEK", {
      ...base,
      playing: true,
      revision: "9007199254740994",
      positionSeconds: 10,
    });
    expect(video.currentTime).toBe(13);
    event("PAUSE", {
      ...base,
      revision: "9007199254740995",
      positionSeconds: 14,
    });
    expect(video.currentTime).toBe(14);
    expect(video.pause).toHaveBeenCalledOnce();
    event("SNAPSHOT", base);
    expect(video.currentTime).toBe(14);
    expect(socket.send).not.toHaveBeenCalled();
    event("ROOM_CLOSED");
    expect(onClosed).toHaveBeenCalledOnce();
    expect(socket.close).toHaveBeenCalledOnce();
    live.close();
  });

  it("coalesces rapid host actions and retries after a stale revision snapshot", async () => {
    const { live, event, video, socket } = setup("host");
    await vi.advanceTimersByTimeAsync(0);
    event("SNAPSHOT", base);
    expect(JSON.parse(socket.send.mock.calls[0]![0])).toEqual({
      sync: {
        roomId: "room",
        profileId: "host",
        playing: false,
        positionSeconds: 0,
        playbackRate: 1,
        expectedRevision: base.revision,
      },
    });
    await video.play();
    video.currentTime = 12;
    video.dispatchEvent(new Event("seeked"));
    video.pause();
    expect(socket.send).toHaveBeenCalledTimes(1);
    event("PAUSE", { ...base, revision: "9007199254740994" });
    expect(JSON.parse(socket.send.mock.calls[1]![0]).sync).toMatchObject({
      expectedRevision: "9007199254740994",
      positionSeconds: 12,
      playing: false,
    });
    event("SNAPSHOT", { ...base, revision: "9007199254740995" });
    expect(
      JSON.parse(socket.send.mock.calls[2]![0]).sync.expectedRevision,
    ).toBe("9007199254740995");
    live.close();
    await video.play();
    expect(socket.send).toHaveBeenCalledTimes(3);
  });

  it("reconnects with a fresh clock sample and cancels timers on leave", async () => {
    const { live, event, api, socket } = setup("guest");
    await vi.advanceTimersByTimeAsync(0);
    event("SNAPSHOT", base);
    socket.onclose?.call(
      socket as unknown as WebSocket,
      new CloseEvent("close"),
    );
    await vi.advanceTimersByTimeAsync(500);
    expect(api.getServerTime).toHaveBeenCalledTimes(2);
    expect(api.connect).toHaveBeenCalledTimes(2);
    live.close();
    await vi.advanceTimersByTimeAsync(65_000);
    expect(api.getServerTime).toHaveBeenCalledTimes(2);
  });

  it("uses a cookie-backed WSS path with no access token in the URL", () => {
    const created = vi.fn();
    vi.stubGlobal(
      "WebSocket",
      class {
        constructor(url: URL) {
          created(url.href);
        }
      },
    );
    const client = new SuyoriConnectClient({
      baseUrl: "https://media.example.org/",
      accessToken: "example",
    });
    client.watchTogether.connect({ roomId: "a/b", profileId: "guest" });
    expect(created).toHaveBeenCalledWith(
      "wss://media.example.org/ws/watch-together/a%2Fb?profile_id=guest",
    );
  });
});
