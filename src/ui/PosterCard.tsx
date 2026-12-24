import { memo } from "react";
import type { CanonicalMedia } from "../api/types.ts";
import { StatusDot } from "./ActionPill.tsx";
import { SmartImage } from "./ArtworkFallback.tsx";
import {
  formatDomain,
  formatScore,
  posterUrl,
  primaryTitle,
  watchStatusLabel,
} from "./mediaHelpers.ts";

export interface PosterCardProps {
  media: CanonicalMedia;
  onSelect: (media: CanonicalMedia) => void;
  showProgressScore?: boolean;
}

export const PosterCard = memo(function PosterCard({
  media,
  onSelect,
  showProgressScore = false,
}: PosterCardProps) {
  const id = media.ref?.canonicalId;
  if (!id) return null;

  const domain = media.ref?.domain ?? media.metadata?.domain;
  const title = primaryTitle(media);
  const img = posterUrl(media);
  const entry = media.profileEntry;
  const progress = entry?.progressCount ?? 0;
  const total = media.metadata?.totalEpisodes;
  const score = entry?.scoreNormalized ?? media.metadata?.communityScore;
  const scoreText = formatScore(score);
  const percent =
    total && total > 0 && progress > 0
      ? Math.min(100, Math.round((progress / total) * 100))
      : 0;

  const captionParts: string[] = [];
  if (showProgressScore && entry) {
    if (total && total > 0) {
      captionParts.push(`${progress} / ${total}`);
    } else if (progress > 0) {
      captionParts.push(`Ep ${progress}`);
    } else {
      captionParts.push(watchStatusLabel(entry.status));
    }
  } else {
    if (media.metadata?.releaseYear) {
      captionParts.push(String(media.metadata.releaseYear));
    }
    captionParts.push(formatDomain(domain));
    if (entry && total && total > 0 && progress > 0) {
      captionParts.push(`${progress} / ${total}`);
    }
  }

  return (
    <button
      type="button"
      className="poster-card"
      data-testid="media-card"
      data-media-id={id}
      data-domain={formatDomain(domain)}
      aria-label={title}
      onClick={() => onSelect(media)}
    >
      <div className="poster-frame">
        <SmartImage src={img} domain={domain} fallbackSize={28} />
        {scoreText && (
          <span
            className={`poster-score-chip tabular${entry?.scoreNormalized ? " always-visible" : ""}`}
          >
            {scoreText}
          </span>
        )}
        {percent > 0 && percent < 100 && (
          <div className="poster-progress-track" aria-hidden="true">
            <div
              className="poster-progress-fill"
              style={{ width: `${percent}%` }}
            />
          </div>
        )}
      </div>
      <div className="poster-meta">
        <div className="poster-title-row">
          {entry?.status && (
            <StatusDot
              status={entry.status}
              title={watchStatusLabel(entry.status)}
            />
          )}
          <span className="poster-title">{title}</span>
        </div>
        <span className="poster-caption tabular">
          {captionParts.join(" · ")}
        </span>
      </div>
    </button>
  );
});
