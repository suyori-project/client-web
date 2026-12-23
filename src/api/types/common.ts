// Shared ProtoJSON common types for suyori.common.v1.*

export type MediaDomain =
  | "MEDIA_DOMAIN_UNSPECIFIED"
  | "MEDIA_DOMAIN_ANIME"
  | "MEDIA_DOMAIN_SHOW"
  | "MEDIA_DOMAIN_MOVIE";

export type RelationType =
  | "RELATION_TYPE_UNSPECIFIED"
  | "RELATION_TYPE_PREQUEL"
  | "RELATION_TYPE_SEQUEL"
  | "RELATION_TYPE_SIDE_STORY"
  | "RELATION_TYPE_SPIN_OFF"
  | "RELATION_TYPE_ADAPTATION"
  | "RELATION_TYPE_PARENT"
  | "RELATION_TYPE_SUMMARY"
  | "RELATION_TYPE_ALTERNATIVE"
  | "RELATION_TYPE_COLLECTION";

export type AnimeFormat =
  | "ANIME_FORMAT_UNSPECIFIED"
  | "ANIME_FORMAT_TV"
  | "ANIME_FORMAT_MOVIE"
  | "ANIME_FORMAT_OVA"
  | "ANIME_FORMAT_ONA"
  | "ANIME_FORMAT_SPECIAL"
  | "ANIME_FORMAT_MUSIC";

export type ReleaseStatus =
  | "RELEASE_STATUS_UNSPECIFIED"
  | "RELEASE_STATUS_RELEASING"
  | "RELEASE_STATUS_FINISHED"
  | "RELEASE_STATUS_NOT_YET_RELEASED"
  | "RELEASE_STATUS_CANCELLED"
  | "RELEASE_STATUS_HIATUS";

export type WatchStatus =
  | "WATCH_STATUS_UNSPECIFIED"
  | "WATCH_STATUS_WATCHING"
  | "WATCH_STATUS_REWATCHING"
  | "WATCH_STATUS_PAUSED"
  | "WATCH_STATUS_COMPLETED"
  | "WATCH_STATUS_PLAN_TO_WATCH"
  | "WATCH_STATUS_DROPPED";

export const NATIVE_WATCH_STATUSES: ReadonlyArray<{
  value: WatchStatus;
  label: string;
}> = [
  { value: "WATCH_STATUS_WATCHING", label: "Watching" },
  { value: "WATCH_STATUS_REWATCHING", label: "Rewatching" },
  { value: "WATCH_STATUS_PAUSED", label: "On Hold" },
  { value: "WATCH_STATUS_COMPLETED", label: "Completed" },
  { value: "WATCH_STATUS_PLAN_TO_WATCH", label: "Plan to Watch" },
  { value: "WATCH_STATUS_DROPPED", label: "Dropped" },
];

export type SyncRole =
  | "SYNC_ROLE_UNSPECIFIED"
  | "SYNC_ROLE_BIDIRECTIONAL"
  | "SYNC_ROLE_PUSH_ONLY"
  | "SYNC_ROLE_PULL_ONLY";

export type ConflictPolicy =
  | "CONFLICT_POLICY_UNSPECIFIED"
  | "CONFLICT_POLICY_NON_REGRESSIVE_MERGE"
  | "CONFLICT_POLICY_PREFER_LOCAL"
  | "CONFLICT_POLICY_PREFER_REMOTE"
  | "CONFLICT_POLICY_MANUAL_REVIEW";

export type DeliveryMode =
  | "DELIVERY_MODE_UNSPECIFIED"
  | "DELIVERY_MODE_DIRECT_REDIRECT"
  | "DELIVERY_MODE_DIRECT_STREAM"
  | "DELIVERY_MODE_LOSSLESS_REMUX"
  | "DELIVERY_MODE_AUDIO_TRANSCODE"
  | "DELIVERY_MODE_VIDEO_TRANSCODE";

export type HdrProfile =
  | "HDR_PROFILE_UNSPECIFIED"
  | "HDR_PROFILE_SDR"
  | "HDR_PROFILE_HDR10"
  | "HDR_PROFILE_HDR10_PLUS"
  | "HDR_PROFILE_DOLBY_VISION"
  | "HDR_PROFILE_HLG";

export type AvailabilityState =
  | "AVAILABILITY_STATE_UNSPECIFIED"
  | "AVAILABILITY_STATE_INSTANT_CACHED"
  | "AVAILABILITY_STATE_ON_DEMAND_STREAMABLE"
  | "AVAILABILITY_STATE_UNCACHED_DOWNLOAD_REQUIRED"
  | "AVAILABILITY_STATE_UNAVAILABLE";

export type StreamSelectionMode =
  | "STREAM_SELECTION_MODE_UNSPECIFIED"
  | "STREAM_SELECTION_MODE_AUTO_BEST"
  | "STREAM_SELECTION_MODE_ALWAYS_CHOOSE";

export type DolbyVisionProfile =
  | "DOLBY_VISION_PROFILE_UNSPECIFIED"
  | "DOLBY_VISION_PROFILE_DV_ONLY"
  | "DOLBY_VISION_PROFILE_DV_HDR10";

export type CacheState =
  | "CACHE_STATE_UNSPECIFIED"
  | "CACHE_STATE_QUEUED"
  | "CACHE_STATE_CACHING"
  | "CACHE_STATE_READY"
  | "CACHE_STATE_FAILED";

export interface CacheProgress {
  state?: CacheState;
  progressPercent?: number;
  retryAfterSeconds?: number;
}

export type PlaybackFailureReason =
  | "PLAYBACK_FAILURE_REASON_UNSPECIFIED"
  | "PLAYBACK_FAILURE_REASON_TRANSPORT"
  | "PLAYBACK_FAILURE_REASON_DECODE"
  | "PLAYBACK_FAILURE_REASON_UNSUPPORTED"
  | "PLAYBACK_FAILURE_REASON_TIMEOUT";

export type MediaSegmentKind =
  | "MEDIA_SEGMENT_KIND_UNSPECIFIED"
  | "MEDIA_SEGMENT_KIND_INTRO"
  | "MEDIA_SEGMENT_KIND_OUTRO"
  | "MEDIA_SEGMENT_KIND_RECAP"
  | "MEDIA_SEGMENT_KIND_PREVIEW"
  | "MEDIA_SEGMENT_KIND_CREDITS";

export type EpisodeKind =
  | "EPISODE_KIND_UNSPECIFIED"
  | "EPISODE_KIND_REGULAR"
  | "EPISODE_KIND_SPECIAL"
  | "EPISODE_KIND_CREDIT"
  | "EPISODE_KIND_TRAILER"
  | "EPISODE_KIND_PARODY"
  | "EPISODE_KIND_OTHER";

export interface ExternalId {
  provider: string;
  domain?: MediaDomain;
  value: string;
  confidence?: number;
  sourcePluginId?: string;
}

export interface CanonicalRef {
  canonicalId: string;
  domain?: MediaDomain;
  externalIds?: ExternalId[];
}

export interface EpisodeRef {
  canonicalEpisodeId: string;
  canonicalMediaId: string;
  kind?: EpisodeKind;
  seasonNumber?: number;
  /** Explicit presence distinguishes Episode 0 (specials/prologues) from unset. */
  episodeNumber?: number;
  absoluteNumber?: number;
  externalIds?: ExternalId[];
}

export interface LocalizedText {
  language: string;
  value: string;
}

export interface Artwork {
  kind: string;
  url: string;
  width?: number;
  height?: number;
  language?: string;
  sourcePluginId?: string;
}

export interface PageRequest {
  pageSize?: number;
  pageToken?: string;
}

export interface PageResponse {
  nextPageToken?: string;
  totalSize?: string | number;
}

export interface ClientCapabilities {
  clientId: string;
  platform: string;
  playerEngine: string;
  directContainers: string[];
  videoCodecs: string[];
  audioCodecs: string[];
  subtitleFormats: string[];
  hdrProfiles: HdrProfile[];
  maxHeight: number;
  maxAudioChannels: number;
  supportsEmbeddedFonts: boolean;
  supportsChapters: boolean;
  /** @deprecated Clients receive server-mediated /media/ URLs via DELIVERY_MODE_DIRECT_STREAM. */
  supportsDirectRedirect?: boolean;
  supportsCustomHeaders: boolean;
  maxBitDepth: number;
  supportsWebgpu?: boolean;
  supplementalVideoCodecs?: string[];
  supplementalAudioCodecs?: string[];
  supportedSubtitleRenderers?: string[];
  supportsToneMapping?: boolean;
}

export interface FallbackDecision {
  step: string;
  candidateId: string;
  outcome: string;
  reason: string;
}

export interface FallbackTrace {
  traceId: string;
  selectedMode?: DeliveryMode;
  selectedSourcePluginId?: string;
  transformWorkerPluginId?: string;
  decisions?: FallbackDecision[];
  evaluatedAt?: string;
}
