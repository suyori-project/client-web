import type { SubtitleTrack } from "../../api/types.ts";
import type { RendererMode } from "../capabilities.ts";
import { shouldBindDirectHtml5Src } from "./hlsAdapter.ts";
import type { UnifiedPlaybackEngine } from "./UnifiedPlaybackEngine.ts";

export interface PlayerSurfaceProps {
  engine: UnifiedPlaybackEngine;
  engineMode: RendererMode;
  streamUrl?: string;
  container?: string;
  restart: string | null;
  subtitleBlobUrl: string | null;
  selectedTrack?: SubtitleTrack;
  disablePictureInPicture?: boolean;
}

/**
 * Isolated media surface component: the sole place in the React tree that
 * mounts the <video> element and binds it directly to Html5PlaybackEngine /
 * WebGpuPlaybackEngine via UnifiedPlaybackEngine.
 */
export function PlayerSurface({
  engine,
  engineMode,
  streamUrl,
  container,
  restart,
  subtitleBlobUrl,
  selectedTrack,
  disablePictureInPicture = false,
}: PlayerSurfaceProps) {
  const isWebGpuMode = engineMode === "webgpu" && Boolean(streamUrl) && !restart;
  const bindDirectSrc = shouldBindDirectHtml5Src(container, streamUrl);
  const html5Src =
    !isWebGpuMode && !restart && bindDirectSrc ? streamUrl : undefined;

  return (
    <video
      ref={engine.bindVideoElement}
      data-testid="player-video"
      className="cinema-video"
      src={html5Src}
      preload="auto"
      crossOrigin="anonymous"
      disablePictureInPicture={disablePictureInPicture}
      hidden={Boolean(restart) && !isWebGpuMode}
      style={isWebGpuMode ? { visibility: "hidden" } : undefined}
      playsInline
    >
      {!isWebGpuMode && subtitleBlobUrl && selectedTrack && (
        <track
          key={subtitleBlobUrl}
          kind="subtitles"
          default
          src={subtitleBlobUrl}
          label={selectedTrack.label || selectedTrack.language}
          srcLang={selectedTrack.language || "en"}
        />
      )}
    </video>
  );
}
