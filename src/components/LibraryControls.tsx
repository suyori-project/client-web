import { useState } from "react";
import type { SuyoriConnectClient } from "../api/connectClient.ts";
import {
  NATIVE_WATCH_STATUSES,
  type ConflictPolicy,
  type EpisodeMetadata,
  type LibraryEntry,
  type SyncConflict,
  type WatchStatus,
} from "../api/types.ts";

export interface LibraryControlsProps {
  client: SuyoriConnectClient;
  profileId: string;
  canonicalMediaId: string;
  totalEpisodes?: number;
  entry?: LibraryEntry;
  episodes?: EpisodeMetadata[];
  conflict?: SyncConflict | null;
  onEntryUpdated: (entry: LibraryEntry) => void;
  onConflictResolved?: (conflictId: string, entry: LibraryEntry) => void;
}

function makeIdempotencyKey(prefix: string): string {
  const rand =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return `${prefix}-${rand}`;
}

export function LibraryControls({
  client,
  profileId,
  canonicalMediaId,
  totalEpisodes,
  entry,
  episodes = [],
  conflict,
  onEntryUpdated,
  onConflictResolved,
}: LibraryControlsProps) {
  const [status, setStatus] = useState<WatchStatus>(
    entry?.status ?? "WATCH_STATUS_PLAN_TO_WATCH",
  );
  const [score, setScore] = useState<string>(
    entry?.scoreNormalized !== undefined ? String(entry.scoreNormalized) : "",
  );
  const [notes, setNotes] = useState(entry?.notes ?? "");
  const [saving, setSaving] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const progressCount = entry?.progressCount ?? 0;
  const watchedIds = new Set(entry?.watchedEpisodeIds ?? []);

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
        scoreNormalized: parsedScore,
        notes,
        idempotencyKey: makeIdempotencyKey("details"),
      });
      if (res.entry) {
        onEntryUpdated(res.entry);
        setFeedback("Score and notes saved.");
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to save library entry.",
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
      });
      if (res.entry) {
        onEntryUpdated(res.entry);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to update episode progress.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleResolveConflict(resolution: ConflictPolicy) {
    if (!conflict) return;
    setResolving(true);
    setError(null);
    try {
      const res = await client.library.resolveSyncConflict({
        conflictId: conflict.conflictId,
        resolution,
      });
      if (res.entry) {
        onEntryUpdated(res.entry);
        onConflictResolved?.(conflict.conflictId, res.entry);
        setFeedback("Sync conflict resolved.");
      }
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
        <h3>Library & Progress</h3>
        <span className="pill pill-neutral">
          Progress: {progressCount}
          {totalEpisodes ? ` / ${totalEpisodes}` : ""} ep
        </span>
      </div>

      {conflict && (
        <div className="banner banner-warn conflict-banner" role="alert">
          <div>
            <strong>Tracker sync conflict ({conflict.pluginId})</strong> — field{" "}
            <code>{conflict.fieldName}</code>: local{" "}
            <code>{conflict.localValue}</code> vs. remote{" "}
            <code>{conflict.remoteValue}</code>
          </div>
          <div className="button-row">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={resolving}
              onClick={() =>
                handleResolveConflict("CONFLICT_POLICY_PREFER_LOCAL")
              }
            >
              Keep Local
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={resolving}
              onClick={() =>
                handleResolveConflict("CONFLICT_POLICY_PREFER_REMOTE")
              }
            >
              Accept Remote
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={resolving}
              onClick={() =>
                handleResolveConflict("CONFLICT_POLICY_NON_REGRESSIVE_MERGE")
              }
            >
              Non-Regressive Merge
            </button>
          </div>
        </div>
      )}

      <div className="status-switcher" role="group" aria-label="Watch status">
        {NATIVE_WATCH_STATUSES.map((item) => (
          <button
            key={item.value}
            type="button"
            className={`status-chip ${status === item.value ? "active" : ""}`}
            disabled={saving}
            onClick={() => persistStatus(item.value)}
          >
            {item.label}
          </button>
        ))}
      </div>

      <form className="library-form" onSubmit={handleSaveDetails}>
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
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Optional watch notes"
          />
        </label>

        <button type="submit" className="btn btn-primary" disabled={saving}>
          {saving ? "Saving..." : "Save Entry"}
        </button>
      </form>

      {episodes.length > 0 && (
        <div className="episode-progress-list">
          <h4>Episodes</h4>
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
                  onClick={() => handleToggleEpisode(epId, !isWatched)}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {feedback && <div className="banner banner-info">{feedback}</div>}
      {error && (
        <div className="banner banner-error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}
