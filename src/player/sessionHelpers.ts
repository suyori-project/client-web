import type {
  DeliveryMode,
  PlaybackFailureReason,
} from "../api/types.ts";

export function isMatroska(container?: string): boolean {
  return ["mkv", "matroska", "x-matroska"].includes(
    container?.toLowerCase() ?? "",
  );
}

const HLS_CONTAINERS = new Set([
  "hls",
  "m3u8",
  "application/vnd.apple.mpegurl",
  "application/x-mpegurl",
]);

export function isHlsStream(container?: string, streamUrl?: string): boolean {
  const normalized = container?.trim().toLowerCase() ?? "";
  if (normalized && HLS_CONTAINERS.has(normalized)) return true;
  if (!streamUrl) return false;
  try {
    const pathname = new URL(streamUrl, "http://localhost").pathname;
    return /\.m3u8$/i.test(pathname);
  } catch {
    return /\.m3u8(?:$|[?#])/i.test(streamUrl);
  }
}

export function mapMediaErrorToReason(
  error?: MediaError | null,
): PlaybackFailureReason {
  if (!error) return "PLAYBACK_FAILURE_REASON_UNSPECIFIED";
  switch (error.code) {
    case 2: // MEDIA_ERR_NETWORK
      return "PLAYBACK_FAILURE_REASON_TRANSPORT";
    case 3: // MEDIA_ERR_DECODE
      return "PLAYBACK_FAILURE_REASON_DECODE";
    case 4: // MEDIA_ERR_SRC_NOT_SUPPORTED
      return "PLAYBACK_FAILURE_REASON_UNSUPPORTED";
    default:
      return "PLAYBACK_FAILURE_REASON_UNSPECIFIED";
  }
}

export function formatDeliveryModeLabel(mode?: DeliveryMode): string {
  switch (mode) {
    case "DELIVERY_MODE_DIRECT_REDIRECT":
      return "Direct Redirect";
    case "DELIVERY_MODE_DIRECT_STREAM":
      return "Direct Stream";
    case "DELIVERY_MODE_LOSSLESS_REMUX":
      return "Lossless Remux";
    case "DELIVERY_MODE_AUDIO_TRANSCODE":
      return "Audio Transcode";
    case "DELIVERY_MODE_VIDEO_TRANSCODE":
      return "Video Transcode";
    default:
      return "Unknown";
  }
}

export function formatEndClock(remainingSeconds: number): string {
  if (!Number.isFinite(remainingSeconds) || remainingSeconds <= 0) return "";
  const end = new Date(Date.now() + remainingSeconds * 1000);
  return end.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function formatWallClock(date: Date): string {
  return date.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function computeBufferedEnd(video: HTMLVideoElement | null): number {
  if (!video || !video.buffered || video.buffered.length === 0) return 0;
  const now = video.currentTime;
  for (let i = 0; i < video.buffered.length; i += 1) {
    const start = video.buffered.start(i);
    const end = video.buffered.end(i);
    if (now >= start - 0.5 && now <= end) return end;
  }
  return video.buffered.end(video.buffered.length - 1);
}
