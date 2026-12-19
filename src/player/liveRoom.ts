import type { SuyoriConnectClient } from "../api/connectClient.ts";
import type {
  JoinWatchTogetherRoomRequest,
  SyncWatchTogetherStateRequest,
  WatchTogetherRoom,
} from "../api/types.ts";

type RoomApi = SuyoriConnectClient["watchTogether"];

interface LiveRoomOptions {
  api: RoomApi;
  binding: JoinWatchTogetherRoomRequest;
  video: HTMLVideoElement;
  onRoom: (room: WatchTogetherRoom) => void;
  onStatus: (status: string) => void;
  onClosed: () => void;
}

// Same tolerance as core. Explicit seeks and paused snapshots are exact.
const DRIFT_SECONDS = 0.75;
const CHANGES = ["play", "pause", "seeked", "ratechange"] as const;

export function projectedPosition(room: WatchTogetherRoom, serverNow: number) {
  const position = Math.max(0, room.positionSeconds ?? 0);
  const anchor = Date.parse(room.stateTimestamp ?? "");
  if (!room.playing || !Number.isFinite(anchor)) return position;
  return (
    position +
    (Math.max(0, serverNow - anchor) / 1000) * (room.playbackRate ?? 1)
  );
}

/** The host publishes native player events. Guests apply authoritative
 * snapshots and never echo programmatic changes back to the host. */
export function connectLiveRoom({
  api,
  binding,
  video,
  onRoom,
  onStatus,
  onClosed,
}: LiveRoomOptions) {
  const controller = new AbortController();
  const { signal } = controller;
  let socket: WebSocket | undefined;
  let room: WatchTogetherRoom | undefined;
  let skew = 0;
  let attempts = 0;
  let timer: number | undefined;
  let sending = false;
  let changed = false;
  let waitingForPlay = false;

  const hosting = () => room?.hostProfileId === binding.profileId;

  async function sampleClock() {
    const start = Date.now();
    const { serverTime } = await api.getServerTime(signal);
    const offset = Date.parse(serverTime) - (start + Date.now()) / 2;
    if (!Number.isFinite(offset)) throw new Error("Invalid clock sample.");
    skew = offset;
  }

  function publish() {
    if (!room || !hosting() || !socket || socket.readyState !== WebSocket.OPEN)
      return;
    // Keep the latest player intent while waiting for the next revision.
    if (sending) {
      changed = true;
      return;
    }
    if (video.playbackRate < 0.25 || video.playbackRate > 4) {
      onStatus("Choose a playback rate from 0.25× to 4× to sync.");
      return;
    }
    const sync: SyncWatchTogetherStateRequest = {
      ...binding,
      expectedRevision: String(room.revision),
      playing: !video.paused && !video.ended,
      positionSeconds: video.currentTime,
      playbackRate: video.playbackRate,
    };
    socket.send(JSON.stringify({ sync }));
    sending = true;
    changed = false;
  }

  function follow(force = false) {
    if (!room || hosting() || !video.readyState) return;
    const target = projectedPosition(room, Date.now() + skew);
    const drift = Math.abs(video.currentTime - target);
    if (drift > (force || !room.playing ? 0.04 : DRIFT_SECONDS)) {
      video.currentTime = Number.isFinite(video.duration)
        ? Math.min(video.duration, target)
        : target;
    }
    if (video.playbackRate !== (room.playbackRate ?? 1))
      video.playbackRate = room.playbackRate ?? 1;
    if (!room.playing) {
      if (!video.paused) video.pause();
      waitingForPlay = false;
    } else if (video.paused && !video.ended && (!waitingForPlay || force)) {
      const snapshot = room;
      void video.play().catch(() => {
        if (room !== snapshot || signal.aborted) return;
        waitingForPlay = true;
        onStatus("Press Play to follow the host.");
      });
    }
  }

  function receive(data: string) {
    const { event } = JSON.parse(data);
    if (event?.kind === "WATCH_TOGETHER_EVENT_KIND_ROOM_CLOSED") {
      close();
      onClosed();
      return;
    }
    const next: WatchTogetherRoom = event?.room;
    if (
      next?.roomId !== binding.roomId ||
      !next.hostProfileId ||
      !/^\d+$/.test(String(next.revision)) ||
      !Number.isFinite(next.positionSeconds ?? 0) ||
      !(
        Number(next.playbackRate ?? 1) >= 0.25 &&
        Number(next.playbackRate ?? 1) <= 4
      )
    ) {
      throw new Error("Invalid room state.");
    }
    if (room && BigInt(next.revision ?? 0) < BigInt(room.revision ?? 0)) return;

    const first = !room;
    const stale = event.kind === "WATCH_TOGETHER_EVENT_KIND_SNAPSHOT";
    const retry = sending && (changed || stale);
    const wasHost = hosting();
    room = next;
    attempts = 0;
    sending = false;
    onRoom(room);
    onStatus(hosting() ? "Live · Hosting" : "Live · Following host");
    if (hosting()) {
      if (first || retry || !wasHost) publish();
    } else {
      follow(first || event.kind === "WATCH_TOGETHER_EVENT_KIND_SEEK");
    }
  }

  function reconnect() {
    if (signal.aborted) return;
    room = undefined;
    sending = changed = false;
    if (++attempts > 5) {
      onStatus("Connection lost. Leave and rejoin to reconnect.");
      return;
    }
    onStatus("Reconnecting…");
    timer = window.setTimeout(open, 500 * 2 ** (attempts - 1));
  }

  async function open() {
    try {
      await sampleClock();
      if (signal.aborted) return;
      const connection = api.connect(binding);
      socket = connection;
      connection.onmessage = ({ data }) => {
        if (signal.aborted || connection !== socket) return;
        try {
          receive(data);
        } catch {
          connection.close();
        }
      };
      connection.onclose = reconnect;
    } catch {
      reconnect();
    }
  }

  function resync() {
    if (hosting()) publish();
    else follow(true);
  }

  function followWhenReady() {
    follow(true);
  }

  function resume() {
    if (!hosting() && waitingForPlay) {
      waitingForPlay = false;
      onStatus("Live · Following host");
      follow(true);
    }
  }

  for (const type of CHANGES) video.addEventListener(type, publish);
  video.addEventListener("loadedmetadata", followWhenReady);
  video.addEventListener("play", resume);
  const driftTimer = window.setInterval(() => follow(), 3000);
  const clockTimer = window.setInterval(() => {
    if (room) void sampleClock().catch(() => {});
  }, 60_000);
  onStatus("Connecting…");
  void open();

  function close() {
    if (signal.aborted) return;
    controller.abort();
    window.clearTimeout(timer);
    window.clearInterval(driftTimer);
    window.clearInterval(clockTimer);
    for (const type of CHANGES) video.removeEventListener(type, publish);
    video.removeEventListener("loadedmetadata", followWhenReady);
    video.removeEventListener("play", resume);
    socket?.close();
    room = undefined;
  }

  return { close, resync };
}
