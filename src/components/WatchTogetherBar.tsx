import { useState, type RefObject } from "react";
import type { SuyoriConnectClient } from "../api/connectClient.ts";
import type { WatchTogetherRoom } from "../api/types.ts";

export interface WatchTogetherBarProps {
  client: SuyoriConnectClient;
  profileId: string;
  canonicalMediaId: string;
  canonicalEpisodeId?: string;
  videoRef: RefObject<HTMLVideoElement | null>;
  currentTime: number;
}

export function WatchTogetherBar({
  client,
  profileId,
  canonicalMediaId,
  canonicalEpisodeId,
  videoRef,
  currentTime,
}: WatchTogetherBarProps) {
  const [room, setRoom] = useState<WatchTogetherRoom | null>(null);
  const [joinRoomId, setJoinRoomId] = useState("");
  const [roomStatus, setRoomStatus] = useState<string | null>(null);

  async function handleCreateRoom() {
    if (!canonicalMediaId) return;
    setRoomStatus(null);
    try {
      const res = await client.watchTogether.createWatchTogetherRoom({
        profileId,
        canonicalMediaId,
        canonicalEpisodeId,
      });
      if (res.room) {
        setRoom(res.room);
        setRoomStatus(`Hosting room ${res.room.roomId}`);
      }
    } catch (err) {
      setRoomStatus(
        err instanceof Error ? err.message : "Failed to create room.",
      );
    }
  }

  async function handleJoinRoom(e: React.FormEvent) {
    e.preventDefault();
    const id = joinRoomId.trim();
    if (!id) return;
    setRoomStatus(null);
    try {
      const res = await client.watchTogether.joinWatchTogetherRoom({
        profileId,
        roomId: id,
      });
      if (res.room) {
        setRoom(res.room);
        if (videoRef.current && typeof res.room.positionSeconds === "number") {
          videoRef.current.currentTime = res.room.positionSeconds;
        }
        setRoomStatus(`Joined room ${res.room.roomId}`);
      }
    } catch (err) {
      setRoomStatus(
        err instanceof Error ? err.message : "Failed to join room.",
      );
    }
  }

  async function handleSyncRoom() {
    if (!room) return;
    setRoomStatus(null);
    try {
      const el = videoRef.current;
      const res = await client.watchTogether.syncWatchTogetherState({
        profileId,
        roomId: room.roomId,
        playing: el ? !el.paused : Boolean(room.playing),
        positionSeconds: el?.currentTime ?? currentTime,
        playbackRate: el?.playbackRate ?? 1.0,
        expectedRevision: Number(room.revision ?? 0),
      });
      if (res.room) {
        setRoom(res.room);
        setRoomStatus(`Synced revision ${res.room.revision ?? 0}`);
      }
    } catch (err) {
      setRoomStatus(
        err instanceof Error ? err.message : "Watch Together sync conflict.",
      );
    }
  }

  async function handleLeaveRoom() {
    if (!room) return;
    try {
      await client.watchTogether.leaveWatchTogetherRoom({
        profileId,
        roomId: room.roomId,
      });
      setRoom(null);
      setRoomStatus("Left Watch Together room.");
    } catch (err) {
      setRoomStatus(
        err instanceof Error ? err.message : "Failed to leave room.",
      );
    }
  }

  return (
    <div className="wt-bar">
      <div className="wt-heading">
        <strong>Watch Together</strong>
        {room && (
          <span className="pill pill-info">
            Room <code>{room.roomId}</code> · rev {room.revision ?? 0} ·{" "}
            {(room.participantProfileIds ?? []).length} watching
          </span>
        )}
      </div>

      {!room ? (
        <div className="wt-actions">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={handleCreateRoom}
          >
            Create Room
          </button>
          <form className="wt-join-form" onSubmit={handleJoinRoom}>
            <input
              type="text"
              value={joinRoomId}
              onChange={(e) => setJoinRoomId(e.target.value)}
              placeholder="Room UUID..."
            />
            <button type="submit" className="btn btn-ghost btn-sm">
              Join
            </button>
          </form>
        </div>
      ) : (
        <div className="wt-actions">
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={handleSyncRoom}
          >
            Sync Playback State
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={handleLeaveRoom}
          >
            Leave Room
          </button>
        </div>
      )}
      {roomStatus && <span className="muted">{roomStatus}</span>}
    </div>
  );
}
