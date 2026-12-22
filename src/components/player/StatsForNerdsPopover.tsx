import type { ResolvePlaybackResponse } from "../../api/types.ts";
import { formatDeliveryModeLabel } from "../../player/sessionHelpers.ts";
import { sanitizeMediaErrorMessage as safe } from "../../player/videoError.ts";
import { XIcon } from "../../ui/Icons.tsx";

export interface StatsForNerdsPopoverProps {
  playback: ResolvePlaybackResponse | null;
  demuxed: boolean;
  assActive: boolean;
  bufferedAheadSeconds: number;
  currentTime: number;
  duration: number;
  playbackRate: number;
  onClose: () => void;
}

export function StatsForNerdsPopover({
  playback,
  demuxed,
  assActive,
  bufferedAheadSeconds,
  currentTime,
  duration,
  playbackRate,
  onClose,
}: StatsForNerdsPopoverProps) {
  const stream = playback?.primaryStream;
  const trace = playback?.trace;

  const rendererLabel = demuxed
    ? assActive
      ? "JASSUB + MSE (Matroska)"
      : "Matroska · MSE"
    : assActive
      ? "JASSUB + HTML5 Video"
      : "HTML5 Video";

  const resolution =
    stream?.width && stream?.height
      ? `${stream.width}×${stream.height}`
      : stream?.height
        ? `${stream.height}p`
        : "Unknown";

  const videoSpec = [
    stream?.videoCodec?.toUpperCase(),
    stream?.container?.toUpperCase(),
    resolution !== "Unknown" ? resolution : "",
    stream?.hdrProfile && stream.hdrProfile !== "HDR_PROFILE_UNSPECIFIED"
      ? stream.hdrProfile.replace("HDR_PROFILE_", "")
      : "",
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <aside
      className="stats-popover"
      role="region"
      aria-label="Stats for Nerds"
      data-testid="stats-for-nerds"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="stats-popover-header">
        <strong>Stats for Nerds</strong>
        <button
          type="button"
          className="hud-icon-btn hud-icon-btn-sm"
          aria-label="Close Stats for Nerds"
          onClick={onClose}
        >
          <XIcon size={14} />
        </button>
      </div>

      <dl className="stats-grid tabular">
        <dt>Renderer</dt>
        <dd data-testid="stats-renderer">{rendererLabel}</dd>
        <dt>Delivery</dt>
        <dd>{formatDeliveryModeLabel(stream?.deliveryMode)}</dd>
        <dt>Video</dt>
        <dd>{videoSpec || "—"}</dd>
        <dt>Audio</dt>
        <dd>{stream?.audioCodec?.toUpperCase() || "—"}</dd>
        <dt>Buffer</dt>
        <dd>{bufferedAheadSeconds.toFixed(1)}s ahead</dd>
        <dt>Position</dt>
        <dd>
          {currentTime.toFixed(1)}s / {duration.toFixed(1)}s ({playbackRate}×)
        </dd>
        <dt>Session</dt>
        <dd className="stats-mono">{stream?.sessionId || "—"}</dd>
      </dl>

      <div className="popover-divider" />

      <div className="stats-trace">
        <div className="stats-trace-head">
          <strong>FallbackTrace</strong>
          {trace?.traceId && (
            <span className="stats-mono">{safe(trace.traceId)}</span>
          )}
        </div>
        {!trace ? (
          <p className="stats-empty">No trace recorded yet.</p>
        ) : (
          <>
            <dl className="stats-grid stats-grid-compact">
              <dt>Source</dt>
              <dd>{safe(trace.selectedSourcePluginId) || "none"}</dd>
              {trace.transformWorkerPluginId && (
                <>
                  <dt>Worker</dt>
                  <dd>{safe(trace.transformWorkerPluginId)}</dd>
                </>
              )}
              <dt>Selected</dt>
              <dd>{safe(trace.selectedMode) || "UNSPECIFIED"}</dd>
            </dl>
            {(trace.decisions?.length ?? 0) > 0 && (
              <div className="stats-decisions">
                {trace.decisions!.map((d, idx) => (
                  <div
                    key={`${d.step}-${d.candidateId}-${idx}`}
                    className="stats-decision-row"
                  >
                    <span className="stats-decision-step">{safe(d.step)}</span>
                    <span className="stats-decision-outcome">
                      {safe(d.outcome)}
                    </span>
                    <span className="stats-decision-reason">
                      {safe(d.candidateId)} — {safe(d.reason)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </aside>
  );
}
