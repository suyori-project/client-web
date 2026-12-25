import {
  useCallback,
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
import { PlayerSurface } from "../player/engine/PlayerSurface.tsx";
import { usePlayerController } from "../player/usePlayerController.ts";
import { findActiveSegment } from "./SkipSegment.tsx";
import {
  PlayerHudOverlay,
  type ActivePopover,
} from "./player/PlayerHudOverlay.tsx";
import { PlayerOverlays } from "./player/PlayerOverlays.tsx";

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
  const holdHudOpen =
    !ui.playing ||
    ui.buffering ||
    scrubbing ||
    Boolean(activePopover) ||
    modalOpen ||
    Boolean(ctrl.restart) ||
    Boolean(session.error) ||
    Boolean(ctrl.videoError);
  const { hudVisible, revealHud } = useHudVisibility(holdHudOpen);
  const { fullscreen, toggleFullscreen } = useFullscreen(stageRef, revealHud);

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
  const activeSegment = findActiveSegment(
    effectivePlayback?.segments,
    ui.currentTime,
  );
  const inOutro =
    activeSegment?.kind === "MEDIA_SEGMENT_KIND_OUTRO" ||
    activeSegment?.kind === "MEDIA_SEGMENT_KIND_CREDITS";
  const showUpNext =
    Boolean(nextEpisode && onSelectEpisode) &&
    !ctrl.upNextDismissed &&
    !ctrl.isCaching &&
    !ctrl.restart &&
    ui.duration > 0 &&
    (inOutro ||
      (!activeSegment && ui.duration >= 60 && ui.duration - ui.currentTime <= 30));
  const watchTogetherDisabled =
    !room && (!ctrl.activeSessionId || ctrl.isCaching || !ctrl.canTogglePlay);

  const handleSelectOption = (
    option: RankedStreamOption,
    restartZero: boolean,
  ) => {
    setVersionsOpen(false);
    ctrl.selectOption(option, restartZero);
  };

  return (
    <section
      ref={bindStage}
      className={`cinema-player${!hudVisible && ui.playing ? " hud-hidden" : ""}`}
      aria-label="Cinema player"
      data-testid="cinema-player"
      data-engine={ctrl.engineMode}
      data-webgpu-route={ui.route ?? ""}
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
        ) {
          return;
        }
        if (window.innerWidth < 768) {
          const rect = e.currentTarget.getBoundingClientRect();
          const relX = (e.clientX - rect.left) / rect.width;
          if (relX < 0.33) handleSkipBy(-10);
          else if (relX > 0.67) handleSkipBy(10);
          else handleTogglePlay();
        } else {
          toggleFullscreen();
        }
      }}
    >
      <PlayerSurface
        engine={engine}
        engineMode={ctrl.engineMode}
        streamUrl={ctrl.streamUrl}
        restart={ctrl.restart}
        subtitleBlobUrl={subtitles.subtitleBlobUrl}
        selectedTrack={ctrl.selectedTrack}
      />

      <PlayerHudOverlay
        media={media}
        episode={episode}
        nextEpisode={nextEpisode}
        playback={effectivePlayback}
        visible={hudVisible}
        playing={ui.playing}
        playDisabled={!ctrl.canTogglePlay}
        seekDisabled={!ctrl.canSeek}
        watchTogetherDisabled={watchTogetherDisabled}
        currentTime={ctrl.displayedTime}
        duration={ui.duration}
        bufferedEnd={ui.bufferedEnd}
        volume={ui.volume}
        muted={ui.muted}
        fullscreen={fullscreen}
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

      <PlayerOverlays
        client={client}
        profileId={profileId}
        media={media}
        episode={episode}
        nextEpisode={nextEpisode}
        canonicalMediaId={ctrl.canonicalMediaId}
        canonicalEpisodeId={ctrl.canonicalEpisodeId}
        activeSessionId={ctrl.activeSessionId}
        engine={engine}
        session={session}
        effectivePlayback={effectivePlayback}
        engineMode={ctrl.engineMode}
        webgpuRoute={ui.route}
        webgpuStats={ui.stats}
        recoveryDiagnostics={ui.diagnostics}
        shaderPreset={ctrl.shaderPreset}
        shaderLoading={ctrl.shaderLoading}
        hdrDisplaySupported={session.hdrDisplaySupported}
        hdrOutput={ctrl.hdrOutput}
        mediaReady={mediaReady}
        ready={ui.ready}
        buffering={ui.buffering}
        needsUserGesture={ui.needsUserGesture}
        showSpinner={ctrl.showSpinner}
        isCaching={ctrl.isCaching}
        restart={ctrl.restart}
        videoError={ctrl.videoError}
        subtitleError={subtitles.subtitleError}
        displayedCue={subtitles.displayedCue}
        localToast={ctrl.localToast}
        preferences={preferences}
        hudVisible={hudVisible}
        timelineHovering={timelineHovering}
        playing={ui.playing}
        currentTime={ctrl.displayedTime}
        duration={ui.duration}
        bufferedEnd={ui.bufferedEnd}
        playbackRate={ui.playbackRate}
        following={following}
        showUpNext={showUpNext}
        assActive={subtitles.assActive}
        pgsActive={subtitles.pgsActive}
        assStyling={ctrl.assStyling}
        subtitleDelay={ctrl.subtitleDelay}
        autoNext={ctrl.autoNext}
        autoSkipIntro={ctrl.autoSkipIntro}
        autoSkipOutro={ctrl.autoSkipOutro}
        audioTracks={ui.audioTracks}
        activePopover={activePopover}
        versionsOpen={versionsOpen}
        externalModalOpen={externalModalOpen}
        showStats={showStats}
        watchTogetherDisabled={watchTogetherDisabled}
        onTogglePlay={handleTogglePlay}
        onChangePlaybackRate={ui.setPlaybackRate}
        onChangeShaderPreset={ctrl.changeShaderPreset}
        onToggleHdrOutput={ctrl.toggleHdrOutput}
        onToggleAutoNext={ctrl.setAutoNext}
        onToggleAutoSkipIntro={ctrl.setAutoSkipIntro}
        onToggleAutoSkipOutro={ctrl.setAutoSkipOutro}
        onToggleAssStyling={ctrl.setAssStyling}
        onChangeSubtitleDelay={ctrl.setSubtitleDelay}
        onSelectAudioTrack={(id) => engine.selectAudioTrack(id)}
        onSelectEpisode={onSelectEpisode}
        onDismissUpNext={() => ctrl.setUpNextDismissed(true)}
        onOpenVersions={() => setVersionsOpen(true)}
        onCloseVersions={() => setVersionsOpen(false)}
        onSelectOption={handleSelectOption}
        onClosePopover={() => setActivePopover(null)}
        onOpenWatchTogether={() => {
          if (!watchTogetherDisabled) setActivePopover("watchTogether");
        }}
        onToggleStats={() => setShowStats((prev) => !prev)}
        onCloseStats={() => setShowStats(false)}
        onRoomChange={handleRoomChange}
        onToast={ctrl.showTransientToast}
      />
    </section>
  );
}
