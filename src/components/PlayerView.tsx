import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  makeIdempotencyKey,
  type SuyoriConnectClient,
} from "../api/connectClient.ts";
import type {
  CanonicalMedia,
  EpisodeMetadata,
  PlaybackPreferences,
} from "../api/types.ts";
import { usePlaybackSession } from "../player/usePlaybackSession.ts";
import { SkipSegment } from "./SkipSegment.tsx";
import { useSubtitleTrack } from "../player/useSubtitleTrack.ts";
import { formatVideoPlaybackError } from "../player/videoError.ts";
import { formatEpisodeCode } from "./EpisodeList.tsx";
import { FallbackTraceDrawer } from "./FallbackTraceDrawer.tsx";
import { primaryTitle } from "./HomeView.tsx";
import { WatchTogetherBar } from "./WatchTogetherBar.tsx";

const PROGRESS_HEARTBEAT_MS = 10_000;

export interface PlayerViewProps {
  client: SuyoriConnectClient;
  profileId: string;
  media: CanonicalMedia;
  episode?: EpisodeMetadata;
  mediaReady?: boolean;
  preferences?: PlaybackPreferences;
  onAutoMarkedWatched?: () => void;
}

export function PlayerView({
  client,
  profileId,
  media,
  episode,
  preferences,
  mediaReady = true,
  onAutoMarkedWatched,
}: PlayerViewProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const currentTimeRef = useRef(0);
  const durationRef = useRef(0);
  const onAutoMarkedWatchedRef = useRef(onAutoMarkedWatched);
  onAutoMarkedWatchedRef.current = onAutoMarkedWatched;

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
  } = usePlaybackSession(client, {
    profileId,
    canonicalMediaId,
    canonicalEpisodeId,
    mediaReady,
  });
  const activeSessionId = playback?.primaryStream?.sessionId ?? "";
  const streamUrl = playback?.primaryStream?.streamUrl;

  useEffect(() => {
    setVideoError(null);
    currentTimeRef.current = 0;
    durationRef.current = 0;
    setCurrentTime(0);
  }, [streamUrl]);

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
    async (paused: boolean) => {
      if (!activeSessionId || !canonicalMediaId || !profileId) return;
      const el = videoRef.current;
      const pos = el?.currentTime ?? currentTimeRef.current;
      const dur =
        el && Number.isFinite(el.duration) && el.duration > 0
          ? el.duration
          : durationRef.current;
      try {
        const res = await client.playback.reportPlaybackProgress({
          profileId,
          canonicalMediaId,
          canonicalEpisodeId,
          positionSeconds: pos,
          durationSeconds: dur || 0,
          paused,
          playbackSessionId: activeSessionId,
          idempotencyKey: makeIdempotencyKey("progress"),
          recordedAt: new Date().toISOString(),
        });
        if (res.autoMarkedWatched) {
          onAutoMarkedWatchedRef.current?.();
        }
      } catch {
        // Non-fatal telemetry error; next heartbeat or lifecycle event will retry.
      }
    },
    [activeSessionId, canonicalMediaId, canonicalEpisodeId, client, profileId],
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
            Renderer: <strong>HTML5 &lt;video&gt;</strong>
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
          controls
          playsInline
          onTimeUpdate={(e) => {
            currentTimeRef.current = e.currentTarget.currentTime;
            setCurrentTime(e.currentTarget.currentTime);
          }}
          onLoadedMetadata={(e) => {
            setVideoError(null);
            durationRef.current = Number.isFinite(e.currentTarget.duration)
              ? e.currentTarget.duration
              : 0;
          }}
          onError={(e) => {
            if (!streamUrl) return;
            setVideoError(formatVideoPlaybackError(e.currentTarget.error));
          }}
          onSeeked={(e) => {
            currentTimeRef.current = e.currentTarget.currentTime;
            setCurrentTime(e.currentTarget.currentTime);
            void reportProgress(e.currentTarget.paused);
          }}
          onPause={() => void reportProgress(true)}
          onEnded={() => void reportProgress(true)}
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
