import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SuyoriConnectClient } from "../../api/connectClient.ts";
import type { CanonicalMedia, MediaDomain } from "../../api/types.ts";
import { useDelayedBusy } from "../../hooks/useDelayedBusy.ts";
import { viewCache } from "../../state/viewCache.ts";
import { SearchIcon, XIcon } from "../../ui/Icons.tsx";
import { PosterCard } from "../../ui/PosterCard.tsx";

export interface DiscoverViewProps {
  client: SuyoriConnectClient;
  profileId: string;
  onSelectMedia: (media: CanonicalMedia) => void;
}

const DOMAIN_OPTIONS: ReadonlyArray<{
  value: MediaDomain | "";
  label: string;
}> = [
  { value: "", label: "All" },
  { value: "MEDIA_DOMAIN_ANIME", label: "Anime" },
  { value: "MEDIA_DOMAIN_SHOW", label: "Shows" },
  { value: "MEDIA_DOMAIN_MOVIE", label: "Movies" },
];

export function DiscoverView({
  client,
  profileId,
  onSelectMedia,
}: DiscoverViewProps) {
  const savedUi = viewCache.getDiscoverState(profileId);
  const [query, setQuery] = useState(savedUi?.query ?? "");
  const [debouncedQuery, setDebouncedQuery] = useState(savedUi?.query ?? "");
  const [domain, setDomain] = useState<MediaDomain | "">(savedUi?.domain ?? "");
  const [genre, setGenre] = useState(savedUi?.genre ?? "");
  const [year, setYear] = useState(savedUi?.year ?? "");
  const [sort, setSort] = useState<"default" | "score" | "year" | "title">(
    savedUi?.sort ?? "default",
  );

  const initialCache = viewCache.getDiscoverResults(
    profileId,
    savedUi?.domain ?? "",
    (savedUi?.query ?? "").trim(),
  );
  const [items, setItems] = useState<CanonicalMedia[]>(
    () => initialCache?.items ?? [],
  );
  const [nextToken, setNextToken] = useState<string | undefined>(
    () => initialCache?.nextToken,
  );
  const [loading, setLoading] = useState(() => initialCache === undefined);
  const [error, setError] = useState<string | null>(null);
  const reqRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const showSkeleton = useDelayedBusy(loading && items.length === 0);

  useEffect(() => {
    viewCache.setDiscoverState(profileId, {
      query: debouncedQuery,
      domain,
      genre,
      year,
      sort,
    });
  }, [profileId, debouncedQuery, domain, genre, year, sort]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [query]);

  const load = useCallback(
    async (pageToken?: string) => {
      reqRef.current?.abort();
      const controller = new AbortController();
      reqRef.current = controller;
      const cached = !pageToken
        ? viewCache.getDiscoverResults(profileId, domain, debouncedQuery)
        : undefined;
      if (cached) {
        setItems(cached.items);
        setNextToken(cached.nextToken);
        setLoading(false);
      } else {
        setLoading(true);
      }
      setError(null);
      try {
        const res = await client.media.searchMedia(
          {
            profileId,
            domain: domain || undefined,
            query: debouncedQuery,
            page: { pageSize: 30, pageToken },
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        const incoming = (res.items ?? []).filter((m) => m.ref?.canonicalId);
        const next = res.page?.nextPageToken;
        const resolvedNext = next && next !== pageToken ? next : undefined;
        setItems((prev) => {
          const base = pageToken ? prev : [];
          const seen = new Set(base.map((m) => m.ref?.canonicalId));
          const merged = [
            ...base,
            ...incoming.filter((m) => {
              const id = m.ref?.canonicalId;
              if (!id || seen.has(id)) return false;
              seen.add(id);
              return true;
            }),
          ];
          if (!pageToken) {
            viewCache.setDiscoverResults(profileId, domain, debouncedQuery, {
              items: merged,
              nextToken: resolvedNext,
              updatedAt: Date.now(),
            });
          }
          return merged;
        });
        setNextToken(resolvedNext);
      } catch {
        if (!controller.signal.aborted && !cached) {
          setError("Couldn't load titles right now.");
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    },
    [client, profileId, domain, debouncedQuery],
  );

  useEffect(() => {
    void load();
    return () => reqRef.current?.abort();
  }, [load]);

  const availableGenres = useMemo(() => {
    const set = new Set<string>();
    for (const item of items) {
      for (const g of item.metadata?.genres ?? []) set.add(g);
    }
    return [...set].sort();
  }, [items]);

  const availableYears = useMemo(() => {
    const set = new Set<number>();
    for (const item of items) {
      if (item.metadata?.releaseYear) set.add(item.metadata.releaseYear);
    }
    return [...set].sort((a, b) => b - a);
  }, [items]);

  const visibleItems = useMemo(() => {
    const filtered = items.filter((item) => {
      if (genre && !(item.metadata?.genres ?? []).includes(genre)) return false;
      if (year && String(item.metadata?.releaseYear ?? "") !== year)
        return false;
      return true;
    });
    if (sort === "score") {
      return [...filtered].sort(
        (a, b) =>
          (b.metadata?.communityScore ?? 0) - (a.metadata?.communityScore ?? 0),
      );
    }
    if (sort === "year") {
      return [...filtered].sort(
        (a, b) =>
          (b.metadata?.releaseYear ?? 0) - (a.metadata?.releaseYear ?? 0),
      );
    }
    if (sort === "title") {
      return [...filtered].sort((a, b) =>
        (a.metadata?.titles?.[0]?.value ?? "").localeCompare(
          b.metadata?.titles?.[0]?.value ?? "",
        ),
      );
    }
    return filtered;
  }, [items, genre, year, sort]);

  const selectFiltersCount =
    (genre ? 1 : 0) + (year ? 1 : 0) + (sort !== "default" ? 1 : 0);
  const activeFiltersCount = (domain ? 1 : 0) + selectFiltersCount;

  const clearAll = () => {
    setQuery("");
    setDebouncedQuery("");
    setDomain("");
    setGenre("");
    setYear("");
    setSort("default");
  };

  return (
    <div className="page-shell">
      <div className="page-header-row">
        <h1 className="page-title">Discover</h1>
      </div>

      <form
        className="search-field-shell"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          setDebouncedQuery(query.trim());
        }}
      >
        <SearchIcon size={18} style={{ color: "var(--suyori-text-tertiary)" }} />
        <input
          ref={inputRef}
          type="search"
          aria-label="Search titles"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search anime, shows, and movies…"
        />
        {query && (
          <button
            type="button"
            className="icon-btn search-clear-btn"
            aria-label="Clear search"
            onClick={() => {
              setQuery("");
              setDebouncedQuery("");
            }}
          >
            <XIcon size={16} />
          </button>
        )}
      </form>

      <div className="filter-strip">
        {DOMAIN_OPTIONS.map((opt) => (
          <button
            key={opt.value || "all"}
            type="button"
            className={`filter-chip ${domain === opt.value ? "active" : ""}`}
            aria-pressed={domain === opt.value}
            onClick={() => setDomain(opt.value)}
          >
            {opt.label}
          </button>
        ))}

        {availableGenres.length > 0 && (
          <select
            className="filter-select"
            aria-label="Genre"
            value={genre}
            onChange={(e) => setGenre(e.target.value)}
          >
            <option value="">All genres</option>
            {availableGenres.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>
        )}

        {availableYears.length > 0 && (
          <select
            className="filter-select"
            aria-label="Year"
            value={year}
            onChange={(e) => setYear(e.target.value)}
          >
            <option value="">Any year</option>
            {availableYears.map((y) => (
              <option key={y} value={String(y)}>
                {y}
              </option>
            ))}
          </select>
        )}

        <select
          className="filter-select"
          aria-label="Sort"
          value={sort}
          onChange={(e) => setSort(e.target.value as typeof sort)}
        >
          <option value="default">Sort: Default</option>
          <option value="score">Sort: Highest rated</option>
          <option value="year">Sort: Newest</option>
          <option value="title">Sort: Title A–Z</option>
        </select>

        {activeFiltersCount >= 2 && (
          <button
            type="button"
            className="action-pill action-pill-ghost action-pill-sm"
            onClick={clearAll}
          >
            Clear all
          </button>
        )}
      </div>

      {selectFiltersCount > 0 && (
        <div className="filter-strip" aria-label="Active filters">
          {genre && (
            <button
              type="button"
              className="filter-chip active"
              data-testid="active-filter-chip"
              onClick={() => setGenre("")}
            >
              <span>{genre}</span>
              <XIcon size={13} />
            </button>
          )}
          {year && (
            <button
              type="button"
              className="filter-chip active tabular"
              data-testid="active-filter-chip"
              onClick={() => setYear("")}
            >
              <span>{year}</span>
              <XIcon size={13} />
            </button>
          )}
          {sort !== "default" && (
            <button
              type="button"
              className="filter-chip active"
              data-testid="active-filter-chip"
              onClick={() => setSort("default")}
            >
              <span>
                {sort === "score"
                  ? "Highest rated"
                  : sort === "year"
                    ? "Newest"
                    : "Title A–Z"}
              </span>
              <XIcon size={13} />
            </button>
          )}
        </div>
      )}

      {error && (
        <div className="banner banner-error" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="action-pill action-pill-secondary action-pill-sm"
            onClick={() => void load()}
          >
            Retry
          </button>
        </div>
      )}

      {loading && items.length === 0 ? (
        showSkeleton ? (
          <div className="poster-grid" aria-hidden="true">
            {Array.from({ length: 12 }).map((_, i) => (
              <div key={i} className="poster-card-skeleton">
                <div className="skeleton poster-frame-skeleton" />
                <div className="skeleton skeleton-line" />
                <div className="skeleton skeleton-line-short" />
              </div>
            ))}
          </div>
        ) : null
      ) : visibleItems.length > 0 ? (
        <>
          <div className="poster-grid">
            {visibleItems.map((media) => (
              <PosterCard
                key={media.ref?.canonicalId}
                media={media}
                onSelect={onSelectMedia}
              />
            ))}
          </div>
          {nextToken && !error && (
            <div style={{ display: "flex", justifyContent: "center" }}>
              <button
                type="button"
                className="action-pill action-pill-secondary"
                disabled={loading}
                onClick={() => void load(nextToken)}
              >
                {loading ? "Loading…" : "Load more"}
              </button>
            </div>
          )}
        </>
      ) : !error ? (
        <div className="empty-state">
          <p>
            {debouncedQuery
              ? `No titles match "${debouncedQuery}".`
              : "No titles found."}
          </p>
          {(debouncedQuery || activeFiltersCount > 0) && (
            <button
              type="button"
              className="action-pill action-pill-secondary"
              onClick={clearAll}
            >
              Clear filters
            </button>
          )}
        </div>
      ) : null}
    </div>
  );
}
