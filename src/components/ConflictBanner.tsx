import type { ConflictPolicy, SyncConflict } from "../api/types.ts";
import {
  humanizeConflictField,
  humanizePluginId,
} from "../ui/mediaHelpers.ts";

export interface ConflictBannerProps {
  conflict: SyncConflict;
  busy?: boolean;
  mediaTitle?: string;
  showMediaId?: boolean;
  testId?: string;
  onResolve: (conflict: SyncConflict, resolution: ConflictPolicy) => void;
}

export function ConflictBanner({
  conflict,
  busy = false,
  mediaTitle,
  testId,
  onResolve,
}: ConflictBannerProps) {
  const fieldLabel = humanizeConflictField(conflict.fieldName);
  const tracker = humanizePluginId(conflict.pluginId);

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
          {mediaTitle ? `${mediaTitle} · ` : ""}
          {fieldLabel} differs with {tracker}
        </strong>
        <dl className="conflict-values-grid" style={{ marginTop: 8 }}>
          <div className="conflict-value-box">
            <dt>Local</dt>
            <dd>{conflict.localValue || "Empty"}</dd>
          </div>
          <div className="conflict-value-box">
            <dt>{tracker}</dt>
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
          className="action-pill action-pill-secondary action-pill-sm"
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
