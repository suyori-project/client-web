import { useEffect, useState } from "react";
import type {
  CanonicalMedia,
  EpisodeMetadata,
  ResolvePlaybackResponse,
  WatchTogetherRoom,
} from "../../api/types.ts";
import {
  formatEndClock,
  formatWallClock,
} from "../../player/sessionHelpers.ts";
import {
  ArrowLeftIcon,
  LayersIcon,
  PlayIcon,
  SettingsIcon,
} from "../../ui/Icons.tsx";
import {
  episodeTitle,
  formatEpisodeCode,
  primaryTitle,
} from "../../ui/mediaHelpers.ts";
import {
  MaximizeIcon,
  MinimizeIcon,
  PauseIcon,
  PipIcon,
  SkipBack10Icon,
  SkipForward10Icon,
  SkipForwardIcon,
  SubtitlesIcon,
  UsersIcon,
  Volume1Icon,
  Volume2Icon,
  VolumeXIcon,
} from "../../ui/PlayerIcons.tsx";
import { PlayerTimeline } from "../PlayerTimeline.tsx";

export type ActivePopover = "tracks" | "settings" | "watchTogether" | null;

function useCompactLandscape(): boolean {
  const [compact, setCompact] = useState(() => {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return false;
    }
    try {
      return window.matchMedia("(max-height: 500px)").matches;
    } catch {
      return false;
    }
  });

  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }
    const mq = window.matchMedia("(max-height: 500px)");
    const onChange = (ev: MediaQueryListEvent) => setCompact(ev.matches);
    setCompact(mq.matches);
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, []);

  return compact;
}

export interface PlayerHudOverlayProps {
  media: CanonicalMedia;
  episode?: EpisodeMetadata;
  nextEpisode?: EpisodeMetadata;
  playback: ResolvePlaybackResponse | null;
  visible: boolean;
  playing: boolean;
  suppressBottomPlay?: boolean;
  playDisabled?: boolean;
  seekDisabled?: boolean;
  watchTogetherDisabled?: boolean;
  currentTime: number;
  duration: number;
  bufferedEnd: number;
  playbackRate?: number;
  volume: number;
  muted: boolean;
  fullscreen: boolean;
  pipSupported: boolean;
  activePopover: ActivePopover;
  room?: WatchTogetherRoom;
  onBack?: () => void;
  onTogglePlay: () => void;
  onSeek: (time: number) => void;
  onSkipBy: (delta: number) => void;
  onNextEpisode?: () => void;
  onToggleMute: () => void;
  onChangeVolume: (volume: number) => void;
  onOpenVersions: () => void;
  onTogglePopover: (popover: Exclude<ActivePopover, null>) => void;
  onTogglePip: () => void;
  onToggleFullscreen: () => void;
  onScrubStateChange: (scrubbing: boolean) => void;
  onTimelineHoverChange: (hovering: boolean) => void;
  onInteract: () => void;
}

export function PlayerHudOverlay({
  media,
  episode,
  nextEpisode,
  playback,
  visible,
  playing,
  suppressBottomPlay = false,
  playDisabled = false,
  seekDisabled,
  watchTogetherDisabled = false,
  currentTime,
  duration,
  bufferedEnd,
  playbackRate = 1,
  volume,
  muted,
  fullscreen,
  pipSupported,
  activePopover,
  room,
  onBack,
  onTogglePlay,
  onSeek,
  onSkipBy,
  onNextEpisode,
  onToggleMute,
  onChangeVolume,
  onOpenVersions,
  onTogglePopover,
  onTogglePip,
  onToggleFullscreen,
  onScrubStateChange,
  onTimelineHoverChange,
  onInteract,
}: PlayerHudOverlayProps) {
  const [clock, setClock] = useState(() => formatWallClock(new Date()));
  const compactLandscape = useCompactLandscape();

  useEffect(() => {
    const update = () => setClock(formatWallClock(new Date()));
    const timer = window.setInterval(update, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const hasDuration = Number.isFinite(duration) && duration > 0;
  const transportDisabled = seekDisabled ?? (!hasDuration || playDisabled);
  const effectiveRate =
    Number.isFinite(playbackRate) && playbackRate > 0 ? playbackRate : 1;
  const remaining = hasDuration
    ? Math.max(0, (duration - currentTime) / effectiveRate)
    : 0;
  const endsAt = remaining > 0 ? formatEndClock(remaining) : "";

  const seriesTitle = primaryTitle(media);
  const epCode = episode ? formatEpisodeCode(episode) : "";
  const epTitle = episode ? episodeTitle(episode) : "";
  const secondaryLine = episode
    ? [epCode, epTitle].filter(Boolean).join(" · ")
    : media.metadata?.releaseYear
      ? String(media.metadata.releaseYear)
      : "";

  const VolumeIcon =
    muted || volume <= 0 ? VolumeXIcon : volume < 0.5 ? Volume1Icon : Volume2Icon;

  const versionsButton = (
    <button
      type="button"
      className="hud-icon-btn"
      data-testid="player-versions-button"
      aria-label="Versions"
      title="Versions (V)"
      onClick={onOpenVersions}
    >
      <LayersIcon size={19} />
    </button>
  );

  const tracksButton = (
    <button
      type="button"
      className={`hud-icon-btn${activePopover === "tracks" ? " active" : ""}`}
      data-testid="player-tracks-button"
      aria-label="Audio and subtitles"
      aria-expanded={activePopover === "tracks"}
      title="Audio & Subtitles (C)"
      onClick={() => onTogglePopover("tracks")}
    >
      <SubtitlesIcon size={19} />
    </button>
  );

  const settingsButton = (
    <button
      type="button"
      className={`hud-icon-btn${activePopover === "settings" ? " active" : ""}`}
      data-testid="player-settings-button"
      aria-label="Playback settings"
      aria-expanded={activePopover === "settings"}
      title="Settings"
      onClick={() => onTogglePopover("settings")}
    >
      <SettingsIcon size={19} />
    </button>
  );

  return (
    <>
      <div
        className={`cinema-scrims${visible ? " visible" : ""}`}
        data-testid="cinema-scrims"
        aria-hidden="true"
      >
        <div className="cinema-scrim-top" />
        <div className="cinema-scrim-bottom" />
      </div>

      <div
        className={`cinema-hud${visible ? " visible" : ""}${suppressBottomPlay ? " suppress-bottom-play" : ""}`}
        data-testid="cinema-hud"
        data-hud-visible={visible ? "true" : "false"}
        onPointerMove={(e) => {
          if (e.pointerType !== "touch") onInteract();
        }}
      >
        <header
          className="cinema-hud-top"
          onPointerDown={(e) => e.stopPropagation()}
          onPointerUp={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
        <div className="cinema-hud-top-left">
          {onBack && (
            <button
              type="button"
              className="hud-icon-btn hud-back-btn"
              data-testid="player-back-button"
              aria-label="Back to title details"
              onClick={onBack}
            >
              <ArrowLeftIcon size={20} />
            </button>
          )}
          <div className="cinema-hud-titles">
            <span className="cinema-hud-series">{seriesTitle}</span>
            {secondaryLine && (
              <span className="cinema-hud-episode tabular">{secondaryLine}</span>
            )}
          </div>
        </div>

        <div className="cinema-hud-top-right">
          {room && (
            <button
              type="button"
              className="hud-room-pill"
              data-testid="hud-room-pill"
              onClick={() => onTogglePopover("watchTogether")}
            >
              <span className="hud-room-dot" aria-hidden="true" />
              <UsersIcon size={14} />
              <span className="tabular">
                {(room.participantProfileIds ?? []).length} watching
              </span>
            </button>
          )}
          {compactLandscape && (
            <>
              {versionsButton}
              {tracksButton}
              {settingsButton}
            </>
          )}
          <span className="cinema-hud-clock tabular" aria-hidden="true">
            {clock}
          </span>
        </div>
      </header>

      <div
        className="cinema-hud-bottom"
        onPointerDown={(e) => e.stopPropagation()}
        onPointerUp={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      >
        <PlayerTimeline
          duration={duration}
          currentTime={currentTime}
          bufferedEnd={bufferedEnd}
          disabled={transportDisabled}
          chapters={playback?.chapters}
          segments={playback?.segments}
          trickplay={playback?.trickplay}
          onSeek={onSeek}
          onScrubStateChange={onScrubStateChange}
          onHoverStateChange={onTimelineHoverChange}
        />

        <div className="cinema-control-bar">
          <div className="cinema-controls-left">
            <button
              type="button"
              className="hud-icon-btn hud-play-btn"
              data-testid="player-play-toggle"
              aria-label={playing ? "Pause" : "Play"}
              aria-busy={playDisabled || undefined}
              disabled={playDisabled}
              onClick={onTogglePlay}
            >
              {playing ? <PauseIcon size={22} /> : <PlayIcon size={22} />}
            </button>

            <button
              type="button"
              className="hud-icon-btn hud-desktop-only"
              data-testid="player-skip-back"
              aria-label="Skip back 10 seconds"
              disabled={transportDisabled}
              onClick={() => onSkipBy(-10)}
            >
              <SkipBack10Icon size={20} />
            </button>

            <button
              type="button"
              className="hud-icon-btn hud-desktop-only"
              data-testid="player-skip-forward"
              aria-label="Skip forward 10 seconds"
              disabled={transportDisabled}
              onClick={() => onSkipBy(10)}
            >
              <SkipForward10Icon size={20} />
            </button>

            {nextEpisode && onNextEpisode && (
              <button
                type="button"
                className="hud-icon-btn hud-desktop-only"
                data-testid="player-next-episode"
                aria-label="Next episode"
                title={`Next: ${formatEpisodeCode(nextEpisode)}`}
                onClick={onNextEpisode}
              >
                <SkipForwardIcon size={19} />
              </button>
            )}

            <div className="hud-volume-group hud-desktop-only">
              <button
                type="button"
                className="hud-icon-btn"
                data-testid="player-mute-toggle"
                aria-label={muted || volume <= 0 ? "Unmute" : "Mute"}
                onClick={onToggleMute}
              >
                <VolumeIcon size={20} />
              </button>
              <input
                type="range"
                className="hud-volume-slider"
                data-testid="player-volume-slider"
                aria-label="Volume"
                min="0"
                max="1"
                step="0.05"
                value={muted ? 0 : volume}
                onChange={(e) => onChangeVolume(e.currentTarget.valueAsNumber)}
              />
            </div>

            <span className="hud-time-readout tabular" data-testid="player-time">
              <span className="hud-time-current">
                {formatTime(currentTime)}
              </span>
              <span className="hud-time-sep"> / </span>
              <span className="hud-time-total">
                {hasDuration ? formatTime(duration) : "--:--"}
              </span>
            </span>
          </div>

          <div className="cinema-controls-right">
            {endsAt && (
              <span
                className="hud-ends-at tabular"
                data-testid="player-ends-at"
              >
                Ends at {endsAt}
              </span>
            )}

            {!compactLandscape && versionsButton}
            {!compactLandscape && tracksButton}

            <button
              type="button"
              className={`hud-icon-btn hud-desktop-only${activePopover === "watchTogether" ? " active" : ""}`}
              data-testid="player-wt-button"
              aria-label="Watch Together"
              aria-expanded={activePopover === "watchTogether"}
              title="Watch Together"
              disabled={watchTogetherDisabled}
              onClick={() => onTogglePopover("watchTogether")}
            >
              <UsersIcon size={19} />
            </button>

            {!compactLandscape && settingsButton}

            {pipSupported && (
              <button
                type="button"
                className="hud-icon-btn hud-desktop-only"
                data-testid="player-pip-button"
                aria-label="Picture in Picture"
                title="Picture in Picture"
                disabled={transportDisabled}
                onClick={onTogglePip}
              >
                <PipIcon size={19} />
              </button>
            )}

            <button
              type="button"
              className="hud-icon-btn"
              data-testid="player-fullscreen-button"
              aria-label={fullscreen ? "Exit fullscreen" : "Fullscreen"}
              title="Fullscreen (F)"
              onClick={onToggleFullscreen}
            >
              {fullscreen ? (
                <MinimizeIcon size={19} />
              ) : (
                <MaximizeIcon size={19} />
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
    </>
  );
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "00:00";
  const clamped = Math.floor(seconds);
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = clamped % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}
