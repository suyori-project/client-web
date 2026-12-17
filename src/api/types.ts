// Typed ProtoJSON contracts for suyori.api.v1.* and suyori.common.v1.*
// Strictly scoped to the Public Client API — zero OpsService or admin types.

export type MediaDomain =
  | "MEDIA_DOMAIN_UNSPECIFIED"
  | "MEDIA_DOMAIN_ANIME"
  | "MEDIA_DOMAIN_SHOW"
  | "MEDIA_DOMAIN_MOVIE";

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
  { value: "WATCH_STATUS_PAUSED", label: "Paused" },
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
  supportsDirectRedirect: boolean;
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

// AuthService
export interface AuthProviderInfo {
  pluginId: string;
  displayName: string;
  supportsOidcPkce?: boolean;
  supportsDeviceFlow?: boolean;
}

export interface ListAuthProvidersResponse {
  providers?: AuthProviderInfo[];
}

export interface BeginLoginRequest {
  pluginId: string;
  redirectUri: string;
  codeChallenge: string;
}

export interface BeginLoginResponse {
  authorizationUrl: string;
  state: string;
}

export interface FinishLoginRequest {
  pluginId: string;
  code: string;
  state: string;
  redirectUri: string;
  codeVerifier: string;
}

export interface SessionTokens {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: string;
}

export interface UserAccount {
  userId: string;
  username: string;
  displayName: string;
  roles?: string[];
  canManageMultipleProfiles?: boolean;
}

export interface FinishLoginResponse {
  tokens?: SessionTokens;
  user?: UserAccount;
}

export interface BeginDeviceLoginRequest {
  pluginId: string;
}

export interface BeginDeviceLoginResponse {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete?: string;
  expiresInSeconds?: number;
  pollIntervalSeconds?: number;
}

export interface PollDeviceLoginRequest {
  pluginId: string;
  deviceCode: string;
}

export interface PollDeviceLoginResponse {
  pending?: boolean;
  tokens?: SessionTokens;
  user?: UserAccount;
}

// ProfileService
export interface PlaybackPreferences {
  preferredAudioLanguages: string[];
  preferredSubtitleLanguages: string[];
  autoSkipIntro: boolean;
  autoSkipOutro: boolean;
  preferOriginalAudio: boolean;
}

export interface TrackerLinkSummary {
  pluginId: string;
  accountHandle: string;
  syncRole?: SyncRole;
  domains?: MediaDomain[];
  declarativelyManaged?: boolean;
  lastSyncedAt?: string;
}

export interface Profile {
  profileId: string;
  userId: string;
  name: string;
  isDefault?: boolean;
  playbackPreferences?: PlaybackPreferences;
  trackerLinks?: TrackerLinkSummary[];
}

export interface ListProfilesResponse {
  profiles?: Profile[];
}

export interface CreateProfileRequest {
  name: string;
}

export interface CreateProfileResponse {
  profile?: Profile;
}

export interface UpdatePlaybackPreferencesRequest {
  profileId: string;
  preferences: PlaybackPreferences;
}

export interface UpdatePlaybackPreferencesResponse {
  profile?: Profile;
}

export interface StartProfileTrackerOAuthRequest {
  profileId: string;
  pluginId: string;
  redirectUri: string;
}

export interface StartProfileTrackerOAuthResponse {
  authorizationUrl: string;
  state: string;
}

export interface CompleteProfileTrackerOAuthRequest {
  profileId: string;
  pluginId: string;
  code: string;
  state: string;
  redirectUri: string;
}

export interface CompleteProfileTrackerOAuthResponse {
  link?: TrackerLinkSummary;
}

export interface UnlinkProfileTrackerRequest {
  profileId: string;
  pluginId: string;
}

// LibraryService & MediaService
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
}

export interface ListLibraryEntriesResponse {
  entries?: LibraryEntry[];
  page?: PageResponse;
}

export interface UpdateLibraryEntryRequest {
  profileId: string;
  canonicalMediaId: string;
  status?: WatchStatus;
  scoreNormalized?: number;
  rewatchCount?: number;
  notes?: string;
  isPrivate?: boolean;
  customLists?: string[];
  idempotencyKey: string;
}

export interface UpdateLibraryEntryResponse {
  entry?: LibraryEntry;
}

export interface MarkEpisodeWatchedRequest {
  profileId: string;
  canonicalMediaId: string;
  canonicalEpisodeId: string;
  watched: boolean;
  positionSeconds?: number;
  durationSeconds?: number;
  idempotencyKey: string;
}

export interface MarkEpisodeWatchedResponse {
  entry?: LibraryEntry;
}

export interface ResolveSyncConflictRequest {
  conflictId: string;
  resolution: ConflictPolicy;
}

export interface ResolveSyncConflictResponse {
  entry?: LibraryEntry;
}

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
}

export interface EpisodeMetadata {
  episodeRef?: EpisodeRef;
  titles?: LocalizedText[];
  synopses?: LocalizedText[];
  airedAt?: string;
  runtimeSeconds?: number;
  artwork?: Artwork[];
}

export interface CanonicalMedia {
  ref?: CanonicalRef;
  metadata?: MediaMetadata;
  profileEntry?: LibraryEntry;
}

export interface GetMediaRequest {
  profileId: string;
  canonicalMediaId: string;
}

export interface GetMediaResponse {
  media?: CanonicalMedia;
  episodes?: EpisodeMetadata[];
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
}

export interface ResolvePlaybackRequest {
  profileId: string;
  canonicalMediaId: string;
  canonicalEpisodeId?: string;
  client: ClientCapabilities;
  preferredOptionId?: string;
}

export interface ResolvePlaybackResponse {
  primaryStream?: MediaStreamDescriptor;
  fallbackOptions?: RankedStreamOption[];
  subtitles?: SubtitleTrack[];
  segments?: MediaSegment[];
  chapters?: ChapterMark[];
  trickplay?: TrickplaySheet;
  trace?: FallbackTrace;
}

export interface ReportPlaybackProgressRequest {
  profileId: string;
  canonicalMediaId: string;
  canonicalEpisodeId?: string;
  positionSeconds: number;
  durationSeconds: number;
  paused: boolean;
  playbackSessionId: string;
}

export interface ReportPlaybackProgressResponse {
  autoMarkedWatched?: boolean;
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
  expectedRevision: number;
}

export interface SyncWatchTogetherStateResponse {
  room?: WatchTogetherRoom;
}

export interface LeaveWatchTogetherRoomRequest {
  profileId: string;
  roomId: string;
}
