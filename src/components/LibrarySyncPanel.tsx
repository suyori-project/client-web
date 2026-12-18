import { useCallback, useEffect, useState } from "react";
import type { SuyoriConnectClient } from "../api/connectClient.ts";
import type {
  ConflictPolicy,
  SyncConflict,
  TriggerLibrarySyncResponse,
} from "../api/types.ts";
import { ConflictBanner } from "./ConflictBanner.tsx";

export interface LibrarySyncPanelProps {
  client: SuyoriConnectClient;
  profileId: string;
  onSyncCompleted?: () => void;
}

export function LibrarySyncPanel({
  client,
  profileId,
  onSyncCompleted,
}: LibrarySyncPanelProps) {
  const [conflicts, setConflicts] = useState<SyncConflict[]>([]);
  const [loadingConflicts, setLoadingConflicts] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [syncSummary, setSyncSummary] =
    useState<TriggerLibrarySyncResponse | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadConflicts = useCallback(
    async (signal?: AbortSignal) => {
      if (!profileId) return;
      setLoadingConflicts(true);
      try {
        const res = await client.library.listSyncConflicts(
          { profileId, page: { pageSize: 50 } },
          signal,
        );
        setConflicts(res.conflicts ?? []);
      } catch (err) {
        if (!signal?.aborted) {
          setError(
            err instanceof Error
              ? err.message
              : "Failed to load sync conflicts.",
          );
        }
      } finally {
        if (!signal?.aborted) {
          setLoadingConflicts(false);
        }
      }
    },
    [client, profileId],
  );

  useEffect(() => {
    const controller = new AbortController();
    setSyncSummary(null);
    setMessage(null);
    setError(null);
    void loadConflicts(controller.signal);
    return () => controller.abort();
  }, [loadConflicts]);

  async function handleSyncNow() {
    setSyncing(true);
    setError(null);
    setMessage(null);
    try {
      const res = await client.library.triggerLibrarySync({
        profileId,
        pullRemote: true,
        pushLocal: true,
      });
      setSyncSummary(res);
      setMessage(
        `Sync complete: ${res.importedEntries ?? 0} imported, ${res.updatedEntries ?? 0} updated, ${res.pushedEntries ?? 0} pushed, ${res.openConflicts ?? 0} open conflicts.`,
      );
      await loadConflicts();
      onSyncCompleted?.();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to trigger library sync.",
      );
    } finally {
      setSyncing(false);
    }
  }

  async function handleResolveConflict(
    conflict: SyncConflict,
    resolution: ConflictPolicy,
  ) {
    setResolvingId(conflict.conflictId);
    setError(null);
    setMessage(null);
    try {
      await client.library.resolveSyncConflict({
        profileId,
        conflictId: conflict.conflictId,
        resolution,
      });
      setConflicts((prev) =>
        prev.filter((c) => c.conflictId !== conflict.conflictId),
      );
      setMessage(`Resolved conflict on ${conflict.fieldName}.`);
      onSyncCompleted?.();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to resolve sync conflict.",
      );
    } finally {
      setResolvingId(null);
    }
  }

  return (
    <section className="panel" aria-label="Library sync and conflicts">
      <div className="section-heading">
        <div>
          <h2>Library Sync &amp; Open Conflicts</h2>
          <p className="muted">
            Trigger a manual bidirectional sync across your linked trackers or
            resolve open field conflicts.
          </p>
        </div>
        <button
          type="button"
          data-testid="sync-now-button"
          className="btn btn-primary btn-sm"
          disabled={syncing}
          onClick={() => void handleSyncNow()}
        >
          {syncing ? "Syncing..." : "Sync Now"}
        </button>
      </div>

      {syncSummary?.syncedAt && (
        <div className="muted" data-testid="sync-summary">
          Last synced: <code>{syncSummary.syncedAt}</code> (deleted:{" "}
          {syncSummary.deletedEntries ?? 0})
        </div>
      )}

      {message && (
        <div className="banner banner-info" data-testid="sync-status-message">
          {message}
        </div>
      )}
      {error && (
        <div className="banner banner-error" role="alert">
          {error}
        </div>
      )}

      {loadingConflicts ? (
        <p className="muted">Checking open sync conflicts...</p>
      ) : conflicts.length === 0 ? (
        <p className="muted" data-testid="no-conflicts-message">
          No open sync conflicts for this profile.
        </p>
      ) : (
        <div className="conflict-list" data-testid="sync-conflicts-list">
          {conflicts.map((conflict) => (
            <ConflictBanner
              key={conflict.conflictId}
              conflict={conflict}
              busy={resolvingId === conflict.conflictId}
              showMediaId
              testId="sync-conflict-item"
              onResolve={(c, res) => void handleResolveConflict(c, res)}
            />
          ))}
        </div>
      )}
    </section>
  );
}
