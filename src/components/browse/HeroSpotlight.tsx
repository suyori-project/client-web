import { memo, useEffect, useRef, useState } from "react";
import type { CanonicalMedia } from "../../api/types.ts";
import { SmartImage } from "../../ui/ArtworkFallback.tsx";
import {
  ChevronDownIcon,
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
  alwaysChoose?: boolean;
  onPlay: (media: CanonicalMedia) => void;
  onPrewarm?: (media: CanonicalMedia) => void;
  onOpenVersions?: (media: CanonicalMedia) => void;
  onOpenDetails: (media: CanonicalMedia) => void;
}

export const HeroSpotlight = memo(function HeroSpotlight({
  items,
  alwaysChoose = false,
  onPlay,
  onPrewarm,
  onOpenVersions,
  onOpenDetails,
}: HeroSpotlightProps) {
  const featured = items.slice(0, 5);
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const pinnedFirstId = useRef<string | undefined>(undefined);
  const [prevBackdrop, setPrevBackdrop] = useState<string | undefined>(undefined);
  const lastBackdropRef = useRef<string | undefined>(undefined);

  // Lock the initial hero slide order by pinning the first rendered item ID so
  // late-arriving data never swaps Slide 0 out from under the viewer.
  const ordered = (() => {
    if (featured.length <= 1) return featured;
    if (!pinnedFirstId.current && featured[0]?.ref?.canonicalId) {
      pinnedFirstId.current = featured[0].ref.canonicalId;
    }
    const pinnedIdx = featured.findIndex(
      (item) => item.ref?.canonicalId === pinnedFirstId.current,
    );
    if (pinnedIdx <= 0) return featured;
    const pinned = featured[pinnedIdx]!;
    return [pinned, ...featured.filter((_, i) => i !== pinnedIdx)];
  })();

  useEffect(() => {
    setIndex((prev) => (prev >= ordered.length ? 0 : prev));
  }, [ordered.length]);

  useEffect(() => {
    if (ordered.length <= 1 || paused) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        setIndex((prev) => (prev + 1) % ordered.length);
      }
    }, 8000);
    return () => window.clearInterval(timer);
  }, [ordered.length, paused]);

  const current = ordered[index];
  const domain = current?.ref?.domain ?? current?.metadata?.domain;
  const title = current ? primaryTitle(current) : "";
  const backdrop = current ? (backdropUrl(current) ?? posterUrl(current)) : undefined;

  useEffect(() => {
    if (backdrop && lastBackdropRef.current && lastBackdropRef.current !== backdrop) {
      const old = lastBackdropRef.current;
      setPrevBackdrop(old);
      const timer = window.setTimeout(() => setPrevBackdrop(undefined), 260);
      lastBackdropRef.current = backdrop;
      return () => window.clearTimeout(timer);
    }
    lastBackdropRef.current = backdrop;
  }, [backdrop]);

  if (!current) return null;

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

  const showSplitChevron = !alwaysChoose && Boolean(onOpenVersions);

  return (
    <section
      className="hero-spotlight"
      aria-label="Featured title"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      {prevBackdrop && (
        <img
          src={prevBackdrop}
          alt=""
          className="hero-backdrop-img hero-backdrop-prev"
          aria-hidden="true"
        />
      )}
      {backdrop ? (
        <SmartImage
          key={backdrop}
          src={backdrop}
          className="hero-backdrop-img hero-backdrop-active"
          domain={domain}
          fallbackSize={48}
          loading="eager"
          fadeIn={false}
        />
      ) : (
        <div className="hero-backdrop-fallback" aria-hidden="true" />
      )}
      <div className="hero-scrim-bottom" aria-hidden="true" />
      <div className="hero-scrim-left" aria-hidden="true" />

      {ordered.length > 1 && (
        <>
          <button
            type="button"
            className="icon-btn hero-chevron hero-chevron-left"
            aria-label="Previous featured title"
            onClick={() =>
              setIndex((prev) => (prev - 1 + ordered.length) % ordered.length)
            }
          >
            <ChevronLeftIcon size={20} />
          </button>
          <button
            type="button"
            className="icon-btn hero-chevron hero-chevron-right"
            aria-label="Next featured title"
            onClick={() => setIndex((prev) => (prev + 1) % ordered.length)}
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
            {showSplitChevron ? (
              <div className="action-pill-split">
                <button
                  type="button"
                  data-testid="hero-play-button"
                  className="action-pill action-pill-primary action-pill-split-main"
                  onPointerEnter={() => onPrewarm?.(current)}
                  onFocus={() => onPrewarm?.(current)}
                  onClick={() => onPlay(current)}
                >
                  <PlayIcon size={16} />
                  <span>{playLabel}</span>
                </button>
                <span className="action-pill-split-divider" aria-hidden="true" />
                <button
                  type="button"
                  data-testid="hero-versions-chevron"
                  className="action-pill action-pill-primary action-pill-split-chevron"
                  aria-label="Choose version"
                  title="Choose version"
                  onPointerEnter={() => onPrewarm?.(current)}
                  onFocus={() => onPrewarm?.(current)}
                  onClick={() => onOpenVersions?.(current)}
                >
                  <ChevronDownIcon size={16} />
                </button>
              </div>
            ) : (
              <button
                type="button"
                data-testid="hero-play-button"
                className="action-pill action-pill-primary"
                onPointerEnter={() => onPrewarm?.(current)}
                onFocus={() => onPrewarm?.(current)}
                onClick={() => onPlay(current)}
              >
                <PlayIcon size={16} />
                <span>{playLabel}</span>
              </button>
            )}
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

        {ordered.length > 1 && (
          <div className="hero-dots" role="tablist" aria-label="Featured slides">
            {ordered.map((item, i) => (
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
});
