import { useCallback, useEffect, useRef, useState } from "react";
import type { SuyoriConnectClient } from "../api/connectClient.ts";
import type {
  CanonicalMedia,
  MediaDomain,
  RenderedShelf,
} from "../api/types.ts";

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
  error?: string;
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

export function useDiscovery(
  client: SuyoriConnectClient,
  profileId: string,
  placement: Placement,
) {
  const [search, setSearch] = useState<Search | null>(null);
  const [results, setResults] = useState<Results>({ loading: true });
  const request = useRef<AbortController | null>(null);

  const load = useCallback(
    async (pageToken?: string) => {
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      const { signal } = controller;
      const domain = placement.domain ?? search?.domain;
      setResults((prev) =>
        pageToken
          ? { ...prev, loading: true, error: undefined }
          : { loading: true },
      );

      try {
        if (!search && !pageToken) {
          const layout = await client.view.getLayout(
            { profileId, placement: placement.id, itemsPerShelf: 20 },
            signal,
          );
          if (signal.aborted) return;
          const shelves = (layout.shelves ?? [])
            .filter(
              (shelf) => !shelf.placement || shelf.placement === placement.id,
            )
            .map((shelf) => ({
              ...shelf,
              items: visible(shelf.items, profileId, domain),
            }));
          if (shelves.length || !domain) {
            setResults({ shelves });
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
        setResults((prev) => ({
          items: visible(
            [...(prev.items ?? []), ...(response.items ?? [])],
            profileId,
            domain,
          ),
          next: next !== pageToken ? next : undefined,
        }));
      } catch {
        if (!signal.aborted) {
          setResults((prev) => ({
            ...prev,
            loading: false,
            error: search
              ? "Could not search titles."
              : `Could not load ${placement.label}.`,
          }));
        }
      }
    },
    [client, placement, profileId, search],
  );

  useEffect(() => {
    void load();
    return () => request.current?.abort();
  }, [load]);

  return { results, load, search, setSearch };
}
