import { useEffect, useMemo, useState } from "react";
import type { SuyoriConnectClient } from "../../api/connectClient.ts";
import type {
  CanonicalMedia,
  EpisodeMetadata,
  PlaybackPreferences,
  RankedStreamOption,
  ResolvePlaybackResponse,
  WatchTogetherRoom,
} from "../../api/types.ts";
import type { RendererMode } from "../../player/capabilities.ts";
import type {
  PlaybackEngine,
  PlaybackRecoveryDiagnostics,
} from "../../player/engine/types.ts";
import type { usePlaybackSession } from "../../player/usePlaybackSession.ts";
import type { ShaderPresetId, WebGpuStats } from "../../player/webgpu/types.ts";
import { PlayIcon } from "../../ui/Icons.tsx";
import { SkipSegment } from "../SkipSegment.tsx";
import type { ActivePopover } from "./PlayerHudOverlay.tsx";
import { PlayerSettingsMenu } from "./PlayerSettingsMenu.tsx";
import { StatsForNerdsPopover } from "./StatsForNerdsPopover.tsx";
import { StreamSelectorModal } from "./StreamSelectorModal.tsx";
import {
  TrackPickerPopover,
  type BrowserAudioTrack,
} from "./TrackPickerPopover.tsx";
import { UpNextCard } from "./UpNextCard.tsx";
import { WatchTogetherPopover } from "./WatchTogetherPopover.tsx";

export interface PlayerOverlaysProps {
  client: SuyoriConnectClient;
  profileId: string;
  media: CanonicalMedia;
  episode?: EpisodeMetadata;
  nextEpisode?: EpisodeMetadata;
  canonicalMediaId: string;
  canonicalEpisodeId?: string;
  activeSessionId: string;
  engine: PlaybackEngine;
  session: Omit<ReturnType<typeof usePlaybackSession>, "setSelectedSubtitleId"> & {
    setSelectedSubtitleId: (trackId: string) => void;
  };
  effectivePlayback: ResolvePlaybackResponse | null;
  engineMode?: RendererMode;
  webgpuRoute?: string | null;
  webgpuStats?: WebGpuStats | null;
  recoveryDiagnostics?: PlaybackRecoveryDiagnostics;
  shaderPreset?: ShaderPresetId;
  shaderLoading?: boolean;
  hdrDisplaySupported?: boolean;
  hdrOutput?: boolean;
  mediaReady: boolean;
  ready?: boolean;
  buffering: boolean;
  needsUserGesture?: boolean;
  showSpinner?: boolean;
  isCaching: boolean;
  restart: string | null;
  videoError: string | null;
  subtitleError: string | null;
  displayedCue: string;
  localToast: string | null;
  preferences?: PlaybackPreferences;
  hudVisible: boolean;
  timelineHovering: boolean;
  playing: boolean;
  currentTime: number;
  duration: number;
  bufferedEnd: number;
  playbackRate: number;
  following: boolean;
  showUpNext: boolean;
  assActive: boolean;
  pgsActive?: boolean;
  assStyling: boolean;
  subtitleDelay: number;
  autoNext: boolean;
  autoSkipIntro: boolean;
  autoSkipOutro: boolean;
  audioTracks: BrowserAudioTrack[];
  activePopover: ActivePopover;
  versionsOpen: boolean;
  externalModalOpen?: boolean;
  showStats: boolean;
  watchTogetherDisabled?: boolean;
  onTogglePlay?: () => void;
  onChangePlaybackRate: (rate: number) => void;
  onChangeShaderPreset?: (preset: ShaderPresetId) => void;
  onToggleHdrOutput?: (enabled: boolean) => void;
  onToggleAutoNext: (enabled: boolean) => void;
  onToggleAutoSkipIntro: (enabled: boolean) => void;
  onToggleAutoSkipOutro: (enabled: boolean) => void;
  onToggleAssStyling: (enabled: boolean) => void;
  onChangeSubtitleDelay: (delay: number) => void;
  onSelectAudioTrack: (id: string) => void;
  onSelectEpisode?: (episode: EpisodeMetadata) => void;
  onDismissUpNext: () => void;
  onOpenVersions: () => void;
  onCloseVersions: () => void;
  onSelectOption: (
    option: RankedStreamOption,
    startFromBeginning: boolean,
  ) => void;
  onClosePopover: () => void;
  onOpenWatchTogether: () => void;
  onToggleStats: () => void;
  onCloseStats: () => void;
  onRoomChange: (
    room: WatchTogetherRoom | undefined,
    following: boolean,
  ) => void;
  onToast: (text: string) => void;
}

export function PlayerOverlays({
  client,
  profileId,
  media,
  episode,
  nextEpisode,
  canonicalMediaId,
  canonicalEpisodeId,
  activeSessionId,
  engine,
  session,
  effectivePlayback,
  engineMode = "html5",
  webgpuRoute,
  webgpuStats,
  recoveryDiagnostics,
  shaderPreset = "off",
  shaderLoading = false,
  hdrDisplaySupported = false,
  hdrOutput = true,
  mediaReady,
  ready = false,
  buffering,
  needsUserGesture = false,
  showSpinner,
  isCaching,
  restart,
  videoError,
  subtitleError,
  displayedCue,
  localToast,
  preferences,
  hudVisible,
  timelineHovering,
  playing,
  currentTime,
  duration,
  bufferedEnd,
  playbackRate,
  following,
  showUpNext,
  assActive,
  pgsActive = false,
  assStyling,
  subtitleDelay,
  autoNext,
  autoSkipIntro,
  autoSkipOutro,
  audioTracks,
  activePopover,
  versionsOpen,
  externalModalOpen = false,
  showStats,
  watchTogetherDisabled = false,
  onTogglePlay,
  onChangePlaybackRate,
  onChangeShaderPreset,
  onToggleHdrOutput,
  onToggleAutoNext,
  onToggleAutoSkipIntro,
  onToggleAutoSkipOutro,
  onToggleAssStyling,
  onChangeSubtitleDelay,
  onSelectAudioTrack,
  onSelectEpisode,
  onDismissUpNext,
  onOpenVersions,
  onCloseVersions,
  onSelectOption,
  onClosePopover,
  onOpenWatchTogether,
  onToggleStats,
  onCloseStats,
  onRoomChange,
  onToast,
}: PlayerOverlaysProps) {
  const { selectedSubtitleId, setSelectedSubtitleId } = session;
  const playback = effectivePlayback;
  const hasBlockingState = Boolean(session.error || videoError || restart);
  const spinnerVisible =
    showSpinner ??
    ((!mediaReady ||
      (session.loading && !isCaching) ||
      (buffering && !needsUserGesture)) &&
      !hasBlockingState);
  const showTapToPlay =
    Boolean(needsUserGesture) &&
    !spinnerVisible &&
    !isCaching &&
    !hasBlockingState &&
    !activePopover &&
    !versionsOpen &&
    !externalModalOpen;
  const gestureBackdropCandidates = useMemo(() => {
    const urls = [
      episode?.stillUrl,
      media.metadata?.backdropUrl,
      media.metadata?.artwork?.[0]?.url,
    ].filter((url): url is string => Boolean(url));
    return Array.from(new Set(urls));
  }, [episode?.stillUrl, media.metadata?.backdropUrl, media.metadata?.artwork]);
  const [backdropIndex, setBackdropIndex] = useState(0);
  useEffect(() => {
    setBackdropIndex(0);
  }, [gestureBackdropCandidates]);
  const gestureBackdropUrl =
    showTapToPlay && (!ready || currentTime <= 0)
      ? (gestureBackdropCandidates[backdropIndex] ?? "")
      : "";

  return (
    <>
      {displayedCue && !assActive && !pgsActive && (
        <div
          className={`subtitle-cue-banner${hudVisible ? " hud-up" : ""}${timelineHovering || Boolean(activePopover) ? " preview-dim" : ""}`}
          data-testid="active-subtitle-cue"
          aria-live="polite"
        >
          {displayedCue}
        </div>
      )}

      {spinnerVisible && (
        <div
          className="cinema-center-status"
          role="status"
          data-testid="player-loading"
        >
          <div className="cinema-spinner" aria-hidden="true" />
          <span className="sr-only">
            {!mediaReady ? "Loading episodes..." : "Loading stream..."}
          </span>
        </div>
      )}

      {gestureBackdropUrl && (
        <div
          className="cinema-gesture-backdrop"
          data-testid="player-gesture-backdrop"
          aria-hidden="true"
        >
          <img
            src={gestureBackdropUrl}
            alt=""
            onError={() => setBackdropIndex((idx) => idx + 1)}
          />
        </div>
      )}

      {showTapToPlay && onTogglePlay && (
        <button
          type="button"
          className="cinema-tap-to-play"
          data-testid="player-tap-to-play"
          aria-label="Play"
          onClick={(e) => {
            e.stopPropagation();
            onTogglePlay();
          }}
        >
          <PlayIcon size={28} />
        </button>
      )}

      {isCaching && (
        <div
          className="cinema-cache-pill"
          role="status"
          data-testid="cache-progress-pill"
          onClick={(e) => e.stopPropagation()}
        >
          <span className="tabular">
            Preparing stream…{" "}
            {Math.round(session.cacheProgress?.progressPercent ?? 0)}%
          </span>
          <div className="cinema-cache-bar" aria-hidden="true">
            <div
              className="cinema-cache-bar-fill"
              style={{
                width: `${Math.min(100, Math.max(4, session.cacheProgress?.progressPercent ?? 0))}%`,
              }}
            />
          </div>
          <button
            type="button"
            className="action-pill action-pill-ghost action-pill-sm"
            onClick={session.cancelAcquisition}
          >
            Cancel
          </button>
        </div>
      )}

      {(session.error || videoError || restart) && (
        <div
          className="cinema-recovery-overlay"
          onClick={(e) => e.stopPropagation()}
        >
          {session.error && (
            <div className="banner banner-error" role="alert">
              {session.error}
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
          <div className="button-row" style={{ justifyContent: "center" }}>
            {restart && (
              <button
                type="button"
                className="action-pill action-pill-primary"
                data-testid="player-replay"
                disabled={session.loading}
                onClick={session.replay}
              >
                {restart}
              </button>
            )}
            {(session.error || videoError || restart === "Retry") && (
              <button
                type="button"
                className="action-pill action-pill-secondary"
                onClick={onOpenVersions}
              >
                Choose version
              </button>
            )}
          </div>
        </div>
      )}

      {(subtitleError || localToast) && (
        <div className="cinema-toast-stack" data-testid="cinema-toast-stack">
          {subtitleError && (
            <div
              className="cinema-inline-toast"
              role="status"
              data-testid="subtitle-error-toast"
            >
              {subtitleError}
            </div>
          )}
          {localToast && (
            <div
              className="cinema-inline-toast"
              role="status"
              data-testid="player-toast"
            >
              {localToast}
            </div>
          )}
        </div>
      )}

      {!following && !isCaching && !restart && playback?.segments && ready && duration > 0 && (
        <SkipSegment
          key={activeSessionId}
          engine={engine}
          segments={playback.segments}
          preferences={preferences}
          autoSkipIntroOverride={autoSkipIntro}
          autoSkipOutroOverride={autoSkipOutro}
          currentTime={currentTime}
          hudVisible={hudVisible}
          showKeycap
          hidden={Boolean(
            activePopover || versionsOpen || externalModalOpen || showUpNext,
          )}
        />
      )}

      {showUpNext &&
        !activePopover &&
        !versionsOpen &&
        !externalModalOpen &&
        nextEpisode &&
        onSelectEpisode && (
          <UpNextCard
            media={media}
            nextEpisode={nextEpisode}
            autoNext={autoNext}
            playing={playing}
            hudVisible={hudVisible}
            onPlayNext={onSelectEpisode}
            onDismiss={onDismissUpNext}
          />
        )}

      {activePopover === "tracks" && (
        <TrackPickerPopover
          subtitles={playback?.subtitles ?? []}
          selectedSubtitleId={selectedSubtitleId}
          onSelectSubtitle={setSelectedSubtitleId}
          assStyling={assStyling}
          onToggleAssStyling={onToggleAssStyling}
          subtitleDelay={subtitleDelay}
          onChangeSubtitleDelay={onChangeSubtitleDelay}
          audioTracks={audioTracks}
          onSelectAudioTrack={onSelectAudioTrack}
          audioSummary={playback?.primaryStream?.audioCodec?.toUpperCase()}
          onOpenVersions={onOpenVersions}
          onClose={onClosePopover}
        />
      )}

      {activePopover === "settings" && (
        <PlayerSettingsMenu
          playbackRate={playbackRate}
          onChangePlaybackRate={onChangePlaybackRate}
          webgpuActive={engineMode === "webgpu"}
          shaderPreset={shaderPreset}
          shaderLoading={shaderLoading}
          onChangeShaderPreset={onChangeShaderPreset}
          hdrDisplaySupported={hdrDisplaySupported}
          hdrOutput={hdrOutput}
          onToggleHdrOutput={onToggleHdrOutput}
          autoNext={autoNext}
          onToggleAutoNext={onToggleAutoNext}
          autoSkipIntro={autoSkipIntro}
          onToggleAutoSkipIntro={onToggleAutoSkipIntro}
          autoSkipOutro={autoSkipOutro}
          onToggleAutoSkipOutro={onToggleAutoSkipOutro}
          assStyling={assStyling}
          onToggleAssStyling={onToggleAssStyling}
          subtitleDelay={subtitleDelay}
          onChangeSubtitleDelay={onChangeSubtitleDelay}
          showStats={showStats}
          watchTogetherDisabled={watchTogetherDisabled}
          onToggleStats={onToggleStats}
          onOpenWatchTogether={onOpenWatchTogether}
          onClose={onClosePopover}
        />
      )}

      {activeSessionId && (
        <WatchTogetherPopover
          open={activePopover === "watchTogether"}
          client={client}
          profileId={profileId}
          canonicalMediaId={canonicalMediaId}
          canonicalEpisodeId={canonicalEpisodeId}
          engine={engine}
          onRoomChange={onRoomChange}
          onToast={onToast}
          onClose={onClosePopover}
        />
      )}

      {showStats && (
        <StatsForNerdsPopover
          playback={playback}
          engineMode={engineMode}
          webgpuRoute={webgpuRoute}
          webgpuStats={webgpuStats}
          recoveryDiagnostics={recoveryDiagnostics}
          shaderPreset={shaderPreset}
          demuxed={session.demuxed}
          assActive={assActive}
          pgsActive={pgsActive}
          bufferedAheadSeconds={Math.max(0, bufferedEnd - currentTime)}
          currentTime={currentTime}
          duration={duration}
          playbackRate={playbackRate}
          onClose={onCloseStats}
        />
      )}

      <StreamSelectorModal
        open={versionsOpen}
        client={client}
        profileId={profileId}
        media={media}
        episode={episode}
        selectedOptionId={playback?.selectedOptionId}
        resumePositionSeconds={currentTime > 10 ? currentTime : undefined}
        onClose={onCloseVersions}
        onSelectOption={onSelectOption}
      />
    </>
  );
}
