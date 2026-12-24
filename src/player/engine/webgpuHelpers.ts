import type { BrowserAudioTrack } from "../../components/player/TrackPickerPopover.tsx";
import type { WebGpuAudioTrack, WebGpuStats } from "../webgpu/types.ts";

export function formatWebGpuAudioTrackLabel(
  track: WebGpuAudioTrack,
  index: number,
): string {
  const parts: string[] = [];
  if (track.title) parts.push(track.title);
  else if (track.language) parts.push(track.language.toUpperCase());
  else parts.push(`Audio ${index + 1}`);
  const meta: string[] = [];
  if (track.codec) meta.push(track.codec.toUpperCase());
  if (track.channels) {
    meta.push(
      track.channels === 6
        ? "5.1"
        : track.channels === 8
          ? "7.1"
          : `${track.channels}ch`,
    );
  }
  return meta.length ? `${parts.join(" ")} (${meta.join(" · ")})` : parts[0]!;
}

export function mapWebGpuAudioTracks(
  tracks: readonly WebGpuAudioTrack[],
  activeOrdinal: number | null,
): BrowserAudioTrack[] {
  return tracks.map((track, idx) => ({
    id: String(track.ordinal),
    label: formatWebGpuAudioTrackLabel(track, idx),
    language: track.language ?? "",
    enabled: track.ordinal === activeOrdinal,
  }));
}

/**
 * Bounded frame-presentation stall tracker for WebGPU playback.
 * Never fabricates or advances frames; only detects when an actively playing
 * WebGPU pipeline ceases presenting frames beyond the configured window.
 */
export class FramePresentationWatchdog {
  private lastPresentedFrames = 0;
  private lastPresentedAtMs = 0;
  private lastPresentedClockMs = 0;

  constructor(private readonly timeoutMs: number) {}

  reset(stats: WebGpuStats | null, fallbackClockMs: number): void {
    this.lastPresentedFrames = stats?.framesPresented ?? 0;
    this.lastPresentedClockMs = stats?.clockMs ?? fallbackClockMs;
    this.lastPresentedAtMs = Date.now();
  }

  /** Returns true when active playback is genuinely stalled without frame progress. */
  check(stats: WebGpuStats, isPlaying: boolean): boolean {
    const now = Date.now();
    if (stats.framesPresented > this.lastPresentedFrames) {
      this.lastPresentedFrames = stats.framesPresented;
      this.lastPresentedClockMs = stats.clockMs;
      this.lastPresentedAtMs = now;
      return false;
    }
    if (!isPlaying || this.timeoutMs <= 0) return false;
    if (now - this.lastPresentedAtMs < this.timeoutMs) return false;
    const clockDeltaMs = stats.clockMs - this.lastPresentedClockMs;
    return (
      stats.framesPresented === 0 ||
      clockDeltaMs >= 2_000 ||
      stats.framesDropped > 0
    );
  }
}
