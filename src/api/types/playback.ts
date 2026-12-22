// ProtoJSON contracts for PlaybackService and WatchTogetherService (suyori.api.v1.*)

import type {
  AvailabilityState,
  CacheProgress,
  CanonicalRef,
  ClientCapabilities,
  DeliveryMode,
  DolbyVisionProfile,
  EpisodeRef,
  FallbackTrace,
  HdrProfile,
  MediaSegmentKind,
  PlaybackFailureReason,
} from "./common.ts";

// PlaybackService
export interface MediaStreamDescriptor {
  sessionId: string;
  deliveryMode?: DeliveryMode;
  streamUrl: string;
  requiredHeaders?: Record<string, string>;
  container?: string;
  videoCodec?: string;
  audioCodec?: string;
  hdrProfile?: HdrProfile;
  width?: number;
  height?: number;
  sizeBytes?: string | number;
  supportsByteRange?: boolean;
  expiresAt?: string;
}

export interface RankedStreamOption {
  optionId: string;
  releaseTitle: string;
  totalScore?: number;
  badges?: string[];
  availability?: AvailabilityState;
  predictedMode?: DeliveryMode;
  sizeBytes?: string | number;
  height?: number;
  videoCodec?: string;
  audioCodec?: string;
  hdrProfile?: HdrProfile;
  audioChannels?: number;
  dualAudio?: boolean;
  audioLanguages?: string[];
  subtitleLanguages?: string[];
  releaseGroup?: string;
  revisionTag?: string;
  dolbyVisionProfile?: DolbyVisionProfile;
  perEpisodeSizeBytes?: string | number;
  isSeasonPack?: boolean;
  mergedIndexerIds?: string[];
  contentIdentity?: string;
  bitDepth?: number;
  sourceTier?: string;
  bitrateKbps?: number;
  tags?: string[];
  cacheProgress?: CacheProgress;
  acquisitionAllowed?: boolean;
}

export interface SubtitleTrack {
  trackId: string;
  language: string;
  label: string;
  format: string;
  hearingImpaired?: boolean;
  forced?: boolean;
  sourcePluginId?: string;
  matchConfidence?: number;
  fontUrls?: string[];
  url?: string;
}

export interface MediaSegment {
  kind: MediaSegmentKind;
  startSeconds: number;
  endSeconds: number;
  sourcePluginId?: string;
}

export interface ChapterMark {
  title: string;
  startSeconds: number;
  endSeconds: number;
}

export interface TrickplaySheet {
  intervalSeconds: number;
  tileWidth: number;
  tileHeight: number;
  columns: number;
  rows: number;
  spriteUrls?: string[];
  vttUrl?: string;
}

export interface ResolvePlaybackRequest {
  profileId: string;
  canonicalMediaId: string;
  canonicalEpisodeId?: string;
  client: ClientCapabilities;
  preferredOptionId?: string;
  excludeOptionIds?: string[];
  bypassDiscoveryCache?: boolean;
  acquireUncached?: boolean;
  acquisitionSessionId?: string;
}

export interface ResolvePlaybackResponse {
  primaryStream?: MediaStreamDescriptor;
  selectedOptionId?: string;
  alternativeOptions?: RankedStreamOption[];
  fallbackOptions?: RankedStreamOption[];
  subtitles?: SubtitleTrack[];
  fontUrls?: string[];
  segments?: MediaSegment[];
  chapters?: ChapterMark[];
  trickplay?: TrickplaySheet;
  trace?: FallbackTrace;
  cacheProgress?: CacheProgress;
  acquisitionSessionId?: string;
  acquisitionExpiresAt?: string;
}

export interface ListPlaybackOptionsRequest {
  profileId: string;
  canonicalMediaId: string;
  canonicalEpisodeId?: string;
  client: ClientCapabilities;
  bypassDiscoveryCache?: boolean;
}

export interface ListPlaybackOptionsResponse {
  options?: RankedStreamOption[];
  trace?: FallbackTrace;
}

export interface ReportPlaybackFailureRequest {
  profileId: string;
  playbackSessionId: string;
  reason: PlaybackFailureReason;
  excludeOptionIds?: string[];
}

export interface ReportPlaybackFailureResponse {
  playback?: ResolvePlaybackResponse;
}

export interface ReportPlaybackProgressRequest {
  profileId: string;
  canonicalMediaId: string;
  canonicalEpisodeId?: string;
  positionSeconds: number;
  durationSeconds: number;
  paused: boolean;
  playbackSessionId: string;
  idempotencyKey: string;
  recordedAt?: string;
}

export interface ReportPlaybackProgressResponse {
  autoMarkedWatched?: boolean;
}

export interface FetchSubtitleRequest {
  profileId: string;
  sourcePluginId: string;
  trackId: string;
}

export interface FetchSubtitleResponse {
  format?: string;
  contentType?: string;
  /** Proto3 JSON bytes field encoded as base64. */
  payload?: string;
}

export interface StopPlaybackSessionRequest {
  profileId: string;
  playbackSessionId: string;
}

export interface StopPlaybackSessionResponse {
  released?: boolean;
}

// WatchTogetherService
export interface WatchTogetherRoom {
  roomId: string;
  hostProfileId: string;
  media?: CanonicalRef;
  episode?: EpisodeRef;
  playing?: boolean;
  positionSeconds?: number;
  playbackRate?: number;
  revision?: string | number;
  stateTimestamp?: string;
  participantProfileIds?: string[];
}

export interface CreateWatchTogetherRoomRequest {
  profileId: string;
  canonicalMediaId: string;
  canonicalEpisodeId?: string;
}

export interface CreateWatchTogetherRoomResponse {
  room?: WatchTogetherRoom;
}

export interface JoinWatchTogetherRoomRequest {
  profileId: string;
  roomId: string;
}

export interface JoinWatchTogetherRoomResponse {
  room?: WatchTogetherRoom;
}

export interface SyncWatchTogetherStateRequest {
  profileId: string;
  roomId: string;
  playing: boolean;
  positionSeconds: number;
  playbackRate: number;
  expectedRevision: number | string;
}

export interface SyncWatchTogetherStateResponse {
  room?: WatchTogetherRoom;
}

export interface LeaveWatchTogetherRoomRequest {
  profileId: string;
  roomId: string;
}
