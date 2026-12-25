import type {
  ChapterMark,
  MediaStreamDescriptor,
  ResolvePlaybackResponse,
  SubtitleTrack,
} from "../api/types.ts";
import { probeBrowserCapabilities, type RendererMode } from "./capabilities.ts";
import { isHlsStream, isMatroska } from "./sessionHelpers.ts";

export interface PreparedStream {
  playback: ResolvePlaybackResponse;
  demuxed: boolean;
  engineMode: RendererMode;
  rawStreamUrl: string;
}

export type PrepareMseMatroskaFn = (
  stream: MediaStreamDescriptor,
  signal: AbortSignal,
  onFailure: () => void,
) => Promise<{
  url: string;
  chapters: ChapterMark[];
  subtitles: SubtitleTrack[];
}>;

export async function preparePlaybackStream(
  result: ResolvePlaybackResponse,
  prepareMseMatroska: PrepareMseMatroskaFn | null,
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

  // HLS streams always route to Html5PlaybackEngine (hls.js MSE or native Safari HLS),
  // bypassing WebGPU cleanly even when WebGPU is available.
  if (isHlsStream(stream.container, stream.streamUrl)) {
    return {
      playback: result,
      demuxed: false,
      engineMode: "html5",
      rawStreamUrl: stream.streamUrl,
    };
  }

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

  if (
    !prepareMseMatroska ||
    demuxFailed ||
    !capabilities.directContainers.includes("mkv")
  ) {
    throw new Error("No compatible stream is available.");
  }
  if (
    stream.videoCodec &&
    !diagnostics.demux.mseCodecs.includes(stream.videoCodec.toLowerCase())
  ) {
    throw new Error("Unsupported video codec.");
  }
  const local = await prepareMseMatroska(stream, signal, onDemuxError);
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
  previousTrack?: SubtitleTrack | null,
): string {
  if (previous && !previousId) return "";
  const old =
    previousTrack ??
    previous?.subtitles?.find((t) => t.trackId === previousId);
  const nextSubs = next.subtitles ?? [];
  if (old) {
    const exact = nextSubs.find(
      (t) => t.language === old.language && t.format === old.format,
    );
    if (exact) return exact.trackId;
    if (old.language) {
      const byLang = nextSubs.find((t) => t.language === old.language);
      if (byLang) return byLang.trackId;
    }
  }
  return nextSubs[0]?.trackId ?? "";
}
