import { useCallback, useEffect, useRef, useState } from "react";
import type { SuyoriConnectClient } from "../api/connectClient.ts";
import type {
  CanonicalMedia,
  MediaDomain,
  RenderedShelf,
} from "../api/types.ts";
import { viewCache } from "../state/viewCache.ts";

export interface Placement {
  id: string;
  label: string;
  domain?: MediaDomain;
}

interface Search {
  query: string;
  domain?: MediaDomain;
}

interface Results {
  shelves?: RenderedShelf[];
  items?: CanonicalMedia[];
  next?: string;
  loading?: boolean;
  refreshing?: boolean;
  error?: string;
  fromCache?: boolean;
}

// Selection and order come from Core. Enforce the active domain and profile on
// every page, including when the same title also appears on another shelf.
function visible(
  items: CanonicalMedia[] = [],
  profileId: string,
  domain?: MediaDomain,
) {
  const seen = new Set<string>();
  return items.filter((item) => {
    const id = item.ref?.canonicalId;
    if (!id || seen.has(id)) return false;
    const kind = item.ref?.domain ?? item.metadata?.domain;
    if (
      domain &&
      (kind !== domain ||
        (item.metadata?.domain && item.metadata.domain !== domain))
    ) {
      return false;
    }
    if (item.profileEntry && item.profileEntry.profileId !== profileId)
      return false;
    seen.add(id);
    return true;
  });
}

function readCachedResults(
  profileId: string,
  placementId: string,
): Results | undefined {
  const cached = viewCache.getLayout(profileId, placementId);
  if (!cached) return undefined;
  return {
    shelves: cached.shelves,
    items: cached.items,
    next: cached.next,
    loading: false,
    refreshing: true,
    fromCache: true,
  };
}

export function useDiscovery(
  client: SuyoriConnectClient,
  profileId: string,
  placement: Placement,
  options?: { deferRefresh?: boolean },
) {
  const deferRefresh = options?.deferRefresh ?? false;
  const placementId = placement.id;
  const placementLabel = placement.label;
  const placementDomain = placement.domain;

  const [search, setSearch] = useState<Search | null>(null);
  const [results, setResults] = useState<Results>(
    () => readCachedResults(profileId, placementId) ?? { loading: true },
  );
  const request = useRef<AbortController | null>(null);
  const resultsRef = useRef(results);
  resultsRef.current = results;

  const load = useCallback(
    async (pageToken?: string) => {
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      const { signal } = controller;
      const domain = placementDomain ?? search?.domain;
      const cached =
        !search && !pageToken
          ? viewCache.getLayout(profileId, placementId)
          : undefined;
      const hasExisting = Boolean(
        cached ||
          resultsRef.current.shelves !== undefined ||
          (resultsRef.current.items?.length ?? 0) > 0,
      );

      setResults((prev) => {
        if (pageToken) {
          return { ...prev, loading: true, refreshing: true, error: undefined };
        }
        if (cached) {
          if (
            prev.fromCache &&
            prev.shelves === cached.shelves &&
            prev.items === cached.items &&
            prev.next === cached.next &&
            !prev.loading &&
            prev.refreshing &&
            !prev.error
          ) {
            return prev;
          }
          return {
            shelves: cached.shelves,
            items: cached.items,
            next: cached.next,
            loading: false,
            refreshing: true,
            error: undefined,
            fromCache: true,
          };
        }
        if (hasExisting && !search) {
          return { ...prev, loading: false, refreshing: true, error: undefined };
        }
        return { loading: true, refreshing: false, error: undefined };
      });

      try {
        if (!search && !pageToken) {
          const layout = await client.view.getLayout(
            { profileId, placement: placementId, itemsPerShelf: 20 },
            signal,
          );
          if (signal.aborted) return;
          const shelves = (layout.shelves ?? [])
            .filter(
              (shelf) => !shelf.placement || shelf.placement === placementId,
            )
            .map((shelf) => ({
              ...shelf,
              items: visible(shelf.items, profileId, domain),
            }));
          if (shelves.length || !domain) {
            viewCache.setLayout(profileId, placementId, {
              shelves,
              updatedAt: Date.now(),
            });
            setResults({ shelves, loading: false, refreshing: false });
            return;
          }
        }
        // Domain pages without shelves can still browse the server's catalogs.
        const response = await client.media.searchMedia(
          {
            profileId,
            domain,
            query: search?.query ?? "",
            page: { pageSize: 24, pageToken },
          },
          signal,
        );
        if (signal.aborted) return;
        const next = response.page?.nextPageToken;
        const nextToken = next !== pageToken ? next : undefined;
        setResults((prev) => {
          const merged = visible(
            pageToken
              ? [...(prev.items ?? []), ...(response.items ?? [])]
              : (response.items ?? []),
            profileId,
            domain,
          );
          if (!search && !pageToken) {
            viewCache.setLayout(profileId, placementId, {
              items: merged,
              next: nextToken,
              updatedAt: Date.now(),
            });
          }
          return {
            items: merged,
            next: nextToken,
            loading: false,
            refreshing: false,
          };
        });
      } catch {
        if (!signal.aborted) {
          setResults((prev) => ({
            ...prev,
            loading: false,
            refreshing: false,
            error:
              prev.shelves !== undefined || (prev.items?.length ?? 0) > 0
                ? undefined
                : search
                  ? "Could not search titles."
                  : `Could not load ${placementLabel}.`,
          }));
        }
      }
    },
    [client, placementId, placementLabel, placementDomain, profileId, search],
  );

  useEffect(() => {
    if (search) return;
    return viewCache.subscribe((changedProfileId) => {
      if (changedProfileId !== profileId) return;
      const cached = viewCache.getLayout(profileId, placementId);
      if (!cached) return;
      setResults((prev) =>
        prev.shelves === cached.shelves &&
        prev.items === cached.items &&
        prev.next === cached.next
          ? prev
          : {
              ...prev,
              shelves: cached.shelves,
              items: cached.items,
              next: cached.next,
            },
      );
    });
  }, [profileId, placementId, search]);

  useEffect(() => {
    const hasWarmCache =
      deferRefresh && !search && Boolean(viewCache.getLayout(profileId, placementId));
    if (hasWarmCache) {
      const timer = window.setTimeout(() => void load(), 120);
      return () => {
        window.clearTimeout(timer);
        request.current?.abort();
      };
    }
    void load();
    return () => request.current?.abort();
  }, [load, deferRefresh, profileId, placementId, search]);

  return { results, load, search, setSearch };
}
