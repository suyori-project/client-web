import type {
  BeginDeviceLoginRequest,
  BeginDeviceLoginResponse,
  BeginLoginRequest,
  BeginLoginResponse,
  CompleteProfileTrackerOAuthRequest,
  CompleteProfileTrackerOAuthResponse,
  CreateProfileRequest,
  CreateProfileResponse,
  CreateWatchTogetherRoomRequest,
  CreateWatchTogetherRoomResponse,
  EvaluateSmartViewRequest,
  EvaluateSmartViewResponse,
  FinishLoginRequest,
  FinishLoginResponse,
  GetLayoutRequest,
  GetLayoutResponse,
  GetLibraryEntryRequest,
  GetLibraryEntryResponse,
  GetMediaRequest,
  GetMediaResponse,
  JoinWatchTogetherRoomRequest,
  JoinWatchTogetherRoomResponse,
  LeaveWatchTogetherRoomRequest,
  ListAuthProvidersResponse,
  ListLibraryEntriesRequest,
  ListLibraryEntriesResponse,
  ListProfilesResponse,
  MarkEpisodeWatchedRequest,
  MarkEpisodeWatchedResponse,
  PollDeviceLoginRequest,
  PollDeviceLoginResponse,
  ReportPlaybackProgressRequest,
  ReportPlaybackProgressResponse,
  ResolvePlaybackRequest,
  ResolvePlaybackResponse,
  ResolveSyncConflictRequest,
  ResolveSyncConflictResponse,
  SearchMediaRequest,
  SearchMediaResponse,
  StartProfileTrackerOAuthRequest,
  StartProfileTrackerOAuthResponse,
  SyncWatchTogetherStateRequest,
  SyncWatchTogetherStateResponse,
  UnlinkProfileTrackerRequest,
  UpdateLibraryEntryRequest,
  UpdateLibraryEntryResponse,
  UpdatePlaybackPreferencesRequest,
  UpdatePlaybackPreferencesResponse,
} from "./types.ts";

export const PUBLIC_API_SERVICES = [
  "AuthService",
  "ProfileService",
  "LibraryService",
  "MediaService",
  "ViewService",
  "PlaybackService",
  "WatchTogetherService",
] as const;

export type PublicApiServiceName = (typeof PUBLIC_API_SERVICES)[number];

export interface ConnectClientOptions {
  baseUrl?: string;
  accessToken?: string;
  fetchImpl?: typeof fetch;
}

export class ConnectRpcError extends Error {
  readonly code: string;
  readonly httpStatus: number;

  constructor(code: string, message: string, httpStatus: number) {
    super(message);
    this.name = "ConnectRpcError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

interface ConnectErrorBody {
  code?: string;
  message?: string;
}

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export interface PkcePair {
  codeVerifier: string;
  codeChallenge: string;
  method: "S256";
}

/** Generate RFC 7636 PKCE verifier and S256 challenge using Web Crypto. */
export async function generatePkcePair(): Promise<PkcePair> {
  const randomBytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(randomBytes);
  const codeVerifier = toBase64Url(randomBytes);
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(codeVerifier),
  );
  const codeChallenge = toBase64Url(new Uint8Array(digest));
  return { codeVerifier, codeChallenge, method: "S256" };
}

/**
 * Typed ConnectRPC JSON client strictly scoped to the 7 Suyori Public API services
 * (`suyori.api.v1.*`). Contains zero `OpsService` or operational configuration calls.
 */
export class SuyoriConnectClient {
  private readonly baseUrl: string;
  private accessToken?: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: ConnectClientOptions = {}) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl ?? "");
    this.accessToken = options.accessToken;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  setAccessToken(token: string | undefined): void {
    this.accessToken = token;
  }

  async call<TReq extends object, TRes>(
    service: PublicApiServiceName,
    method: string,
    payload: TReq,
    signal?: AbortSignal,
  ): Promise<TRes> {
    if (!PUBLIC_API_SERVICES.includes(service)) {
      throw new ConnectRpcError(
        "permission_denied",
        `Service "${service}" is outside the Public API boundary`,
        403,
      );
    }

    const url = `${this.baseUrl}/suyori.api.v1.${service}/${method}`;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "Connect-Protocol-Version": "1",
    };
    if (this.accessToken) {
      headers.Authorization = `Bearer ${this.accessToken}`;
    }

    const response = await this.fetchImpl(url, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal,
    });

    const text = await response.text();
    let parsed: unknown = {};
    if (text.trim().length > 0) {
      try {
        parsed = JSON.parse(text);
      } catch {
        if (!response.ok) {
          throw new ConnectRpcError(
            "unknown",
            `HTTP ${response.status}: ${text.slice(0, 200)}`,
            response.status,
          );
        }
        throw new ConnectRpcError(
          "internal",
          `Invalid JSON returned by ${service}/${method}`,
          response.status,
        );
      }
    }

    if (!response.ok) {
      const errBody = parsed as ConnectErrorBody;
      throw new ConnectRpcError(
        errBody.code ?? "unknown",
        errBody.message ?? `ConnectRPC request failed with HTTP ${response.status}`,
        response.status,
      );
    }

    return parsed as TRes;
  }

  // 1. AuthService
  readonly auth = {
    listAuthProviders: (signal?: AbortSignal) =>
      this.call<Record<string, never>, ListAuthProvidersResponse>(
        "AuthService",
        "ListAuthProviders",
        {},
        signal,
      ),
    beginLogin: (req: BeginLoginRequest, signal?: AbortSignal) =>
      this.call<BeginLoginRequest, BeginLoginResponse>(
        "AuthService",
        "BeginLogin",
        req,
        signal,
      ),
    finishLogin: (req: FinishLoginRequest, signal?: AbortSignal) =>
      this.call<FinishLoginRequest, FinishLoginResponse>(
        "AuthService",
        "FinishLogin",
        req,
        signal,
      ),
    beginDeviceLogin: (req: BeginDeviceLoginRequest, signal?: AbortSignal) =>
      this.call<BeginDeviceLoginRequest, BeginDeviceLoginResponse>(
        "AuthService",
        "BeginDeviceLogin",
        req,
        signal,
      ),
    pollDeviceLogin: (req: PollDeviceLoginRequest, signal?: AbortSignal) =>
      this.call<PollDeviceLoginRequest, PollDeviceLoginResponse>(
        "AuthService",
        "PollDeviceLogin",
        req,
        signal,
      ),
  };

  // 2. ProfileService
  readonly profile = {
    listProfiles: (signal?: AbortSignal) =>
      this.call<Record<string, never>, ListProfilesResponse>(
        "ProfileService",
        "ListProfiles",
        {},
        signal,
      ),
    createProfile: (req: CreateProfileRequest, signal?: AbortSignal) =>
      this.call<CreateProfileRequest, CreateProfileResponse>(
        "ProfileService",
        "CreateProfile",
        req,
        signal,
      ),
    updatePlaybackPreferences: (
      req: UpdatePlaybackPreferencesRequest,
      signal?: AbortSignal,
    ) =>
      this.call<
        UpdatePlaybackPreferencesRequest,
        UpdatePlaybackPreferencesResponse
      >("ProfileService", "UpdatePlaybackPreferences", req, signal),
    startProfileTrackerOAuth: (
      req: StartProfileTrackerOAuthRequest,
      signal?: AbortSignal,
    ) =>
      this.call<
        StartProfileTrackerOAuthRequest,
        StartProfileTrackerOAuthResponse
      >("ProfileService", "StartProfileTrackerOAuth", req, signal),
    completeProfileTrackerOAuth: (
      req: CompleteProfileTrackerOAuthRequest,
      signal?: AbortSignal,
    ) =>
      this.call<
        CompleteProfileTrackerOAuthRequest,
        CompleteProfileTrackerOAuthResponse
      >("ProfileService", "CompleteProfileTrackerOAuth", req, signal),
    unlinkProfileTracker: (
      req: UnlinkProfileTrackerRequest,
      signal?: AbortSignal,
    ) =>
      this.call<UnlinkProfileTrackerRequest, Record<string, never>>(
        "ProfileService",
        "UnlinkProfileTracker",
        req,
        signal,
      ),
  };

  // 3. LibraryService
  readonly library = {
    getLibraryEntry: (req: GetLibraryEntryRequest, signal?: AbortSignal) =>
      this.call<GetLibraryEntryRequest, GetLibraryEntryResponse>(
        "LibraryService",
        "GetLibraryEntry",
        req,
        signal,
      ),
    listLibraryEntries: (
      req: ListLibraryEntriesRequest,
      signal?: AbortSignal,
    ) =>
      this.call<ListLibraryEntriesRequest, ListLibraryEntriesResponse>(
        "LibraryService",
        "ListLibraryEntries",
        req,
        signal,
      ),
    updateLibraryEntry: (
      req: UpdateLibraryEntryRequest,
      signal?: AbortSignal,
    ) =>
      this.call<UpdateLibraryEntryRequest, UpdateLibraryEntryResponse>(
        "LibraryService",
        "UpdateLibraryEntry",
        req,
        signal,
      ),
    markEpisodeWatched: (
      req: MarkEpisodeWatchedRequest,
      signal?: AbortSignal,
    ) =>
      this.call<MarkEpisodeWatchedRequest, MarkEpisodeWatchedResponse>(
        "LibraryService",
        "MarkEpisodeWatched",
        req,
        signal,
      ),
    resolveSyncConflict: (
      req: ResolveSyncConflictRequest,
      signal?: AbortSignal,
    ) =>
      this.call<ResolveSyncConflictRequest, ResolveSyncConflictResponse>(
        "LibraryService",
        "ResolveSyncConflict",
        req,
        signal,
      ),
  };

  // 4. MediaService
  readonly media = {
    getMedia: (req: GetMediaRequest, signal?: AbortSignal) =>
      this.call<GetMediaRequest, GetMediaResponse>(
        "MediaService",
        "GetMedia",
        req,
        signal,
      ),
    searchMedia: (req: SearchMediaRequest, signal?: AbortSignal) =>
      this.call<SearchMediaRequest, SearchMediaResponse>(
        "MediaService",
        "SearchMedia",
        req,
        signal,
      ),
  };

  // 5. ViewService
  readonly view = {
    getLayout: (req: GetLayoutRequest, signal?: AbortSignal) =>
      this.call<GetLayoutRequest, GetLayoutResponse>(
        "ViewService",
        "GetLayout",
        req,
        signal,
      ),
    evaluateSmartView: (
      req: EvaluateSmartViewRequest,
      signal?: AbortSignal,
    ) =>
      this.call<EvaluateSmartViewRequest, EvaluateSmartViewResponse>(
        "ViewService",
        "EvaluateSmartView",
        req,
        signal,
      ),
  };

  // 6. PlaybackService
  readonly playback = {
    resolvePlayback: (req: ResolvePlaybackRequest, signal?: AbortSignal) =>
      this.call<ResolvePlaybackRequest, ResolvePlaybackResponse>(
        "PlaybackService",
        "ResolvePlayback",
        req,
        signal,
      ),
    reportPlaybackProgress: (
      req: ReportPlaybackProgressRequest,
      signal?: AbortSignal,
    ) =>
      this.call<ReportPlaybackProgressRequest, ReportPlaybackProgressResponse>(
        "PlaybackService",
        "ReportPlaybackProgress",
        req,
        signal,
      ),
  };

  // 7. WatchTogetherService
  readonly watchTogether = {
    createWatchTogetherRoom: (
      req: CreateWatchTogetherRoomRequest,
      signal?: AbortSignal,
    ) =>
      this.call<
        CreateWatchTogetherRoomRequest,
        CreateWatchTogetherRoomResponse
      >("WatchTogetherService", "CreateWatchTogetherRoom", req, signal),
    joinWatchTogetherRoom: (
      req: JoinWatchTogetherRoomRequest,
      signal?: AbortSignal,
    ) =>
      this.call<JoinWatchTogetherRoomRequest, JoinWatchTogetherRoomResponse>(
        "WatchTogetherService",
        "JoinWatchTogetherRoom",
        req,
        signal,
      ),
    syncWatchTogetherState: (
      req: SyncWatchTogetherStateRequest,
      signal?: AbortSignal,
    ) =>
      this.call<
        SyncWatchTogetherStateRequest,
        SyncWatchTogetherStateResponse
      >("WatchTogetherService", "SyncWatchTogetherState", req, signal),
    leaveWatchTogetherRoom: (
      req: LeaveWatchTogetherRoomRequest,
      signal?: AbortSignal,
    ) =>
      this.call<LeaveWatchTogetherRoomRequest, Record<string, never>>(
        "WatchTogetherService",
        "LeaveWatchTogetherRoom",
        req,
        signal,
      ),
  };
}
