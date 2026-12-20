import { useCallback, useEffect, useRef, useState } from "react";
import type { SuyoriConnectClient } from "../api/connectClient.ts";
import type { ConflictPolicy, SyncConflict } from "../api/types.ts";

export function useSyncConflicts(
  client: SuyoriConnectClient,
  profileId: string,
  canonicalMediaId?: string,
) {
  const [conflicts, setConflicts] = useState<SyncConflict[]>([]);
  const [loading, setLoading] = useState(true);
  const [resolving, setResolving] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setError("");
    setLoading(true);
    setResolving(false);
    try {
      const items = new Map<string, SyncConflict>();
      const seen = new Set<string>();
      let pageToken: string | undefined;
      do {
        const response = await client.library.listSyncConflicts(
          { profileId, page: { pageSize: 50, pageToken } },
          signal,
        );
        if (signal.aborted) return;
        for (const item of response.conflicts ?? []) {
          if (
            item.profileId === profileId &&
            item.conflictId &&
            (!canonicalMediaId || item.media?.canonicalId === canonicalMediaId)
          )
            items.set(item.conflictId, item);
        }
        pageToken = response.page?.nextPageToken;
        if (pageToken && seen.has(pageToken))
          throw new Error("Repeated conflict page");
        if (pageToken) seen.add(pageToken);
      } while (pageToken);
      setConflicts([...items.values()]);
    } catch {
      if (!signal.aborted) setError("Could not load sync conflicts.");
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, [client, profileId, canonicalMediaId]);

  useEffect(() => {
    setConflicts([]);
    void load();
    return () => request.current?.abort();
  }, [load]);

  async function resolve(conflict: SyncConflict, resolution: ConflictPolicy) {
    if (loading || resolving || !conflicts.includes(conflict)) return;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setResolving(true);
    setError("");
    try {
      const { entry } = await client.library.resolveSyncConflict(
        { profileId, conflictId: conflict.conflictId, resolution },
        signal,
      );
      if (signal.aborted) return;
      // Accepting a deletion returns no entry.
      if (
        entry &&
        (entry.profileId !== profileId ||
          entry.media?.canonicalId !== conflict.media?.canonicalId)
      )
        throw new Error("Unexpected library entry");
      setConflicts((items) =>
        items.filter((item) => item.conflictId !== conflict.conflictId),
      );
      return { entry };
    } catch {
      if (!signal.aborted)
        setError("Could not resolve this conflict. Retry or refresh the list.");
    } finally {
      if (!signal.aborted) setResolving(false);
    }
  }

  return { conflicts, loading, resolving, error, load, resolve };
}
