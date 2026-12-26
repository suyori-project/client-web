import { memo } from "react";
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
  onPrewarm?: (media: CanonicalMedia) => void;
}

export const ContinueWatchingCard = memo(function ContinueWatchingCard({
  media,
  onOpenDetails,
  onPlay,
  onPrewarm,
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
      : total && total > 0
        ? Math.min(total, watchedCount + 1)
        : watchedCount + 1;

  const percent =
    total && total > 0
      ? Math.min(100, Math.round((watchedCount / total) * 100))
      : watchedCount > 0
        ? 35
        : 12;

  const remainingEps = total && total > watchedCount ? total - watchedCount : 0;
  const remaining =
    remainingEps > 0
      ? `${remainingEps} ep${remainingEps === 1 ? "" : "s"} left`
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
      <button
        type="button"
        className="cw-still-wrap cw-still-btn"
        aria-label={`Play ${title}`}
        data-testid="cw-play-button"
        onPointerEnter={() => onPrewarm?.(media)}
        onFocus={() => onPrewarm?.(media)}
        onClick={() => onPlay(media)}
      >
        <SmartImage src={still} domain={domain} fallbackSize={28} />
        <div className="cw-still-scrim" aria-hidden="true" />
        <span className="cw-play-badge" aria-hidden="true">
          <PlayIcon size={18} />
        </span>
        <div className="cw-progress-track" aria-hidden="true">
          <div className="cw-progress-fill" style={{ width: `${percent}%` }} />
        </div>
      </button>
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
});
