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
      role="alert"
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
        : local <code>{conflict.localValue}</code> vs. remote{" "}
        <code>{conflict.remoteValue}</code>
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
          Accept Remote
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={busy}
          onClick={() =>
            onResolve(conflict, "CONFLICT_POLICY_NON_REGRESSIVE_MERGE")
          }
        >
          Non-Regressive Merge
        </button>
      </div>
    </div>
  );
}
