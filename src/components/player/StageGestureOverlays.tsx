import type { PointerEvent } from "react";
import type {
  CenterPulseFeedback,
  SeekGestureFeedback,
} from "../../player/useStageGestures.ts";
import { PlayIcon } from "../../ui/Icons.tsx";
import {
  FastForwardChevronsIcon,
  PauseIcon,
  RewindChevronsIcon,
  SkipBack10Icon,
  SkipForward10Icon,
} from "../../ui/PlayerIcons.tsx";

export interface StageGestureOverlaysProps {
  showMobileTransport: boolean;
  playing: boolean;
  playDisabled: boolean;
  seekDisabled: boolean;
  seekFeedback: SeekGestureFeedback | null;
  centerPulse: CenterPulseFeedback | null;
  onTogglePlay: () => void;
  onSkipBy: (delta: number) => void;
  onInteract: () => void;
}

function stopPointer(e: PointerEvent<HTMLElement>) {
  e.stopPropagation();
}

/**
 * Renders touch-first centered transport controls (-10s · Play/Pause · +10s),
 * double-tap left/right seek combo ripples, and subtle desktop play/pause pulses.
 */
export function StageGestureOverlays({
  showMobileTransport,
  playing,
  playDisabled,
  seekDisabled,
  seekFeedback,
  centerPulse,
  onTogglePlay,
  onSkipBy,
  onInteract,
}: StageGestureOverlaysProps) {
  return (
    <>
      {seekFeedback && (
        <div
          key={seekFeedback.seq}
          className={`cinema-seek-ripple cinema-seek-ripple-${seekFeedback.side}`}
          data-testid="seek-ripple-feedback"
          data-side={seekFeedback.side}
          aria-live="polite"
        >
          <div className="cinema-seek-ripple-badge">
            {seekFeedback.side === "left" ? (
              <RewindChevronsIcon size={26} />
            ) : (
              <FastForwardChevronsIcon size={26} />
            )}
            <span className="cinema-seek-ripple-label tabular">
              {seekFeedback.totalSeconds > 0
                ? `+${seekFeedback.totalSeconds}s`
                : `${seekFeedback.totalSeconds}s`}
            </span>
          </div>
        </div>
      )}

      {centerPulse && !showMobileTransport && (
        <div
          key={centerPulse.seq}
          className="cinema-center-pulse"
          data-testid="center-play-pulse"
          aria-hidden="true"
        >
          {centerPulse.kind === "pause" ? (
            <PauseIcon size={26} />
          ) : (
            <PlayIcon size={26} />
          )}
        </div>
      )}

      {showMobileTransport && (
        <div
          className="cinema-center-transport"
          data-testid="mobile-center-transport"
          onPointerDown={stopPointer}
          onPointerUp={stopPointer}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="mobile-transport-btn"
            data-testid="mobile-skip-back"
            aria-label="Skip back 10 seconds"
            disabled={seekDisabled}
            onClick={(e) => {
              e.stopPropagation();
              onSkipBy(-10);
              onInteract();
            }}
          >
            <SkipBack10Icon size={24} />
          </button>

          <button
            type="button"
            className="mobile-transport-btn mobile-transport-play"
            data-testid="mobile-play-toggle"
            aria-label={playing ? "Pause" : "Play"}
            disabled={playDisabled}
            onClick={(e) => {
              e.stopPropagation();
              onTogglePlay();
              onInteract();
            }}
          >
            {playing ? <PauseIcon size={30} /> : <PlayIcon size={30} />}
          </button>

          <button
            type="button"
            className="mobile-transport-btn"
            data-testid="mobile-skip-forward"
            aria-label="Skip forward 10 seconds"
            disabled={seekDisabled}
            onClick={(e) => {
              e.stopPropagation();
              onSkipBy(10);
              onInteract();
            }}
          >
            <SkipForward10Icon size={24} />
          </button>
        </div>
      )}
    </>
  );
}
