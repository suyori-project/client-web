import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  makeIdempotencyKey,
  type SuyoriConnectClient,
} from "../api/connectClient.ts";
import type {
  CanonicalMedia,
  EpisodeMetadata,
  MediaSegment,
  ResolvePlaybackResponse,
} from "../api/types.ts";
import {
  probeBrowserCapabilities,
  type BrowserCapabilityResult,
} from "../player/capabilities.ts";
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
  onAutoMarkedWatched?: () => void;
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
  mediaReady = true,
  onAutoMarkedWatched,
}: PlayerViewProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const currentTimeRef = useRef(0);
  const durationRef = useRef(0);
  const onAutoMarkedWatchedRef = useRef(onAutoMarkedWatched);
  onAutoMarkedWatchedRef.current = onAutoMarkedWatched;

  const [capResult, setCapResult] = useState<BrowserCapabilityResult | null>(
    null,
  );
  const [playback, setPlayback] = useState<ResolvePlaybackResponse | null>(null);
  const [selectedSubtitleId, setSelectedSubtitleId] = useState<string>("");
  const [currentTime, setCurrentTime] = useState(0);
  const [showTrace, setShowTrace] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [videoError, setVideoError] = useState<string | null>(null);

  const canonicalMediaId = media.ref?.canonicalId ?? "";
  const canonicalEpisodeId = episode?.episodeRef?.canonicalEpisodeId;
  const activeSessionId = playback?.primaryStream?.sessionId ?? "";
  const streamUrl = playback?.primaryStream?.streamUrl;

  useEffect(() => {
    setVideoError(null);
  }, [streamUrl]);

  // Probe real HTML5 <video> capabilities on mount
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

  // Resolve playback whenever media detail is ready and capabilities, profile,
  // media, or episode changes
  useEffect(() => {
    if (!mediaReady) {
      setPlayback(null);
      setSelectedSubtitleId("");
      setLoading(false);
      setError(null);
      setVideoError(null);
      currentTimeRef.current = 0;
      durationRef.current = 0;
      setCurrentTime(0);
      return;
    }
    if (!capResult || !profileId || !canonicalMediaId) return;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    setVideoError(null);
    currentTimeRef.current = 0;
    durationRef.current = 0;
    setCurrentTime(0);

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
          setPlayback(null);
          setSelectedSubtitleId("");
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
  }, [
    client,
    capResult,
    profileId,
    canonicalMediaId,
    canonicalEpisodeId,
    mediaReady,
  ]);

  // Release playback session on episode switch, media switch, or unmount
  useEffect(() => {
    if (!activeSessionId || !profileId) return;
    return () => {
      void client.playback
        .stopPlaybackSession({
          profileId,
          playbackSessionId: activeSessionId,
        })
        .catch(() => {
          // Best-effort cleanup on unmount or episode switch.
        });
    };
  }, [client, profileId, activeSessionId]);

  const selectedTrack = useMemo(
    () =>
      (playback?.subtitles ?? []).find(
        (t) => t.trackId === selectedSubtitleId,
      ),
    [playback, selectedSubtitleId],
  );

  const { subtitleBlobUrl, displayedCue, subtitleError } = useSubtitleTrack(
    client,
    profileId,
    selectedTrack,
    videoRef,
    currentTime,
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
    [
      activeSessionId,
      canonicalMediaId,
      canonicalEpisodeId,
      client,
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

  const activeSegment = useMemo(() => {
    const segments = playback?.segments ?? [];
    return segments.find(
      (seg) => currentTime >= seg.startSeconds && currentTime < seg.endSeconds,
    );
  }, [playback, currentTime]);

  function handleSkipSegment(segment: MediaSegment) {
    if (videoRef.current) {
      videoRef.current.currentTime = segment.endSeconds;
      setCurrentTime(segment.endSeconds);
    }
  }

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
          <span>Subtitle Track</span>
          <select
            data-testid="subtitle-select"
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

      <WatchTogetherBar
        client={client}
        profileId={profileId}
        canonicalMediaId={canonicalMediaId}
        canonicalEpisodeId={canonicalEpisodeId}
        videoRef={videoRef}
        currentTime={currentTime}
      />

      {showTrace && <FallbackTraceDrawer trace={playback?.trace} />}
    </section>
  );
}
