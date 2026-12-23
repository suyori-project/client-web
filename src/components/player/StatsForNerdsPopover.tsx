import type { ResolvePlaybackResponse } from "../../api/types.ts";
import type { RendererMode } from "../../player/capabilities.ts";
import { formatDeliveryModeLabel } from "../../player/sessionHelpers.ts";
import { sanitizeMediaErrorMessage as safe } from "../../player/videoError.ts";
import { getShaderPresetLabel } from "../../player/webgpu/loader.ts";
import type { ShaderPresetId, WebGpuStats } from "../../player/webgpu/types.ts";
import { XIcon } from "../../ui/Icons.tsx";

export interface StatsForNerdsPopoverProps {
  playback: ResolvePlaybackResponse | null;
  engineMode?: RendererMode;
  webgpuRoute?: string | null;
  webgpuStats?: WebGpuStats | null;
  shaderPreset?: ShaderPresetId;
  demuxed: boolean;
  assActive: boolean;
  pgsActive?: boolean;
  bufferedAheadSeconds: number;
  currentTime: number;
  duration: number;
  playbackRate: number;
  onClose: () => void;
}

export function StatsForNerdsPopover({
  playback,
  engineMode = "html5",
  webgpuRoute,
  webgpuStats,
  shaderPreset = "off",
  demuxed,
  assActive,
  pgsActive = false,
  bufferedAheadSeconds,
  currentTime,
  duration,
  playbackRate,
  onClose,
}: StatsForNerdsPopoverProps) {
  const stream = playback?.primaryStream;
  const trace = playback?.trace;

  const subtitleSuffix = assActive ? " + JASSUB" : pgsActive ? " + PGS" : "";
  const rendererLabel =
    engineMode === "webgpu"
      ? `WebGPU${webgpuRoute ? ` (${webgpuRoute})` : ""}${subtitleSuffix}`
      : demuxed
        ? assActive
          ? "JASSUB + MSE (Matroska)"
          : "Matroska · MSE"
        : assActive
          ? "JASSUB + HTML5 Video"
          : "HTML5 Video";

  const width = webgpuStats?.video?.Width ?? stream?.width;
  const height = webgpuStats?.video?.Height ?? stream?.height;
  const resolution =
    width && height ? `${width}×${height}` : height ? `${height}p` : "Unknown";

  const videoCodec = (
    webgpuStats?.video?.Codec ?? stream?.videoCodec
  )?.toUpperCase();
  const bitDepth = webgpuStats?.video?.BitDepth;
  const hdrTag = webgpuStats?.dolbyVisionProfile
    ? `DV P${webgpuStats.dolbyVisionProfile}`
    : stream?.hdrProfile && stream.hdrProfile !== "HDR_PROFILE_UNSPECIFIED"
      ? stream.hdrProfile.replace("HDR_PROFILE_", "")
      : "";

  const videoSpec = [
    videoCodec,
    bitDepth ? `${bitDepth}-bit` : "",
    stream?.container?.toUpperCase(),
    resolution !== "Unknown" ? resolution : "",
    hdrTag,
  ]
    .filter(Boolean)
    .join(" · ");

  const audioCodec = (
    webgpuStats?.audio?.Codec ?? stream?.audioCodec
  )?.toUpperCase();
  const audioSpec = [
    audioCodec,
    webgpuStats?.audioOutputLayout ?? "",
  ]
    .filter(Boolean)
    .join(" · ");

  const bufferDisplay =
    engineMode === "webgpu" && webgpuStats?.videoAheadMs != null
      ? `${(webgpuStats.videoAheadMs / 1000).toFixed(1)}s video`
      : `${bufferedAheadSeconds.toFixed(1)}s ahead`;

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
        <dd>{audioSpec || "—"}</dd>
        {engineMode === "webgpu" && (
          <>
            <dt>Shaders</dt>
            <dd data-testid="stats-shaders">
              {webgpuStats?.passes?.length
                ? `${getShaderPresetLabel(shaderPreset)} (${webgpuStats.passes.length})`
                : getShaderPresetLabel(shaderPreset)}
            </dd>
            {webgpuStats && (
              <>
                <dt>Tone Map</dt>
                <dd>{webgpuStats.toneMapped ? "HDR → SDR" : "Direct"}</dd>
                <dt>Frames</dt>
                <dd data-testid="stats-frames">
                  {webgpuStats.framesPresented} presented ·{" "}
                  {webgpuStats.framesDropped} dropped
                </dd>
              </>
            )}
          </>
        )}
        <dt>Buffer</dt>
        <dd>{bufferDisplay}</dd>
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
