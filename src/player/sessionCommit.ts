import type { ResolvePlaybackResponse } from "../api/types.ts";
import { probeBrowserCapabilities, type RendererMode } from "./capabilities.ts";
import { prepareMatroska } from "./matroska/pipeline.ts";
import { isMatroska } from "./sessionHelpers.ts";

export interface PreparedStream {
  playback: ResolvePlaybackResponse;
  demuxed: boolean;
  engineMode: RendererMode;
  rawStreamUrl: string;
}

export async function preparePlaybackStream(
  result: ResolvePlaybackResponse,
  video: HTMLVideoElement | null,
  demuxFailed: boolean,
  signal: AbortSignal,
  onDemuxError: () => void,
  options?: {
    webgpuDisabled?: boolean;
  },
): Promise<PreparedStream> {
  const stream = result.primaryStream;
  if (!stream?.streamUrl) {
    throw new Error("No compatible stream is available.");
  }
  const { rendererMode, capabilities, diagnostics } =
    await probeBrowserCapabilities();
  signal.throwIfAborted();

  // When WebGPU-Player is available and hasn't fallen back, pass the raw
  // same-origin /media/ URL directly so WebGPU-Player handles demuxing,
  // WebCodecs/WASM decoding, multi-audio, HDR tone mapping, and shaders.
  if (rendererMode === "webgpu" && !options?.webgpuDisabled) {
    return {
      playback: result,
      demuxed: false,
      engineMode: "webgpu",
      rawStreamUrl: stream.streamUrl,
    };
  }

  if (!isMatroska(stream.container)) {
    return {
      playback: result,
      demuxed: false,
      engineMode: "html5",
      rawStreamUrl: stream.streamUrl,
    };
  }

  if (!video || demuxFailed || !capabilities.directContainers.includes("mkv")) {
    throw new Error("No compatible stream is available.");
  }
  if (
    stream.videoCodec &&
    !diagnostics.demux.mseCodecs.includes(stream.videoCodec.toLowerCase())
  ) {
    throw new Error("Unsupported video codec.");
  }
  const local = await prepareMatroska(stream, video, signal, onDemuxError);
  signal.throwIfAborted();
  return {
    demuxed: true,
    engineMode: "html5",
    rawStreamUrl: stream.streamUrl,
    playback: {
      ...result,
      primaryStream: { ...stream, streamUrl: local.url },
      subtitles: [...local.subtitles, ...(result.subtitles ?? [])],
      chapters: local.chapters.length ? local.chapters : result.chapters,
    },
  };
}

export function pickMatchingSubtitleId(
  previousId: string,
  previous: ResolvePlaybackResponse | undefined,
  next: ResolvePlaybackResponse,
): string {
  if (previous && !previousId) return "";
  const old = previous?.subtitles?.find((t) => t.trackId === previousId);
  const matching =
    old &&
    next.subtitles?.find(
      (t) => t.language === old.language && t.format === old.format,
    );
  return matching?.trackId ?? next.subtitles?.[0]?.trackId ?? "";
}
