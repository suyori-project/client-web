// Types for the self-hosted WebGPU-Player embedding runtime and shader presets.

export type WebGpuPlayerState =
  | "loading"
  | "playing"
  | "paused"
  | "waiting"
  | "ended";

export interface WebGpuSubtitleBlock {
  trackNumber: number;
  timestampMs: number;
  durationMs: number | null;
  data: Uint8Array;
}

export interface WebGpuAudioTrack {
  ordinal: number;
  codec: string | null;
  channels: number | null;
  language: string | null;
  title: string | null;
  isDefault: boolean;
}

export type WebGpuOpenResult =
  | Readonly<{
      eligible: true;
      audio: readonly WebGpuAudioTrack[];
      audioOrdinal: number | null;
      width: number | null;
      height: number | null;
      durationMs: number | null;
      route: string;
    }>
  | Readonly<{
      eligible: false;
      reason: string;
    }>;

export interface WebGpuDescribedStream {
  Codec: string | null;
  Profile: string | null;
  BitDepth: number | null;
  Width: number | null;
  Height: number | null;
  Channels: number | null;
  ChannelLayout: string | null;
  ColorTransfer: string | null;
  ColorPrimaries: string | null;
  Language: string | null;
  Title: string | null;
}

export interface WebGpuStats {
  route: string;
  video: WebGpuDescribedStream | null;
  audio: WebGpuDescribedStream | null;
  dolbyVisionProfile: number | null;
  toneMapped: boolean;
  audioOutputLayout: string | null;
  audioObjects: number | null;
  audioUnderflows: number;
  framesPresented: number;
  framesDropped: number;
  passes: readonly string[];
  framesLate: number;
  videoAheadMs: number | null;
  audioAheadMs: number | null;
  clockMs: number;
  presentedMs: number | null;
}

export interface WebGpuPlanReport {
  activePasses?: readonly string[];
  inactivePasses?: readonly { name: string; reason: string; detail: string }[];
}

export interface WebGpuPictureStream {
  stream: MediaStream;
  stop(): void;
}

export interface WebGpuOpenRequest {
  url: string;
  startMs: number;
  paused: boolean;
  audioOrdinal: number | null;
  volume: number;
  muted: boolean;
  rate: number;
}

export interface WebGpuPlayerEvents {
  onState(state: WebGpuPlayerState): void;
  onTime(ms: number): void;
  onDuration(ms: number | null): void;
  onFallback(reason: string, atMs: number): void;
  onError(message: string): void;
  onSubtitleBlocks?(blocks: readonly WebGpuSubtitleBlock[]): void;
}

export interface WebGpuEmbeddedPlayer {
  open(request: WebGpuOpenRequest): Promise<WebGpuOpenResult>;
  play(): void;
  pause(): void;
  seek(ms: number): void;
  setVolume(volume: number): void;
  setMuted(muted: boolean): void;
  setRate(rate: number): void;
  setPasses(sources: readonly string[]): Promise<WebGpuPlanReport>;
  setHDROutput(enabled: boolean): Promise<void>;
  pictureStream(onPicture?: () => void): WebGpuPictureStream | null;
  setPictureInPicture(open: boolean): void;
  setAudio(ordinal: number): Promise<WebGpuOpenResult>;
  presentedMs(): number | null;
  stats(): WebGpuStats | null;
  destroy(): void;
}

export interface WebGpuEmbeddedModule {
  isEmbeddedPlayerSupported(): boolean;
  warmUp(isPlaybackActive: () => boolean): Promise<void>;
  createEmbeddedPlayer(
    surface: { container: HTMLDivElement; video: HTMLVideoElement },
    events: WebGpuPlayerEvents,
  ): WebGpuEmbeddedPlayer;
}

export type ShaderPresetId =
  | "off"
  | "anime4k-balanced"
  | "anime4k-ultra"
  | "smart-upscale"
  | "adaptive-sharpen"
  | "high-quality-scale"
  | "light-sharpen"
  | "smooth-motion";

export interface ShaderPreset {
  id: ShaderPresetId;
  label: string;
  files: readonly string[];
}

export const SHADER_PRESETS: readonly ShaderPreset[] = [
  { id: "off", label: "Off", files: [] },
  {
    id: "anime4k-balanced",
    label: "Anime4K Balanced",
    files: ["/webgpu-passes/anime4k-l.wgsl"],
  },
  {
    id: "anime4k-ultra",
    label: "Anime4K Ultra",
    files: ["/webgpu-passes/anime4k-ul.wgsl"],
  },
  {
    id: "smart-upscale",
    label: "Smart Upscale",
    files: ["/webgpu-passes/NVScaler.wgsl"],
  },
  {
    id: "adaptive-sharpen",
    label: "Adaptive Sharpen",
    files: ["/webgpu-passes/NVSharpen.wgsl"],
  },
  {
    id: "high-quality-scale",
    label: "High-Quality Scaling",
    files: ["/webgpu-passes/catmull-rom.wgsl"],
  },
  {
    id: "light-sharpen",
    label: "Light Sharpen",
    files: ["/webgpu-passes/sharpen.wgsl"],
  },
  {
    id: "smooth-motion",
    label: "Smooth Motion",
    files: ["/webgpu-passes/smooth-motion.wgsl"],
  },
];

export const WEBGPU_SUPPLEMENTAL_VIDEO_CODECS = [
  "hevc",
  "av1",
  "mpeg2",
  "mpeg4",
  "vc1",
  "jpeg2000",
] as const;

export const WEBGPU_SUPPLEMENTAL_AUDIO_CODECS = [
  "ac3",
  "eac3",
  "dts",
  "truehd",
  "mlp",
  "wma",
] as const;

export const WEBGPU_DIRECT_CONTAINERS = [
  "mkv",
  "mp4",
  "webm",
  "mov",
  "ts",
] as const;

export const WEBGPU_VIDEO_CODECS = [
  "h264",
  "hevc",
  "vp9",
  "vp8",
  "av1",
] as const;

export const WEBGPU_AUDIO_CODECS = [
  "aac",
  "opus",
  "flac",
  "mp3",
  "vorbis",
  "ac3",
  "eac3",
  "dts",
  "truehd",
  "pcm",
] as const;
