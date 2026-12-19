import { useEffect, useState } from "react";
import type { SuyoriConnectClient } from "../api/connectClient.ts";
import type {
  CanonicalMedia,
  MediaDomain,
  RenderedShelf,
} from "../api/types.ts";

export type PlacementName =
  | "home"
  | "anime_home"
  | "shows_home"
  | "movies_home"
  | "discover";

const PLACEMENTS: ReadonlyArray<{ id: PlacementName; label: string }> = [
  { id: "home", label: "Home" },
  { id: "anime_home", label: "Anime" },
  { id: "shows_home", label: "Shows" },
  { id: "movies_home", label: "Movies" },
  { id: "discover", label: "Discover" },
];

export interface HomeViewProps {
  client: SuyoriConnectClient;
  profileId: string;
  defaultDomain?: MediaDomain;
  onSelectMedia: (media: CanonicalMedia) => void;
}

export function primaryTitle(media: CanonicalMedia): string {
  const titles = media.metadata?.titles ?? [];
  const english = titles.find((t) => t.language.toLowerCase().startsWith("en"));
  return english?.value || titles[0]?.value || media.ref?.canonicalId || "Untitled";
}

export function posterUrl(media: CanonicalMedia): string | undefined {
  const artwork = media.metadata?.artwork ?? [];
  const poster = artwork.find((a) => a.kind === "poster") ?? artwork[0];
  return poster?.url;
}

export function formatDomain(domain?: MediaDomain): string {
  switch (domain) {
    case "MEDIA_DOMAIN_ANIME":
      return "Anime";
    case "MEDIA_DOMAIN_SHOW":
      return "Show";
    case "MEDIA_DOMAIN_MOVIE":
      return "Movie";
    default:
      return "Media";
  }
}

const domainPlacements: Partial<Record<MediaDomain, PlacementName>> = {
  MEDIA_DOMAIN_ANIME: "anime_home",
  MEDIA_DOMAIN_SHOW: "shows_home",
  MEDIA_DOMAIN_MOVIE: "movies_home",
};

export function HomeView({
  client,
  profileId,
  defaultDomain,
  onSelectMedia,
}: HomeViewProps) {
  const [placement, setPlacement] = useState<PlacementName>(
    (defaultDomain && domainPlacements[defaultDomain]) ?? "home",
  );
  const [shelves, setShelves] = useState<RenderedShelf[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [searchDomain, setSearchDomain] = useState<MediaDomain | "">("");
  const [searchResults, setSearchResults] = useState<CanonicalMedia[] | null>(
    null,
  );
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    if (!profileId) return;
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    client.view
      .getLayout(
        {
          profileId,
          placement,
          itemsPerShelf: 20,
        },
        controller.signal,
      )
      .then((res) => {
        setShelves(res.shelves ?? []);
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setShelves([]);
          setError(
            err instanceof Error
              ? err.message
              : `Unable to load "${placement}" shelves.`,
          );
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });

    return () => controller.abort();
  }, [client, profileId, placement]);

  async function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setSearchResults(null);
      return;
    }
    setSearching(true);
    setError(null);
    try {
      const res = await client.media.searchMedia({
        profileId,
        query: trimmed,
        domain: searchDomain || undefined,
        page: { pageSize: 24 },
      });
      setSearchResults(res.items ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Media search failed.");
    } finally {
      setSearching(false);
    }
  }

  return (
    <div className="home-view">
      <div className="home-toolbar">
        <div className="placement-tabs" role="tablist" aria-label="Placements">
          {PLACEMENTS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={placement === tab.id}
              className={`tab-btn ${placement === tab.id ? "active" : ""}`}
              onClick={() => {
                setPlacement(tab.id);
                setSearchResults(null);
              }}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <form className="search-bar" onSubmit={handleSearch}>
          <select
            aria-label="Filter domain"
            value={searchDomain}
            onChange={(e) => setSearchDomain(e.target.value as MediaDomain | "")}
          >
            <option value="">All domains</option>
            <option value="MEDIA_DOMAIN_ANIME">Anime</option>
            <option value="MEDIA_DOMAIN_SHOW">Shows</option>
            <option value="MEDIA_DOMAIN_MOVIE">Movies</option>
          </select>
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search canonical library..."
          />
          <button type="submit" className="btn btn-secondary" disabled={searching}>
            {searching ? "Searching..." : "Search"}
          </button>
          {searchResults !== null && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                setSearchQuery("");
                setSearchResults(null);
              }}
            >
              Clear
            </button>
          )}
        </form>
      </div>

      {error && (
        <div className="banner banner-error" role="alert">
          {error}
        </div>
      )}

      {searchResults !== null ? (
        <section className="shelf-section">
          <div className="shelf-header">
            <h2>Search Results ({searchResults.length})</h2>
          </div>
          {searchResults.length === 0 ? (
            <p className="muted">No matching items found.</p>
          ) : (
            <div className="media-grid">
              {searchResults.map((item) => (
                <MediaCard
                  key={item.ref?.canonicalId ?? primaryTitle(item)}
                  media={item}
                  onSelect={onSelectMedia}
                />
              ))}
            </div>
          )}
        </section>
      ) : loading ? (
        <div className="panel muted">Evaluating server shelves for {placement}...</div>
      ) : shelves.length === 0 ? (
        <div className="panel muted">
          No shelves returned for placement <code>{placement}</code>.
        </div>
      ) : (
        shelves.map((shelf) => (
          <section key={shelf.shelfId} className="shelf-section">
            <div className="shelf-header">
              <h2>{shelf.title}</h2>
              {shelf.degraded && (
                <span
                  className="pill pill-warn"
                  title={shelf.degradationReason || "Serving cached data"}
                >
                  Stale: {shelf.degradationReason || "upstream catalog degraded"}
                </span>
              )}
            </div>
            {(shelf.items ?? []).length === 0 ? (
              <p className="muted">No items currently match this shelf.</p>
            ) : (
              <div className="media-row">
                {(shelf.items ?? []).map((item) => (
                  <MediaCard
                    key={`${shelf.shelfId}-${item.ref?.canonicalId ?? primaryTitle(item)}`}
                    media={item}
                    onSelect={onSelectMedia}
                  />
                ))}
              </div>
            )}
          </section>
        ))
      )}
    </div>
  );
}

function MediaCard({
  media,
  onSelect,
}: {
  media: CanonicalMedia;
  onSelect: (media: CanonicalMedia) => void;
}) {
  const title = primaryTitle(media);
  const img = posterUrl(media);
  const domain = formatDomain(media.ref?.domain ?? media.metadata?.domain);
  const progress = media.profileEntry?.progressCount ?? 0;
  const total = media.metadata?.totalEpisodes;
  const score = media.profileEntry?.scoreNormalized ?? media.metadata?.communityScore;

  return (
    <button
      type="button"
      className="media-card"
      data-testid="media-card"
      data-media-id={media.ref?.canonicalId ?? ""}
      onClick={() => onSelect(media)}
    >
      <div className="media-poster">
        {img ? (
          <img src={img} alt={title} loading="lazy" />
        ) : (
          <div className="poster-placeholder">{title.slice(0, 2).toUpperCase()}</div>
        )}
        <span className="badge domain-badge">{domain}</span>
        {typeof score === "number" && (
          <span className="badge score-badge">{Math.round(score)}</span>
        )}
      </div>
      <div className="media-meta">
        <div className="media-title" title={title}>
          {title}
        </div>
        <div className="media-sub muted">
          {media.metadata?.releaseYear ? `${media.metadata.releaseYear}` : ""}
          {total ? ` • ${progress}/${total} ep` : progress > 0 ? ` • ${progress} ep` : ""}
        </div>
      </div>
    </button>
  );
}
