import { useEffect, useRef, useState } from "react";
import type { SuyoriConnectClient } from "../api/connectClient.ts";
import type { TriggerLibrarySyncResponse } from "../api/types.ts";
import { ConflictBanner } from "./ConflictBanner.tsx";
import { useSyncConflicts } from "../hooks/useSyncConflicts.ts";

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
  const review = useSyncConflicts(client, profileId);
  const request = useRef<AbortController | null>(null);
  const [syncing, setSyncing] = useState(false);
  const busy = syncing || review.loading || review.resolving;
  const [syncSummary, setSyncSummary] =
    useState<TriggerLibrarySyncResponse | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => () => request.current?.abort(), [client, profileId]);

  async function handleSyncNow() {
    if (busy) return;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setSyncing(true);
    setError(null);
    setMessage(null);
    try {
      const res = await client.library.triggerLibrarySync(
        {
          profileId,
          pullRemote: true,
          pushLocal: true,
        },
        signal,
      );
      if (signal.aborted) return;
      setSyncSummary(res);
      setMessage(
        `Sync complete: ${res.importedEntries ?? 0} imported, ${res.updatedEntries ?? 0} updated, ${res.pushedEntries ?? 0} pushed, ${res.openConflicts ?? 0} open conflicts.`,
      );
      await review.load();
      if (!signal.aborted) onSyncCompleted?.();
    } catch {
      if (!signal.aborted)
        setError("Could not sync your library. Please try again.");
    } finally {
      if (!signal.aborted) setSyncing(false);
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
          disabled={busy}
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
        <div
          className="banner banner-info"
          role="status"
          data-testid="sync-status-message"
        >
          {message}
        </div>
      )}
      {error && (
        <div className="banner banner-error" role="alert">
          {error}
        </div>
      )}

      {review.error && (
        <div role="alert" className="banner banner-error">
          {review.error}{" "}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={busy}
            onClick={() => void review.load()}
          >
            Refresh
          </button>
        </div>
      )}
      {review.loading ? (
        <p className="muted">Checking open sync conflicts...</p>
      ) : !review.conflicts.length ? (
        !review.error && (
          <p className="muted" data-testid="no-conflicts-message">
            No open sync conflicts for this profile.
          </p>
        )
      ) : (
        <div className="conflict-list" data-testid="sync-conflicts-list">
          {review.conflicts.map((conflict) => (
            <ConflictBanner
              key={conflict.conflictId}
              conflict={conflict}
              busy={busy}
              showMediaId
              testId="sync-conflict-item"
              onResolve={async (item, decision) => {
                setMessage(null);
                setError(null);
                if (await review.resolve(item, decision)) {
                  setMessage(`Resolved conflict on ${item.fieldName}.`);
                  onSyncCompleted?.();
                }
              }}
            />
          ))}
        </div>
      )}
    </section>
  );
}
