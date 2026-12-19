import { useEffect, useRef, useState, type RefObject } from "react";
import type { SuyoriConnectClient } from "../api/connectClient.ts";
import type { WatchTogetherRoom } from "../api/types.ts";
import { connectLiveRoom } from "../player/liveRoom.ts";

export interface WatchTogetherBarProps {
  client: SuyoriConnectClient;
  profileId: string;
  canonicalMediaId: string;
  canonicalEpisodeId?: string;
  videoRef: RefObject<HTMLVideoElement | null>;
  onFollowing: (following: boolean) => void;
}

export function WatchTogetherBar({
  client,
  profileId,
  canonicalMediaId,
  canonicalEpisodeId,
  videoRef,
  onFollowing,
}: WatchTogetherBarProps) {
  const [room, setRoom] = useState<WatchTogetherRoom>();
  const [joinRoomId, setJoinRoomId] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const live = useRef<ReturnType<typeof connectLiveRoom>>(undefined);
  const mounted = useRef(false);
  const api = client.watchTogether;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const roomId = room?.roomId;
  useEffect(() => {
    const video = videoRef.current;
    if (!roomId || !video) return;
    const binding = { roomId, profileId };
    const connection = connectLiveRoom({
      api,
      binding,
      video,
      onRoom: setRoom,
      onStatus: setStatus,
      onClosed: () => {
        setRoom(undefined);
        setStatus("Room closed.");
      },
    });
    live.current = connection;
    return () => {
      live.current = undefined;
      connection.close();
      void api.leaveWatchTogetherRoom(binding).catch(() => {
        if (mounted.current)
          setStatus("Disconnected. Could not confirm leaving the room.");
      });
    };
  }, [api, roomId, profileId, videoRef]);

  useEffect(() => {
    onFollowing(Boolean(room && room.hostProfileId !== profileId));
    return () => onFollowing(false);
  }, [profileId, room?.hostProfileId, onFollowing]);

  async function enter(id?: string) {
    setBusy(true);
    setStatus("");
    try {
      const { room: joined } = id
        ? await api.joinWatchTogetherRoom({ profileId, roomId: id })
        : await api.createWatchTogetherRoom({
            profileId,
            canonicalMediaId,
            canonicalEpisodeId,
          });
      if (!joined) throw new Error();
      if (
        !mounted.current ||
        joined.media?.canonicalId !== canonicalMediaId ||
        joined.episode?.canonicalEpisodeId !== canonicalEpisodeId
      ) {
        void api
          .leaveWatchTogetherRoom({ profileId, roomId: joined.roomId })
          .catch(() => {});
        if (mounted.current)
          setStatus("Open the same title and episode as the host to join.");
        return;
      }
      setRoom(joined);
      setJoinRoomId("");
    } catch {
      setStatus(id ? "Unable to join that room." : "Unable to create a room.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="wt-bar">
      <div className="wt-heading">
        <strong>Watch Together</strong>
        {room && (
          <span className="pill pill-info">
            Room <code data-testid="room-id">{room.roomId}</code> ·{" "}
            {(room.participantProfileIds ?? []).length} watching
          </span>
        )}
      </div>
      {!room ? (
        <div className="wt-actions">
          <button
            type="button"
            data-testid="room-create"
            className="btn btn-secondary btn-sm"
            disabled={busy}
            onClick={() => void enter()}
          >
            Create Room
          </button>
          <form
            className="wt-join-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (joinRoomId.trim()) void enter(joinRoomId.trim());
            }}
          >
            <input
              type="text"
              aria-label="Room ID"
              data-testid="room-input"
              value={joinRoomId}
              onChange={(e) => setJoinRoomId(e.target.value)}
              placeholder="Room ID"
            />
            <button
              type="submit"
              className="btn btn-ghost btn-sm"
              data-testid="room-join"
              disabled={busy || !joinRoomId.trim()}
            >
              Join
            </button>
          </form>
        </div>
      ) : (
        <div className="wt-actions">
          <button
            type="button"
            className="btn btn-primary btn-sm"
            data-testid="room-sync"
            onClick={() => live.current?.resync()}
          >
            Sync Playback
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="room-leave"
            onClick={() => {
              setRoom(undefined);
              setStatus("Left room.");
            }}
          >
            Leave Room
          </button>
        </div>
      )}
      <span className="muted" role="status" data-testid="room-status">
        {status}
      </span>
    </div>
  );
}
