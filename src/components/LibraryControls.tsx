import { useEffect, useState } from "react";
import {
  makeIdempotencyKey,
  type SuyoriConnectClient,
} from "../api/connectClient.ts";
import {
  NATIVE_WATCH_STATUSES,
  type ConflictPolicy,
  type EpisodeMetadata,
  type LibraryEntry,
  type SyncConflict,
  type WatchStatus,
} from "../api/types.ts";
import { ConflictBanner } from "./ConflictBanner.tsx";

export interface LibraryControlsProps {
  client: SuyoriConnectClient;
  profileId: string;
  canonicalMediaId: string;
  totalEpisodes?: number;
  entry?: LibraryEntry;
  episodes?: EpisodeMetadata[];
  onEntryUpdated: (entry: LibraryEntry) => void;
  onEntryDeleted?: () => void;
}

export function LibraryControls({
  client,
  profileId,
  canonicalMediaId,
  totalEpisodes,
  entry,
  episodes = [],
  onEntryUpdated,
  onEntryDeleted,
}: LibraryControlsProps) {
  const [status, setStatus] = useState<WatchStatus>(
    entry?.status ?? "WATCH_STATUS_PLAN_TO_WATCH",
  );
  const [progressInput, setProgressInput] = useState<string>(
    String(entry?.progressCount ?? 0),
  );
  const [score, setScore] = useState<string>(
    entry?.scoreNormalized !== undefined ? String(entry.scoreNormalized) : "",
  );
  const [notes, setNotes] = useState(entry?.notes ?? "");
  const [conflicts, setConflicts] = useState<SyncConflict[]>([]);
  const [saving, setSaving] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setStatus(entry?.status ?? "WATCH_STATUS_PLAN_TO_WATCH");
    setProgressInput(String(entry?.progressCount ?? 0));
    setScore(
      entry?.scoreNormalized !== undefined ? String(entry.scoreNormalized) : "",
    );
    setNotes(entry?.notes ?? "");
  }, [
    canonicalMediaId,
    entry?.status,
    entry?.progressCount,
    entry?.scoreNormalized,
    entry?.notes,
  ]);

  useEffect(() => {
    if (!profileId || !canonicalMediaId) return;
    const controller = new AbortController();
    client.library
      .listSyncConflicts(
        { profileId, page: { pageSize: 50 } },
        controller.signal,
      )
      .then((res) => {
        const matching = (res.conflicts ?? []).filter(
          (c) => c.media?.canonicalId === canonicalMediaId,
        );
        setConflicts(matching);
      })
      .catch(() => {
        // Non-fatal: keep controls interactive if conflicts list fails.
      });
    return () => controller.abort();
  }, [client, profileId, canonicalMediaId]);

  const progressCount = entry?.progressCount ?? 0;
  const watchedIds = new Set(entry?.watchedEpisodeIds ?? []);
  const activeConflict = conflicts[0] ?? null;

  async function persistStatus(nextStatus: WatchStatus) {
    setStatus(nextStatus);
    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await client.library.updateLibraryEntry({
        profileId,
        canonicalMediaId,
        status: nextStatus,
        updateMask: "status",
        idempotencyKey: makeIdempotencyKey("status"),
      });
      if (res.entry) {
        onEntryUpdated(res.entry);
        setFeedback("Library status saved.");
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to update watch status.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveDetails(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setFeedback(null);

    const parsedProgress = Number(progressInput);
    if (!Number.isInteger(parsedProgress) || parsedProgress < 0) {
      setError("Progress must be a non-negative whole number.");
      setSaving(false);
      return;
    }

    let parsedScore: number | undefined;
    if (score.trim() !== "") {
      const n = Number(score);
      if (!Number.isInteger(n) || n < 0 || n > 100) {
        setError("Score must be a whole number between 0 and 100.");
        setSaving(false);
        return;
      }
      parsedScore = n;
    }

    try {
      const res = await client.library.updateLibraryEntry({
        profileId,
        canonicalMediaId,
        status,
        progressCount: parsedProgress,
        scoreNormalized: parsedScore,
        notes: notes.trim() ? notes : undefined,
        clearNotes: entry?.notes && !notes.trim() ? true : undefined,
        clearScore:
          entry?.scoreNormalized != null && parsedScore == null
            ? true
            : undefined,
        updateMask: [
          "status",
          "progressCount",
          ...(parsedScore != null ? ["scoreNormalized"] : []),
          ...(notes.trim() ? ["notes"] : []),
        ].join(","),
        idempotencyKey: makeIdempotencyKey("details"),
      });
      if (res.entry) {
        onEntryUpdated(res.entry);
        setFeedback("Library entry saved.");
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to save library entry.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteEntry() {
    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await client.library.deleteLibraryEntry({
        profileId,
        canonicalMediaId,
      });
      if (res.deleted !== false) {
        onEntryDeleted?.();
        setFeedback("Removed from library.");
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Failed to remove entry from library.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleEpisode(episodeId: string, watched: boolean) {
    setSaving(true);
    setError(null);
    try {
      const res = await client.library.markEpisodeWatched({
        profileId,
        canonicalMediaId,
        canonicalEpisodeId: episodeId,
        watched,
        idempotencyKey: makeIdempotencyKey("ep"),
        watchedAt: watched ? new Date().toISOString() : undefined,
      });
      if (res.entry) {
        onEntryUpdated(res.entry);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Failed to update episode progress.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleResolveConflict(
    conflict: SyncConflict,
    resolution: ConflictPolicy,
  ) {
    setResolving(true);
    setError(null);
    try {
      const res = await client.library.resolveSyncConflict({
        profileId,
        conflictId: conflict.conflictId,
        resolution,
      });
      setConflicts((prev) =>
        prev.filter((c) => c.conflictId !== conflict.conflictId),
      );
      if (res.entry) {
        onEntryUpdated(res.entry);
      }
      setFeedback("Sync conflict resolved.");
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to resolve sync conflict.",
      );
    } finally {
      setResolving(false);
    }
  }

  return (
    <div className="panel library-controls">
      <div className="section-heading">
        <h3>Library &amp; Progress</h3>
        <span className="pill pill-neutral" data-testid="library-progress-pill">
          Progress: {progressCount}
          {totalEpisodes ? ` / ${totalEpisodes}` : ""} ep
        </span>
      </div>

      {activeConflict && (
        <ConflictBanner
          conflict={activeConflict}
          busy={resolving}
          testId="media-conflict-banner"
          onResolve={(c, res) => void handleResolveConflict(c, res)}
        />
      )}

      <div className="status-switcher" role="group" aria-label="Watch status">
        {NATIVE_WATCH_STATUSES.map((item) => (
          <button
            key={item.value}
            type="button"
            data-testid={`library-status-${item.value}`}
            className={`status-chip ${status === item.value ? "active" : ""}`}
            disabled={saving}
            onClick={() => void persistStatus(item.value)}
          >
            {item.label}
          </button>
        ))}
      </div>

      <form className="library-form" onSubmit={handleSaveDetails}>
        <label className="field">
          <span>Episodes Watched</span>
          <input
            type="number"
            data-testid="library-progress-input"
            min={0}
            max={totalEpisodes || undefined}
            step={1}
            value={progressInput}
            onChange={(e) => setProgressInput(e.target.value)}
          />
        </label>

        <label className="field">
          <span>Score (0–100)</span>
          <div className="score-input-row">
            <input
              type="range"
              min={0}
              max={100}
              value={score === "" ? 0 : Number(score)}
              onChange={(e) => setScore(e.target.value)}
            />
            <input
              type="number"
              data-testid="library-score-input"
              min={0}
              max={100}
              step={1}
              value={score}
              onChange={(e) => setScore(e.target.value)}
              placeholder="—"
              className="score-number"
            />
          </div>
        </label>

        <label className="field">
          <span>Personal Notes</span>
          <input
            type="text"
            data-testid="library-notes-input"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Optional watch notes"
          />
        </label>

        <div className="button-row">
          <button
            type="submit"
            data-testid="library-save-button"
            className="btn btn-primary"
            disabled={saving}
          >
            {saving ? "Saving..." : "Save Entry"}
          </button>
          {entry && (
            <button
              type="button"
              data-testid="library-delete-button"
              className="btn btn-danger"
              disabled={saving}
              onClick={() => void handleDeleteEntry()}
            >
              Remove from Library
            </button>
          )}
        </div>
      </form>

      {episodes.length > 0 && (
        <div className="episode-progress-list">
          <h4>Episode Watched Status</h4>
          <div className="episode-chips">
            {episodes.map((ep) => {
              const epId = ep.episodeRef?.canonicalEpisodeId;
              if (!epId) return null;
              const isWatched = watchedIds.has(epId);
              const label =
                ep.episodeRef?.seasonNumber !== undefined
                  ? `S${ep.episodeRef.seasonNumber}E${ep.episodeRef.episodeNumber ?? 0}`
                  : `Ep ${ep.episodeRef?.episodeNumber ?? 0}`;
              return (
                <button
                  key={epId}
                  type="button"
                  className={`ep-chip ${isWatched ? "watched" : ""}`}
                  disabled={saving}
                  onClick={() => void handleToggleEpisode(epId, !isWatched)}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {feedback && (
        <div className="banner banner-info" data-testid="library-feedback">
          {feedback}
        </div>
      )}
      {error && (
        <div className="banner banner-error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}
