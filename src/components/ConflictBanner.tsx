import type { ConflictPolicy, SyncConflict } from "../api/types.ts";
import { humanizeConflictField } from "../ui/mediaHelpers.ts";

export interface ConflictBannerProps {
  conflict: SyncConflict;
  busy?: boolean;
  showMediaId?: boolean;
  testId?: string;
  onResolve: (conflict: SyncConflict, resolution: ConflictPolicy) => void;
}

export function ConflictBanner({
  conflict,
  busy = false,
  testId,
  onResolve,
}: ConflictBannerProps) {
  const fieldLabel = humanizeConflictField(conflict.fieldName);
  const tracker = (conflict.pluginId ?? "tracker")
    .replace(/^library_/, "")
    .toUpperCase();

  return (
    <div
      className="conflict-card"
      data-conflict-id={conflict.conflictId}
      role="group"
      aria-label={`Review ${fieldLabel} conflict`}
      data-testid={testId}
    >
      <div>
        <strong style={{ fontSize: 13 }}>
          {fieldLabel} differs with {tracker}
        </strong>
        <dl className="conflict-values-grid" style={{ marginTop: 8 }}>
          <div className="conflict-value-box">
            <dt>Local</dt>
            <dd>{conflict.localValue || "Empty"}</dd>
          </div>
          <div className="conflict-value-box">
            <dt>Remote</dt>
            <dd>{conflict.remoteValue || "Empty"}</dd>
          </div>
        </dl>
      </div>
      <div className="button-row">
        <button
          type="button"
          className="action-pill action-pill-secondary action-pill-sm"
          disabled={busy}
          onClick={() => onResolve(conflict, "CONFLICT_POLICY_PREFER_LOCAL")}
        >
          Keep Local
        </button>
        <button
          type="button"
          className="action-pill action-pill-secondary action-pill-sm"
          disabled={busy}
          onClick={() => onResolve(conflict, "CONFLICT_POLICY_PREFER_REMOTE")}
        >
          Keep Remote
        </button>
        <button
          type="button"
          className="action-pill action-pill-ghost action-pill-sm"
          disabled={busy}
          onClick={() =>
            onResolve(conflict, "CONFLICT_POLICY_NON_REGRESSIVE_MERGE")
          }
        >
          Keep Merged
        </button>
      </div>
    </div>
  );
}
