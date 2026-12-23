import { useEffect } from "react";
import type { ConflictPolicy, SyncConflict } from "../../api/types.ts";
import { XIcon } from "../../ui/Icons.tsx";
import {
  humanizeConflictField,
  humanizePluginId,
} from "../../ui/mediaHelpers.ts";

export interface ConflictDrawerProps {
  open: boolean;
  onClose: () => void;
  conflicts: SyncConflict[];
  busy: boolean;
  titleLookup?: (canonicalId: string) => string;
  onResolve: (conflict: SyncConflict, policy: ConflictPolicy) => void;
}

export function ConflictDrawer({
  open,
  onClose,
  conflicts,
  busy,
  titleLookup,
  onResolve,
}: ConflictDrawerProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        event.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Sync conflicts"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="drawer-panel">
        <div className="modal-header">
          <h2 className="modal-title tabular">
            Sync Conflicts ({conflicts.length})
          </h2>
          <button
            type="button"
            className="icon-btn"
            aria-label="Close conflicts drawer"
            onClick={onClose}
          >
            <XIcon size={18} />
          </button>
        </div>
        <div className="modal-body" style={{ display: "grid", gap: 12 }}>
          {conflicts.length === 0 ? (
            <p className="muted">All conflicts have been resolved.</p>
          ) : (
            conflicts.map((conflict) => {
              const title = conflict.media?.canonicalId
                ? (titleLookup?.(conflict.media.canonicalId) ?? "Library title")
                : "Library title";
              const tracker = humanizePluginId(
                conflict.pluginId,
                conflict.pluginDisplayName,
              );
              return (
                <div key={conflict.conflictId} className="conflict-card">
                  <div>
                    <div style={{ fontWeight: 600 }}>{title}</div>
                    <div className="muted" style={{ fontSize: 12 }}>
                      {humanizeConflictField(conflict.fieldName)} · {tracker}
                    </div>
                  </div>
                  <dl className="conflict-values-grid">
                    <div className="conflict-value-box">
                      <dt>Your value</dt>
                      <dd>{conflict.localValue || "Empty"}</dd>
                    </div>
                    <div className="conflict-value-box">
                      <dt>{tracker} value</dt>
                      <dd>{conflict.remoteValue || "Empty"}</dd>
                    </div>
                  </dl>
                  <div className="button-row">
                    <button
                      type="button"
                      className="action-pill action-pill-secondary action-pill-sm"
                      disabled={busy}
                      onClick={() =>
                        onResolve(conflict, "CONFLICT_POLICY_PREFER_LOCAL")
                      }
                    >
                      Keep mine
                    </button>
                    <button
                      type="button"
                      className="action-pill action-pill-secondary action-pill-sm"
                      disabled={busy}
                      onClick={() =>
                        onResolve(conflict, "CONFLICT_POLICY_PREFER_REMOTE")
                      }
                    >
                      Use {tracker}
                    </button>
                    <button
                      type="button"
                      className="action-pill action-pill-secondary action-pill-sm"
                      disabled={busy}
                      onClick={() =>
                        onResolve(
                          conflict,
                          "CONFLICT_POLICY_NON_REGRESSIVE_MERGE",
                        )
                      }
                    >
                      Merge
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
