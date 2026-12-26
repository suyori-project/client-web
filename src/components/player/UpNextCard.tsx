import { useEffect, useState } from "react";
import type { CanonicalMedia, EpisodeMetadata } from "../../api/types.ts";
import { SmartImage } from "../../ui/ArtworkFallback.tsx";
import { PlayIcon, XIcon } from "../../ui/Icons.tsx";
import {
  episodeStillUrl,
  episodeTitle,
  formatEpisodeCode,
} from "../../ui/mediaHelpers.ts";

export interface UpNextCardProps {
  media: CanonicalMedia;
  nextEpisode: EpisodeMetadata;
  autoNext: boolean;
  playing: boolean;
  hudVisible: boolean;
  onPlayNext: (episode: EpisodeMetadata) => void;
  onDismiss: () => void;
}

const COUNTDOWN_SECONDS = 15;

export function UpNextCard({
  media,
  nextEpisode,
  autoNext,
  playing,
  hudVisible,
  onPlayNext,
  onDismiss,
}: UpNextCardProps) {
  const [remaining, setRemaining] = useState(COUNTDOWN_SECONDS);

  useEffect(() => {
    setRemaining(COUNTDOWN_SECONDS);
  }, [nextEpisode.episodeRef?.canonicalEpisodeId]);

  useEffect(() => {
    if (!autoNext || !playing) return;
    if (remaining <= 0) {
      onPlayNext(nextEpisode);
      return;
    }
    const timer = window.setTimeout(() => {
      setRemaining((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [autoNext, playing, remaining, nextEpisode, onPlayNext]);

  const still = episodeStillUrl(nextEpisode, media);
  const title = episodeTitle(nextEpisode);
  const code = formatEpisodeCode(nextEpisode);

  return (
    <aside
      className={`up-next-card${hudVisible ? " hud-up" : ""}`}
      data-testid="up-next-card"
      aria-label="Up Next"
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="up-next-thumb">
        <SmartImage
          src={still}
          alt=""
          domain={media.ref?.domain ?? media.metadata?.domain}
        />
      </div>
      <div className="up-next-body">
        <div className="up-next-top">
          <span className="up-next-label tabular">Up Next · {code}</span>
          <button
            type="button"
            className="up-next-dismiss"
            aria-label="Dismiss Up Next"
            onClick={onDismiss}
          >
            <XIcon size={14} />
          </button>
        </div>
        <p className="up-next-title">{title || code}</p>
        <div className="up-next-actions">
          <button
            type="button"
            className="action-pill action-pill-primary action-pill-sm"
            data-testid="up-next-play"
            onClick={() => onPlayNext(nextEpisode)}
          >
            <PlayIcon size={12} />
            <span className="tabular">
              {autoNext && playing ? `Play Now (${remaining}s)` : "Play Now"}
            </span>
          </button>
        </div>
      </div>
    </aside>
  );
}
