// ProtoJSON contracts for AuthService and ProfileService (suyori.api.v1.*)

import type { MediaDomain, StreamSelectionMode, SyncRole } from "./common.ts";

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
  codeChallengeMethod: string;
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

export interface RefreshSessionRequest {
  refreshToken?: string;
}

export interface RefreshSessionResponse {
  tokens?: SessionTokens;
  user?: UserAccount;
}

export interface LogoutResponse {}

export interface GetCurrentUserResponse {
  user?: UserAccount;
}

// ProfileService
export interface PlaybackPreferences {
  preferredAudioLanguages: string[];
  preferredSubtitleLanguages: string[];
  autoSkipIntro: boolean;
  autoSkipOutro: boolean;
  preferOriginalAudio: boolean;
  presencePluginId?: string;
  streamSelectionMode?: StreamSelectionMode;
}

export interface TrackerLinkSummary {
  pluginId: string;
  accountHandle: string;
  syncRole?: SyncRole;
  domains?: MediaDomain[];
  declarativelyManaged?: boolean;
  lastSyncedAt?: string;
  pluginDisplayName?: string;
}

export interface Profile {
  profileId: string;
  userId: string;
  name: string;
  isDefault?: boolean;
  defaultDomain?: MediaDomain;
  playbackPreferences?: PlaybackPreferences;
  availablePresencePluginIds?: string[];
  trackerLinks?: TrackerLinkSummary[];
}

export interface TrackerProvider {
  pluginId: string;
  displayName: string;
  domains?: MediaDomain[];
}

export interface ListProfilesResponse {
  profiles?: Profile[];
  availableTrackers?: TrackerProvider[];
}

export interface CreateProfileRequest {
  name: string;
}

export interface CreateProfileResponse {
  profile?: Profile;
}

export interface UpdateProfileRequest {
  profileId: string;
  name?: string;
  makeDefault?: boolean;
  defaultDomain?: MediaDomain;
  playbackPreferences?: PlaybackPreferences;
}

export interface UpdateProfileResponse {
  profile?: Profile;
}

export interface DeleteProfileRequest {
  profileId: string;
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
