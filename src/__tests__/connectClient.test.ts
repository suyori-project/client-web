import { describe, expect, it, vi } from "vitest";
import {
  ConnectRpcError,
  generatePkcePair,
  PUBLIC_API_SERVICES,
  SuyoriConnectClient,
} from "../api/connectClient.ts";

function makeJsonFetch(responseBody: unknown, status = 200) {
  return vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => {
    return new Response(JSON.stringify(responseBody), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  });
}

describe("SuyoriConnectClient", () => {
  it("frames ConnectRPC JSON POST requests with exact paths, headers, and credentials: include", async () => {
    const fetchMock = makeJsonFetch({
      shelves: [
        {
          shelfId: "home_next_up",
          title: "Next Up",
          placement: "home",
          degraded: false,
          items: [],
        },
      ],
      profileCustomizationAllowed: true,
    });

    const client = new SuyoriConnectClient({
      baseUrl: "https://media.example.org/",
      accessToken: "token-abc",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const res = await client.view.getLayout({
      profileId: "01950000-0000-7000-8000-000000000001",
      placement: "home",
      itemsPerShelf: 20,
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(
      "https://media.example.org/suyori.api.v1.ViewService/GetLayout",
    );
    expect(init?.method).toBe("POST");
    expect(init?.credentials).toBe("include");
    expect(init?.headers).toEqual({
      "Content-Type": "application/json",
      "Connect-Protocol-Version": "1",
      Authorization: "Bearer token-abc",
    });
    expect(JSON.parse(String(init?.body))).toEqual({
      profileId: "01950000-0000-7000-8000-000000000001",
      placement: "home",
      itemsPerShelf: 20,
    });
    expect(res.shelves?.[0]?.shelfId).toBe("home_next_up");
  });

  it("keeps session release and unload progress alive on page exit without AbortSignal", async () => {
    const request = makeJsonFetch({});
    const client = new SuyoriConnectClient({
      fetchImpl: request as typeof fetch,
    });
    await client.profile.listProfiles();
    await client.playback.stopPlaybackSession({
      profileId: "profile",
      playbackSessionId: "playing",
    });
    await client.playback.reportPlaybackProgressKeepalive({
      profileId: "profile",
      canonicalMediaId: "m1",
      positionSeconds: 42,
      durationSeconds: 1440,
      paused: true,
      playbackSessionId: "playing",
      idempotencyKey: "prog-exit-1",
      recordedAt: "2026-12-25T12:00:00.000Z",
    });
    expect(request.mock.calls[0]?.[1]?.keepalive).toBeUndefined();
    expect(request.mock.calls[1]?.[1]).toMatchObject({
      credentials: "include",
      keepalive: true,
    });
    expect(request.mock.calls[1]?.[1]?.signal).toBeUndefined();
    expect(request.mock.calls[2]?.[1]).toMatchObject({
      credentials: "include",
      keepalive: true,
    });
    expect(request.mock.calls[2]?.[1]?.signal).toBeUndefined();
  });

  it("covers all 7 Public API services and excludes OpsService", async () => {
    const calls: Array<{ url: string; credentials?: RequestCredentials }> = [];
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(input), credentials: init?.credentials });
        return new Response("{}", {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    );

    const client = new SuyoriConnectClient({
      baseUrl: "http://127.0.0.1:8080",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await client.auth.listAuthProviders();
    await client.profile.listProfiles();
    await client.library.getLibraryEntry({
      profileId: "p1",
      canonicalMediaId: "m1",
    });
    await client.media.searchMedia({ profileId: "p1", query: "frieren" });
    await client.view.evaluateSmartView({
      profileId: "p1",
      viewId: "next_up_anime",
    });
    await client.playback.reportPlaybackProgress({
      profileId: "p1",
      canonicalMediaId: "m1",
      positionSeconds: 120,
      durationSeconds: 1440,
      paused: false,
      playbackSessionId: "sess-1",
      idempotencyKey: "prog-1",
      recordedAt: "2026-12-18T12:00:00.000Z",
    });
    await client.watchTogether.createWatchTogetherRoom({
      profileId: "p1",
      canonicalMediaId: "m1",
    });

    expect(calls.map((c) => c.url)).toEqual([
      "http://127.0.0.1:8080/suyori.api.v1.AuthService/ListAuthProviders",
      "http://127.0.0.1:8080/suyori.api.v1.ProfileService/ListProfiles",
      "http://127.0.0.1:8080/suyori.api.v1.LibraryService/GetLibraryEntry",
      "http://127.0.0.1:8080/suyori.api.v1.MediaService/SearchMedia",
      "http://127.0.0.1:8080/suyori.api.v1.ViewService/EvaluateSmartView",
      "http://127.0.0.1:8080/suyori.api.v1.PlaybackService/ReportPlaybackProgress",
      "http://127.0.0.1:8080/suyori.api.v1.WatchTogetherService/CreateWatchTogetherRoom",
    ]);
    expect(calls.every((c) => c.credentials === "include")).toBe(true);

    expect(PUBLIC_API_SERVICES).toHaveLength(7);
    expect("ops" in client).toBe(false);
    await expect(
      client.call(
        "OpsService" as unknown as "AuthService",
        "GetSystemOverview",
        {},
      ),
    ).rejects.toThrow(ConnectRpcError);
  });

  it("sends exact ConnectRPC paths and Proto3 JSON payloads for Auth, Library, and Playback RPCs", async () => {
    const requests: Array<{
      url: string;
      credentials?: RequestCredentials;
      body: unknown;
    }> = [];
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        requests.push({
          url: String(input),
          credentials: init?.credentials,
          body: JSON.parse(String(init?.body ?? "{}")),
        });
        return new Response("{}", {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    );

    const client = new SuyoriConnectClient({
      baseUrl: "http://127.0.0.1:8080",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await client.auth.beginLogin({
      pluginId: "identity_oidc",
      redirectUri: "http://localhost:8080/",
      codeChallenge: "challenge-xyz",
      codeChallengeMethod: "S256",
    });
    await client.auth.getCurrentUser();
    await client.auth.refreshSession({ refreshToken: "rt-1" });
    await client.auth.logout();

    await client.library.updateLibraryEntry({
      profileId: "p1",
      canonicalMediaId: "m1",
      status: "WATCH_STATUS_WATCHING",
      progressCount: 3,
      scoreNormalized: 88,
      startedAt: "2026-12-18T10:00:00Z",
      completedAt: undefined,
      updateMask: "status,progressCount,scoreNormalized,startedAt",
      idempotencyKey: "upd-1",
    });
    await client.library.deleteLibraryEntry({
      profileId: "p1",
      canonicalMediaId: "m1",
    });
    await client.library.listSyncConflicts({
      profileId: "p1",
      page: { pageSize: 25 },
    });
    await client.library.resolveSyncConflict({
      profileId: "p1",
      conflictId: "c1",
      resolution: "CONFLICT_POLICY_PREFER_LOCAL",
    });
    await client.library.triggerLibrarySync({
      profileId: "p1",
      pluginId: "library_anilist",
      pullRemote: true,
      pushLocal: true,
    });

    await client.playback.fetchSubtitle({
      profileId: "p1",
      sourcePluginId: "subtitles_local",
      trackId: "track-en-1",
    });
    await client.playback.stopPlaybackSession({
      profileId: "p1",
      playbackSessionId: "sess-99",
    });

    expect(requests.every((r) => r.credentials === "include")).toBe(true);
    expect(requests.map((r) => r.url)).toEqual([
      "http://127.0.0.1:8080/suyori.api.v1.AuthService/BeginLogin",
      "http://127.0.0.1:8080/suyori.api.v1.AuthService/GetCurrentUser",
      "http://127.0.0.1:8080/suyori.api.v1.AuthService/RefreshSession",
      "http://127.0.0.1:8080/suyori.api.v1.AuthService/Logout",
      "http://127.0.0.1:8080/suyori.api.v1.LibraryService/UpdateLibraryEntry",
      "http://127.0.0.1:8080/suyori.api.v1.LibraryService/DeleteLibraryEntry",
      "http://127.0.0.1:8080/suyori.api.v1.LibraryService/ListSyncConflicts",
      "http://127.0.0.1:8080/suyori.api.v1.LibraryService/ResolveSyncConflict",
      "http://127.0.0.1:8080/suyori.api.v1.LibraryService/TriggerLibrarySync",
      "http://127.0.0.1:8080/suyori.api.v1.PlaybackService/FetchSubtitle",
      "http://127.0.0.1:8080/suyori.api.v1.PlaybackService/StopPlaybackSession",
    ]);

    expect(requests[0]?.body).toMatchObject({
      pluginId: "identity_oidc",
      codeChallengeMethod: "S256",
    });
    expect(requests[4]?.body).toMatchObject({
      profileId: "p1",
      canonicalMediaId: "m1",
      progressCount: 3,
      startedAt: "2026-12-18T10:00:00Z",
      updateMask: "status,progressCount,scoreNormalized,startedAt",
    });
    expect(requests[7]?.body).toEqual({
      profileId: "p1",
      conflictId: "c1",
      resolution: "CONFLICT_POLICY_PREFER_LOCAL",
    });
    expect(requests[9]?.body).toEqual({
      profileId: "p1",
      sourcePluginId: "subtitles_local",
      trackId: "track-en-1",
    });
    expect(requests[10]?.body).toEqual({
      profileId: "p1",
      playbackSessionId: "sess-99",
    });
  });

  it("decodes ConnectRPC JSON error payloads into ConnectRpcError", async () => {
    const fetchMock = makeJsonFetch(
      {
        code: "failed_precondition",
        message: "no source plugins configured to resolve playback streams",
      },
      412,
    );

    const client = new SuyoriConnectClient({
      baseUrl: "http://127.0.0.1:8080",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    try {
      await client.playback.resolvePlayback({
        profileId: "p1",
        canonicalMediaId: "m1",
        client: {
          clientId: "suyori-client-web",
          platform: "web",
          playerEngine: "html5-video",
          directContainers: ["mp4"],
          videoCodecs: ["h264"],
          audioCodecs: ["aac"],
          subtitleFormats: ["vtt", "srt", "ass"],
          hdrProfiles: ["HDR_PROFILE_SDR"],
          maxHeight: 1080,
          maxAudioChannels: 2,
          supportsEmbeddedFonts: false,
          supportsChapters: true,
          supportsDirectRedirect: true,
          supportsCustomHeaders: false,
          maxBitDepth: 8,
        },
      });
      expect.unreachable("Expected ConnectRpcError");
    } catch (err) {
      expect(err).toBeInstanceOf(ConnectRpcError);
      const rpcErr = err as ConnectRpcError;
      expect(rpcErr.code).toBe("failed_precondition");
      expect(rpcErr.httpStatus).toBe(412);
      expect(rpcErr.message).toContain("no source plugins configured");
    }
  });

  it("generates RFC 7636 PKCE S256 verifier and base64url challenge", async () => {
    const pkce = await generatePkcePair();
    expect(pkce.method).toBe("S256");
    expect(pkce.codeVerifier.length).toBeGreaterThanOrEqual(43);
    expect(pkce.codeChallenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(pkce.codeChallenge).not.toBe(pkce.codeVerifier);
  });
});
