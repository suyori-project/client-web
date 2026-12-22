import { useEffect, useMemo, useRef, useState } from "react";
import type { SuyoriConnectClient } from "../../api/connectClient.ts";
import type { CanonicalMedia, MediaDomain } from "../../api/types.ts";
import { useDiscovery, type Placement } from "../../hooks/useDiscovery.ts";
import { ContinueWatchingCard } from "../../ui/ContinueWatchingCard.tsx";
import { ChevronLeftIcon, ChevronRightIcon } from "../../ui/Icons.tsx";
import { backdropUrl } from "../../ui/mediaHelpers.ts";
import { PosterCard } from "../../ui/PosterCard.tsx";
import { HeroSpotlight } from "./HeroSpotlight.tsx";

export interface HomeViewProps {
  client: SuyoriConnectClient;
  profileId: string;
  placement: Placement;
  onSelectMedia: (media: CanonicalMedia) => void;
  onPlayMedia: (media: CanonicalMedia) => void;
  onOpenSearch: () => void;
  onOpenSettings: () => void;
}

function ShelfRow({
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
    el.scrollBy({ left: dir * Math.max(360, el.clientWidth * 0.78), behavior: "smooth" });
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
}

export function HomeView({
  client,
  profileId,
  placement,
  onSelectMedia,
  onPlayMedia,
  onOpenSearch,
  onOpenSettings,
}: HomeViewProps) {
  const { results, load } = useDiscovery(client, profileId, placement);
  const { loading, error, shelves, items } = results;
  const [continueItems, setContinueItems] = useState<CanonicalMedia[]>([]);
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
    const controller = new AbortController();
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
        if (projected.length > 0) {
          setContinueItems(projected);
          return;
        }
        setContinueItems([]);
      })
      .catch(() => {
        if (!controller.signal.aborted) setContinueItems([]);
      });
    return () => controller.abort();
  }, [client, profileId, placement.domain]);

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

  const hasAnyShelfItems = (shelves ?? []).some((s) => (s.items?.length ?? 0) > 0);
  const isTrulyEmpty =
    !loading &&
    !error &&
    heroItems.length === 0 &&
    !hasAnyShelfItems &&
    (items?.length ?? 0) === 0;

  return (
    <div className="home-view" data-placement={placement.id}>
      {loading && heroItems.length === 0 ? (
        <>
          <div className="skeleton" style={{ height: 540, borderRadius: 0 }} />
          <div className="home-shelves">
            <div className="shelf-rail">
              {[0, 1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="skeleton"
                  style={{ flex: "0 0 312px", aspectRatio: "16 / 9" }}
                />
              ))}
            </div>
            <div className="shelf-rail">
              {[0, 1, 2, 3, 4, 5, 6].map((i) => (
                <div
                  key={i}
                  className="skeleton"
                  style={{ flex: "0 0 184px", aspectRatio: "2 / 3" }}
                />
              ))}
            </div>
          </div>
        </>
      ) : null}

      {!loading && heroItems.length > 0 && (
        <HeroSpotlight
          items={heroItems}
          onPlay={onPlayMedia}
          onOpenDetails={onSelectMedia}
        />
      )}

      <div
        className={`home-shelves${heroItems.length === 0 ? " home-shelves-no-hero" : ""}`}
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

        {continueItems.length > 0 && (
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
                />
              ))}
            </div>
          </section>
        )}

        {shelves?.map((shelf) =>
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

        {items && items.length > 0 && (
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
  switch (id) {
    case "anime":
      return {
        id: "anime_home",
        label: "Anime",
        domain: "MEDIA_DOMAIN_ANIME" as MediaDomain,
      };
    case "shows":
      return {
        id: "shows_home",
        label: "Shows",
        domain: "MEDIA_DOMAIN_SHOW" as MediaDomain,
      };
    case "movies":
      return {
        id: "movies_home",
        label: "Movies",
        domain: "MEDIA_DOMAIN_MOVIE" as MediaDomain,
      };
    case "home":
    default:
      return { id: "home", label: "Home" };
  }
}
