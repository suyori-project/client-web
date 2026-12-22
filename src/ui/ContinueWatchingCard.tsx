import type { CanonicalMedia } from "../api/types.ts";
import { SmartImage } from "./ArtworkFallback.tsx";
import { PlayIcon } from "./Icons.tsx";
import {
  backdropUrl,
  formatDomain,
  formatDurationMinutes,
  posterUrl,
  primaryTitle,
} from "./mediaHelpers.ts";

export interface ContinueWatchingCardProps {
  media: CanonicalMedia;
  onOpenDetails: (media: CanonicalMedia) => void;
  onPlay: (media: CanonicalMedia) => void;
}

export function ContinueWatchingCard({
  media,
  onOpenDetails,
  onPlay,
}: ContinueWatchingCardProps) {
  const id = media.ref?.canonicalId;
  if (!id) return null;

  const domain = media.ref?.domain ?? media.metadata?.domain;
  const title = primaryTitle(media);
  const still = backdropUrl(media) ?? posterUrl(media);
  const entry = media.profileEntry;
  const watchedCount = entry?.progressCount ?? 0;
  const total = media.metadata?.totalEpisodes;
  const nextEp =
    domain === "MEDIA_DOMAIN_MOVIE"
      ? undefined
      : (media.metadata?.nextAiringEpisode ?? watchedCount + 1);

  const percent =
    total && total > 0
      ? Math.min(100, Math.round((watchedCount / total) * 100))
      : watchedCount > 0
        ? 35
        : 12;

  const remaining =
    total && total > watchedCount
      ? `${total - watchedCount} left`
      : formatDurationMinutes(media.metadata?.runtimeSeconds);

  const subtitle =
    domain === "MEDIA_DOMAIN_MOVIE"
      ? media.metadata?.releaseYear
        ? String(media.metadata.releaseYear)
        : formatDomain(domain)
      : nextEp
        ? `Ep ${nextEp}${total ? ` of ${total}` : ""}`
        : formatDomain(domain);

  return (
    <article className="cw-card" data-media-id={id}>
      <div className="cw-still-wrap">
        <SmartImage src={still} domain={domain} fallbackSize={28} />
        <div className="cw-still-scrim" aria-hidden="true" />
        <button
          type="button"
          className="cw-play-btn"
          aria-label={`Play ${title}`}
          data-testid="cw-play-button"
          onClick={() => onPlay(media)}
        >
          <PlayIcon size={18} />
        </button>
        <div className="cw-progress-track" aria-hidden="true">
          <div
            className="cw-progress-fill"
            style={{ width: `${percent}%` }}
          />
        </div>
      </div>
      <button
        type="button"
        className="cw-meta-btn"
        onClick={() => onOpenDetails(media)}
      >
        <div className="cw-row-top">
          <span className="cw-title">{title}</span>
          {remaining && <span className="cw-remaining tabular">{remaining}</span>}
        </div>
        <span className="cw-subtitle tabular">{subtitle}</span>
      </button>
    </article>
  );
}
