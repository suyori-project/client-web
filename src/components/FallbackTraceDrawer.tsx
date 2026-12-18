import type { FallbackTrace } from "../api/types.ts";

export interface FallbackTraceDrawerProps {
  trace?: FallbackTrace;
}

export function FallbackTraceDrawer({ trace }: FallbackTraceDrawerProps) {
  return (
    <div className="trace-drawer">
      <h4>FallbackTrace</h4>
      {!trace ? (
        <p className="muted">No playback trace recorded yet.</p>
      ) : (
        <>
          <div className="trace-summary">
            <span>
              Trace ID: <code>{trace.traceId}</code>
            </span>
            <span>
              Mode:{" "}
              <code>{trace.selectedMode ?? "DELIVERY_MODE_UNSPECIFIED"}</code>
            </span>
            <span>
              Source: <code>{trace.selectedSourcePluginId || "none"}</code>
            </span>
            {trace.transformWorkerPluginId && (
              <span>
                Transform Worker: <code>{trace.transformWorkerPluginId}</code>
              </span>
            )}
          </div>
          <table className="data-table">
            <thead>
              <tr>
                <th>Step</th>
                <th>Candidate</th>
                <th>Outcome</th>
                <th>Reason</th>
              </tr>
            </thead>
            <tbody>
              {(trace.decisions ?? []).map((decision, idx) => (
                <tr key={`${decision.step}-${decision.candidateId}-${idx}`}>
                  <td>
                    <code>{decision.step}</code>
                  </td>
                  <td>
                    <code>{decision.candidateId}</code>
                  </td>
                  <td>
                    <span className={`pill pill-${decision.outcome}`}>
                      {decision.outcome}
                    </span>
                  </td>
                  <td>{decision.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
