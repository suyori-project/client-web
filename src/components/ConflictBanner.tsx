import type { ConflictPolicy, SyncConflict } from "../api/types.ts";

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
  showMediaId = false,
  testId,
  onResolve,
}: ConflictBannerProps) {
  return (
    <div
      className="banner banner-warn conflict-banner"
      data-conflict-id={conflict.conflictId}
      role="group"
      aria-label={`Review ${conflict.fieldName} conflict`}
      data-testid={testId}
    >
      <div>
        <strong>Tracker sync conflict ({conflict.pluginId})</strong> — field{" "}
        <code>{conflict.fieldName}</code>
        {showMediaId && (
          <>
            {" "}
            (media <code>{conflict.media?.canonicalId ?? "unknown"}</code>)
          </>
        )}
        <dl className="conflict-values">
          <div>
            <dt>Local</dt>
            <dd>{conflict.localValue || "Empty"}</dd>
          </div>
          <div>
            <dt>Remote</dt>
            <dd>{conflict.remoteValue || "Empty"}</dd>
          </div>
        </dl>
      </div>
      <div className="button-row">
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={busy}
          onClick={() => onResolve(conflict, "CONFLICT_POLICY_PREFER_LOCAL")}
        >
          Keep Local
        </button>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={busy}
          onClick={() => onResolve(conflict, "CONFLICT_POLICY_PREFER_REMOTE")}
        >
          Keep Remote
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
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
