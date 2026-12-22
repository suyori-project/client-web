import type { ResolvePlaybackResponse } from "../api/types.ts";
import { probeBrowserCapabilities } from "./capabilities.ts";
import { prepareMatroska } from "./matroska/pipeline.ts";
import { isMatroska } from "./sessionHelpers.ts";

export interface PreparedStream {
  playback: ResolvePlaybackResponse;
  demuxed: boolean;
}

export async function preparePlaybackStream(
  result: ResolvePlaybackResponse,
  video: HTMLVideoElement | null,
  demuxFailed: boolean,
  signal: AbortSignal,
  onDemuxError: () => void,
): Promise<PreparedStream> {
  const stream = result.primaryStream;
  if (!stream?.streamUrl) {
    throw new Error("No compatible stream is available.");
  }
  if (!isMatroska(stream.container)) {
    return { playback: result, demuxed: false };
  }
  const { capabilities, diagnostics } = await probeBrowserCapabilities();
  signal.throwIfAborted();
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
