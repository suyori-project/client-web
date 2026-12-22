import { useEffect, useState } from "react";
import type { CanonicalMedia } from "../../api/types.ts";
import { SmartImage } from "../../ui/ArtworkFallback.tsx";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  InfoIcon,
  PlayIcon,
} from "../../ui/Icons.tsx";
import {
  backdropUrl,
  formatScore,
  posterUrl,
  primarySynopsis,
  primaryTitle,
} from "../../ui/mediaHelpers.ts";

export interface HeroSpotlightProps {
  items: CanonicalMedia[];
  onPlay: (media: CanonicalMedia) => void;
  onOpenDetails: (media: CanonicalMedia) => void;
}

export function HeroSpotlight({
  items,
  onPlay,
  onOpenDetails,
}: HeroSpotlightProps) {
  const featured = items.slice(0, 5);
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    setIndex((prev) => (prev >= featured.length ? 0 : prev));
  }, [featured.length]);

  useEffect(() => {
    if (featured.length <= 1 || paused) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        setIndex((prev) => (prev + 1) % featured.length);
      }
    }, 8000);
    return () => window.clearInterval(timer);
  }, [featured.length, paused]);

  const current = featured[index];
  if (!current) return null;

  const domain = current.ref?.domain ?? current.metadata?.domain;
  const title = primaryTitle(current);
  const backdrop = backdropUrl(current) ?? posterUrl(current);
  const synopsis = primarySynopsis(current);
  const score = formatScore(current.metadata?.communityScore);
  const total = current.metadata?.totalEpisodes;
  const progress = current.profileEntry?.progressCount ?? 0;

  const metaParts = [
    current.metadata?.releaseYear ? String(current.metadata.releaseYear) : "",
    score,
    total && domain !== "MEDIA_DOMAIN_MOVIE" ? `${total} Episodes` : "",
    (current.metadata?.genres ?? []).slice(0, 2).join(", "),
  ].filter(Boolean);

  const isCompleted =
    current.profileEntry?.status === "WATCH_STATUS_COMPLETED" ||
    (total !== undefined && total > 0 && progress >= total);

  const playLabel = isCompleted
    ? "Rewatch"
    : progress > 0 && domain !== "MEDIA_DOMAIN_MOVIE"
      ? `Resume Ep ${progress + 1}`
      : progress > 0
        ? "Resume"
        : "Play";

  return (
    <section
      className="hero-spotlight"
      aria-label="Featured title"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      {backdrop ? (
        <SmartImage
          src={backdrop}
          className="hero-backdrop-img"
          domain={domain}
          fallbackSize={48}
          loading="eager"
        />
      ) : (
        <div className="hero-backdrop-fallback" aria-hidden="true" />
      )}
      <div className="hero-scrim-bottom" aria-hidden="true" />
      <div className="hero-scrim-left" aria-hidden="true" />

      {featured.length > 1 && (
        <>
          <button
            type="button"
            className="icon-btn hero-chevron hero-chevron-left"
            aria-label="Previous featured title"
            onClick={() =>
              setIndex((prev) => (prev - 1 + featured.length) % featured.length)
            }
          >
            <ChevronLeftIcon size={20} />
          </button>
          <button
            type="button"
            className="icon-btn hero-chevron hero-chevron-right"
            aria-label="Next featured title"
            onClick={() => setIndex((prev) => (prev + 1) % featured.length)}
          >
            <ChevronRightIcon size={20} />
          </button>
        </>
      )}

      <div className="hero-content">
        <div className="hero-meta-block">
          <h1 className="hero-title">{title}</h1>
          {metaParts.length > 0 && (
            <p className="hero-subtitle-line tabular">
              {metaParts.join(" · ")}
            </p>
          )}
          {synopsis && <p className="hero-synopsis">{synopsis}</p>}
          <div className="hero-actions">
            <button
              type="button"
              data-testid="hero-play-button"
              className="action-pill action-pill-primary"
              onClick={() => onPlay(current)}
            >
              <PlayIcon size={16} />
              <span>{playLabel}</span>
            </button>
            <button
              type="button"
              data-testid="hero-details-button"
              className="action-pill action-pill-secondary"
              onClick={() => onOpenDetails(current)}
            >
              <InfoIcon size={16} />
              <span>Details</span>
            </button>
          </div>
        </div>

        {featured.length > 1 && (
          <div className="hero-dots" role="tablist" aria-label="Featured slides">
            {featured.map((item, i) => (
              <button
                key={item.ref?.canonicalId ?? i}
                type="button"
                role="tab"
                aria-selected={i === index}
                aria-label={`Slide ${i + 1}: ${primaryTitle(item)}`}
                className={`hero-dot ${i === index ? "active" : ""}`}
                onClick={() => setIndex(i)}
              />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
