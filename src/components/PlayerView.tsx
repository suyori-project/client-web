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
  ChapterMark,
  EpisodeMetadata,
  PlaybackPreferences,
  RankedStreamOption,
  ReportPlaybackProgressRequest,
  ResolvePlaybackResponse,
  SubtitleTrack,
  WatchTogetherRoom,
} from "../api/types.ts";
import {
  useHudVisibility,
  usePlayerMediaControls,
} from "../hooks/usePlayerControls.ts";
import { usePlayerHotkeys } from "../hooks/usePlayerHotkeys.ts";
import {
  computeBufferedEnd,
  mapMediaErrorToReason,
} from "../player/sessionHelpers.ts";
import { usePlaybackSession } from "../player/usePlaybackSession.ts";
import { useSubtitleTrack } from "../player/useSubtitleTrack.ts";
import { formatVideoPlaybackError } from "../player/videoError.ts";
import {
  SHADER_PRESETS,
  type ShaderPresetId,
} from "../player/webgpu/types.ts";
import { useWebGpuPlayback } from "../player/webgpu/useWebGpuPlayback.ts";
import { findActiveSegment } from "./SkipSegment.tsx";
import {
  PlayerHudOverlay,
  type ActivePopover,
} from "./player/PlayerHudOverlay.tsx";
import { PlayerOverlays } from "./player/PlayerOverlays.tsx";

const PROGRESS_HEARTBEAT_MS = 10_000;
const SHADER_STORAGE_KEY = "suyori.player.shaderPreset";
const HDR_OUTPUT_STORAGE_KEY = "suyori.player.hdrOutput";

function readSavedShaderPreset(): ShaderPresetId {
  try {
    const raw = window.localStorage.getItem(SHADER_STORAGE_KEY);
    if (SHADER_PRESETS.some((p) => p.id === raw)) return raw as ShaderPresetId;
  } catch {
    // Ignore storage access errors in restricted contexts.
  }
  return "off";
}

function readSavedHdrOutput(): boolean {
  try {
    const raw = window.localStorage.getItem(HDR_OUTPUT_STORAGE_KEY);
    if (raw === "false") return false;
  } catch {
    // Ignore storage access errors.
  }
  return true;
}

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
  const [autoSkipIntro, setAutoSkipIntro] = useState(
    Boolean(preferences?.autoSkipIntro),
  );
  const [autoSkipOutro, setAutoSkipOutro] = useState(
    Boolean(preferences?.autoSkipOutro),
  );
  const [shaderPreset, setShaderPreset] = useState<ShaderPresetId>(
    readSavedShaderPreset,
  );
  const [hdrOutput, setHdrOutput] = useState<boolean>(readSavedHdrOutput);
  const [upNextDismissed, setUpNextDismissed] = useState(false);
  const [webgpuExtras, setWebgpuExtras] = useState<{
    subtitles: SubtitleTrack[];
    chapters: ChapterMark[];
  }>({ subtitles: [], chapters: [] });

  const [room, setRoom] = useState<WatchTogetherRoom | undefined>();
  const [following, setFollowing] = useState(false);
  const [videoError, setVideoError] = useState<string | null>(null);

  const showTransientToast = useCallback(
    (msg: string) => {
      if (onToast) onToast(msg);
      else {
        setLocalToast(msg);
        window.setTimeout(
          () => setLocalToast((p) => (p === msg ? null : p)),
          3000,
        );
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
  const {
    playback,
    engineMode,
    selectedSubtitleId,
    setSelectedSubtitleId,
    restart,
  } = session;
  useImperativeHandle(ref, () => ({ stop: session.stop }), [session.stop]);

  const activeSessionId = playback?.primaryStream?.sessionId ?? "";
  const streamUrl = playback?.primaryStream?.streamUrl;
  const isWebGpuMode = engineMode === "webgpu" && Boolean(streamUrl) && !restart;

  const effectivePlayback = useMemo<ResolvePlaybackResponse | null>(() => {
    if (!playback) return null;
    if (
      webgpuExtras.subtitles.length === 0 &&
      webgpuExtras.chapters.length === 0
    ) {
      return playback;
    }
    return {
      ...playback,
      subtitles: [...webgpuExtras.subtitles, ...(playback.subtitles ?? [])],
      chapters: webgpuExtras.chapters.length
        ? webgpuExtras.chapters
        : playback.chapters,
    };
  }, [playback, webgpuExtras]);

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
    setWebgpuExtras({ subtitles: [], chapters: [] });
  }, [streamUrl, restart]);

  useEffect(() => {
    if (selectedSubtitleId) lastSubtitleRef.current = selectedSubtitleId;
  }, [selectedSubtitleId]);

  const modalOpen = versionsOpen || externalModalOpen;
  const holdHudOpen =
    !playing ||
    buffering ||
    scrubbing ||
    Boolean(activePopover) ||
    modalOpen ||
    Boolean(restart) ||
    Boolean(session.error) ||
    Boolean(videoError);
  const { hudVisible, revealHud } = useHudVisibility(holdHudOpen);
  const mediaControls = usePlayerMediaControls({
    stageRef,
    videoRef,
    duration,
    restart,
    setCurrentTime,
    revealHud,
  });

  const webgpuStartSeconds = initialStartZeroRef.current
    ? 0
    : initialResumeRef.current && initialResumeRef.current > 10
      ? initialResumeRef.current
      : 0;

  const handleWebGpuFallback = useCallback(
    (reason: string, atSeconds: number) => {
      session.fallbackFromWebGpu(reason, atSeconds);
    },
    [session.fallbackFromWebGpu],
  );

  const handleWebGpuState = useCallback(
    (nextState: "loading" | "playing" | "paused" | "waiting" | "ended") => {
      setBuffering(nextState === "loading" || nextState === "waiting");
      setPlaying(nextState === "playing");
    },
    [],
  );

  const handleWebGpuExtras = useCallback(
    (extras: { subtitles: SubtitleTrack[]; chapters: ChapterMark[] }) => {
      setWebgpuExtras(extras);
      if (extras.subtitles.length > 0) {
        setSelectedSubtitleId((prev) => prev || extras.subtitles[0]!.trackId);
      }
    },
    [setSelectedSubtitleId],
  );

  const reportProgressRef = useRef<(paused: boolean) => void>(() => {});

  const handleWebGpuEnded = useCallback(() => {
    setPlaying(false);
    if (session.isCurrent(activeSessionId)) {
      reportProgressRef.current(true);
      session.finish("Replay");
    }
  }, [activeSessionId, session.isCurrent, session.finish]);

  const parsedSizeBytes = playback?.primaryStream?.sizeBytes
    ? Number(playback.primaryStream.sizeBytes)
    : undefined;

  const webgpu = useWebGpuPlayback({
    enabled: isWebGpuMode,
    streamUrl,
    container: playback?.primaryStream?.container,
    sizeBytes: parsedSizeBytes,
    startSeconds: webgpuStartSeconds,
    volume: mediaControls.volume,
    muted: mediaControls.muted,
    playbackRate: mediaControls.playbackRate,
    shaderPreset,
    hdrOutput,
    showStats,
    stageRef,
    videoRef,
    onFallback: handleWebGpuFallback,
    onStateChange: handleWebGpuState,
    onTimeUpdate: setCurrentTime,
    onDurationChange: setDuration,
    onEnded: handleWebGpuEnded,
    onExtrasLoaded: handleWebGpuExtras,
  });

  const externalSubtitleClock = useMemo(
    () =>
      isWebGpuMode
        ? {
            getTimeSeconds: webgpu.getCurrentTime,
            getVideoSize: webgpu.getVideoSize,
            subscribeTime: webgpu.subscribeTime,
          }
        : undefined,
    [
      isWebGpuMode,
      webgpu.getCurrentTime,
      webgpu.getVideoSize,
      webgpu.subscribeTime,
    ],
  );

  const selectedTrack = useMemo(
    () =>
      (effectivePlayback?.subtitles ?? []).find(
        (t) => t.trackId === selectedSubtitleId,
      ),
    [effectivePlayback, selectedSubtitleId],
  );

  const {
    subtitleBlobUrl,
    displayedCue,
    subtitleError,
    assActive,
    pgsActive,
  } = useSubtitleTrack(
    client,
    profileId,
    selectedTrack,
    videoRef,
    currentTime,
    effectivePlayback?.fontUrls,
    {
      preferPlainText: !assStyling,
      delaySeconds: subtitleDelay,
      externalClock: externalSubtitleClock,
    },
  );

  const reportProgress = useCallback(
    (paused: boolean) => {
      if (
        !activeSessionId ||
        !session.isCurrent(activeSessionId) ||
        !canonicalMediaId ||
        !profileId
      ) {
        return;
      }
      let pos = 0;
      let dur = 0;
      if (isWebGpuMode && webgpu.active) {
        pos = webgpu.getCurrentTime();
        dur = webgpu.getDuration();
      } else {
        const el = videoRef.current;
        if (!el || !el.readyState) return;
        pos = el.currentTime;
        dur = el.duration;
      }
      if (!Number.isFinite(dur) || dur <= 0) return;
      onProgress?.({
        profileId,
        canonicalMediaId,
        canonicalEpisodeId,
        positionSeconds: pos,
        durationSeconds: dur,
        paused,
        playbackSessionId: activeSessionId,
        idempotencyKey: makeIdempotencyKey("progress"),
        recordedAt: new Date().toISOString(),
      });
    },
    [
      activeSessionId,
      session.isCurrent,
      canonicalMediaId,
      canonicalEpisodeId,
      onProgress,
      profileId,
      isWebGpuMode,
      webgpu.active,
      webgpu.getCurrentTime,
      webgpu.getDuration,
    ],
  );
  reportProgressRef.current = reportProgress;

  useEffect(() => {
    if (!activeSessionId) return;
    const timer = window.setInterval(() => {
      if (isWebGpuMode && webgpu.active) {
        if (!webgpu.isPaused()) void reportProgress(false);
        return;
      }
      const el = videoRef.current;
      if (el && !el.paused && !el.ended) void reportProgress(false);
    }, PROGRESS_HEARTBEAT_MS);
    return () => window.clearInterval(timer);
  }, [
    activeSessionId,
    reportProgress,
    isWebGpuMode,
    webgpu.active,
    webgpu.isPaused,
  ]);

  const handleTogglePlay = useCallback(() => {
    if (isWebGpuMode) {
      webgpu.togglePlay();
      revealHud();
      return;
    }
    mediaControls.togglePlay();
  }, [isWebGpuMode, webgpu.togglePlay, mediaControls.togglePlay, revealHud]);

  const handleSeek = useCallback(
    (time: number) => {
      if (isWebGpuMode) {
        webgpu.seek(time);
        revealHud();
        return;
      }
      mediaControls.seekTo(time);
    },
    [isWebGpuMode, webgpu.seek, mediaControls.seekTo, revealHud],
  );

  const handleSkipBy = useCallback(
    (delta: number) => {
      if (isWebGpuMode) {
        webgpu.seek(webgpu.getCurrentTime() + delta);
        revealHud();
        return;
      }
      mediaControls.skipBy(delta);
    },
    [
      isWebGpuMode,
      webgpu.seek,
      webgpu.getCurrentTime,
      mediaControls.skipBy,
      revealHud,
    ],
  );

  const handleChangeVolume = useCallback(
    (vol: number) => {
      mediaControls.changeVolume(vol);
      if (isWebGpuMode) {
        webgpu.setVolume(vol);
        webgpu.setMuted(vol === 0);
      }
    },
    [mediaControls.changeVolume, isWebGpuMode, webgpu.setVolume, webgpu.setMuted],
  );

  const handleToggleMute = useCallback(() => {
    const nextMuted = !mediaControls.muted;
    mediaControls.toggleMute();
    if (isWebGpuMode) webgpu.setMuted(nextMuted);
  }, [mediaControls.muted, mediaControls.toggleMute, isWebGpuMode, webgpu.setMuted]);

  const handleChangePlaybackRate = useCallback(
    (rate: number) => {
      mediaControls.changePlaybackRate(rate);
      if (isWebGpuMode) webgpu.setRate(rate);
    },
    [mediaControls.changePlaybackRate, isWebGpuMode, webgpu.setRate],
  );

  const handleSelectAudioTrack = useCallback(
    (id: string) => {
      if (isWebGpuMode) {
        webgpu.selectAudioTrack(id);
        return;
      }
      mediaControls.selectAudioTrack(id);
    },
    [isWebGpuMode, webgpu.selectAudioTrack, mediaControls.selectAudioTrack],
  );

  const handleChangeShaderPreset = useCallback((preset: ShaderPresetId) => {
    setShaderPreset(preset);
    try {
      window.localStorage.setItem(SHADER_STORAGE_KEY, preset);
    } catch {
      // Ignore storage errors.
    }
  }, []);

  const handleToggleHdrOutput = useCallback((enabled: boolean) => {
    setHdrOutput(enabled);
    try {
      window.localStorage.setItem(HDR_OUTPUT_STORAGE_KEY, String(enabled));
    } catch {
      // Ignore storage errors.
    }
  }, []);

  const toggleSubtitlesShortcut = useCallback(() => {
    if (selectedSubtitleId) {
      lastSubtitleRef.current = selectedSubtitleId;
      setSelectedSubtitleId("");
      showTransientToast("Subtitles off");
    } else {
      const next =
        lastSubtitleRef.current ||
        effectivePlayback?.subtitles?.[0]?.trackId ||
        "";
      if (next) {
        setSelectedSubtitleId(next);
        showTransientToast("Subtitles on");
      }
    }
    revealHud();
  }, [
    selectedSubtitleId,
    effectivePlayback,
    setSelectedSubtitleId,
    showTransientToast,
    revealHud,
  ]);

  const handleRoomChange = useCallback(
    (nextRoom: WatchTogetherRoom | undefined, nextFollowing: boolean) => {
      setRoom(nextRoom);
      setFollowing(nextFollowing);
    },
    [],
  );

  usePlayerHotkeys({
    videoRef,
    playback: effectivePlayback,
    currentTime,
    following,
    volume: mediaControls.volume,
    muted: mediaControls.muted,
    modalOpen,
    activePopover,
    showStats,
    onTogglePlay: handleTogglePlay,
    onSkipBy: handleSkipBy,
    onChangeVolume: handleChangeVolume,
    onToggleMute: handleToggleMute,
    onToggleFullscreen: mediaControls.toggleFullscreen,
    onToggleSubtitles: toggleSubtitlesShortcut,
    onOpenVersions: () => {
      setActivePopover(null);
      setVersionsOpen(true);
    },
    onToggleStats: () => setShowStats((prev) => !prev),
    onClosePopover: () => setActivePopover(null),
    onCloseStats: () => setShowStats(false),
    onBack,
    onRevealHud: revealHud,
  });

  const pipSupported =
    typeof document !== "undefined" && Boolean(document.pictureInPictureEnabled);
  const activeSegment = findActiveSegment(
    effectivePlayback?.segments,
    currentTime,
  );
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

  const handleSelectOption = (
    option: RankedStreamOption,
    restartZero: boolean,
  ) => {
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
    if (isWebGpuMode) return;
    setVideoError(null);
    const dur = Number.isFinite(el.duration) ? el.duration : 0;
    setDuration(dur);
    el.playbackRate = mediaControls.playbackRate;
    mediaControls.readAudioTracks();
    session.resumePlayback(el);
    if (initialStartZeroRef.current) {
      el.currentTime = 0;
      initialStartZeroRef.current = false;
      initialResumeRef.current = undefined;
    } else if (
      initialResumeRef.current &&
      initialResumeRef.current > 10 &&
      el.currentTime < 1 &&
      dur > 0 &&
      initialResumeRef.current < dur - 5
    ) {
      el.currentTime = initialResumeRef.current;
      initialResumeRef.current = undefined;
    }
    if (initialAutoPlayRef.current && !restart) {
      initialAutoPlayRef.current = false;
      if (el.paused) void el.play().catch(() => {});
    }
  };

  const activeAudioTracks = isWebGpuMode
    ? webgpu.audioTracks
    : mediaControls.audioTracks;

  return (
    <section
      ref={stageRef}
      className={`cinema-player${!hudVisible && playing ? " hud-hidden" : ""}`}
      aria-label="Cinema player"
      data-testid="cinema-player"
      data-engine={engineMode}
      data-webgpu-route={webgpu.route ?? ""}
      data-hud-visible={hudVisible ? "true" : "false"}
      onPointerMove={revealHud}
      onClick={() => {
        if (!modalOpen) {
          if (activePopover) setActivePopover(null);
          else handleTogglePlay();
        }
      }}
      onDoubleClick={(e) => {
        if (
          modalOpen ||
          (e.target as HTMLElement).closest(
            "button, input, select, [role='dialog'], [role='menu']",
          )
        )
          return;
        if (window.innerWidth < 768) {
          const rect = e.currentTarget.getBoundingClientRect();
          const relX = (e.clientX - rect.left) / rect.width;
          if (relX < 0.33) handleSkipBy(-10);
          else if (relX > 0.67) handleSkipBy(10);
          else handleTogglePlay();
        } else mediaControls.toggleFullscreen();
      }}
    >
      <video
        ref={videoRef}
        data-testid="player-video"
        className="cinema-video"
        src={isWebGpuMode ? undefined : streamUrl}
        crossOrigin="anonymous"
        hidden={Boolean(restart) && !isWebGpuMode}
        style={isWebGpuMode ? { visibility: "hidden" } : undefined}
        playsInline
        onTimeUpdate={(e) => {
          if (isWebGpuMode) return;
          setCurrentTime(e.currentTarget.currentTime);
          setBufferedEnd(computeBufferedEnd(e.currentTarget));
        }}
        onProgress={(e) => {
          if (!isWebGpuMode) setBufferedEnd(computeBufferedEnd(e.currentTarget));
        }}
        onLoadedMetadata={(e) => onLoadedMetadata(e.currentTarget)}
        onDurationChange={(e) => {
          if (!isWebGpuMode && Number.isFinite(e.currentTarget.duration)) {
            setDuration(e.currentTarget.duration);
          }
        }}
        onWaiting={() => {
          if (!isWebGpuMode) setBuffering(true);
        }}
        onCanPlay={() => {
          if (!isWebGpuMode) setBuffering(false);
        }}
        onPlaying={(e) => {
          if (isWebGpuMode) return;
          setPlaying(true);
          setBuffering(false);
          if (!e.currentTarget.paused && !e.currentTarget.ended) {
            reportProgress(false);
          }
        }}
        onPause={(e) => {
          if (isWebGpuMode) return;
          setPlaying(false);
          if (e.currentTarget.paused && !e.currentTarget.ended) {
            reportProgress(true);
          }
        }}
        onError={(e) => {
          if (
            isWebGpuMode ||
            !streamUrl ||
            !session.isCurrent(activeSessionId) ||
            session.recoverVideoError()
          ) {
            return;
          }
          const mediaError = e.currentTarget.error;
          void session
            .failoverStream(mapMediaErrorToReason(mediaError))
            .then((switched) => {
              if (!switched) {
                setVideoError(formatVideoPlaybackError(mediaError));
                session.finish("Retry");
              }
            });
        }}
        onSeeked={(e) => {
          if (isWebGpuMode) return;
          setCurrentTime(e.currentTarget.currentTime);
          if (!e.currentTarget.ended) reportProgress(e.currentTarget.paused);
        }}
        onEnded={(e) => {
          if (isWebGpuMode) return;
          setPlaying(false);
          if (e.currentTarget.ended && session.isCurrent(activeSessionId)) {
            reportProgress(true);
            session.finish("Replay");
          }
        }}
      >
        {!isWebGpuMode && subtitleBlobUrl && selectedTrack && (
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

      <PlayerHudOverlay
        media={media}
        episode={episode}
        nextEpisode={nextEpisode}
        playback={effectivePlayback}
        visible={hudVisible}
        playing={playing}
        currentTime={currentTime}
        duration={duration}
        bufferedEnd={bufferedEnd}
        volume={mediaControls.volume}
        muted={mediaControls.muted}
        fullscreen={mediaControls.fullscreen}
        pipSupported={pipSupported}
        activePopover={activePopover}
        room={room}
        onBack={onBack}
        onTogglePlay={handleTogglePlay}
        onSeek={handleSeek}
        onSkipBy={handleSkipBy}
        onNextEpisode={
          nextEpisode && onSelectEpisode
            ? () => onSelectEpisode(nextEpisode)
            : undefined
        }
        onToggleMute={handleToggleMute}
        onChangeVolume={handleChangeVolume}
        onOpenVersions={() => {
          setActivePopover(null);
          setVersionsOpen(true);
        }}
        onTogglePopover={(pop) =>
          setActivePopover((p) => (p === pop ? null : pop))
        }
        onTogglePip={mediaControls.togglePip}
        onToggleFullscreen={mediaControls.toggleFullscreen}
        onScrubStateChange={setScrubbing}
        onTimelineHoverChange={setTimelineHovering}
        onInteract={revealHud}
      />

      <PlayerOverlays
        client={client}
        profileId={profileId}
        media={media}
        episode={episode}
        nextEpisode={nextEpisode}
        canonicalMediaId={canonicalMediaId}
        canonicalEpisodeId={canonicalEpisodeId}
        activeSessionId={activeSessionId}
        videoRef={videoRef}
        session={session}
        effectivePlayback={effectivePlayback}
        engineMode={engineMode}
        webgpuRoute={webgpu.route}
        webgpuStats={webgpu.stats}
        shaderPreset={shaderPreset}
        shaderLoading={webgpu.shaderLoading}
        hdrDisplaySupported={session.hdrDisplaySupported}
        hdrOutput={hdrOutput}
        mediaReady={mediaReady}
        buffering={buffering}
        isCaching={isCaching}
        restart={restart}
        videoError={videoError}
        subtitleError={subtitleError}
        displayedCue={displayedCue}
        localToast={localToast}
        preferences={preferences}
        hudVisible={hudVisible}
        timelineHovering={timelineHovering}
        playing={playing}
        currentTime={currentTime}
        duration={duration}
        bufferedEnd={bufferedEnd}
        playbackRate={mediaControls.playbackRate}
        following={following}
        showUpNext={showUpNext}
        assActive={assActive}
        pgsActive={pgsActive}
        assStyling={assStyling}
        subtitleDelay={subtitleDelay}
        autoNext={autoNext}
        autoSkipIntro={autoSkipIntro}
        autoSkipOutro={autoSkipOutro}
        audioTracks={activeAudioTracks}
        activePopover={activePopover}
        versionsOpen={versionsOpen}
        externalModalOpen={externalModalOpen}
        showStats={showStats}
        onChangePlaybackRate={handleChangePlaybackRate}
        onChangeShaderPreset={handleChangeShaderPreset}
        onToggleHdrOutput={handleToggleHdrOutput}
        onToggleAutoNext={setAutoNext}
        onToggleAutoSkipIntro={setAutoSkipIntro}
        onToggleAutoSkipOutro={setAutoSkipOutro}
        onToggleAssStyling={setAssStyling}
        onChangeSubtitleDelay={setSubtitleDelay}
        onSelectAudioTrack={handleSelectAudioTrack}
        onSelectEpisode={onSelectEpisode}
        onDismissUpNext={() => setUpNextDismissed(true)}
        onOpenVersions={() => setVersionsOpen(true)}
        onCloseVersions={() => setVersionsOpen(false)}
        onSelectOption={handleSelectOption}
        onClosePopover={() => setActivePopover(null)}
        onOpenWatchTogether={() => setActivePopover("watchTogether")}
        onToggleStats={() => setShowStats((prev) => !prev)}
        onCloseStats={() => setShowStats(false)}
        onRoomChange={handleRoomChange}
        onToast={showTransientToast}
      />
    </section>
  );
}
