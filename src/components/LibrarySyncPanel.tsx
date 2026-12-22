import { useEffect, useMemo, useRef, useState } from "react";
import type { SuyoriConnectClient } from "../api/connectClient.ts";
import type { TriggerLibrarySyncResponse } from "../api/types.ts";
import { ConflictBanner } from "./ConflictBanner.tsx";
import { useSyncConflicts } from "../hooks/useSyncConflicts.ts";
import {
  humanizeConflictField,
  primaryTitle,
} from "../ui/mediaHelpers.ts";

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
  const [titles, setTitles] = useState<Map<string, string>>(new Map());

  useEffect(() => () => request.current?.abort(), [client, profileId]);

  useEffect(() => {
    if (!review.conflicts.length) return;
    const controller = new AbortController();
    client.library
      .listLibraryEntries(
        { profileId, includeMedia: true, page: { pageSize: 100 } },
        controller.signal,
      )
      .then((res) => {
        if (controller.signal.aborted) return;
        const map = new Map<string, string>();
        for (const m of res.media ?? []) {
          if (m.ref?.canonicalId) map.set(m.ref.canonicalId, primaryTitle(m));
        }
        setTitles(map);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [client, profileId, review.conflicts.length]);

  const conflictTitle = useMemo(
    () => (id?: string) => (id ? titles.get(id) : undefined),
    [titles],
  );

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
        `Sync complete: ${res.importedEntries ?? 0} imported, ${res.updatedEntries ?? 0} updated, ${res.openConflicts ?? 0} conflict${(res.openConflicts ?? 0) === 1 ? "" : "s"}.`,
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
    <section className="settings-section" aria-label="Library sync">
      <div className="page-header-row">
        <div>
          <h2>Library Sync</h2>
          <p className="muted">
            Sync updates across your connected trackers.
          </p>
        </div>
        <button
          type="button"
          data-testid="sync-now-button"
          className="action-pill action-pill-secondary action-pill-sm"
          disabled={busy}
          onClick={() => void handleSyncNow()}
        >
          {syncing ? "Syncing…" : "Sync Now"}
        </button>
      </div>

      {syncSummary?.syncedAt && (
        <div className="muted tabular" style={{ fontSize: 12 }} data-testid="sync-summary">
          Last synced: {new Date(syncSummary.syncedAt).toLocaleString()}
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
          <span>{review.error}</span>
          <button
            type="button"
            className="action-pill action-pill-ghost action-pill-sm"
            disabled={busy}
            onClick={() => void review.load()}
          >
            Retry
          </button>
        </div>
      )}

      {review.loading ? (
        <p className="muted">Checking sync status…</p>
      ) : !review.conflicts.length ? (
        !review.error && (
          <p className="muted" data-testid="no-conflicts-message">
            Everything is in sync.
          </p>
        )
      ) : (
        <div style={{ display: "grid", gap: 10 }} data-testid="sync-conflicts-list">
          {review.conflicts.map((conflict) => (
            <ConflictBanner
              key={conflict.conflictId}
              conflict={conflict}
              mediaTitle={conflictTitle(conflict.media?.canonicalId)}
              busy={busy}
              testId="sync-conflict-item"
              onResolve={async (item, decision) => {
                setMessage(null);
                setError(null);
                if (await review.resolve(item, decision)) {
                  setMessage(
                    `Resolved ${humanizeConflictField(item.fieldName).toLowerCase()} conflict.`,
                  );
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
