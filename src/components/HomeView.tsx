import { useState } from "react";
import type { SuyoriConnectClient } from "../api/connectClient.ts";
import type { CanonicalMedia, MediaDomain } from "../api/types.ts";
import { useDiscovery, type Placement } from "../hooks/useDiscovery.ts";
import { useLibraryAdd } from "../hooks/useLibraryAdd.ts";
import { MediaCard } from "./MediaCard.tsx";

const PLACEMENTS = [
  { id: "home", label: "Home" },
  { id: "anime_home", label: "Anime", domain: "MEDIA_DOMAIN_ANIME" },
  { id: "shows_home", label: "Shows", domain: "MEDIA_DOMAIN_SHOW" },
  { id: "movies_home", label: "Movies", domain: "MEDIA_DOMAIN_MOVIE" },
  { id: "discover", label: "Discover" },
] as const satisfies readonly Placement[];

export type PlacementName = (typeof PLACEMENTS)[number]["id"];

export interface HomeViewProps {
  client: SuyoriConnectClient;
  profileId: string;
  defaultDomain?: MediaDomain;
  onSelectMedia: (media: CanonicalMedia) => void;
}

export function HomeView(props: HomeViewProps) {
  const { client, profileId, defaultDomain } = props;
  const [placement, setPlacement] = useState<Placement>(
    PLACEMENTS.find((p) => "domain" in p && p.domain === defaultDomain) ??
      PLACEMENTS[0],
  );
  const library = useLibraryAdd(client, profileId);

  return (
    <div className="home-view">
      <div className="placement-tabs" role="tablist" aria-label="Placements">
        {PLACEMENTS.map((tab, index) => (
          <button
            key={tab.id}
            id={`tab-${tab.id}`}
            type="button"
            role="tab"
            aria-selected={placement.id === tab.id}
            aria-controls="browse-results"
            tabIndex={placement.id === tab.id ? 0 : -1}
            className={`tab-btn ${placement.id === tab.id ? "active" : ""}`}
            onClick={() => setPlacement(tab)}
            onKeyDown={(event) => {
              const count = PLACEMENTS.length;
              const target = {
                ArrowLeft: (index + count - 1) % count,
                ArrowRight: (index + 1) % count,
                Home: 0,
                End: count - 1,
              }[event.key];
              if (target === undefined) return;
              event.preventDefault();
              const next = PLACEMENTS[target]!;
              setPlacement(next);
              document.getElementById(`tab-${next.id}`)?.focus();
            }}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <BrowsePanel
        key={placement.id}
        {...props}
        placement={placement}
        library={library}
      />
    </div>
  );
}

function BrowsePanel({
  client,
  profileId,
  placement,
  library,
  onSelectMedia,
}: HomeViewProps & {
  placement: Placement;
  library: ReturnType<typeof useLibraryAdd>;
}) {
  const [query, setQuery] = useState("");
  const [domain, setDomain] = useState<MediaDomain | "">(
    placement.domain ?? "",
  );
  const { results, load, search, setSearch } = useDiscovery(
    client,
    profileId,
    placement,
  );
  const { loading, error, shelves, items, next } = results;

  const renderCard = (media: CanonicalMedia) => (
    <MediaCard
      key={media.ref?.canonicalId}
      media={media}
      library={library}
      onSelect={onSelectMedia}
    />
  );

  return (
    <div
      role="tabpanel"
      id="browse-results"
      aria-labelledby={`tab-${placement.id}`}
    >
      <form
        className="search-bar"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          const text = query.trim();
          setSearch(
            text || domain
              ? { query: text, domain: domain || undefined }
              : null,
          );
        }}
      >
        <select
          aria-label="Filter domain"
          disabled={Boolean(placement.domain)}
          value={domain}
          onChange={(event) =>
            setDomain(event.target.value as MediaDomain | "")
          }
        >
          <option value="">All domains</option>
          <option value="MEDIA_DOMAIN_ANIME">Anime</option>
          <option value="MEDIA_DOMAIN_SHOW">Shows</option>
          <option value="MEDIA_DOMAIN_MOVIE">Movies</option>
        </select>
        <input
          type="search"
          aria-label="Search titles"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search canonical library..."
        />
        <button
          type="submit"
          className="btn btn-secondary"
          disabled={Boolean(loading && search)}
        >
          {loading && search ? "Searching..." : "Search"}
        </button>
        {search && (
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => {
              setQuery("");
              setDomain(placement.domain ?? "");
              setSearch(null);
            }}
          >
            Clear
          </button>
        )}
      </form>

      {error && (
        <div className="banner banner-error" role="alert">
          {error}{" "}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => void load(next)}
          >
            Retry
          </button>
        </div>
      )}

      {loading && !items && (
        <p role="status" className="muted">
          Loading titles…
        </p>
      )}
      {items && (
        <section className="shelf-section" aria-busy={loading}>
          <div className="shelf-header">
            <h2>
              {search ? `Search Results (${items.length})` : placement.label}
            </h2>
          </div>
          {items.length ? (
            <div className="media-grid">{items.map(renderCard)}</div>
          ) : (
            <p className="muted">No matching items found.</p>
          )}
          {next && !error && (
            <button
              type="button"
              disabled={loading}
              className="btn btn-secondary"
              onClick={() => void load(next)}
            >
              {loading ? "Loading…" : "Load more"}
            </button>
          )}
        </section>
      )}
      {shelves?.length === 0 && (
        <div className="panel muted">
          No shelves are available here. Try searching for a title.
        </div>
      )}
      {shelves?.map((shelf) => (
        <section
          key={shelf.shelfId}
          className="shelf-section"
          data-shelf-id={shelf.shelfId}
        >
          <div className="shelf-header">
            <h2>{shelf.title}</h2>
            {shelf.degraded && (
              <span className="pill pill-warn" role="status">
                Stale: {shelf.degradationReason || "upstream catalog degraded"}
              </span>
            )}
          </div>
          {shelf.items?.length ? (
            <div className="media-row">{shelf.items.map(renderCard)}</div>
          ) : (
            <p className="muted">No items currently match this shelf.</p>
          )}
        </section>
      ))}
    </div>
  );
}
