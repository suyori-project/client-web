import type { ChapterMark, SubtitleTrack } from "../../api/types.ts";
import type { BrowserAudioTrack } from "../../components/player/TrackPickerPopover.tsx";
import {
  feedMatroskaSubtitleBlocks,
  readMatroskaExtras,
  type MatroskaExtras,
} from "../matroska/extras.ts";
import { isMatroska } from "../sessionHelpers.ts";
import { loadShaderPassSources, loadWebGpuEngine } from "../webgpu/loader.ts";
import type {
  WebGpuEmbeddedModule,
  WebGpuEmbeddedPlayer,
  WebGpuPlayerState,
  WebGpuSubtitleBlock,
} from "../webgpu/types.ts";
import { matchAudioTrack, type EngineLoadRequest } from "./types.ts";
import { mapWebGpuAudioTracks } from "./webgpuHelpers.ts";

export interface WebGpuOpenCallbacks {
  loadEngineModule?: () => Promise<WebGpuEmbeddedModule | null>;
  onExtrasLoaded?: (extras: {
    subtitles: SubtitleTrack[];
    chapters: ChapterMark[];
  }) => void;
  onPlayerCreated: (player: WebGpuEmbeddedPlayer) => void;
  isCurrentPlayer: (player: WebGpuEmbeddedPlayer) => boolean;
  onState: (state: WebGpuPlayerState) => void;
  onTime: (ms: number) => void;
  onDuration: (ms: number | null) => void;
  onFallback: (reason: string, atMs?: number) => void;
  onError?: (message: string) => void;
}

export interface WebGpuOpenedInfo {
  player: WebGpuEmbeddedPlayer;
  route: string;
  audioTracks: BrowserAudioTrack[];
  durationSec: number | null;
  videoSize: { width: number; height: number } | null;
}

export function buildWebGpuReopenRequest(
  base: EngineLoadRequest,
  targetSeconds: number,
  snapshot: {
    paused: boolean;
    rate: number;
    volume: number;
    muted: boolean;
    audioTrack?: EngineLoadRequest["preferredAudioTrack"];
  },
  shaderPreset: EngineLoadRequest["shaderPreset"],
  hdrOutput: boolean,
  hdrDisplaySupported: boolean,
): EngineLoadRequest {
  return {
    ...base,
    startSeconds: Math.max(0, targetSeconds),
    paused: snapshot.paused,
    playbackRate: snapshot.rate,
    volume: snapshot.volume,
    muted: snapshot.muted,
    preferredAudioTrack: snapshot.audioTrack,
    shaderPreset,
    hdrOutput,
    hdrDisplaySupported,
  };
}

export function applyPostReopenControls(
  player: WebGpuEmbeddedPlayer,
  requestPaused: boolean,
  wantPaused: boolean,
  volume: number,
  muted: boolean,
  playbackRate: number,
): void {
  player.setVolume(volume);
  player.setMuted(muted);
  player.setRate(playbackRate);
  if (wantPaused && !requestPaused) player.pause();
  else if (!wantPaused && requestPaused) player.play();
}

/**
 * Opens a WebGPU-Player session with concurrent Matroska extras extraction,
 * exact start/paused/rate/audio-track restoration, and zero redundant post-open
 * presentation plan rebuilds.
 */
export async function openWebGpuSession(
  stageEl: HTMLElement,
  videoEl: HTMLVideoElement,
  request: EngineLoadRequest,
  hdrEnabled: boolean,
  signal: AbortSignal,
  cb: WebGpuOpenCallbacks,
): Promise<WebGpuOpenedInfo | null> {
  const mod = await (cb.loadEngineModule ?? loadWebGpuEngine)();
  if (signal.aborted) return null;
  if (!mod) {
    cb.onFallback("webgpu-engine-unavailable");
    return null;
  }

  let extras: MatroskaExtras | null = null;
  const pendingBlocks: WebGpuSubtitleBlock[] = [];

  if (isMatroska(request.container)) {
    void readMatroskaExtras(request.streamUrl, request.sizeBytes, signal).then(
      (loaded) => {
        if (signal.aborted || !loaded) return;
        extras = loaded;
        if (pendingBlocks.length > 0) {
          feedMatroskaSubtitleBlocks(loaded, pendingBlocks);
          pendingBlocks.length = 0;
        }
        cb.onExtrasLoaded?.({
          subtitles: loaded.subtitles,
          chapters: loaded.chapters,
        });
      },
    );
  }

  const player = mod.createEmbeddedPlayer(
    { container: stageEl, video: videoEl },
    {
      onState: (next) => {
        if (!signal.aborted && cb.isCurrentPlayer(player)) cb.onState(next);
      },
      onTime: (ms) => {
        if (!signal.aborted && cb.isCurrentPlayer(player)) cb.onTime(ms);
      },
      onDuration: (ms) => {
        if (!signal.aborted && cb.isCurrentPlayer(player)) cb.onDuration(ms);
      },
      onFallback: (reason, atMs) => {
        if (!signal.aborted && cb.isCurrentPlayer(player)) {
          cb.onFallback(reason, atMs);
        }
      },
      onError: (message) => {
        if (!signal.aborted && cb.isCurrentPlayer(player)) {
          if (cb.onError) cb.onError(message);
          else cb.onFallback(message);
        }
      },
      onSubtitleBlocks: (blocks) => {
        if (signal.aborted || !cb.isCurrentPlayer(player)) return;
        if (extras) feedMatroskaSubtitleBlocks(extras, blocks);
        else if (pendingBlocks.length < 2_000) pendingBlocks.push(...blocks);
      },
    },
  );
  cb.onPlayerCreated(player);

  if (request.shaderPreset !== "off") {
    const passes = await loadShaderPassSources(
      request.shaderPreset,
      signal,
    ).catch(() => []);
    if (signal.aborted) {
      player.destroy();
      return null;
    }
    if (passes.length > 0) await player.setPasses(passes).catch(() => {});
  }
  if (hdrEnabled) {
    await player.setHDROutput(true).catch(() => {});
  }

  const opened = await player.open({
    url: new URL(request.streamUrl, document.baseURI).href,
    startMs: Math.max(0, Math.round(request.startSeconds * 1000)),
    paused: request.paused,
    audioOrdinal: null,
    volume: request.volume,
    muted: request.muted,
    rate: request.playbackRate,
  });
  if (signal.aborted || !cb.isCurrentPlayer(player)) {
    player.destroy();
    return null;
  }
  if (!opened.eligible) {
    cb.onFallback(opened.reason);
    return null;
  }

  let finalOpened = opened;
  let audioTracks = mapWebGpuAudioTracks(opened.audio, opened.audioOrdinal);
  if (request.preferredAudioTrack && audioTracks.length > 1) {
    const matched = matchAudioTrack(audioTracks, request.preferredAudioTrack);
    const ordinal = matched ? Number(matched.id) : NaN;
    if (
      matched &&
      !matched.enabled &&
      Number.isInteger(ordinal) &&
      ordinal !== opened.audioOrdinal
    ) {
      const switched = await player.setAudio(ordinal).catch(() => null);
      if (signal.aborted || !cb.isCurrentPlayer(player)) {
        player.destroy();
        return null;
      }
      if (switched?.eligible) {
        finalOpened = switched;
        audioTracks = mapWebGpuAudioTracks(switched.audio, switched.audioOrdinal);
      }
    }
  }

  return {
    player,
    route: finalOpened.route,
    audioTracks,
    durationSec:
      finalOpened.durationMs && Number.isFinite(finalOpened.durationMs)
        ? finalOpened.durationMs / 1000
        : null,
    videoSize:
      finalOpened.width && finalOpened.height
        ? { width: finalOpened.width, height: finalOpened.height }
        : null,
  };
}
