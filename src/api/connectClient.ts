import type * as T from "./types.ts";
import { playbackSessions } from "./playbackSessions.ts";

export { generatePkcePair, makeIdempotencyKey, type PkcePair } from "./pkce.ts";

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

export interface ConnectCallOptions {
  signal?: AbortSignal;
  keepalive?: boolean;
}

export class ConnectRpcError extends Error {
  readonly code: string;
  readonly httpStatus: number;
  readonly retryAfter?: string | null;

  constructor(
    code: string,
    message: string,
    httpStatus: number,
    retryAfter?: string | null,
  ) {
    super(message);
    this.name = "ConnectRpcError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.retryAfter = retryAfter;
  }
}

interface ConnectErrorBody {
  code?: string;
  message?: string;
}

type Empty = Record<string, never>;

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
}

// The public LibraryService uses FieldMask. Core turns these masked,
// absent optionals into explicit clear flags on its tracker requests.
function encodeLibraryUpdate(request: T.UpdateLibraryEntryRequest) {
  const { clearNotes, clearScore, ...wire } = request;
  if (!clearNotes && !clearScore) return wire;
  const mask = new Set(wire.updateMask?.split(",").filter(Boolean));
  if (clearNotes) {
    mask.add("notes");
    delete wire.notes;
  }
  if (clearScore) {
    mask.add("scoreNormalized");
    delete wire.scoreNormalized;
  }
  return { ...wire, updateMask: [...mask].join(",") };
}

/**
 * Typed ConnectRPC JSON client strictly scoped to the 7 Suyori Public API services
 * (`suyori.api.v1.*`). Sends `credentials: "include"` on every call for cookie-backed
 * OIDC sessions and contains zero `OpsService` or operational configuration calls.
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
    signalOrOptions?: AbortSignal | ConnectCallOptions,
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

    const opts: ConnectCallOptions =
      signalOrOptions && "aborted" in signalOrOptions
        ? { signal: signalOrOptions }
        : (signalOrOptions ?? {});

    // StopPlaybackSession and unload progress flushes use keepalive: true
    // WITHOUT an AbortSignal so mobile browsers never cancel them on pagehide.
    const isStop =
      service === "PlaybackService" && method === "StopPlaybackSession";
    const keepalive = isStop || Boolean(opts.keepalive);
    const requestInit: RequestInit = {
      method: "POST",
      credentials: "include",
      headers,
      body: JSON.stringify(payload),
    };
    if (keepalive) {
      requestInit.keepalive = true;
    } else if (opts.signal) {
      requestInit.signal = opts.signal;
    }

    const response = await this.fetchImpl(url, requestInit);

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
            response.headers.get("retry-after"),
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
        errBody.message ??
          `ConnectRPC request failed with HTTP ${response.status}`,
        response.status,
        response.headers.get("retry-after"),
      );
    }

    return parsed as TRes;
  }

  private rpc<TReq extends object, TRes>(
    service: PublicApiServiceName,
    method: string,
  ): (req: TReq, signal?: AbortSignal) => Promise<TRes> {
    return (req, signal) => this.call<TReq, TRes>(service, method, req, signal);
  }

  private emptyRpc<TRes>(
    service: PublicApiServiceName,
    method: string,
  ): (signal?: AbortSignal) => Promise<TRes> {
    return (signal) => this.call<Empty, TRes>(service, method, {}, signal);
  }

  private readonly sessions = playbackSessions(
    this.rpc<T.ResolvePlaybackRequest, T.ResolvePlaybackResponse>(
      "PlaybackService",
      "ResolvePlayback",
    ),
    this.rpc<T.StopPlaybackSessionRequest, T.StopPlaybackSessionResponse>(
      "PlaybackService",
      "StopPlaybackSession",
    ),
    this.rpc<T.ReportPlaybackFailureRequest, T.ReportPlaybackFailureResponse>(
      "PlaybackService",
      "ReportPlaybackFailure",
    ),
  );

  // 1. AuthService
  readonly auth = {
    listAuthProviders: this.emptyRpc<T.ListAuthProvidersResponse>(
      "AuthService",
      "ListAuthProviders",
    ),
    beginLogin: (req: T.BeginLoginRequest, signal?: AbortSignal) =>
      this.call<T.BeginLoginRequest, T.BeginLoginResponse>(
        "AuthService",
        "BeginLogin",
        { ...req, codeChallengeMethod: req.codeChallengeMethod || "S256" },
        signal,
      ),
    finishLogin: this.rpc<T.FinishLoginRequest, T.FinishLoginResponse>(
      "AuthService",
      "FinishLogin",
    ),
    beginDeviceLogin: this.rpc<
      T.BeginDeviceLoginRequest,
      T.BeginDeviceLoginResponse
    >("AuthService", "BeginDeviceLogin"),
    pollDeviceLogin: this.rpc<
      T.PollDeviceLoginRequest,
      T.PollDeviceLoginResponse
    >("AuthService", "PollDeviceLogin"),
    getCurrentUser: this.emptyRpc<T.GetCurrentUserResponse>(
      "AuthService",
      "GetCurrentUser",
    ),
    refreshSession: (req: T.RefreshSessionRequest = {}, signal?: AbortSignal) =>
      this.call<T.RefreshSessionRequest, T.RefreshSessionResponse>(
        "AuthService",
        "RefreshSession",
        req,
        signal,
      ),
    logout: async (signal?: AbortSignal) => {
      await this.sessions.beforeLogout();
      return this.call<Empty, T.LogoutResponse>(
        "AuthService",
        "Logout",
        {},
        signal,
      );
    },
  };

  // 2. ProfileService
  readonly profile = {
    listProfiles: this.emptyRpc<T.ListProfilesResponse>(
      "ProfileService",
      "ListProfiles",
    ),
    createProfile: this.rpc<T.CreateProfileRequest, T.CreateProfileResponse>(
      "ProfileService",
      "CreateProfile",
    ),
    updateProfile: this.rpc<T.UpdateProfileRequest, T.UpdateProfileResponse>(
      "ProfileService",
      "UpdateProfile",
    ),
    deleteProfile: this.rpc<T.DeleteProfileRequest, Empty>(
      "ProfileService",
      "DeleteProfile",
    ),
    updatePlaybackPreferences: this.rpc<
      T.UpdatePlaybackPreferencesRequest,
      T.UpdatePlaybackPreferencesResponse
    >("ProfileService", "UpdatePlaybackPreferences"),
    startProfileTrackerOAuth: this.rpc<
      T.StartProfileTrackerOAuthRequest,
      T.StartProfileTrackerOAuthResponse
    >("ProfileService", "StartProfileTrackerOAuth"),
    completeProfileTrackerOAuth: this.rpc<
      T.CompleteProfileTrackerOAuthRequest,
      T.CompleteProfileTrackerOAuthResponse
    >("ProfileService", "CompleteProfileTrackerOAuth"),
    unlinkProfileTracker: this.rpc<T.UnlinkProfileTrackerRequest, Empty>(
      "ProfileService",
      "UnlinkProfileTracker",
    ),
  };

  // 3. LibraryService
  readonly library = {
    getLibraryEntry: this.rpc<
      T.GetLibraryEntryRequest,
      T.GetLibraryEntryResponse
    >("LibraryService", "GetLibraryEntry"),
    listLibraryEntries: this.rpc<
      T.ListLibraryEntriesRequest,
      T.ListLibraryEntriesResponse
    >("LibraryService", "ListLibraryEntries"),
    updateLibraryEntry: (
      req: T.UpdateLibraryEntryRequest,
      signal?: AbortSignal,
    ) =>
      this.call<T.UpdateLibraryEntryRequest, T.UpdateLibraryEntryResponse>(
        "LibraryService",
        "UpdateLibraryEntry",
        encodeLibraryUpdate(req),
        signal,
      ),
    deleteLibraryEntry: this.rpc<
      T.DeleteLibraryEntryRequest,
      T.DeleteLibraryEntryResponse
    >("LibraryService", "DeleteLibraryEntry"),
    markEpisodeWatched: this.rpc<
      T.MarkEpisodeWatchedRequest,
      T.MarkEpisodeWatchedResponse
    >("LibraryService", "MarkEpisodeWatched"),
    listSyncConflicts: this.rpc<
      T.ListSyncConflictsRequest,
      T.ListSyncConflictsResponse
    >("LibraryService", "ListSyncConflicts"),
    resolveSyncConflict: this.rpc<
      T.ResolveSyncConflictRequest,
      T.ResolveSyncConflictResponse
    >("LibraryService", "ResolveSyncConflict"),
    triggerLibrarySync: this.rpc<
      T.TriggerLibrarySyncRequest,
      T.TriggerLibrarySyncResponse
    >("LibraryService", "TriggerLibrarySync"),
  };

  // 4. MediaService
  readonly media = {
    getAiringSchedule: this.rpc<
      T.GetAiringScheduleRequest,
      T.GetAiringScheduleResponse
    >("MediaService", "GetAiringSchedule"),
    getMedia: this.rpc<T.GetMediaRequest, T.GetMediaResponse>(
      "MediaService",
      "GetMedia",
    ),
    searchMedia: this.rpc<T.SearchMediaRequest, T.SearchMediaResponse>(
      "MediaService",
      "SearchMedia",
    ),
  };

  // 5. ViewService
  readonly view = {
    getLayout: this.rpc<T.GetLayoutRequest, T.GetLayoutResponse>(
      "ViewService",
      "GetLayout",
    ),
    evaluateSmartView: this.rpc<
      T.EvaluateSmartViewRequest,
      T.EvaluateSmartViewResponse
    >("ViewService", "EvaluateSmartView"),
  };

  // 6. PlaybackService
  readonly playback = {
    listPlaybackOptions: this.rpc<
      T.ListPlaybackOptionsRequest,
      T.ListPlaybackOptionsResponse
    >("PlaybackService", "ListPlaybackOptions"),
    reportPlaybackFailure: this.sessions.reportPlaybackFailure,
    resolvePlayback: this.sessions.resolvePlayback,
    reportPlaybackProgress: this.rpc<
      T.ReportPlaybackProgressRequest,
      T.ReportPlaybackProgressResponse
    >("PlaybackService", "ReportPlaybackProgress"),
    reportPlaybackProgressKeepalive: (req: T.ReportPlaybackProgressRequest) =>
      this.call<
        T.ReportPlaybackProgressRequest,
        T.ReportPlaybackProgressResponse
      >("PlaybackService", "ReportPlaybackProgress", req, { keepalive: true }),
    fetchSubtitle: this.rpc<T.FetchSubtitleRequest, T.FetchSubtitleResponse>(
      "PlaybackService",
      "FetchSubtitle",
    ),
    stopPlaybackSession: this.sessions.stopPlaybackSession,
  };

  // 7. WatchTogetherService
  readonly watchTogether = {
    getServerTime: this.emptyRpc<{ serverTime: string }>(
      "WatchTogetherService",
      "GetServerTime",
    ),
    connect: ({ profileId, roomId }: T.JoinWatchTogetherRoomRequest) => {
      const url = new URL(
        `${this.baseUrl}/ws/watch-together/${encodeURIComponent(roomId)}`,
        window.location.href,
      );
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      url.searchParams.set("profile_id", profileId);
      // The browser supplies the HttpOnly session cookie on the handshake.
      return new WebSocket(url);
    },
    createWatchTogetherRoom: this.rpc<
      T.CreateWatchTogetherRoomRequest,
      T.CreateWatchTogetherRoomResponse
    >("WatchTogetherService", "CreateWatchTogetherRoom"),
    joinWatchTogetherRoom: this.rpc<
      T.JoinWatchTogetherRoomRequest,
      T.JoinWatchTogetherRoomResponse
    >("WatchTogetherService", "JoinWatchTogetherRoom"),
    syncWatchTogetherState: this.rpc<
      T.SyncWatchTogetherStateRequest,
      T.SyncWatchTogetherStateResponse
    >("WatchTogetherService", "SyncWatchTogetherState"),
    leaveWatchTogetherRoom: this.rpc<T.LeaveWatchTogetherRoomRequest, Empty>(
      "WatchTogetherService",
      "LeaveWatchTogetherRoom",
    ),
  };
}
