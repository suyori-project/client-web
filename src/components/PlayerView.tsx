import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type Ref,
} from "react";
import { makeIdempotencyKey, type SuyoriConnectClient } from "../api/connectClient.ts";
import type {
  CanonicalMedia,
  EpisodeMetadata,
  PlaybackPreferences,
  RankedStreamOption,
  ReportPlaybackProgressRequest,
  WatchTogetherRoom,
} from "../api/types.ts";
import { useHudVisibility, usePlayerMediaControls } from "../hooks/usePlayerControls.ts";
import { usePlayerHotkeys } from "../hooks/usePlayerHotkeys.ts";
import { computeBufferedEnd, mapMediaErrorToReason } from "../player/sessionHelpers.ts";
import { usePlaybackSession } from "../player/usePlaybackSession.ts";
import { useSubtitleTrack } from "../player/useSubtitleTrack.ts";
import { formatVideoPlaybackError } from "../player/videoError.ts";
import { findActiveSegment } from "./SkipSegment.tsx";
import { PlayerHudOverlay, type ActivePopover } from "./player/PlayerHudOverlay.tsx";
import { PlayerOverlays } from "./player/PlayerOverlays.tsx";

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
  nextEpisode?: EpisodeMetadata;
  initialOptionId?: string;
  initialAcquireUncached?: boolean;
  launchId?: number;
  externalModalOpen?: boolean;
  startFromBeginning?: boolean;
  resumePositionSeconds?: number;
  mediaReady?: boolean;
  preferences?: PlaybackPreferences;
  onProgress?: (event: ReportPlaybackProgressRequest) => void;
  onSelectEpisode?: (episode: EpisodeMetadata) => void;
  onBack?: () => void;
  onToast?: (text: string) => void;
}

export function PlayerView({
  ref,
  client,
  profileId,
  media,
  episode,
  nextEpisode,
  initialOptionId,
  initialAcquireUncached = false,
  launchId = 0,
  externalModalOpen = false,
  startFromBeginning = false,
  resumePositionSeconds,
  preferences,
  mediaReady = true,
  onProgress,
  onSelectEpisode,
  onBack,
  onToast,
}: PlayerViewProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const lastSubtitleRef = useRef<string>("");
  const latestStartZeroRef = useRef<boolean>(startFromBeginning);
  latestStartZeroRef.current = startFromBeginning;
  const latestResumeRef = useRef<number | undefined>(resumePositionSeconds);
  latestResumeRef.current = resumePositionSeconds;
  const initialStartZeroRef = useRef<boolean>(startFromBeginning);
  const initialResumeRef = useRef<number | undefined>(resumePositionSeconds);
  const initialAutoPlayRef = useRef<boolean>(true);

  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [scrubbing, setScrubbing] = useState(false);
  const [timelineHovering, setTimelineHovering] = useState(false);
  const [activePopover, setActivePopover] = useState<ActivePopover>(null);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [showStats, setShowStats] = useState(false);
  const [localToast, setLocalToast] = useState<string | null>(null);

  const [assStyling, setAssStyling] = useState(true);
  const [subtitleDelay, setSubtitleDelay] = useState(0);
  const [autoNext, setAutoNext] = useState(true);
  const [autoSkipIntro, setAutoSkipIntro] = useState(Boolean(preferences?.autoSkipIntro));
  const [autoSkipOutro, setAutoSkipOutro] = useState(Boolean(preferences?.autoSkipOutro));
  const [upNextDismissed, setUpNextDismissed] = useState(false);

  const [room, setRoom] = useState<WatchTogetherRoom | undefined>();
  const [following, setFollowing] = useState(false);
  const [videoError, setVideoError] = useState<string | null>(null);

  const showTransientToast = useCallback(
    (msg: string) => {
      if (onToast) onToast(msg);
      else {
        setLocalToast(msg);
        window.setTimeout(() => setLocalToast((p) => (p === msg ? null : p)), 3000);
      }
    },
    [onToast],
  );

  const canonicalMediaId = media.ref?.canonicalId ?? "";
  const canonicalEpisodeId = episode?.episodeRef?.canonicalEpisodeId;
  const session = usePlaybackSession(client, {
    profileId,
    canonicalMediaId,
    canonicalEpisodeId,
    initialOptionId,
    initialAcquireUncached,
    mediaReady,
    videoRef,
    onFailover: showTransientToast,
  });
  const { playback, selectedSubtitleId, setSelectedSubtitleId, restart } = session;
  useImperativeHandle(ref, () => ({ stop: session.stop }), [session.stop]);

  const activeSessionId = playback?.primaryStream?.sessionId ?? "";
  const streamUrl = playback?.primaryStream?.streamUrl;

  useEffect(() => {
    initialStartZeroRef.current = latestStartZeroRef.current;
    initialResumeRef.current = latestResumeRef.current;
    initialAutoPlayRef.current = true;
  }, [canonicalMediaId, canonicalEpisodeId, launchId]);

  useEffect(() => {
    if (restart !== "Retry") setVideoError(null);
    setDuration(0);
    setCurrentTime(0);
    setBufferedEnd(0);
    setUpNextDismissed(false);
  }, [streamUrl, restart]);

  useEffect(() => {
    if (selectedSubtitleId) lastSubtitleRef.current = selectedSubtitleId;
  }, [selectedSubtitleId]);

  const selectedTrack = useMemo(
    () => (playback?.subtitles ?? []).find((t) => t.trackId === selectedSubtitleId),
    [playback, selectedSubtitleId],
  );

  const { subtitleBlobUrl, displayedCue, subtitleError, assActive } = useSubtitleTrack(
    client,
    profileId,
    selectedTrack,
    videoRef,
    currentTime,
    playback?.fontUrls,
    { preferPlainText: !assStyling, delaySeconds: subtitleDelay },
  );

  const reportProgress = useCallback(
    (paused: boolean) => {
      if (!activeSessionId || !session.isCurrent(activeSessionId) || !canonicalMediaId || !profileId) return;
      const el = videoRef.current;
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
    [activeSessionId, session.isCurrent, canonicalMediaId, canonicalEpisodeId, onProgress, profileId],
  );

  useEffect(() => {
    if (!activeSessionId) return;
    const timer = window.setInterval(() => {
      const el = videoRef.current;
      if (el && !el.paused && !el.ended) void reportProgress(false);
    }, PROGRESS_HEARTBEAT_MS);
    return () => window.clearInterval(timer);
  }, [activeSessionId, reportProgress]);

  const modalOpen = versionsOpen || externalModalOpen;
  const holdHudOpen =
    !playing || buffering || scrubbing || Boolean(activePopover) ||
    modalOpen || Boolean(restart) || Boolean(session.error) || Boolean(videoError);
  const { hudVisible, revealHud } = useHudVisibility(holdHudOpen);
  const mediaControls = usePlayerMediaControls({
    stageRef, videoRef, duration, restart, setCurrentTime, revealHud,
  });

  const toggleSubtitlesShortcut = useCallback(() => {
    if (selectedSubtitleId) {
      lastSubtitleRef.current = selectedSubtitleId;
      setSelectedSubtitleId("");
      showTransientToast("Subtitles off");
    } else {
      const next = lastSubtitleRef.current || playback?.subtitles?.[0]?.trackId || "";
      if (next) {
        setSelectedSubtitleId(next);
        showTransientToast("Subtitles on");
      }
    }
    revealHud();
  }, [selectedSubtitleId, playback, setSelectedSubtitleId, showTransientToast, revealHud]);

  const handleRoomChange = useCallback(
    (nextRoom: WatchTogetherRoom | undefined, nextFollowing: boolean) => {
      setRoom(nextRoom);
      setFollowing(nextFollowing);
    },
    [],
  );

  usePlayerHotkeys({
    videoRef, playback, currentTime, following,
    volume: mediaControls.volume, muted: mediaControls.muted,
    modalOpen, activePopover, showStats,
    onTogglePlay: mediaControls.togglePlay,
    onSkipBy: mediaControls.skipBy,
    onChangeVolume: mediaControls.changeVolume,
    onToggleMute: mediaControls.toggleMute,
    onToggleFullscreen: mediaControls.toggleFullscreen,
    onToggleSubtitles: toggleSubtitlesShortcut,
    onOpenVersions: () => { setActivePopover(null); setVersionsOpen(true); },
    onToggleStats: () => setShowStats((prev) => !prev),
    onClosePopover: () => setActivePopover(null),
    onCloseStats: () => setShowStats(false),
    onBack,
    onRevealHud: revealHud,
  });

  const pipSupported = typeof document !== "undefined" && Boolean(document.pictureInPictureEnabled);
  const activeSegment = findActiveSegment(playback?.segments, currentTime);
  const inOutro =
    activeSegment?.kind === "MEDIA_SEGMENT_KIND_OUTRO" ||
    activeSegment?.kind === "MEDIA_SEGMENT_KIND_CREDITS";
  const showUpNext =
    Boolean(nextEpisode && onSelectEpisode) &&
    !upNextDismissed &&
    !restart &&
    duration > 0 &&
    (inOutro || (!activeSegment && duration >= 60 && duration - currentTime <= 30));
  const isCaching =
    session.cacheProgress?.state === "CACHE_STATE_QUEUED" ||
    session.cacheProgress?.state === "CACHE_STATE_CACHING";

  const handleSelectOption = (option: RankedStreamOption, restartZero: boolean) => {
    setVersionsOpen(false);
    initialStartZeroRef.current = false;
    initialResumeRef.current = undefined;
    initialAutoPlayRef.current = false;
    const isUncached =
      option.availability === "AVAILABILITY_STATE_UNCACHED_DOWNLOAD_REQUIRED" &&
      option.acquisitionAllowed === true;
    session.selectVersion(option.optionId, isUncached, restartZero);
  };

  const onLoadedMetadata = (el: HTMLVideoElement) => {
    setVideoError(null);
    const dur = Number.isFinite(el.duration) ? el.duration : 0;
    setDuration(dur);
    el.playbackRate = mediaControls.playbackRate;
    mediaControls.readAudioTracks();
    session.resumePlayback(el);
    if (initialStartZeroRef.current) {
      el.currentTime = 0; initialStartZeroRef.current = false; initialResumeRef.current = undefined;
    } else if (initialResumeRef.current && initialResumeRef.current > 10 && el.currentTime < 1 && dur > 0 && initialResumeRef.current < dur - 5) {
      el.currentTime = initialResumeRef.current; initialResumeRef.current = undefined;
    }
    if (initialAutoPlayRef.current && !restart) {
      initialAutoPlayRef.current = false;
      if (el.paused) void el.play().catch(() => {});
    }
  };

  return (
    <section
      ref={stageRef}
      className={`cinema-player${!hudVisible && playing ? " hud-hidden" : ""}`}
      aria-label="Cinema player"
      data-testid="cinema-player"
      data-hud-visible={hudVisible ? "true" : "false"}
      onPointerMove={revealHud}
      onClick={() => { if (!modalOpen) { if (activePopover) setActivePopover(null); else mediaControls.togglePlay(); } }}
      onDoubleClick={(e) => {
        if (modalOpen || (e.target as HTMLElement).closest("button, input, [role='dialog'], [role='menu']")) return;
        if (window.innerWidth < 768) {
          const rect = e.currentTarget.getBoundingClientRect();
          const relX = (e.clientX - rect.left) / rect.width;
          if (relX < 0.33) mediaControls.skipBy(-10); else if (relX > 0.67) mediaControls.skipBy(10); else mediaControls.togglePlay();
        } else mediaControls.toggleFullscreen();
      }}
    >
      <video
        ref={videoRef} data-testid="player-video" className="cinema-video"
        src={streamUrl} crossOrigin="anonymous" hidden={Boolean(restart)} playsInline
        onTimeUpdate={(e) => { setCurrentTime(e.currentTarget.currentTime); setBufferedEnd(computeBufferedEnd(e.currentTarget)); }}
        onProgress={(e) => setBufferedEnd(computeBufferedEnd(e.currentTarget))}
        onLoadedMetadata={(e) => onLoadedMetadata(e.currentTarget)}
        onDurationChange={(e) => { if (Number.isFinite(e.currentTarget.duration)) setDuration(e.currentTarget.duration); }}
        onWaiting={() => setBuffering(true)}
        onCanPlay={() => setBuffering(false)}
        onPlaying={(e) => { setPlaying(true); setBuffering(false); if (!e.currentTarget.paused && !e.currentTarget.ended) reportProgress(false); }}
        onPause={(e) => { setPlaying(false); if (e.currentTarget.paused && !e.currentTarget.ended) reportProgress(true); }}
        onError={(e) => {
          if (!streamUrl || !session.isCurrent(activeSessionId) || session.recoverVideoError()) return;
          const mediaError = e.currentTarget.error;
          void session.failoverStream(mapMediaErrorToReason(mediaError)).then((switched) => {
            if (!switched) { setVideoError(formatVideoPlaybackError(mediaError)); session.finish("Retry"); }
          });
        }}
        onSeeked={(e) => { setCurrentTime(e.currentTarget.currentTime); if (!e.currentTarget.ended) reportProgress(e.currentTarget.paused); }}
        onEnded={(e) => { setPlaying(false); if (e.currentTarget.ended && session.isCurrent(activeSessionId)) { reportProgress(true); session.finish("Replay"); } }}
      >
        {subtitleBlobUrl && selectedTrack && (
          <track key={subtitleBlobUrl} kind="subtitles" default src={subtitleBlobUrl} label={selectedTrack.label || selectedTrack.language} srcLang={selectedTrack.language || "en"} />
        )}
      </video>

      <PlayerHudOverlay
        media={media} episode={episode} nextEpisode={nextEpisode} playback={playback}
        visible={hudVisible} playing={playing} currentTime={currentTime} duration={duration}
        bufferedEnd={bufferedEnd} volume={mediaControls.volume} muted={mediaControls.muted}
        fullscreen={mediaControls.fullscreen} pipSupported={pipSupported}
        activePopover={activePopover} room={room} onBack={onBack}
        onTogglePlay={mediaControls.togglePlay} onSeek={mediaControls.seekTo}
        onSkipBy={mediaControls.skipBy}
        onNextEpisode={nextEpisode && onSelectEpisode ? () => onSelectEpisode(nextEpisode) : undefined}
        onToggleMute={mediaControls.toggleMute} onChangeVolume={mediaControls.changeVolume}
        onOpenVersions={() => { setActivePopover(null); setVersionsOpen(true); }}
        onTogglePopover={(pop) => setActivePopover((p) => (p === pop ? null : pop))}
        onTogglePip={mediaControls.togglePip} onToggleFullscreen={mediaControls.toggleFullscreen}
        onScrubStateChange={setScrubbing} onTimelineHoverChange={setTimelineHovering} onInteract={revealHud}
      />

      <PlayerOverlays
        client={client} profileId={profileId} media={media} episode={episode}
        nextEpisode={nextEpisode} canonicalMediaId={canonicalMediaId}
        canonicalEpisodeId={canonicalEpisodeId} activeSessionId={activeSessionId}
        videoRef={videoRef} session={session}
        mediaReady={mediaReady} buffering={buffering} isCaching={isCaching}
        restart={restart} videoError={videoError} subtitleError={subtitleError}
        displayedCue={displayedCue} localToast={localToast}
        preferences={preferences}
        hudVisible={hudVisible} timelineHovering={timelineHovering} playing={playing} currentTime={currentTime}
        duration={duration} bufferedEnd={bufferedEnd} playbackRate={mediaControls.playbackRate}
        following={following} showUpNext={showUpNext} assActive={assActive}
        assStyling={assStyling} subtitleDelay={subtitleDelay} autoNext={autoNext}
        autoSkipIntro={autoSkipIntro} autoSkipOutro={autoSkipOutro}
        audioTracks={mediaControls.audioTracks} activePopover={activePopover}
        versionsOpen={versionsOpen} externalModalOpen={externalModalOpen} showStats={showStats}
        onChangePlaybackRate={mediaControls.changePlaybackRate}
        onToggleAutoNext={setAutoNext} onToggleAutoSkipIntro={setAutoSkipIntro}
        onToggleAutoSkipOutro={setAutoSkipOutro} onToggleAssStyling={setAssStyling}
        onChangeSubtitleDelay={setSubtitleDelay} onSelectAudioTrack={mediaControls.selectAudioTrack}
        onSelectEpisode={onSelectEpisode} onDismissUpNext={() => setUpNextDismissed(true)}
        onOpenVersions={() => setVersionsOpen(true)} onCloseVersions={() => setVersionsOpen(false)}
        onSelectOption={handleSelectOption} onClosePopover={() => setActivePopover(null)}
        onOpenWatchTogether={() => setActivePopover("watchTogether")}
        onToggleStats={() => setShowStats((prev) => !prev)} onCloseStats={() => setShowStats(false)}
        onRoomChange={handleRoomChange} onToast={showTransientToast}
      />
    </section>
  );
}
