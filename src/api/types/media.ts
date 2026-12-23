// ProtoJSON contracts for LibraryService, MediaService, and ViewService (suyori.api.v1.*)

import type {
  AnimeFormat,
  Artwork,
  CanonicalRef,
  ClientCapabilities,
  ConflictPolicy,
  EpisodeRef,
  ExternalId,
  LocalizedText,
  MediaDomain,
  PageRequest,
  PageResponse,
  RelationType,
  ReleaseStatus,
  WatchStatus,
} from "./common.ts";

// LibraryService
export interface PlaybackResumeState {
  canonicalEpisodeId?: string;
  positionSeconds: number;
  durationSeconds: number;
  updatedAt?: string;
}

export interface LibraryEntry {
  profileId: string;
  media?: CanonicalRef;
  status?: WatchStatus;
  progressCount?: number;
  watchedEpisodeIds?: string[];
  rewatchCount?: number;
  scoreNormalized?: number;
  startedAt?: string;
  completedAt?: string;
  updatedAt?: string;
  notes?: string;
  isPrivate?: boolean;
  customLists?: string[];
  resume?: PlaybackResumeState;
}

export interface SyncConflict {
  conflictId: string;
  profileId: string;
  media?: CanonicalRef;
  pluginId: string;
  fieldName: string;
  localValue: string;
  remoteValue: string;
  detectedAt?: string;
  pluginDisplayName?: string;
}

export interface GetLibraryEntryRequest {
  profileId: string;
  canonicalMediaId: string;
}

export interface GetLibraryEntryResponse {
  entry?: LibraryEntry;
}

export interface ListLibraryEntriesRequest {
  profileId: string;
  domain?: MediaDomain;
  statuses?: WatchStatus[];
  page?: PageRequest;
  includeMedia?: boolean;
}

export interface ListLibraryEntriesResponse {
  entries?: LibraryEntry[];
  page?: PageResponse;
  media?: CanonicalMedia[];
}

/**
 * Proto3 JSON representation of UpdateLibraryEntryRequest.
 * `updateMask` uses Proto3 JSON FieldMask encoding: comma-separated lowerCamelCase field paths
 * (for example `"status,scoreNormalized,notes,progressCount"`).
 */
export interface UpdateLibraryEntryRequest {
  profileId: string;
  canonicalMediaId: string;
  status?: WatchStatus;
  scoreNormalized?: number;
  rewatchCount?: number;
  notes?: string;
  /** Client intent. Encoded as masked, absent optionals on the public wire. */
  clearScore?: true;
  clearNotes?: true;
  isPrivate?: boolean;
  customLists?: string[];
  idempotencyKey: string;
  updateMask?: string;
  progressCount?: number;
  startedAt?: string;
  completedAt?: string;
}

export interface UpdateLibraryEntryResponse {
  entry?: LibraryEntry;
}

export interface DeleteLibraryEntryRequest {
  profileId: string;
  canonicalMediaId: string;
}

export interface DeleteLibraryEntryResponse {
  deleted?: boolean;
}

export interface MarkEpisodeWatchedRequest {
  profileId: string;
  canonicalMediaId: string;
  canonicalEpisodeId: string;
  watched: boolean;
  positionSeconds?: number;
  durationSeconds?: number;
  idempotencyKey: string;
  watchedAt?: string;
}

export interface MarkEpisodeWatchedResponse {
  entry?: LibraryEntry;
}

export interface ListSyncConflictsRequest {
  profileId: string;
  page?: PageRequest;
}

export interface ListSyncConflictsResponse {
  conflicts?: SyncConflict[];
  page?: PageResponse;
}

export interface ResolveSyncConflictRequest {
  conflictId: string;
  resolution: ConflictPolicy;
  profileId: string;
}

export interface ResolveSyncConflictResponse {
  entry?: LibraryEntry;
}

export interface TriggerLibrarySyncRequest {
  profileId: string;
  pluginId?: string;
  pullRemote: boolean;
  pushLocal: boolean;
}

export interface TriggerLibrarySyncResponse {
  importedEntries?: number;
  updatedEntries?: number;
  deletedEntries?: number;
  pushedEntries?: number;
  openConflicts?: number;
  syncedAt?: string;
}

// MediaService
export interface MediaMetadata {
  domain?: MediaDomain;
  externalIds?: ExternalId[];
  animeFormat?: AnimeFormat;
  releaseStatus?: ReleaseStatus;
  titles?: LocalizedText[];
  synopses?: LocalizedText[];
  releaseYear?: number;
  startedAt?: string;
  endedAt?: string;
  totalEpisodes?: number;
  runtimeSeconds?: number;
  genres?: string[];
  tags?: string[];
  studios?: string[];
  communityScore?: number;
  artwork?: Artwork[];
  isAdult?: boolean;
  backdropUrl?: string;
  nextAiringEpisode?: number;
  nextAiringAt?: string;
}

export interface EpisodeMetadata {
  episodeRef?: EpisodeRef;
  titles?: LocalizedText[];
  synopses?: LocalizedText[];
  airedAt?: string;
  runtimeSeconds?: number;
  artwork?: Artwork[];
  stillUrl?: string;
  isFiller?: boolean;
  isRecap?: boolean;
}

export interface CanonicalMedia {
  ref?: CanonicalRef;
  metadata?: MediaMetadata;
  profileEntry?: LibraryEntry;
}

export interface GetMediaRequest {
  profileId: string;
  canonicalMediaId: string;
  fileClient?: ClientCapabilities;
}

export interface MediaFile {
  optionId: string;
  canonicalEpisodeId?: string;
  container: string;
  sizeBytes?: string | number;
  modifiedAt?: string;
}

export interface MediaFileInventory {
  files?: MediaFile[];
}

export interface CanonicalMediaRelation {
  relationType?: RelationType;
  target?: CanonicalRef;
  titles?: LocalizedText[];
}

export interface GetMediaResponse {
  relations?: CanonicalMediaRelation[];
  media?: CanonicalMedia;
  episodes?: EpisodeMetadata[];
  fileInventory?: MediaFileInventory;
  episodeProgress?: PlaybackResumeState[];
}

export interface SearchMediaRequest {
  profileId: string;
  domain?: MediaDomain;
  query: string;
  page?: PageRequest;
}

export interface SearchMediaResponse {
  items?: CanonicalMedia[];
  page?: PageResponse;
}

export interface GetAiringScheduleRequest {
  startAt: string;
  endAt: string;
  domain?: MediaDomain;
  profileId?: string;
  page?: PageRequest;
}

export interface AiringScheduleEntry {
  media?: CanonicalMedia;
  episode?: EpisodeMetadata;
}

export interface GetAiringScheduleResponse {
  entries?: AiringScheduleEntry[];
  page?: PageResponse;
}

// ViewService
export interface RenderedShelf {
  shelfId: string;
  title: string;
  placement: string;
  degraded?: boolean;
  degradationReason?: string;
  items?: CanonicalMedia[];
  page?: PageResponse;
}

export interface GetLayoutRequest {
  profileId: string;
  placement: string;
  itemsPerShelf?: number;
}

export interface GetLayoutResponse {
  shelves?: RenderedShelf[];
  profileCustomizationAllowed?: boolean;
}

export interface EvaluateSmartViewRequest {
  profileId: string;
  viewId: string;
  page?: PageRequest;
}

export interface EvaluateSmartViewResponse {
  viewId: string;
  title: string;
  degraded?: boolean;
  items?: CanonicalMedia[];
  page?: PageResponse;
}
