import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type Ref,
} from "react";
import type { SuyoriConnectClient } from "../api/connectClient.ts";
import type {
  CanonicalMedia,
  EpisodeMetadata,
  PlaybackPreferences,
  RankedStreamOption,
  ReportPlaybackProgressRequest,
  WatchTogetherRoom,
} from "../api/types.ts";
import { useFullscreen, useHudVisibility } from "../hooks/usePlayerControls.ts";
import { usePlayerHotkeys } from "../hooks/usePlayerHotkeys.ts";
import { preloadHlsModule } from "../player/engine/hlsAdapter.ts";
import { PlayerSurface } from "../player/engine/PlayerSurface.tsx";
import { useMediaSession } from "../player/useMediaSession.ts";
import { usePlayerController } from "../player/usePlayerController.ts";
import { useStageGestures } from "../player/useStageGestures.ts";
import { findActiveSegment } from "./SkipSegment.tsx";
import {
  PlayerHudOverlay,
  type ActivePopover,
} from "./player/PlayerHudOverlay.tsx";
import { PlayerOverlays } from "./player/PlayerOverlays.tsx";
import { StageGestureOverlays } from "./player/StageGestureOverlays.tsx";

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
  const stageRef = useRef<HTMLElement | null>(null);
  const [scrubbing, setScrubbing] = useState(false);
  const [timelineHovering, setTimelineHovering] = useState(false);
  const [activePopover, setActivePopover] = useState<ActivePopover>(null);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [showStats, setShowStats] = useState(false);
  const [room, setRoom] = useState<WatchTogetherRoom | undefined>();
  const [following, setFollowing] = useState(false);

  useEffect(() => {
    void preloadHlsModule();
    if (typeof document === "undefined") return;
    document.documentElement.classList.add("suyori-player-open");
    if (typeof window !== "undefined" && typeof window.scrollTo === "function") {
      window.scrollTo(0, 0);
    }
    return () => {
      document.documentElement.classList.remove("suyori-player-open");
    };
  }, []);

  const ctrl = usePlayerController({
    client,
    profileId,
    media,
    episode,
    initialOptionId,
    initialAcquireUncached,
    launchId,
    startFromBeginning,
    resumePositionSeconds,
    mediaReady,
    preferences,
    showStats,
    onProgress,
    onToast,
  });

  const { engine, ui, session, effectivePlayback, subtitles } = ctrl;
  useImperativeHandle(ref, () => ({ stop: session.stop }), [session.stop]);

  const bindStage = useCallback(
    (el: HTMLElement | null) => {
      stageRef.current = el;
      engine.bindStageElement(el);
    },
    [engine],
  );

  const modalOpen = versionsOpen || externalModalOpen;
  const hasBlockingState = Boolean(
    session.error || ctrl.videoError || ctrl.restart,
  );
  const holdHudOpen =
    !ui.playing ||
    !ui.ready ||
    scrubbing ||
    Boolean(activePopover) ||
    modalOpen ||
    hasBlockingState;
  const { hudVisible, revealHud, toggleHud } = useHudVisibility(holdHudOpen);
  const enterNativeFs = useCallback(
    () => engine.enterNativeFullscreen(),
    [engine],
  );
  const { fullscreen, toggleFullscreen } = useFullscreen(
    stageRef,
    revealHud,
    enterNativeFs,
  );

  const handleTogglePlay = useCallback(() => {
    if (!ctrl.isPlayableNow()) return;
    engine.togglePlay();
    revealHud();
  }, [engine, ctrl.isPlayableNow, revealHud]);

  const handleSeek = useCallback(
    (time: number) => {
      if (!ctrl.isSeekableNow()) return;
      engine.seek(time);
      revealHud();
    },
    [engine, ctrl.isSeekableNow, revealHud],
  );

  const handleSkipBy = useCallback(
    (delta: number) => {
      if (!ctrl.isSeekableNow()) return;
      engine.seek(engine.currentTime + delta);
      revealHud();
    },
    [engine, ctrl.isSeekableNow, revealHud],
  );

  const handleGestureSeekBy = useCallback(
    (delta: number) => {
      if (!ctrl.isSeekableNow()) return;
      engine.seek(engine.currentTime + delta);
    },
    [engine, ctrl.isSeekableNow],
  );

  const handleChangeVolume = useCallback(
    (vol: number) => {
      ui.setVolume(vol);
      revealHud();
    },
    [ui.setVolume, revealHud],
  );

  const handleToggleMute = useCallback(() => {
    ui.toggleMute();
    revealHud();
  }, [ui.toggleMute, revealHud]);

  const handleToggleSubtitles = useCallback(() => {
    ctrl.toggleSubtitlesShortcut();
    revealHud();
  }, [ctrl.toggleSubtitlesShortcut, revealHud]);

  const handleRoomChange = useCallback(
    (nextRoom: WatchTogetherRoom | undefined, nextFollowing: boolean) => {
      setRoom(nextRoom);
      setFollowing(nextFollowing);
    },
    [],
  );

  const onNextEpisode =
    nextEpisode && onSelectEpisode
      ? () => onSelectEpisode(nextEpisode)
      : undefined;

  const { coarsePointer, seekFeedback, centerPulse, stageGestureProps } =
    useStageGestures({
      modalOpen,
      hasActivePopover: Boolean(activePopover),
      playing: ui.playing,
      canTogglePlay: ctrl.isPlayableNow,
      canSeek: ctrl.isSeekableNow,
      onClosePopover: () => setActivePopover(null),
      onToggleHud: toggleHud,
      onRevealHud: revealHud,
      onTogglePlay: handleTogglePlay,
      onSeekBy: handleGestureSeekBy,
      onToggleFullscreen: toggleFullscreen,
    });

  useMediaSession({
    media,
    episode,
    playing: ui.playing,
    ready: ui.ready,
    currentTime: ctrl.displayedTime,
    duration: ui.duration,
    playbackRate: ui.playbackRate,
    onPlay: () => {
      if (ctrl.isPlayableNow()) {
        void engine.play().catch(() => {});
        revealHud();
      }
    },
    onPause: () => {
      engine.pause();
      revealHud();
    },
    onSeek: handleSeek,
    onSkipBy: handleSkipBy,
    onNextEpisode,
  });

  usePlayerHotkeys({
    engine,
    playback: effectivePlayback,
    currentTime: ui.currentTime,
    canSeek: ctrl.isSeekableNow,
    following,
    volume: ui.volume,
    muted: ui.muted,
    modalOpen,
    activePopover,
    showStats,
    onTogglePlay: handleTogglePlay,
    onSkipBy: handleSkipBy,
    onChangeVolume: handleChangeVolume,
    onToggleMute: handleToggleMute,
    onToggleFullscreen: toggleFullscreen,
    onToggleSubtitles: handleToggleSubtitles,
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
  const activeSegment = findActiveSegment(effectivePlayback?.segments, ui.currentTime);
  const inOutro =
    activeSegment?.kind === "MEDIA_SEGMENT_KIND_OUTRO" ||
    activeSegment?.kind === "MEDIA_SEGMENT_KIND_CREDITS";
  const showUpNext =
    Boolean(onNextEpisode) && !ctrl.upNextDismissed && !ctrl.isCaching &&
    !ctrl.restart && ui.duration > 0 &&
    (inOutro || (!activeSegment && ui.duration >= 60 && ui.duration - ui.currentTime <= 30));
  const watchTogetherDisabled =
    !room && (!ctrl.activeSessionId || ctrl.isCaching || !ctrl.canTogglePlay);
  const fallbackDuration =
    episode?.runtimeSeconds ||
    media.metadata?.runtimeSeconds ||
    media.profileEntry?.resume?.durationSeconds ||
    0;
  const hudDuration = ui.duration > 0 ? ui.duration : fallbackDuration;
  const showMobileTransport =
    coarsePointer && hudVisible && !ctrl.showSpinner && !ui.needsUserGesture &&
    !seekFeedback && !ctrl.isCaching && !hasBlockingState && !activePopover && !modalOpen;
  const suppressBottomPlay =
    showMobileTransport ||
    (!hudVisible && coarsePointer && !ctrl.showSpinner && !ui.needsUserGesture &&
      !ctrl.isCaching && !hasBlockingState && !activePopover && !modalOpen);
  const disableNativePip = !pipSupported || Boolean(activePopover) || modalOpen;

  const handleSelectOption = (option: RankedStreamOption, restartZero: boolean) => {
    setVersionsOpen(false);
    ctrl.selectOption(option, restartZero);
  };

  return (
    <section
      ref={bindStage}
      className={`cinema-player${!hudVisible && ui.playing ? " hud-hidden" : ""}${coarsePointer ? " pointer-coarse" : ""}${showMobileTransport ? " has-center-transport" : ""}`}
      aria-label="Cinema player"
      data-testid="cinema-player"
      data-engine={ctrl.engineMode}
      data-webgpu-route={ui.route ?? ""}
      data-hud-visible={hudVisible ? "true" : "false"}
      data-popover-open={activePopover ? "true" : "false"}
      {...stageGestureProps}
    >
      <PlayerSurface
        engine={engine} engineMode={ctrl.engineMode}
        streamUrl={ctrl.streamUrl} container={ctrl.streamContainer}
        restart={ctrl.restart} subtitleBlobUrl={subtitles.subtitleBlobUrl}
        selectedTrack={ctrl.selectedTrack}
        disablePictureInPicture={disableNativePip}
      />

      <PlayerHudOverlay
        media={media} episode={episode} nextEpisode={nextEpisode}
        playback={effectivePlayback} visible={hudVisible} playing={ui.playing}
        suppressBottomPlay={suppressBottomPlay}
        playDisabled={!ctrl.canTogglePlay} seekDisabled={!ctrl.canSeek}
        watchTogetherDisabled={watchTogetherDisabled}
        currentTime={ctrl.displayedTime} duration={hudDuration}
        bufferedEnd={ui.bufferedEnd} playbackRate={ui.playbackRate}
        volume={ui.volume} muted={ui.muted} fullscreen={fullscreen}
        pipSupported={pipSupported} activePopover={activePopover} room={room}
        onBack={onBack} onTogglePlay={handleTogglePlay} onSeek={handleSeek}
        onSkipBy={handleSkipBy} onNextEpisode={onNextEpisode}
        onToggleMute={handleToggleMute} onChangeVolume={handleChangeVolume}
        onOpenVersions={() => { setActivePopover(null); setVersionsOpen(true); }}
        onTogglePopover={(pop) => {
          if (pop === "watchTogether" && watchTogetherDisabled) return;
          setActivePopover((p) => (p === pop ? null : pop));
        }}
        onTogglePip={() => void engine.togglePip()}
        onToggleFullscreen={toggleFullscreen}
        onScrubStateChange={setScrubbing}
        onTimelineHoverChange={setTimelineHovering}
        onInteract={revealHud}
      />

      <StageGestureOverlays
        showMobileTransport={showMobileTransport} playing={ui.playing}
        playDisabled={!ctrl.canTogglePlay} seekDisabled={!ctrl.canSeek}
        seekFeedback={seekFeedback} centerPulse={centerPulse}
        onTogglePlay={handleTogglePlay} onSkipBy={handleSkipBy} onInteract={revealHud}
      />

      <PlayerOverlays
        client={client} profileId={profileId} media={media} episode={episode} nextEpisode={nextEpisode}
        canonicalMediaId={ctrl.canonicalMediaId} canonicalEpisodeId={ctrl.canonicalEpisodeId}
        activeSessionId={ctrl.activeSessionId} engine={engine} session={session}
        effectivePlayback={effectivePlayback} engineMode={ctrl.engineMode}
        webgpuRoute={ui.route} webgpuStats={ui.stats} recoveryDiagnostics={ui.diagnostics}
        shaderPreset={ctrl.shaderPreset} shaderLoading={ctrl.shaderLoading}
        hdrDisplaySupported={session.hdrDisplaySupported} hdrOutput={ctrl.hdrOutput}
        mediaReady={mediaReady} ready={ui.ready} buffering={ui.buffering}
        needsUserGesture={ui.needsUserGesture} showSpinner={ctrl.showSpinner}
        isCaching={ctrl.isCaching} restart={ctrl.restart} videoError={ctrl.videoError}
        subtitleError={subtitles.subtitleError} displayedCue={subtitles.displayedCue}
        localToast={ctrl.localToast} preferences={preferences} hudVisible={hudVisible}
        timelineHovering={timelineHovering} playing={ui.playing}
        currentTime={ctrl.displayedTime} duration={hudDuration}
        bufferedEnd={ui.bufferedEnd} playbackRate={ui.playbackRate}
        following={following} showUpNext={showUpNext}
        assActive={subtitles.assActive} pgsActive={subtitles.pgsActive}
        assStyling={ctrl.assStyling} subtitleDelay={ctrl.subtitleDelay}
        autoNext={ctrl.autoNext} autoSkipIntro={ctrl.autoSkipIntro} autoSkipOutro={ctrl.autoSkipOutro}
        audioTracks={ui.audioTracks} activePopover={activePopover}
        versionsOpen={versionsOpen} externalModalOpen={externalModalOpen}
        showStats={showStats} watchTogetherDisabled={watchTogetherDisabled}
        onTogglePlay={handleTogglePlay} onChangePlaybackRate={ui.setPlaybackRate}
        onChangeShaderPreset={ctrl.changeShaderPreset} onToggleHdrOutput={ctrl.toggleHdrOutput}
        onToggleAutoNext={ctrl.setAutoNext} onToggleAutoSkipIntro={ctrl.setAutoSkipIntro}
        onToggleAutoSkipOutro={ctrl.setAutoSkipOutro} onToggleAssStyling={ctrl.setAssStyling}
        onChangeSubtitleDelay={ctrl.setSubtitleDelay} onSelectAudioTrack={(id) => engine.selectAudioTrack(id)}
        onSelectEpisode={onSelectEpisode} onDismissUpNext={() => ctrl.setUpNextDismissed(true)}
        onOpenVersions={() => setVersionsOpen(true)} onCloseVersions={() => setVersionsOpen(false)}
        onSelectOption={handleSelectOption} onClosePopover={() => setActivePopover(null)}
        onOpenWatchTogether={() => { if (!watchTogetherDisabled) setActivePopover("watchTogether"); }}
        onToggleStats={() => setShowStats((prev) => !prev)} onCloseStats={() => setShowStats(false)}
        onRoomChange={handleRoomChange} onToast={ctrl.showTransientToast}
      />
    </section>
  );
}
