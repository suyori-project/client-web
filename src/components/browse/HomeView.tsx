import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SuyoriConnectClient } from "../../api/connectClient.ts";
import type { CanonicalMedia, MediaDomain } from "../../api/types.ts";
import { useDelayedBusy } from "../../hooks/useDelayedBusy.ts";
import {
  HOME_DISCOVERY_PREWARM_DELAY_MS,
  prewarmMediaPlaybackOptions,
} from "../../hooks/useDiscoveryPrewarm.ts";
import { useDiscovery, type Placement } from "../../hooks/useDiscovery.ts";
import { viewCache } from "../../state/viewCache.ts";
import { ContinueWatchingCard } from "../../ui/ContinueWatchingCard.tsx";
import { ChevronLeftIcon, ChevronRightIcon } from "../../ui/Icons.tsx";
import { backdropUrl } from "../../ui/mediaHelpers.ts";
import { PosterCard } from "../../ui/PosterCard.tsx";
import { HeroSpotlight } from "./HeroSpotlight.tsx";

export interface HomeViewProps {
  client: SuyoriConnectClient;
  profileId: string;
  placement: Placement;
  alwaysChoose?: boolean;
  deferRefresh?: boolean;
  onSelectMedia: (media: CanonicalMedia) => void;
  onPlayMedia: (media: CanonicalMedia) => void;
  onOpenVersions?: (media: CanonicalMedia) => void;
  onOpenSearch: () => void;
  onOpenSettings: () => void;
}

const DOMAIN_PLACEMENTS: Record<
  "home" | "anime" | "shows" | "movies",
  Placement
> = {
  home: { id: "home", label: "Home" },
  anime: {
    id: "anime_home",
    label: "Anime",
    domain: "MEDIA_DOMAIN_ANIME" as MediaDomain,
  },
  shows: {
    id: "shows_home",
    label: "Shows",
    domain: "MEDIA_DOMAIN_SHOW" as MediaDomain,
  },
  movies: {
    id: "movies_home",
    label: "Movies",
    domain: "MEDIA_DOMAIN_MOVIE" as MediaDomain,
  },
};

const ShelfRow = memo(function ShelfRow({
  title,
  degraded,
  items,
  onSelectMedia,
}: {
  title: string;
  degraded?: boolean;
  items: CanonicalMedia[];
  onSelectMedia: (media: CanonicalMedia) => void;
}) {
  const railRef = useRef<HTMLDivElement>(null);

  const scroll = (dir: number) => {
    const el = railRef.current;
    if (!el) return;
    el.scrollBy({
      left: dir * Math.max(360, el.clientWidth * 0.78),
      behavior: "smooth",
    });
  };

  return (
    <section className="shelf-section">
      <div className="shelf-header">
        <div className="shelf-title-group">
          <h2>{title}</h2>
          {degraded && (
            <span className="badge-pill badge-pill-filler" role="status">
              Some sources unavailable
            </span>
          )}
        </div>
        {items.length > 4 && (
          <div className="shelf-scroll-controls">
            <button
              type="button"
              className="icon-btn"
              aria-label={`Scroll ${title} left`}
              onClick={() => scroll(-1)}
            >
              <ChevronLeftIcon size={16} />
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-label={`Scroll ${title} right`}
              onClick={() => scroll(1)}
            >
              <ChevronRightIcon size={16} />
            </button>
          </div>
        )}
      </div>
      <div className="shelf-rail" ref={railRef}>
        {items.map((item) => (
          <PosterCard
            key={item.ref?.canonicalId}
            media={item}
            onSelect={onSelectMedia}
          />
        ))}
      </div>
    </section>
  );
});

export function HomeView({
  client,
  profileId,
  placement,
  alwaysChoose = false,
  deferRefresh = false,
  onSelectMedia,
  onPlayMedia,
  onOpenVersions,
  onOpenSearch,
  onOpenSettings,
}: HomeViewProps) {
  const { results, load } = useDiscovery(client, profileId, placement, {
    deferRefresh,
  });
  const { loading, error, shelves, items } = results;
  const cachedCw = viewCache.getContinueWatching(profileId, placement.domain);
  const [continueItems, setContinueItems] = useState<CanonicalMedia[]>(
    () => cachedCw ?? [],
  );
  const [cwSettled, setCwSettled] = useState(() => cachedCw !== undefined);
  const cwRailRef = useRef<HTMLDivElement>(null);

  const scrollContinue = (dir: number) => {
    const el = cwRailRef.current;
    if (!el) return;
    el.scrollBy({
      left: dir * Math.max(360, el.clientWidth * 0.78),
      behavior: "smooth",
    });
  };

  useEffect(() => {
    return viewCache.subscribe((changedProfileId) => {
      if (changedProfileId !== profileId) return;
      const latest = viewCache.getContinueWatching(profileId, placement.domain);
      if (latest !== undefined) {
        setContinueItems((prev) => (prev === latest ? prev : latest));
      }
    });
  }, [profileId, placement.domain]);

  useEffect(() => {
    const controller = new AbortController();
    const existing = viewCache.getContinueWatching(profileId, placement.domain);
    if (existing !== undefined) {
      setContinueItems((prev) => (prev === existing ? prev : existing));
      setCwSettled((prev) => (prev ? prev : true));
    } else {
      setCwSettled(false);
    }
    const fetchCw = () => {
      client.library
        .listLibraryEntries(
          {
            profileId,
            domain: placement.domain,
            statuses: ["WATCH_STATUS_WATCHING", "WATCH_STATUS_REWATCHING"],
            includeMedia: true,
            page: { pageSize: 16 },
          },
          controller.signal,
        )
        .then((res) => {
          if (controller.signal.aborted) return;
          const projected = (res.media ?? []).filter(
            (m) =>
              m.ref?.canonicalId &&
              (!m.profileEntry?.status ||
                m.profileEntry.status === "WATCH_STATUS_WATCHING" ||
                m.profileEntry.status === "WATCH_STATUS_REWATCHING"),
          );
          viewCache.setContinueWatching(profileId, placement.domain, projected);
          setContinueItems(projected);
          setCwSettled(true);
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            if (existing === undefined) {
              setContinueItems([]);
            }
            setCwSettled(true);
          }
        });
    };
    if (deferRefresh && existing !== undefined) {
      const timer = window.setTimeout(fetchCw, 120);
      return () => {
        window.clearTimeout(timer);
        controller.abort();
      };
    }
    fetchCw();
    return () => controller.abort();
  }, [client, profileId, placement.domain, deferRefresh]);

  const heroItems = useMemo(() => {
    const pool = [
      ...continueItems,
      ...(shelves?.flatMap((s) => s.items ?? []) ?? []),
      ...(items ?? []),
    ];
    const seen = new Set<string>();
    const unique: CanonicalMedia[] = [];
    for (const item of pool) {
      const id = item.ref?.canonicalId;
      if (!id || seen.has(id)) continue;
      seen.add(id);
      unique.push(item);
    }
    const withBackdrop = unique.filter((m) => Boolean(backdropUrl(m)));
    return (withBackdrop.length > 0 ? withBackdrop : unique).slice(0, 5);
  }, [continueItems, shelves, items]);

  const coldLoading = Boolean(loading && !results.fromCache);
  const hasAnyShelfItems = (shelves ?? []).some((s) => (s.items?.length ?? 0) > 0);
  const hasAnyData =
    heroItems.length > 0 || hasAnyShelfItems || (items?.length ?? 0) > 0;
  // Coordinate initial below-the-fold reveal so late Continue Watching never
  // pushes already-rendered shelves downward (zero CLS).
  const shelvesReady =
    results.fromCache || (!coldLoading && cwSettled) || Boolean(error);
  const showHeroSkeleton = useDelayedBusy(heroItems.length === 0 && coldLoading);
  const showShelvesSkeleton = useDelayedBusy(
    !shelvesReady && !hasAnyData && !error,
  );

  const isTrulyEmpty =
    !coldLoading &&
    cwSettled &&
    !error &&
    heroItems.length === 0 &&
    !hasAnyShelfItems &&
    (items?.length ?? 0) === 0;

  const primaryPrewarmMedia = continueItems[0] ?? heroItems[0];
  const primaryPrewarmRef = useRef(primaryPrewarmMedia);
  primaryPrewarmRef.current = primaryPrewarmMedia;
  const primaryPrewarmId = primaryPrewarmMedia?.ref?.canonicalId ?? "";
  const primaryPrewarmDomain =
    primaryPrewarmMedia?.ref?.domain ??
    primaryPrewarmMedia?.metadata?.domain ??
    "";
  const primaryPrewarmProgress =
    primaryPrewarmMedia?.profileEntry?.progressCount ?? 0;
  const primaryPrewarmWatched =
    primaryPrewarmMedia?.profileEntry?.watchedEpisodeIds?.join(",") ?? "";
  const canPrewarmHome =
    shelvesReady &&
    cwSettled &&
    !error &&
    Boolean(profileId) &&
    Boolean(primaryPrewarmId);

  useEffect(() => {
    if (!canPrewarmHome) return;
    let pending = true;
    const timer = window.setTimeout(() => {
      if (!pending) return;
      pending = false;
      prewarmMediaPlaybackOptions(client, profileId, primaryPrewarmRef.current);
    }, HOME_DISCOVERY_PREWARM_DELAY_MS);
    return () => {
      pending = false;
      window.clearTimeout(timer);
    };
  }, [
    canPrewarmHome,
    client,
    profileId,
    primaryPrewarmId,
    primaryPrewarmDomain,
    primaryPrewarmProgress,
    primaryPrewarmWatched,
  ]);

  const handlePrewarmMedia = useCallback(
    (media: CanonicalMedia) => {
      prewarmMediaPlaybackOptions(client, profileId, media);
    },
    [client, profileId],
  );

  return (
    <div className="home-view" data-placement={placement.id}>
      {heroItems.length > 0 ? (
        <HeroSpotlight
          items={heroItems}
          alwaysChoose={alwaysChoose}
          onPlay={onPlayMedia}
          onPrewarm={handlePrewarmMedia}
          onOpenVersions={onOpenVersions}
          onOpenDetails={onSelectMedia}
        />
      ) : coldLoading || !cwSettled ? (
        <div
          className={`hero-spotlight-slot${showHeroSkeleton ? " skeleton" : ""}`}
          aria-hidden="true"
        />
      ) : null}

      <div
        className={`home-shelves${heroItems.length === 0 && !coldLoading && cwSettled ? " home-shelves-no-hero" : ""}`}
      >
        {error && (
          <div className="banner banner-error" role="alert">
            <span>Couldn&apos;t load shelves right now.</span>
            <button
              type="button"
              className="action-pill action-pill-secondary action-pill-sm"
              onClick={() => void load()}
            >
              Retry
            </button>
          </div>
        )}

        {showShelvesSkeleton && (
          <>
            <div className="shelf-section" aria-hidden="true">
              <div className="skeleton skeleton-heading" />
              <div className="shelf-rail">
                {[0, 1, 2, 3].map((i) => (
                  <div key={i} className="cw-card-skeleton">
                    <div className="skeleton cw-still-skeleton" />
                    <div className="skeleton skeleton-line" />
                    <div className="skeleton skeleton-line-short" />
                  </div>
                ))}
              </div>
            </div>
            <div className="shelf-section" aria-hidden="true">
              <div className="skeleton skeleton-heading" />
              <div className="shelf-rail">
                {[0, 1, 2, 3, 4, 5, 6].map((i) => (
                  <div key={i} className="poster-card-skeleton">
                    <div className="skeleton poster-frame-skeleton" />
                    <div className="skeleton skeleton-line" />
                    <div className="skeleton skeleton-line-short" />
                  </div>
                ))}
              </div>
            </div>
          </>
        )}

        {shelvesReady && continueItems.length > 0 && (
          <section className="shelf-section">
            <div className="shelf-header">
              <h2>Continue Watching</h2>
              {continueItems.length > 3 && (
                <div className="shelf-scroll-controls">
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="Scroll Continue Watching left"
                    onClick={() => scrollContinue(-1)}
                  >
                    <ChevronLeftIcon size={16} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="Scroll Continue Watching right"
                    onClick={() => scrollContinue(1)}
                  >
                    <ChevronRightIcon size={16} />
                  </button>
                </div>
              )}
            </div>
            <div className="shelf-rail" ref={cwRailRef}>
              {continueItems.map((media) => (
                <ContinueWatchingCard
                  key={media.ref?.canonicalId}
                  media={media}
                  onOpenDetails={onSelectMedia}
                  onPlay={onPlayMedia}
                  onPrewarm={handlePrewarmMedia}
                />
              ))}
            </div>
          </section>
        )}

        {shelvesReady &&
          shelves?.map((shelf) =>
            (shelf.items?.length ?? 0) > 0 ? (
              <ShelfRow
                key={shelf.shelfId}
                title={shelf.title}
                degraded={shelf.degraded}
                items={shelf.items ?? []}
                onSelectMedia={onSelectMedia}
              />
            ) : null,
          )}

        {shelvesReady && items && items.length > 0 && (
          <section className="shelf-section">
            <div className="shelf-header">
              <h2>{placement.label}</h2>
            </div>
            <div className="poster-grid">
              {items.map((media) => (
                <PosterCard
                  key={media.ref?.canonicalId}
                  media={media}
                  onSelect={onSelectMedia}
                />
              ))}
            </div>
          </section>
        )}

        {isTrulyEmpty && (
          <div className="empty-state">
            <p>
              Nothing here yet. Search for a title or connect a tracker to fill
              your shelves.
            </p>
            <div className="button-row">
              <button
                type="button"
                className="action-pill action-pill-primary"
                onClick={onOpenSearch}
              >
                Search Titles
              </button>
              <button
                type="button"
                className="action-pill action-pill-secondary"
                onClick={onOpenSettings}
              >
                Connect Tracker
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function domainPlacement(
  id: "home" | "anime" | "shows" | "movies",
): Placement {
  return DOMAIN_PLACEMENTS[id] ?? DOMAIN_PLACEMENTS.home;
}
