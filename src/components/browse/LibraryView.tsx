import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SuyoriConnectClient } from "../../api/connectClient.ts";
import type { CanonicalMedia, MediaDomain } from "../../api/types.ts";
import {
  mergeLibraryPage,
  sortLibraryMedia,
  STATUS_TABS,
  type StatusTabId,
} from "./libraryHelpers.ts";
import { useDelayedBusy } from "../../hooks/useDelayedBusy.ts";
import { useSyncConflicts } from "../../hooks/useSyncConflicts.ts";
import { viewCache } from "../../state/viewCache.ts";
import {
  AlertTriangleIcon,
  RefreshIcon,
  SearchIcon,
} from "../../ui/Icons.tsx";
import { primaryTitle } from "../../ui/mediaHelpers.ts";
import { PosterCard } from "../../ui/PosterCard.tsx";
import { ConflictDrawer } from "./ConflictDrawer.tsx";

export interface LibraryViewProps {
  client: SuyoriConnectClient;
  profileId: string;
  onSelectMedia: (media: CanonicalMedia) => void;
  onOpenDiscover: () => void;
  onOpenSettings: () => void;
  onToast: (message: string) => void;
  onConflictCountChange?: (count: number) => void;
}

export function LibraryView({
  client,
  profileId,
  onSelectMedia,
  onOpenDiscover,
  onOpenSettings,
  onToast,
  onConflictCountChange,
}: LibraryViewProps) {
  const initialUi = viewCache.getLibraryState(profileId);
  const initialLib = viewCache.getLibrary(profileId);
  const [activeTab, setActiveTab] = useState<StatusTabId>(
    initialUi?.activeTab ?? "watching",
  );
  const [domain, setDomain] = useState<MediaDomain | "">(
    initialUi?.domain ?? "",
  );
  const [filterText, setFilterText] = useState(initialUi?.filterText ?? "");
  const [sort, setSort] = useState<"updated" | "title" | "score" | "progress">(
    initialUi?.sort ?? "updated",
  );
  const [allMedia, setAllMedia] = useState<CanonicalMedia[]>(
    () => initialLib ?? [],
  );
  const [loading, setLoading] = useState(() => initialLib === undefined);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const reqRef = useRef<AbortController | null>(null);
  const hasDataRef = useRef(initialLib !== undefined);
  hasDataRef.current = allMedia.length > 0 || initialLib !== undefined;

  useEffect(() => {
    viewCache.setLibraryState(profileId, { activeTab, domain, filterText, sort });
  }, [profileId, activeTab, domain, filterText, sort]);

  const showSkeleton = useDelayedBusy(loading && allMedia.length === 0);

  const review = useSyncConflicts(client, profileId);

  useEffect(() => {
    onConflictCountChange?.(review.conflicts.length);
  }, [review.conflicts.length, onConflictCountChange]);

  const loadLibrary = useCallback(async () => {
    reqRef.current?.abort();
    const controller = new AbortController();
    reqRef.current = controller;
    if (!viewCache.getLibrary(profileId)) {
      setLoading(true);
    }
    setError(null);
    try {
      const items: CanonicalMedia[] = [];
      let pageToken: string | undefined;
      let guard = 0;
      do {
        const res = await client.library.listLibraryEntries(
          {
            profileId,
            includeMedia: true,
            page: { pageSize: 100, pageToken },
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        items.push(...mergeLibraryPage(res));
        pageToken = res.page?.nextPageToken || undefined;
        guard += 1;
      } while (pageToken && guard < 10);
      viewCache.setLibrary(profileId, items);
      setAllMedia(items);
    } catch {
      if (!controller.signal.aborted && !hasDataRef.current) {
        setError("Couldn't load your library.");
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [client, profileId]);

  useEffect(() => {
    return viewCache.subscribe((changedProfileId) => {
      if (changedProfileId !== profileId) return;
      const latest = viewCache.getLibrary(profileId);
      if (latest !== undefined) {
        setAllMedia((prev) => (prev === latest ? prev : latest));
      }
    });
  }, [profileId]);

  useEffect(() => {
    void loadLibrary();
    return () => reqRef.current?.abort();
  }, [loadLibrary]);

  const counts = useMemo(() => {
    const out: Record<StatusTabId, number> = {
      watching: 0,
      on_hold: 0,
      plan_to_watch: 0,
      completed: 0,
      dropped: 0,
    };
    for (const item of allMedia) {
      const status = item.profileEntry?.status;
      if (!status) continue;
      for (const tab of STATUS_TABS) {
        if (tab.statuses.includes(status)) out[tab.id] += 1;
      }
    }
    return out;
  }, [allMedia]);

  const titleById = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of allMedia) {
      if (m.ref?.canonicalId) map.set(m.ref.canonicalId, primaryTitle(m));
    }
    return map;
  }, [allMedia]);

  const visibleItems = useMemo(() => {
    const currentTab = STATUS_TABS.find((t) => t.id === activeTab)!;
    const q = filterText.trim().toLowerCase();
    const filtered = allMedia.filter((item) => {
      const status = item.profileEntry?.status;
      if (!status || !currentTab.statuses.includes(status)) return false;
      const itemDomain = item.ref?.domain ?? item.metadata?.domain;
      if (domain && itemDomain !== domain) return false;
      if (q && !primaryTitle(item).toLowerCase().includes(q)) return false;
      return true;
    });
    return sortLibraryMedia(filtered, sort);
  }, [allMedia, activeTab, domain, filterText, sort]);

  async function handleSyncNow() {
    if (syncing) return;
    setSyncing(true);
    try {
      const res = await client.library.triggerLibrarySync({
        profileId,
        pullRemote: true,
        pushLocal: true,
      });
      const updated = (res.importedEntries ?? 0) + (res.updatedEntries ?? 0);
      onToast(
        updated > 0
          ? `Library synced · ${updated} updated`
          : "Library is up to date",
      );
      await Promise.all([loadLibrary(), review.load()]);
    } catch {
      onToast("Couldn't sync right now. Try again.");
    } finally {
      setSyncing(false);
    }
  }

  return (
    <div className="page-shell">
      <div className="page-header-row">
        <h1 className="page-title">Library</h1>

        <div className="filter-strip">
          <div className="search-field-shell library-search-compact">
            <SearchIcon
              size={15}
              style={{ color: "var(--suyori-text-tertiary)" }}
            />
            <input
              type="search"
              aria-label="Filter library"
              placeholder="Filter library…"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
            />
          </div>

          <select
            className="filter-select"
            aria-label="Sort library"
            value={sort}
            onChange={(e) => setSort(e.target.value as typeof sort)}
          >
            <option value="updated">Recently updated</option>
            <option value="title">Title A–Z</option>
            <option value="score">Score</option>
            <option value="progress">Progress</option>
          </select>

          <button
            type="button"
            className="icon-btn"
            aria-label="Sync with linked trackers"
            title="Sync with linked trackers"
            disabled={syncing}
            onClick={() => void handleSyncNow()}
          >
            <RefreshIcon size={16} className={syncing ? "spin" : ""} />
          </button>
        </div>
      </div>

      <div className="status-tab-row">
        <div className="status-tab-bar" role="tablist" aria-label="Library status">
          {STATUS_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              className={`status-tab ${activeTab === tab.id ? "active" : ""}`}
              onClick={() => setActiveTab(tab.id)}
            >
              <span>{tab.label}</span>
              <span className="status-tab-count tabular">
                {loading && allMedia.length === 0 ? "\u00a0" : counts[tab.id]}
              </span>
            </button>
          ))}
        </div>
        {review.conflicts.length > 0 && (
          <button
            type="button"
            className="conflict-pill-btn tabular"
            data-testid="library-conflicts-pill"
            onClick={() => setDrawerOpen(true)}
          >
            <AlertTriangleIcon size={14} />
            <span>
              {review.conflicts.length} sync conflict
              {review.conflicts.length === 1 ? "" : "s"}
            </span>
          </button>
        )}
      </div>

      <div className="filter-strip">
        {(
          [
            { value: "", label: "All" },
            { value: "MEDIA_DOMAIN_ANIME", label: "Anime" },
            { value: "MEDIA_DOMAIN_SHOW", label: "Shows" },
            { value: "MEDIA_DOMAIN_MOVIE", label: "Movies" },
          ] as const
        ).map((opt) => (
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
      </div>

      {error && (
        <div className="banner banner-error" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="action-pill action-pill-secondary action-pill-sm"
            onClick={() => void loadLibrary()}
          >
            Retry
          </button>
        </div>
      )}

      {loading && allMedia.length === 0 ? (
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
      ) : allMedia.length === 0 && !error ? (
        <div className="empty-state">
          <p>
            Your library is empty. Browse titles or connect a tracker to import
            your list.
          </p>
          <div className="button-row">
            <button
              type="button"
              className="action-pill action-pill-primary"
              onClick={onOpenDiscover}
            >
              Discover Titles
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
      ) : visibleItems.length === 0 && !error ? (
        <div className="empty-state">
          <p>
            No titles in {STATUS_TABS.find((t) => t.id === activeTab)?.label}.
          </p>
        </div>
      ) : (
        <div className="poster-grid">
          {visibleItems.map((media) => (
            <PosterCard
              key={media.ref?.canonicalId}
              media={media}
              onSelect={onSelectMedia}
              showProgressScore
            />
          ))}
        </div>
      )}

      <ConflictDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        conflicts={review.conflicts}
        busy={review.resolving}
        titleLookup={(id) => titleById.get(id) ?? "Library title"}
        onResolve={async (conflict, policy) => {
          const result = await review.resolve(conflict, policy);
          if (result) {
            onToast("Conflict resolved");
            void loadLibrary();
          }
        }}
      />
    </div>
  );
}
