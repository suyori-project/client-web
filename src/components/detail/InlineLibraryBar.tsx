import { useEffect, useRef, useState } from "react";
import {
  updateLibraryScore,
  updateLibraryStatus,
} from "./libraryBarActions.ts";
import {
  makeIdempotencyKey,
  type SuyoriConnectClient,
} from "../../api/connectClient.ts";
import {
  NATIVE_WATCH_STATUSES,
  type LibraryEntry,
  type WatchStatus,
} from "../../api/types.ts";
import { StatusDot } from "../../ui/ActionPill.tsx";
import {
  ChevronDownIcon,
  PlusIcon,
  SlidersIcon,
  StarIcon,
} from "../../ui/Icons.tsx";
import { formatScore, watchStatusLabel } from "../../ui/mediaHelpers.ts";
import { Modal } from "../../ui/Modal.tsx";

export interface InlineLibraryBarProps {
  client: SuyoriConnectClient;
  profileId: string;
  canonicalMediaId: string;
  totalEpisodes?: number;
  entry?: LibraryEntry;
  disabled?: boolean;
  onEntryUpdated: (entry: LibraryEntry) => void;
  onEntryDeleted?: () => void;
  onToast: (message: string) => void;
}

export function InlineLibraryBar({
  client,
  profileId,
  canonicalMediaId,
  totalEpisodes,
  entry,
  disabled = false,
  onEntryUpdated,
  onEntryDeleted,
  onToast,
}: InlineLibraryBarProps) {
  const [statusOpen, setStatusOpen] = useState(false);
  const [scoreOpen, setScoreOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  const [scoreDraft, setScoreDraft] = useState(
    entry?.scoreNormalized !== undefined ? String(entry.scoreNormalized) : "",
  );
  const [progressDraft, setProgressDraft] = useState(
    String(entry?.progressCount ?? 0),
  );
  const [notesDraft, setNotesDraft] = useState(entry?.notes ?? "");
  const [error, setError] = useState<string | null>(null);

  const statusRef = useRef<HTMLDivElement>(null);
  const scoreRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setScoreDraft(
      entry?.scoreNormalized !== undefined ? String(entry.scoreNormalized) : "",
    );
    setProgressDraft(String(entry?.progressCount ?? 0));
    setNotesDraft(entry?.notes ?? "");
  }, [entry?.scoreNormalized, entry?.progressCount, entry?.notes]);

  useEffect(() => {
    if (!statusOpen && !scoreOpen) return;
    const onDown = (e: MouseEvent) => {
      if (statusOpen && !statusRef.current?.contains(e.target as Node)) setStatusOpen(false);
      if (scoreOpen && !scoreRef.current?.contains(e.target as Node)) setScoreOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); e.stopImmediatePropagation(); setStatusOpen(false); setScoreOpen(false); }
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [statusOpen, scoreOpen]);

  async function saveStatus(next: WatchStatus) {
    setSaving(true);
    setStatusOpen(false);
    try {
      const updated = await updateLibraryStatus(
        client,
        profileId,
        canonicalMediaId,
        next,
      );
      if (updated) {
        onEntryUpdated(updated);
        onToast(`Marked as ${watchStatusLabel(next)}`);
      }
    } catch {
      onToast("Couldn't update status. Try again.");
    } finally {
      setSaving(false);
    }
  }

  async function saveScore(value: string) {
    setSaving(true);
    const trimmed = value.trim();
    const parsed = trimmed === "" ? undefined : Number(trimmed);
    if (
      parsed !== undefined &&
      (!Number.isInteger(parsed) || parsed < 0 || parsed > 100)
    ) {
      setSaving(false);
      return;
    }
    try {
      const updated = await updateLibraryScore(
        client,
        profileId,
        canonicalMediaId,
        parsed,
        entry?.scoreNormalized != null,
      );
      if (updated) {
        onEntryUpdated(updated);
        onToast(parsed === undefined ? "Rating cleared" : `Rated ${parsed}%`);
      }
      setScoreOpen(false);
    } catch {
      onToast("Couldn't save rating. Try again.");
    } finally {
      setSaving(false);
    }
  }

  async function saveDetailsModal(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const progress = Number(progressDraft);
    if (!Number.isInteger(progress) || progress < 0) {
      setError("Episodes watched must be a whole number.");
      return;
    }
    const trimmedScore = scoreDraft.trim();
    const score = trimmedScore === "" ? undefined : Number(trimmedScore);
    if (
      score !== undefined &&
      (!Number.isInteger(score) || score < 0 || score > 100)
    ) {
      setError("Score must be between 0 and 100.");
      return;
    }

    setSaving(true);
    try {
      const res = await client.library.updateLibraryEntry({
        profileId, canonicalMediaId,
        progressCount: progress, scoreNormalized: score,
        notes: notesDraft.trim() ? notesDraft : undefined,
        clearNotes: entry?.notes && !notesDraft.trim() ? true : undefined,
        clearScore: entry?.scoreNormalized != null && score === undefined ? true : undefined,
        updateMask: [
          "progressCount",
          ...(score !== undefined ? ["scoreNormalized"] : []),
          ...(notesDraft.trim() ? ["notes"] : []),
        ].join(","),
        idempotencyKey: makeIdempotencyKey("details"),
      });
      if (res.entry) {
        onEntryUpdated(res.entry);
        onToast("Saved changes");
        setEditOpen(false);
      }
    } catch {
      setError("Couldn't save your changes. Try again.");
    } finally {
      setSaving(false);
    }
  }

  async function removeFromLibrary() {
    setSaving(true);
    try {
      const res = await client.library.deleteLibraryEntry({
        profileId,
        canonicalMediaId,
      });
      if (res.deleted !== false) {
        onEntryDeleted?.();
        setEditOpen(false);
        onToast("Removed from library");
      }
    } catch {
      setError("Couldn't remove this title. Try again.");
    } finally {
      setSaving(false);
    }
  }

  const scoreLabel = formatScore(entry?.scoreNormalized) || "Rate";

  return (
    <>
      <div className="detail-inline-popover-wrap" ref={statusRef}>
        <button
          type="button"
          className="action-pill action-pill-secondary"
          data-testid="detail-status-button"
          disabled={saving || disabled}
          aria-expanded={statusOpen}
          onClick={() => setStatusOpen((p) => !p)}
        >
          {entry?.status ? (
            <>
              <StatusDot status={entry.status} />
              <span>{watchStatusLabel(entry.status)}</span>
              <ChevronDownIcon size={15} />
            </>
          ) : (
            <>
              <PlusIcon size={16} />
              <span>Add to Library</span>
            </>
          )}
        </button>

        {statusOpen && (
          <div className="inline-popover" role="menu" aria-label="Watch status">
            {NATIVE_WATCH_STATUSES.map((item) => (
              <button
                key={item.value}
                type="button"
                role="menuitem"
                data-testid={`library-status-${item.value}`}
                className={`inline-status-menu-item${entry?.status === item.value ? " active" : ""}`}
                onClick={() => void saveStatus(item.value)}
              >
                <StatusDot status={item.value} />
                <span>{item.label}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="detail-inline-popover-wrap" ref={scoreRef}>
        <button
          type="button"
          className="action-pill action-pill-secondary tabular"
          data-testid="detail-score-button"
          disabled={saving || disabled}
          aria-expanded={scoreOpen}
          onClick={() => setScoreOpen((p) => !p)}
        >
          <StarIcon size={15} />
          <span>{scoreLabel}</span>
        </button>

        {scoreOpen && (
          <div className="inline-popover" role="dialog" aria-label="Rate title">
            <label className="field">
              <span>Score (0–100)</span>
              <input
                type="range"
                min={0}
                max={100}
                value={scoreDraft === "" ? 0 : Number(scoreDraft)}
                onChange={(e) => setScoreDraft(e.target.value)}
              />
            </label>
            <input
              type="number"
              className="settings-input tabular"
              min={0}
              max={100}
              value={scoreDraft}
              placeholder="—"
              onChange={(e) => setScoreDraft(e.target.value)}
            />
            <div className="button-row" style={{ justifyContent: "space-between" }}>
              <button
                type="button"
                className="action-pill action-pill-ghost action-pill-sm"
                onClick={() => void saveScore("")}
              >
                Clear
              </button>
              <button
                type="button"
                className="action-pill action-pill-primary action-pill-sm"
                onClick={() => void saveScore(scoreDraft)}
              >
                Save
              </button>
            </div>
          </div>
        )}
      </div>

      <button
        type="button"
        className="icon-btn"
        style={{ width: 44, height: 44 }}
        aria-label="Edit progress and notes"
        title="Edit progress and notes"
        data-testid="detail-edit-button"
        disabled={saving || disabled}
        onClick={() => {
          setError(null);
          setEditOpen(true);
        }}
      >
        <SlidersIcon size={18} />
      </button>

      <Modal
        open={editOpen}
        onClose={() => setEditOpen(false)}
        title="Library Details"
        ariaLabel="Edit library details"
        size="sm"
      >
        <form className="settings-form" onSubmit={(e) => void saveDetailsModal(e)}>
          <label className="field">
            <span>
              Episodes watched{totalEpisodes ? ` (of ${totalEpisodes})` : ""}
            </span>
            <input
              type="number"
              className="tabular"
              min={0}
              max={totalEpisodes || undefined}
              step={1}
              data-testid="library-progress-input"
              value={progressDraft}
              onChange={(e) => setProgressDraft(e.target.value)}
            />
          </label>
          <label className="field">
            <span>Score (0–100)</span>
            <input
              type="number"
              className="tabular"
              min={0}
              max={100}
              step={1}
              data-testid="library-score-input"
              value={scoreDraft}
              placeholder="—"
              onChange={(e) => setScoreDraft(e.target.value)}
            />
          </label>
          <label className="field">
            <span>Notes</span>
            <textarea
              data-testid="library-notes-input"
              value={notesDraft}
              onChange={(e) => setNotesDraft(e.target.value)}
              placeholder="Personal notes…"
            />
          </label>
          {error && (
            <div className="banner banner-error" role="alert">
              {error}
            </div>
          )}
          <div className="button-row" style={{ justifyContent: "space-between" }}>
            {entry ? (
              <button
                type="button"
                className="action-pill action-pill-danger action-pill-sm"
                data-testid="library-delete-button"
                disabled={saving}
                onClick={() => void removeFromLibrary()}
              >
                Remove
              </button>
            ) : (
              <span />
            )}
            <button
              type="submit"
              className="action-pill action-pill-primary action-pill-sm"
              data-testid="library-save-button"
              disabled={saving}
            >
              Save
            </button>
          </div>
        </form>
      </Modal>
    </>
  );
}
