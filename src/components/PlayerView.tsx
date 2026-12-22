import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type Ref,
} from "react";
import {
  makeIdempotencyKey,
  type SuyoriConnectClient,
} from "../api/connectClient.ts";
import type {
  CanonicalMedia,
  EpisodeMetadata,
  PlaybackPreferences,
  ReportPlaybackProgressRequest,
} from "../api/types.ts";
import { usePlaybackSession } from "../player/usePlaybackSession.ts";
import { SkipSegment } from "./SkipSegment.tsx";
import { useSubtitleTrack } from "../player/useSubtitleTrack.ts";
import { formatVideoPlaybackError } from "../player/videoError.ts";
import { formatEpisodeCode } from "./EpisodeList.tsx";
import { FallbackTraceDrawer } from "./FallbackTraceDrawer.tsx";
import { primaryTitle } from "./MediaCard.tsx";
import { WatchTogetherBar } from "./WatchTogetherBar.tsx";
import { PlayerTimeline } from "./PlayerTimeline.tsx";
import { VersionPicker } from "./VersionPicker.tsx";

const PROGRESS_HEARTBEAT_MS = 10_000;

export interface PlayerHandle {
  stop: () => Promise<void>;
}

export interface PlayerViewProps {
  ref?: Ref<PlayerHandle>;
  client: SuyoriConnectClient;
  profileId: string;
  media: CanonicalMedia;
  episode?: EpisodeMetadata;
  initialOptionId?: string;
  startFromBeginning?: boolean;
  resumePositionSeconds?: number;
  mediaReady?: boolean;
  preferences?: PlaybackPreferences;
  onProgress?: (event: ReportPlaybackProgressRequest) => void;
}

export function PlayerView({
  ref,
  client,
  profileId,
  media,
  episode,
  initialOptionId,
  startFromBeginning = false,
  resumePositionSeconds,
  preferences,
  mediaReady = true,
  onProgress,
}: PlayerViewProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [duration, setDuration] = useState(0);

  const [following, setFollowing] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [showTrace, setShowTrace] = useState(false);
  const [videoError, setVideoError] = useState<string | null>(null);

  const canonicalMediaId = media.ref?.canonicalId ?? "";
  const canonicalEpisodeId = episode?.episodeRef?.canonicalEpisodeId;
  const {
    playback,
    selectedSubtitleId,
    setSelectedSubtitleId,
    loading,
    error,
    demuxed,
    selectVersion,
    recoverVideoError,
    resumePlayback,
    isCurrent,
    stop,
    finish,
    restart,
    replay,
  } = usePlaybackSession(client, {
    profileId,
    canonicalMediaId,
    canonicalEpisodeId,
    initialOptionId,
    mediaReady,
    videoRef,
  });
  useImperativeHandle(ref, () => ({ stop }), [stop]);
  const activeSessionId = playback?.primaryStream?.sessionId ?? "";
  const streamUrl = playback?.primaryStream?.streamUrl;

  useEffect(() => {
    if (restart !== "Retry") setVideoError(null);
    setDuration(0);
    setCurrentTime(0);
  }, [streamUrl, restart]);

  const selectedTrack = useMemo(
    () =>
      (playback?.subtitles ?? []).find((t) => t.trackId === selectedSubtitleId),
    [playback, selectedSubtitleId],
  );

  const { subtitleBlobUrl, displayedCue, subtitleError } = useSubtitleTrack(
    client,
    profileId,
    selectedTrack,
    videoRef,
    currentTime,
    playback?.fontUrls,
  );

  const reportProgress = useCallback(
    (paused: boolean) => {
      if (!activeSessionId || !isCurrent(activeSessionId) || !canonicalMediaId || !profileId) return;
      const el = videoRef.current;
      // Switching src can emit pause after the browser has reset the clock.
      if (!el || !el.readyState || !Number.isFinite(el.duration) || el.duration <= 0) return;
      onProgress?.({
        profileId,
        canonicalMediaId,
        canonicalEpisodeId,
        positionSeconds: el.currentTime,
        durationSeconds: el.duration,
        paused,
        playbackSessionId: activeSessionId,
        idempotencyKey: makeIdempotencyKey("progress"),
        recordedAt: new Date().toISOString(),
      });
    },
    [
      activeSessionId,
      isCurrent,
      canonicalMediaId,
      canonicalEpisodeId,
      onProgress,
      profileId,
    ],
  );

  // Periodic 10s progress heartbeat while playing
  useEffect(() => {
    if (!activeSessionId) return;
    const timer = window.setInterval(() => {
      const el = videoRef.current;
      if (el && !el.paused && !el.ended) {
        void reportProgress(false);
      }
    }, PROGRESS_HEARTBEAT_MS);
    return () => window.clearInterval(timer);
  }, [activeSessionId, reportProgress]);

  return (
    <section className="panel player-panel" aria-label="Video player">
      <div className="section-heading">
        <div>
          <h2>
            {primaryTitle(media)}
            {episode ? ` — ${formatEpisodeCode(episode)}` : ""}
          </h2>
          <p className="muted">
            Renderer:{" "}
            <strong data-testid="player-engine">
              {demuxed ? "Matroska · MSE" : "HTML5 <video>"}
            </strong>
          </p>
        </div>
        <div className="button-row">
          {playback?.primaryStream?.deliveryMode && (
            <span className="pill pill-info">
              {playback.primaryStream.deliveryMode.replace(
                "DELIVERY_MODE_",
                "",
              )}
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

      {!mediaReady ? (
        <div
          className="banner banner-info"
          role="status"
          data-testid="player-loading"
        >
          Loading episodes...
        </div>
      ) : loading ? (
        <div
          className="banner banner-info"
          role="status"
          data-testid="player-loading"
        >
          Negotiating stream...
        </div>
      ) : null}
      {error && (
        <div className="banner banner-error" role="alert">
          {error}
        </div>
      )}
      {videoError && (
        <div
          className="banner banner-error"
          role="alert"
          data-testid="video-playback-error"
        >
          {videoError}
        </div>
      )}
      {subtitleError && (
        <div className="banner banner-warn" role="status">
          Subtitle warning: {subtitleError}
        </div>
      )}

      <div className="player-stage">
        <video
          ref={videoRef}
          data-testid="player-video"
          className="video-surface"
          src={streamUrl}
          crossOrigin="anonymous"
          hidden={Boolean(restart)}
          controls
          playsInline
          onTimeUpdate={(e) => {
            setCurrentTime(e.currentTarget.currentTime);
          }}
          onLoadedMetadata={(e) => {
            setVideoError(null);
            setDuration(
              Number.isFinite(e.currentTarget.duration)
                ? e.currentTarget.duration
                : 0,
            );
            resumePlayback(e.currentTarget);
            if (startFromBeginning) e.currentTarget.currentTime = 0;
            else if (resumePositionSeconds && resumePositionSeconds > 10 && e.currentTarget.currentTime < 1 && Number.isFinite(e.currentTarget.duration) && resumePositionSeconds < e.currentTarget.duration - 5) {
              e.currentTarget.currentTime = resumePositionSeconds;
            }
          }}
          onDurationChange={(e) => {
            if (Number.isFinite(e.currentTarget.duration))
              setDuration(e.currentTarget.duration);
          }}
          onError={(e) => {
            if (
              !streamUrl ||
              !isCurrent(activeSessionId) ||
              recoverVideoError()
            )
              return;
            setVideoError(formatVideoPlaybackError(e.currentTarget.error));
            finish("Retry");
          }}
          onSeeked={(e) => {
            setCurrentTime(e.currentTarget.currentTime);
            if (!e.currentTarget.ended) reportProgress(e.currentTarget.paused);
          }}
          onPlaying={(e) => {
            if (!e.currentTarget.paused && !e.currentTarget.ended)
              reportProgress(false);
          }}
          onPause={(e) => {
            if (e.currentTarget.paused && !e.currentTarget.ended)
              reportProgress(true);
          }}
          onEnded={(e) => {
            if (!e.currentTarget.ended || !isCurrent(activeSessionId)) return;
            reportProgress(true);
            finish("Replay");
          }}
        >
          {subtitleBlobUrl && selectedTrack && (
            <track
              key={subtitleBlobUrl}
              kind="subtitles"
              default
              src={subtitleBlobUrl}
              label={selectedTrack.label || selectedTrack.language}
              srcLang={selectedTrack.language || "en"}
            />
          )}
        </video>

        {restart && (
          <button
            type="button"
            className="btn btn-primary player-replay"
            data-testid="player-replay"
            disabled={loading}
            onClick={replay}
          >
            {restart}
          </button>
        )}

        {displayedCue && (
          <div
            className="subtitle-cue-banner"
            data-testid="active-subtitle-cue"
            aria-live="polite"
          >
            {displayedCue}
          </div>
        )}

        {!following && playback?.segments && (
          <SkipSegment
            key={activeSessionId}
            videoRef={videoRef}
            segments={playback.segments}
            preferences={preferences}
            currentTime={currentTime}
          />
        )}
      </div>

      {duration > 0 && playback && (
        <PlayerTimeline
          duration={duration}
          currentTime={currentTime}
          chapters={playback.chapters}
          trickplay={playback.trickplay}
          onSeek={(time) => {
            if (videoRef.current) videoRef.current.currentTime = time;
          }}
        />
      )}

      <div className="player-controls-row">
        <label className="field inline-field">
          <span>Subtitle Track</span>
          <select
            data-testid="subtitle-select"
            value={selectedSubtitleId}
            onChange={(e) => setSelectedSubtitleId(e.target.value)}
          >
            <option value="">Off</option>
            {(playback?.subtitles ?? []).map((track) => (
              <option key={track.trackId} value={track.trackId}>
                {track.label} ({track.language} ·{" "}
                {(track.format || "text").toUpperCase()})
              </option>
            ))}
          </select>
        </label>

        {playback && (
          <VersionPicker
            key={JSON.stringify([
              profileId,
              canonicalMediaId,
              canonicalEpisodeId,
            ])}
            playback={playback}
            disabled={loading}
            onChoose={selectVersion}
          />
        )}
      </div>

      {activeSessionId && (
        <WatchTogetherBar
          key={[profileId, canonicalMediaId, canonicalEpisodeId].join(":")}
          client={client}
          profileId={profileId}
          canonicalMediaId={canonicalMediaId}
          canonicalEpisodeId={canonicalEpisodeId}
          videoRef={videoRef}
          onFollowing={setFollowing}
        />
      )}

      {showTrace && <FallbackTraceDrawer trace={playback?.trace} />}
    </section>
  );
}
