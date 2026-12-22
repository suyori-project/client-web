import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SuyoriConnectClient } from "../../api/connectClient.ts";
import type { CanonicalMedia, MediaDomain } from "../../api/types.ts";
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
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [domain, setDomain] = useState<MediaDomain | "">("");
  const [genre, setGenre] = useState("");
  const [year, setYear] = useState("");
  const [sort, setSort] = useState<"default" | "score" | "year" | "title">(
    "default",
  );

  const [items, setItems] = useState<CanonicalMedia[]>([]);
  const [nextToken, setNextToken] = useState<string | undefined>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const reqRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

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
      setLoading(true);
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
        setItems((prev) => {
          const base = pageToken ? prev : [];
          const seen = new Set(base.map((m) => m.ref?.canonicalId));
          return [
            ...base,
            ...incoming.filter((m) => {
              const id = m.ref?.canonicalId;
              if (!id || seen.has(id)) return false;
              seen.add(id);
              return true;
            }),
          ];
        });
        const next = res.page?.nextPageToken;
        setNextToken(next && next !== pageToken ? next : undefined);
      } catch {
        if (!controller.signal.aborted) {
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

  const activeFiltersCount =
    (domain ? 1 : 0) + (genre ? 1 : 0) + (year ? 1 : 0) + (sort !== "default" ? 1 : 0);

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
            className="icon-btn"
            style={{ width: 28, height: 28, background: "transparent" }}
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

      {activeFiltersCount > 0 && (
        <div className="filter-strip" aria-label="Active filters">
          {domain && (
            <button
              type="button"
              className="filter-chip active"
              data-testid="active-filter-chip"
              onClick={() => setDomain("")}
            >
              <span>
                {DOMAIN_OPTIONS.find((o) => o.value === domain)?.label ?? domain}
              </span>
              <XIcon size={13} />
            </button>
          )}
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
        <div className="poster-grid">
          {Array.from({ length: 12 }).map((_, i) => (
            <div
              key={i}
              className="skeleton"
              style={{ aspectRatio: "2 / 3", width: "100%" }}
            />
          ))}
        </div>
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
