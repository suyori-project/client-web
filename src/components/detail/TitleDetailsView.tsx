import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  makeIdempotencyKey,
  type SuyoriConnectClient,
} from "../../api/connectClient.ts";
import type {
  CanonicalMedia,
  CanonicalMediaRelation,
  EpisodeMetadata,
  LibraryEntry,
} from "../../api/types.ts";
import { useDelayedBusy } from "../../hooks/useDelayedBusy.ts";
import {
  prewarmPlaybackOptions,
  useDiscoveryPrewarm,
} from "../../hooks/useDiscoveryPrewarm.ts";
import { pickInitialEpisode } from "../../hooks/useMediaDetail.ts";
import { useSyncConflicts } from "../../hooks/useSyncConflicts.ts";
import { BadgePill } from "../../ui/ActionPill.tsx";
import { SmartImage } from "../../ui/ArtworkFallback.tsx";
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  ChevronDownIcon,
  PlayIcon,
} from "../../ui/Icons.tsx";
import {
  backdropUrl,
  formatAirTime,
  formatDomain,
  formatEpisodeCode,
  formatReleaseStatus,
  formatScore,
  posterUrl,
  primarySynopsis,
  primaryTitle,
  secondaryTitle,
} from "../../ui/mediaHelpers.ts";
import { ConflictDrawer } from "../browse/ConflictDrawer.tsx";
import { EpisodeGrid } from "./EpisodeGrid.tsx";
import { InlineLibraryBar } from "./InlineLibraryBar.tsx";
import { RelatedRail } from "./RelatedRail.tsx";

export interface TitleDetailsViewProps {
  client: SuyoriConnectClient;
  profileId: string;
  media: CanonicalMedia;
  episodes: EpisodeMetadata[];
  selectedEpisode?: EpisodeMetadata;
  relations: CanonicalMediaRelation[];
  status: "loading" | "ready" | "failed";
  alwaysChoose?: boolean;
  onBack: () => void;
  onRetry: () => void;
  onSelectRelation: (media: CanonicalMedia) => void;
  onPlay: (episode?: EpisodeMetadata) => void;
  onOpenVersions: (episode?: EpisodeMetadata) => void;
  onEntryUpdated: (entry?: LibraryEntry) => void;
  onToast: (message: string) => void;
}

export const TitleDetailsView = memo(function TitleDetailsView({
  client,
  profileId,
  media,
  episodes,
  selectedEpisode,
  relations,
  status,
  alwaysChoose = false,
  onBack,
  onRetry,
  onSelectRelation,
  onPlay,
  onOpenVersions,
  onEntryUpdated,
  onToast,
}: TitleDetailsViewProps) {
  const [expandedSynopsis, setExpandedSynopsis] = useState(false);
  const [synopsisOverflows, setSynopsisOverflows] = useState(false);
  const synopsisRef = useRef<HTMLParagraphElement | null>(null);
  const [conflictDrawerOpen, setConflictDrawerOpen] = useState(false);
  const canonicalMediaId = media.ref?.canonicalId ?? "";
  const domain = media.ref?.domain ?? media.metadata?.domain;
  const title = primaryTitle(media);
  const origTitle = secondaryTitle(media);
  const backdrop = backdropUrl(media) ?? posterUrl(media);
  const poster = posterUrl(media);
  const synopsis = primarySynopsis(media);

  useLayoutEffect(() => {
    setExpandedSynopsis(false);
  }, [canonicalMediaId, synopsis]);

  useLayoutEffect(() => {
    const el = synopsisRef.current;
    if (!synopsis || !el) {
      setSynopsisOverflows(false);
      return;
    }
    if (expandedSynopsis) return;
    const measure = () => {
      setSynopsisOverflows(el.scrollHeight > el.clientHeight + 1);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [synopsis, expandedSynopsis]);
  const entry = media.profileEntry;
  const score = formatScore(media.metadata?.communityScore);
  const releaseStatus = formatReleaseStatus(media.metadata?.releaseStatus);
  const studios = (media.metadata?.studios ?? []).slice(0, 2).join(", ");
  const total = media.metadata?.totalEpisodes;

  const review = useSyncConflicts(client, profileId, canonicalMediaId);
  const showEpisodeSkeleton = useDelayedBusy(
    status === "loading" && episodes.length === 0,
  );

  const facts = [
    media.metadata?.releaseYear ? String(media.metadata.releaseYear) : "",
    formatDomain(domain),
    total && domain !== "MEDIA_DOMAIN_MOVIE" ? `${total} Episodes` : "",
    releaseStatus,
    score,
    studios,
  ].filter(Boolean);

  const isMovie = domain === "MEDIA_DOMAIN_MOVIE";
  const nextEpisode = useMemo(() => {
    if (episodes.length > 0) {
      return pickInitialEpisode(episodes, entry) ?? selectedEpisode ?? episodes[0];
    }
    return selectedEpisode;
  }, [episodes, entry, selectedEpisode]);
  const prewarmEpisodeId = isMovie
    ? undefined
    : nextEpisode?.episodeRef?.canonicalEpisodeId;
  useDiscoveryPrewarm({
    client,
    profileId,
    canonicalMediaId,
    canonicalEpisodeId: prewarmEpisodeId,
    enabled:
      status === "ready" &&
      Boolean(canonicalMediaId) &&
      (isMovie || Boolean(prewarmEpisodeId)),
  });

  const handlePrewarmPrimary = useCallback(() => {
    if (status !== "ready" || !canonicalMediaId) return;
    if (!isMovie && !prewarmEpisodeId) return;
    prewarmPlaybackOptions(client, {
      profileId,
      canonicalMediaId,
      canonicalEpisodeId: prewarmEpisodeId,
    });
  }, [client, profileId, canonicalMediaId, isMovie, prewarmEpisodeId, status]);

  const handlePrewarmEpisode = useCallback(
    (ep: EpisodeMetadata) => {
      const epId = ep.episodeRef?.canonicalEpisodeId;
      if (!canonicalMediaId || !epId) return;
      prewarmPlaybackOptions(client, {
        profileId,
        canonicalMediaId,
        canonicalEpisodeId: epId,
      });
    },
    [client, profileId, canonicalMediaId],
  );

  const progress = entry?.progressCount ?? 0;
  const hasWatchHistory =
    progress > 0 || (entry?.watchedEpisodeIds?.length ?? 0) > 0;
  const primaryLabel =
    isMovie
      ? entry?.status === "WATCH_STATUS_COMPLETED"
        ? "Rewatch"
        : "Play"
      : entry?.status === "WATCH_STATUS_COMPLETED"
        ? "Rewatch"
        : nextEpisode && hasWatchHistory
          ? `Resume ${formatEpisodeCode(nextEpisode)}`
          : nextEpisode
            ? `Play ${formatEpisodeCode(nextEpisode)}`
            : "Play";

  const nextAirText = (() => {
    if (!media.metadata?.nextAiringAt) return "";
    const d = new Date(media.metadata.nextAiringAt);
    if (Number.isNaN(d.getTime())) return "";
    const day = d.toLocaleDateString([], {
      weekday: "short",
      month: "short",
      day: "numeric",
    });
    const time = formatAirTime(media.metadata.nextAiringAt);
    const epNum = media.metadata.nextAiringEpisode;
    return `${epNum !== undefined ? `Episode ${epNum}` : "Next episode"} airs ${day} at ${time}`;
  })();

  async function handleToggleWatched(ep: EpisodeMetadata, watched: boolean) {
    const epId = ep.episodeRef?.canonicalEpisodeId;
    if (!epId || !canonicalMediaId) return;
    try {
      const res = await client.library.markEpisodeWatched({
        profileId,
        canonicalMediaId,
        canonicalEpisodeId: epId,
        watched,
        idempotencyKey: makeIdempotencyKey("ep"),
        watchedAt: watched ? new Date().toISOString() : undefined,
      });
      if (res.entry) {
        onEntryUpdated(res.entry);
        onToast(watched ? "Marked as watched" : "Marked as unwatched");
      }
    } catch {
      onToast("Couldn't update episode status.");
    }
  }

  return (
    <div className="detail-page">
      <div className="detail-hero">
        <div className="detail-hero-backdrop" aria-hidden="true">
          {backdrop ? (
            <SmartImage
              src={backdrop}
              className="detail-hero-img"
              domain={domain}
              fallbackSize={48}
              loading="eager"
              fadeIn={false}
            />
          ) : (
            <div className="hero-backdrop-fallback" />
          )}
          <div className="hero-scrim-bottom" />
          <div className="hero-scrim-left" />
        </div>

        <button
          type="button"
          className="icon-btn detail-back-btn"
          aria-label="Back"
          onClick={onBack}
        >
          <ArrowLeftIcon size={18} />
        </button>

        {review.conflicts.length > 0 && (
          <button
            type="button"
            className="conflict-pill-btn detail-conflict-pill tabular"
            data-testid="media-conflict-banner"
            onClick={() => setConflictDrawerOpen(true)}
          >
            <AlertTriangleIcon size={14} />
            <span>
              {review.conflicts.length} sync conflict
              {review.conflicts.length === 1 ? "" : "s"}
            </span>
          </button>
        )}

        <div className="detail-hero-content">
          <div className="detail-poster">
            <SmartImage
              src={poster}
              domain={domain}
              fallbackSize={36}
              loading="eager"
              fadeIn={false}
            />
          </div>

          <div className="detail-meta-col">
            <h1 className="detail-title">{title}</h1>
            {origTitle && <p className="detail-orig-title">{origTitle}</p>}
            {facts.length > 0 && (
              <div className="detail-facts tabular">{facts.join(" · ")}</div>
            )}
            {(media.metadata?.genres?.length ?? 0) > 0 && (
              <div className="detail-genres">
                {(media.metadata?.genres ?? []).slice(0, 5).map((g) => (
                  <BadgePill key={g} tone="neutral">
                    {g}
                  </BadgePill>
                ))}
              </div>
            )}
            {nextAirText && (
              <div className="detail-next-air tabular">{nextAirText}</div>
            )}
            {synopsis && (
              <>
                <p
                  ref={synopsisRef}
                  className={`detail-synopsis${expandedSynopsis ? "" : " clamped"}`}
                >
                  {synopsis}
                </p>
                {(synopsisOverflows || expandedSynopsis) && (
                  <button
                    type="button"
                    className="detail-more-link"
                    onClick={() => setExpandedSynopsis((p) => !p)}
                  >
                    {expandedSynopsis ? "Less" : "More"}
                  </button>
                )}
              </>
            )}

            <div className="detail-action-row">
              {alwaysChoose ? (
                <button
                  type="button"
                  className="action-pill action-pill-primary"
                  data-testid="detail-play-button"
                  onPointerEnter={handlePrewarmPrimary}
                  onFocus={handlePrewarmPrimary}
                  onClick={() => onPlay(nextEpisode)}
                >
                  <PlayIcon size={16} />
                  <span>{primaryLabel}</span>
                </button>
              ) : (
                <div className="action-pill-split">
                  <button
                    type="button"
                    className="action-pill action-pill-primary action-pill-split-main"
                    data-testid="detail-play-button"
                    onPointerEnter={handlePrewarmPrimary}
                    onFocus={handlePrewarmPrimary}
                    onClick={() => onPlay(nextEpisode)}
                  >
                    <PlayIcon size={16} />
                    <span>{primaryLabel}</span>
                  </button>
                  <span className="action-pill-split-divider" aria-hidden="true" />
                  <button
                    type="button"
                    className="action-pill action-pill-primary action-pill-split-chevron"
                    data-testid="detail-versions-chevron"
                    aria-label="Choose version"
                    title="Choose version"
                    onPointerEnter={handlePrewarmPrimary}
                    onFocus={handlePrewarmPrimary}
                    onClick={() => onOpenVersions(nextEpisode)}
                  >
                    <ChevronDownIcon size={16} />
                  </button>
                </div>
              )}

              {status !== "failed" && (
                <InlineLibraryBar
                  client={client}
                  profileId={profileId}
                  canonicalMediaId={canonicalMediaId}
                  totalEpisodes={total}
                  entry={entry}
                  disabled={status !== "ready" || !canonicalMediaId}
                  onEntryUpdated={onEntryUpdated}
                  onEntryDeleted={() => onEntryUpdated(undefined)}
                  onToast={onToast}
                />
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="detail-body">
        {status === "failed" && (
          <div className="banner banner-error" role="alert">
            <span>Couldn&apos;t load this title.</span>
            <button
              type="button"
              className="action-pill action-pill-secondary action-pill-sm"
              onClick={onRetry}
            >
              Retry
            </button>
          </div>
        )}

        {showEpisodeSkeleton && (
          <section className="episodes-section" aria-hidden="true">
            <div className="episodes-header">
              <div className="skeleton skeleton-heading" />
            </div>
            <div className="episode-grid">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="episode-card episode-card-skeleton">
                  <div className="episode-main-btn">
                    <div className="episode-still skeleton" />
                    <div className="episode-info">
                      <div className="skeleton skeleton-line" />
                      <div className="skeleton skeleton-line-short" />
                      <div className="skeleton skeleton-line-synopsis" />
                    </div>
                  </div>
                  <div className="episode-actions" aria-hidden="true">
                    <div className="ep-action-btn" />
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        <EpisodeGrid
          media={media}
          episodes={episodes}
          entry={entry}
          onPlayEpisode={(ep) => onPlay(ep)}
          onPrewarmEpisode={handlePrewarmEpisode}
          onOpenVersions={(ep) => onOpenVersions(ep)}
          onToggleWatched={(ep, watched) => void handleToggleWatched(ep, watched)}
        />

        <RelatedRail
          media={media}
          relations={relations}
          onSelect={onSelectRelation}
        />
      </div>

      {conflictDrawerOpen && (
        <ConflictDrawer
          open={conflictDrawerOpen}
          onClose={() => setConflictDrawerOpen(false)}
          conflicts={review.conflicts}
          busy={review.resolving || review.loading}
          titleLookup={() => title}
          onResolve={async (conflict, policy) => {
            const res = await review.resolve(conflict, policy);
            if (res) {
              onEntryUpdated(res.entry);
              onToast("Conflict resolved");
            }
          }}
        />
      )}
    </div>
  );
});
