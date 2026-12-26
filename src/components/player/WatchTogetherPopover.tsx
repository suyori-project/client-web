import { useEffect, useRef, useState } from "react";
import type { SuyoriConnectClient } from "../../api/connectClient.ts";
import type { WatchTogetherRoom } from "../../api/types.ts";
import type { PlaybackEngine } from "../../player/engine/types.ts";
import { connectLiveRoom } from "../../player/liveRoom.ts";
import { XIcon } from "../../ui/Icons.tsx";
import { CopyIcon } from "../../ui/PlayerIcons.tsx";
import { PopoverScrollBody } from "./PopoverScrollBody.tsx";

export interface WatchTogetherPopoverProps {
  open: boolean;
  client: SuyoriConnectClient;
  profileId: string;
  canonicalMediaId: string;
  canonicalEpisodeId?: string;
  engine: PlaybackEngine;
  onRoomChange: (room: WatchTogetherRoom | undefined, following: boolean) => void;
  onToast?: (text: string) => void;
  onClose: () => void;
}

export function WatchTogetherPopover({
  open,
  client,
  profileId,
  canonicalMediaId,
  canonicalEpisodeId,
  engine,
  onRoomChange,
  onToast,
  onClose,
}: WatchTogetherPopoverProps) {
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
    if (!roomId) return;
    const binding = { roomId, profileId };
    const connection = connectLiveRoom({
      api,
      binding,
      engine,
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
        if (mounted.current) {
          setStatus("Disconnected. Could not confirm leaving the room.");
        }
      });
    };
  }, [api, roomId, profileId, engine]);

  useEffect(() => {
    onRoomChange(room, Boolean(room && room.hostProfileId !== profileId));
  }, [room, profileId, onRoomChange]);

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
        if (mounted.current) {
          setStatus("Open the same title and episode as the host to join.");
        }
        return;
      }
      setRoom(joined);
      setJoinRoomId("");
      onToast?.(id ? "Joined room" : "Room created");
    } catch {
      setStatus(id ? "Unable to join that room." : "Unable to create a room.");
    } finally {
      setBusy(false);
    }
  }

  function copyCode() {
    if (!room?.roomId) return;
    void navigator.clipboard?.writeText(room.roomId).then(() => {
      onToast?.("Room code copied");
    });
  }

  if (!open) return null;

  return (
    <div
      className="player-popover wt-popover"
      role="dialog"
      aria-label="Watch Together"
      data-testid="watch-together-popover"
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="player-popover-header">
        <span className="player-popover-title">Watch Together</span>
        <button
          type="button"
          className="hud-icon-btn hud-icon-btn-sm"
          aria-label="Close Watch Together"
          onClick={onClose}
        >
          <XIcon size={15} />
        </button>
      </div>

      <PopoverScrollBody contentKey={room?.roomId ?? "lobby"}>
        {!room ? (
          <div className="wt-popover-stack">
            <button
              type="button"
              data-testid="room-create"
              className="action-pill action-pill-primary action-pill-sm"
              style={{ width: "100%" }}
              disabled={busy}
              onClick={() => void enter()}
            >
              Create room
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
                className="wt-input"
                aria-label="Room code"
                data-testid="room-input"
                value={joinRoomId}
                onChange={(e) => setJoinRoomId(e.target.value)}
                placeholder="Room code"
              />
              <button
                type="submit"
                className="action-pill action-pill-secondary action-pill-sm"
                data-testid="room-join"
                disabled={busy || !joinRoomId.trim()}
              >
                Join
              </button>
            </form>
          </div>
        ) : (
          <div className="wt-popover-stack">
            <div className="wt-room-card">
              <div>
                <span className="popover-label">Room code</span>
                <div className="wt-code-row">
                  <code className="wt-code tabular" data-testid="room-id">
                    {room.roomId}
                  </code>
                  <button
                    type="button"
                    className="hud-icon-btn hud-icon-btn-sm"
                    aria-label="Copy room code"
                    onClick={copyCode}
                  >
                    <CopyIcon size={14} />
                  </button>
                </div>
              </div>
              <span className="popover-item-meta tabular">
                {(room.participantProfileIds ?? []).length} watching
              </span>
            </div>
            <div className="wt-room-actions">
              <button
                type="button"
                className="action-pill action-pill-primary action-pill-sm"
                data-testid="room-sync"
                onClick={() => {
                  live.current?.resync();
                  onToast?.("Room synced");
                }}
              >
                Resync
              </button>
              <button
                type="button"
                className="action-pill action-pill-ghost action-pill-sm"
                data-testid="room-leave"
                onClick={() => {
                  setRoom(undefined);
                  setStatus("Left room.");
                }}
              >
                Leave room
              </button>
            </div>
          </div>
        )}
        {status && (
          <p className="wt-status" role="status" data-testid="room-status">
            {status}
          </p>
        )}
      </PopoverScrollBody>
    </div>
  );
}
