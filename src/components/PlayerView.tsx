import { useEffect, useMemo, useRef, useState } from "react";
import type { SuyoriConnectClient } from "../api/connectClient.ts";
import type {
  CanonicalMedia,
  EpisodeMetadata,
  MediaSegment,
  ResolvePlaybackResponse,
  WatchTogetherRoom,
} from "../api/types.ts";
import {
  probeBrowserCapabilities,
  type BrowserCapabilityResult,
} from "../player/capabilities.ts";
import { primaryTitle } from "./HomeView.tsx";

export interface PlayerViewProps {
  client: SuyoriConnectClient;
  profileId: string;
  media: CanonicalMedia;
  episode?: EpisodeMetadata;
}

function segmentLabel(segment: MediaSegment): string {
  switch (segment.kind) {
    case "MEDIA_SEGMENT_KIND_INTRO":
      return "Skip Intro";
    case "MEDIA_SEGMENT_KIND_OUTRO":
      return "Skip Outro";
    case "MEDIA_SEGMENT_KIND_RECAP":
      return "Skip Recap";
    case "MEDIA_SEGMENT_KIND_CREDITS":
      return "Skip Credits";
    case "MEDIA_SEGMENT_KIND_PREVIEW":
      return "Skip Preview";
    default:
      return "Skip Segment";
  }
}

export function PlayerView({
  client,
  profileId,
  media,
  episode,
}: PlayerViewProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const webGpuCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const assCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [capResult, setCapResult] = useState<BrowserCapabilityResult | null>(
    null,
  );
  const [playback, setPlayback] = useState<ResolvePlaybackResponse | null>(null);
  const [selectedSubtitleId, setSelectedSubtitleId] = useState<string>("");
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [showTrace, setShowTrace] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Watch Together bar state
  const [room, setRoom] = useState<WatchTogetherRoom | null>(null);
  const [joinRoomId, setJoinRoomId] = useState("");
  const [roomStatus, setRoomStatus] = useState<string | null>(null);

  const canonicalMediaId = media.ref?.canonicalId ?? "";
  const canonicalEpisodeId = episode?.episodeRef?.canonicalEpisodeId;

  // Probe browser WebGPU / WebCodecs / <video> capabilities on mount
  useEffect(() => {
    let cancelled = false;
    probeBrowserCapabilities().then((result) => {
      if (!cancelled) {
        setCapResult(result);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Resolve playback once capabilities and media ID are ready
  useEffect(() => {
    if (!capResult || !profileId || !canonicalMediaId) return;
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    client.playback
      .resolvePlayback(
        {
          profileId,
          canonicalMediaId,
          canonicalEpisodeId,
          client: capResult.capabilities,
        },
        controller.signal,
      )
      .then((res) => {
        setPlayback(res);
        const firstSub = res.subtitles?.[0];
        setSelectedSubtitleId(firstSub?.trackId ?? "");
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setError(
            err instanceof Error
              ? err.message
              : "Unable to resolve playback stream.",
          );
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });

    return () => controller.abort();
  }, [client, capResult, profileId, canonicalMediaId, canonicalEpisodeId]);

  const activeSegment = useMemo(() => {
    const segments = playback?.segments ?? [];
    return segments.find(
      (seg) => currentTime >= seg.startSeconds && currentTime < seg.endSeconds,
    );
  }, [playback, currentTime]);

  async function reportProgress(paused: boolean) {
    if (!playback?.primaryStream?.sessionId || !canonicalMediaId) return;
    try {
      await client.playback.reportPlaybackProgress({
        profileId,
        canonicalMediaId,
        canonicalEpisodeId,
        positionSeconds: videoRef.current?.currentTime ?? currentTime,
        durationSeconds: videoRef.current?.duration || duration || 0,
        paused,
        playbackSessionId: playback.primaryStream.sessionId,
      });
    } catch {
      // Non-fatal telemetry error; next tick will retry.
    }
  }

  function handleSkipSegment(segment: MediaSegment) {
    if (videoRef.current) {
      videoRef.current.currentTime = segment.endSeconds;
      setCurrentTime(segment.endSeconds);
    }
  }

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

  const rendererLabel =
    capResult?.rendererMode === "webgpu"
      ? "WebGPU + WebCodecs"
      : "HTML5 <video> + JASSUB Canvas";

  return (
    <section className="panel player-panel" aria-label="Video player">
      <div className="section-heading">
        <div>
          <h2>{primaryTitle(media)}</h2>
          <p className="muted">
            Renderer: <strong>{rendererLabel}</strong>
            {capResult?.diagnostics.fallbackReason
              ? ` (${capResult.diagnostics.fallbackReason})`
              : ""}
          </p>
        </div>
        <div className="button-row">
          {playback?.primaryStream?.deliveryMode && (
            <span className="pill pill-info">
              {playback.primaryStream.deliveryMode.replace("DELIVERY_MODE_", "")}
            </span>
          )}
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setShowTrace((prev) => !prev)}
          >
            {showTrace ? "Hide FallbackTrace" : "Inspect FallbackTrace"}
          </button>
        </div>
      </div>

      {loading && <div className="banner banner-info">Negotiating stream...</div>}
      {error && (
        <div className="banner banner-error" role="alert">
          {error}
        </div>
      )}

      <div className="player-stage">
        {capResult?.rendererMode === "webgpu" && (
          <canvas
            ref={webGpuCanvasRef}
            className="webgpu-surface"
            aria-label="WebGPU video canvas"
          />
        )}
        <video
          ref={videoRef}
          className={`video-surface ${capResult?.rendererMode === "webgpu" ? "video-backing" : ""}`}
          src={playback?.primaryStream?.streamUrl}
          controls
          playsInline
          onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
          onLoadedMetadata={(e) => setDuration(e.currentTarget.duration || 0)}
          onPause={() => void reportProgress(true)}
          onEnded={() => void reportProgress(true)}
        />
        <canvas
          ref={assCanvasRef}
          className="ass-subtitle-overlay"
          data-subtitle-track={selectedSubtitleId || "off"}
          aria-hidden="true"
        />
        {activeSegment && (
          <button
            type="button"
            className="skip-segment-btn"
            onClick={() => handleSkipSegment(activeSegment)}
          >
            {segmentLabel(activeSegment)}
          </button>
        )}
      </div>

      <div className="player-controls-row">
        <label className="field inline-field">
          <span>ASS / Subtitle Track</span>
          <select
            value={selectedSubtitleId}
            onChange={(e) => setSelectedSubtitleId(e.target.value)}
          >
            <option value="">Off</option>
            {(playback?.subtitles ?? []).map((track) => (
              <option key={track.trackId} value={track.trackId}>
                {track.label} ({track.language} · {track.format.toUpperCase()})
              </option>
            ))}
          </select>
        </label>

        {(playback?.chapters ?? []).length > 0 && (
          <div className="chapter-bar">
            {(playback?.chapters ?? []).map((ch) => (
              <button
                key={`${ch.title}-${ch.startSeconds}`}
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  if (videoRef.current) {
                    videoRef.current.currentTime = ch.startSeconds;
                    setCurrentTime(ch.startSeconds);
                  }
                }}
              >
                {ch.title}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Watch Together room join/sync bar */}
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

      {showTrace && (
        <div className="trace-drawer">
          <h4>FallbackTrace</h4>
          {!playback?.trace ? (
            <p className="muted">No playback trace recorded yet.</p>
          ) : (
            <>
              <div className="trace-summary">
                <span>
                  Trace ID: <code>{playback.trace.traceId}</code>
                </span>
                <span>
                  Mode:{" "}
                  <code>
                    {playback.trace.selectedMode ?? "DELIVERY_MODE_UNSPECIFIED"}
                  </code>
                </span>
                <span>
                  Source:{" "}
                  <code>{playback.trace.selectedSourcePluginId || "none"}</code>
                </span>
                {playback.trace.transformWorkerPluginId && (
                  <span>
                    Transform Worker:{" "}
                    <code>{playback.trace.transformWorkerPluginId}</code>
                  </span>
                )}
              </div>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Step</th>
                    <th>Candidate</th>
                    <th>Outcome</th>
                    <th>Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {(playback.trace.decisions ?? []).map((decision, idx) => (
                    <tr key={`${decision.step}-${decision.candidateId}-${idx}`}>
                      <td>
                        <code>{decision.step}</code>
                      </td>
                      <td>
                        <code>{decision.candidateId}</code>
                      </td>
                      <td>
                        <span className={`pill pill-${decision.outcome}`}>
                          {decision.outcome}
                        </span>
                      </td>
                      <td>{decision.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </div>
      )}
    </section>
  );
}
