import type { SuyoriConnectClient } from "../api/connectClient.ts";
import type {
  JoinWatchTogetherRoomRequest,
  SyncWatchTogetherStateRequest,
  WatchTogetherRoom,
} from "../api/types.ts";
import type { PlaybackEngine } from "./engine/types.ts";

type RoomApi = SuyoriConnectClient["watchTogether"];

export interface LiveRoomOptions {
  api: RoomApi;
  binding: JoinWatchTogetherRoomRequest;
  engine: PlaybackEngine;
  onRoom: (room: WatchTogetherRoom) => void;
  onStatus: (status: string) => void;
  onClosed: () => void;
}

// Same tolerance as core. Explicit seeks and paused snapshots are exact.
const DRIFT_SECONDS = 0.75;

export function projectedPosition(room: WatchTogetherRoom, serverNow: number) {
  const position = Math.max(0, room.positionSeconds ?? 0);
  const anchor = Date.parse(room.stateTimestamp ?? "");
  if (!room.playing || !Number.isFinite(anchor)) return position;
  return (
    position +
    (Math.max(0, serverNow - anchor) / 1000) * (room.playbackRate ?? 1)
  );
}

/** The host publishes unified PlaybackEngine events. Guests apply authoritative
 * snapshots and never echo programmatic changes back to the host. */
export function connectLiveRoom({
  api,
  binding,
  engine,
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
  let prevReady = engine.ready;
  let prevPlaying = !engine.paused && !engine.ended;

  const hosting = () => room?.hostProfileId === binding.profileId;

  async function sampleClock() {
    const start = Date.now();
    const { serverTime } = await api.getServerTime(signal);
    const offset = Date.parse(serverTime) - (start + Date.now()) / 2;
    if (!Number.isFinite(offset)) throw new Error("Invalid clock sample.");
    skew = offset;
  }

  function publish() {
    if (!room || !hosting() || !socket || socket.readyState !== WebSocket.OPEN) {
      return;
    }
    // Keep the latest player intent while waiting for the next revision.
    if (sending) {
      changed = true;
      return;
    }
    const rate = engine.playbackRate;
    if (rate < 0.25 || rate > 4) {
      onStatus("Choose a playback rate from 0.25× to 4× to sync.");
      return;
    }
    const sync: SyncWatchTogetherStateRequest = {
      ...binding,
      expectedRevision: String(room.revision),
      playing: !engine.paused && !engine.ended,
      positionSeconds: engine.currentTime,
      playbackRate: rate,
    };
    socket.send(JSON.stringify({ sync }));
    sending = true;
    changed = false;
  }

  function follow(force = false) {
    if (!room || hosting() || !engine.ready) return;
    const target = projectedPosition(room, Date.now() + skew);
    const drift = Math.abs(engine.currentTime - target);
    if (drift > (force || !room.playing ? 0.04 : DRIFT_SECONDS)) {
      const dur = engine.duration;
      engine.seek(
        Number.isFinite(dur) && dur > 0 ? Math.min(dur, target) : target,
      );
    }
    const nextRate = room.playbackRate ?? 1;
    if (engine.playbackRate !== nextRate) {
      engine.setPlaybackRate(nextRate);
    }
    if (!room.playing) {
      if (!engine.paused) engine.pause();
      waitingForPlay = false;
    } else if (engine.paused && !engine.ended && (!waitingForPlay || force)) {
      const snapshot = room;
      void engine.play().catch(() => {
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

  const unsubState = engine.on("statechange", (state) => {
    const nowPlaying = !state.paused && !state.ended;
    const becameReady = state.ready && !prevReady;
    const playStateChanged = nowPlaying !== prevPlaying;
    prevReady = state.ready;
    prevPlaying = nowPlaying;

    if (becameReady && !hosting()) {
      follow(true);
    }
    if (nowPlaying && !hosting() && waitingForPlay) {
      waitingForPlay = false;
      onStatus("Live · Following host");
      follow(true);
    }
    if (playStateChanged && hosting()) {
      publish();
    }
  });
  const unsubSeeked = engine.on("seeked", () => {
    if (hosting()) publish();
  });
  const unsubRate = engine.on("ratechange", () => {
    if (hosting()) publish();
  });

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
    unsubState();
    unsubSeeked();
    unsubRate();
    socket?.close();
    room = undefined;
  }

  return { close, resync };
}
