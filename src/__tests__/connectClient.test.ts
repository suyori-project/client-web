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
  it("frames ConnectRPC JSON POST requests with exact suyori.api.v1 paths and headers", async () => {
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
    expect(url).toBe("https://media.example.org/suyori.api.v1.ViewService/GetLayout");
    expect(init?.method).toBe("POST");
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

  it("covers all 7 Public API services and excludes OpsService", async () => {
    const calledUrls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      calledUrls.push(String(input));
      return new Response("{}", {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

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
    });
    await client.watchTogether.createWatchTogetherRoom({
      profileId: "p1",
      canonicalMediaId: "m1",
    });

    expect(calledUrls).toEqual([
      "http://127.0.0.1:8080/suyori.api.v1.AuthService/ListAuthProviders",
      "http://127.0.0.1:8080/suyori.api.v1.ProfileService/ListProfiles",
      "http://127.0.0.1:8080/suyori.api.v1.LibraryService/GetLibraryEntry",
      "http://127.0.0.1:8080/suyori.api.v1.MediaService/SearchMedia",
      "http://127.0.0.1:8080/suyori.api.v1.ViewService/EvaluateSmartView",
      "http://127.0.0.1:8080/suyori.api.v1.PlaybackService/ReportPlaybackProgress",
      "http://127.0.0.1:8080/suyori.api.v1.WatchTogetherService/CreateWatchTogetherRoom",
    ]);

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
          playerEngine: "html5-video-jassub",
          directContainers: ["mp4"],
          videoCodecs: ["h264"],
          audioCodecs: ["aac"],
          subtitleFormats: ["ass"],
          hdrProfiles: ["HDR_PROFILE_SDR"],
          maxHeight: 1080,
          maxAudioChannels: 2,
          supportsEmbeddedFonts: true,
          supportsChapters: true,
          supportsDirectRedirect: true,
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
