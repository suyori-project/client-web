// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SuyoriConnectClient } from "../api/connectClient.ts";
import type {
  CanonicalMedia,
  EpisodeMetadata,
  GetMediaResponse,
  ResolvePlaybackRequest,
  ResolvePlaybackResponse,
} from "../api/types.ts";
import { App } from "../App.tsx";
import { PlayerView } from "../components/PlayerView.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function flushMicrotasks(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

function makeMedia(id: string, title: string): CanonicalMedia {
  return {
    ref: {
      canonicalId: id,
      domain: "MEDIA_DOMAIN_ANIME",
    },
    metadata: {
      domain: "MEDIA_DOMAIN_ANIME",
      titles: [{ language: "en", value: title }],
      totalEpisodes: 2,
    },
  };
}

function makeEpisode(
  mediaId: string,
  episodeId: string,
  episodeNumber: number,
): EpisodeMetadata {
  return {
    episodeRef: {
      canonicalMediaId: mediaId,
      canonicalEpisodeId: episodeId,
      seasonNumber: 1,
      episodeNumber,
    },
    titles: [{ language: "en", value: `Episode ${episodeNumber}` }],
  };
}

describe("Player playback deduplication and HTML5 error handling", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it("fires ResolvePlayback exactly once after GetMedia resolves the initial episode in App", async () => {
    const mediaOne = makeMedia("media-1", "Test Series");
    const epOne = makeEpisode("media-1", "ep-1", 1);
    const epTwo = makeEpisode("media-1", "ep-2", 2);

    const getMediaDeferred = createDeferred<GetMediaResponse>();
    const resolveCalls: ResolvePlaybackRequest[] = [];

    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const body = init?.body ? JSON.parse(String(init.body)) : {};

        if (url.endsWith("/suyori.api.v1.AuthService/GetCurrentUser")) {
          return jsonResponse({
            user: {
              userId: "user-1",
              username: "viewer",
              displayName: "Viewer",
            },
          });
        }
        if (url.endsWith("/suyori.api.v1.ProfileService/ListProfiles")) {
          return jsonResponse({
            profiles: [
              {
                profileId: "profile-1",
                userId: "user-1",
                name: "Main",
                isDefault: true,
              },
            ],
          });
        }
        if (url.endsWith("/suyori.api.v1.ViewService/GetLayout")) {
          return jsonResponse({
            shelves: [
              {
                shelfId: "home_featured",
                title: "Featured",
                placement: "home",
                items: [mediaOne],
              },
            ],
          });
        }
        if (url.endsWith("/suyori.api.v1.MediaService/GetMedia")) {
          const detail = await getMediaDeferred.promise;
          return jsonResponse(detail);
        }
        if (url.endsWith("/suyori.api.v1.PlaybackService/ResolvePlayback")) {
          resolveCalls.push(body as ResolvePlaybackRequest);
          return jsonResponse({
            primaryStream: {
              sessionId: "sess-1",
              deliveryMode: "DELIVERY_MODE_DIRECT_STREAM",
              streamUrl: "https://cdn.example.invalid/ep1.mp4",
            },
          } satisfies ResolvePlaybackResponse);
        }
        if (
          url.endsWith("/suyori.api.v1.PlaybackService/StopPlaybackSession")
        ) {
          return jsonResponse({ released: true });
        }

        return jsonResponse({});
      },
    );

    vi.stubGlobal("fetch", fetchMock);

    await act(async () => {
      root.render(<App />);
    });
    await flushMicrotasks();

    const card = container.querySelector<HTMLButtonElement>(
      '[data-testid="media-card"][data-media-id="media-1"]',
    );
    expect(card).not.toBeNull();

    await act(async () => {
      card!.click();
    });
    await flushMicrotasks();

    // Card click opens Title Details and NEVER auto-resolves playback.
    expect(resolveCalls).toHaveLength(0);

    await act(async () => {
      getMediaDeferred.resolve({
        media: mediaOne,
        episodes: [epOne, epTwo],
      });
    });
    await flushMicrotasks();
    expect(resolveCalls).toHaveLength(0);

    const playBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="detail-play-button"]',
    );
    expect(playBtn).not.toBeNull();
    await act(async () => {
      playBtn!.click();
    });
    await flushMicrotasks();

    expect(resolveCalls).toHaveLength(1);
    expect(resolveCalls[0]).toMatchObject({
      profileId: "profile-1",
      canonicalMediaId: "media-1",
      canonicalEpisodeId: "ep-1",
    });
  });

  it("ignores stale out-of-order GetMedia responses when switching media items quickly", async () => {
    const mediaA = makeMedia("media-a", "First Series");
    const mediaB = makeMedia("media-b", "Second Series");
    const epA1 = makeEpisode("media-a", "ep-a-1", 1);
    const epB1 = makeEpisode("media-b", "ep-b-1", 1);

    const deferredByMedia = new Map<string, Deferred<GetMediaResponse>>([
      ["media-a", createDeferred<GetMediaResponse>()],
      ["media-b", createDeferred<GetMediaResponse>()],
    ]);
    const resolveCalls: ResolvePlaybackRequest[] = [];

    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const body = init?.body ? JSON.parse(String(init.body)) : {};

        if (url.endsWith("/suyori.api.v1.AuthService/GetCurrentUser")) {
          return jsonResponse({
            user: { userId: "user-1", username: "viewer" },
          });
        }
        if (url.endsWith("/suyori.api.v1.ProfileService/ListProfiles")) {
          return jsonResponse({
            profiles: [{ userId: "user-1", profileId: "profile-1", name: "Main", isDefault: true }],
          });
        }
        if (url.endsWith("/suyori.api.v1.ViewService/GetLayout")) {
          return jsonResponse({
            shelves: [
              {
                shelfId: "home_featured",
                title: "Featured",
                placement: "home",
                items: [mediaA, mediaB],
              },
            ],
          });
        }
        if (url.endsWith("/suyori.api.v1.MediaService/GetMedia")) {
          const mediaId = (body as { canonicalMediaId: string })
            .canonicalMediaId;
          const detail = await deferredByMedia.get(mediaId)!.promise;
          return jsonResponse(detail);
        }
        if (url.endsWith("/suyori.api.v1.PlaybackService/ResolvePlayback")) {
          resolveCalls.push(body as ResolvePlaybackRequest);
          return jsonResponse({
            primaryStream: {
              sessionId: "sess-b",
              deliveryMode: "DELIVERY_MODE_DIRECT_STREAM",
              streamUrl: "https://cdn.example.invalid/b-ep1.mp4",
            },
          });
        }
        return jsonResponse({});
      },
    );

    vi.stubGlobal("fetch", fetchMock);

    await act(async () => {
      root.render(<App />);
    });
    await flushMicrotasks();

    // Open Media A (GetMedia stays pending)
    const cardA = container.querySelector<HTMLButtonElement>(
      '[data-testid="media-card"][data-media-id="media-a"]',
    );
    await act(async () => {
      cardA!.click();
    });
    await flushMicrotasks();

    // Return to Browse and immediately select Media B before Media A finishes
    const browseBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="nav-browse"]',
    );
    await act(async () => {
      browseBtn!.click();
    });
    await flushMicrotasks();

    const cardB = container.querySelector<HTMLButtonElement>(
      '[data-testid="media-card"][data-media-id="media-b"]',
    );
    await act(async () => {
      cardB!.click();
    });
    await flushMicrotasks();

    // Stale Media A response arrives first — must be ignored and keep waiting for B
    await act(async () => {
      deferredByMedia.get("media-a")!.resolve({
        media: mediaA,
        episodes: [epA1],
      });
    });
    await flushMicrotasks();
    expect(resolveCalls).toHaveLength(0);

    // Media B resolves — still on Title Details until user clicks Play.
    await act(async () => {
      deferredByMedia.get("media-b")!.resolve({
        media: mediaB,
        episodes: [epB1],
      });
    });
    await flushMicrotasks();
    expect(resolveCalls).toHaveLength(0);

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[data-testid="detail-play-button"]')!
        .click();
    });
    await flushMicrotasks();

    expect(resolveCalls).toHaveLength(1);
    expect(resolveCalls[0]).toMatchObject({
      canonicalMediaId: "media-b",
      canonicalEpisodeId: "ep-b-1",
    });
  });

  it("defers ResolvePlayback while PlayerView mediaReady={false} and resolves once mediaReady={true}", async () => {
    const media = makeMedia("media-2", "Deferred Show");
    const ep1 = makeEpisode("media-2", "ep-2-1", 1);
    const resolveCalls: ResolvePlaybackRequest[] = [];

    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        if (url.endsWith("/suyori.api.v1.PlaybackService/ResolvePlayback")) {
          resolveCalls.push(body as ResolvePlaybackRequest);
          return jsonResponse({
            primaryStream: {
              sessionId: "sess-2",
              deliveryMode: "DELIVERY_MODE_DIRECT_STREAM",
              streamUrl: "https://cdn.example.invalid/deferred.mp4",
            },
          });
        }
        return jsonResponse({ released: true });
      },
    );

    const client = new SuyoriConnectClient({
      baseUrl: "http://127.0.0.1:8080",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await act(async () => {
      root.render(
        <PlayerView
          client={client}
          profileId="profile-1"
          media={media}
          mediaReady={false}
        />,
      );
    });
    await flushMicrotasks();

    expect(resolveCalls).toHaveLength(0);
    expect(
      container.querySelector('[data-testid="player-loading"]')?.textContent,
    ).toContain("Loading episodes...");

    await act(async () => {
      root.render(
        <PlayerView
          client={client}
          profileId="profile-1"
          media={media}
          episode={ep1}
          mediaReady={true}
        />,
      );
    });
    await flushMicrotasks();

    expect(resolveCalls).toHaveLength(1);
    expect(resolveCalls[0]).toMatchObject({
      profileId: "profile-1",
      canonicalMediaId: "media-2",
      canonicalEpisodeId: "ep-2-1",
    });

    const video = container.querySelector<HTMLVideoElement>(
      '[data-testid="player-video"]',
    );
    expect(video?.getAttribute("src")).toBe(
      "https://cdn.example.invalid/deferred.mp4",
    );

    // Transitioning back to mediaReady={false} clears stale playback immediately
    await act(async () => {
      root.render(
        <PlayerView
          client={client}
          profileId="profile-1"
          media={media}
          mediaReady={false}
        />,
      );
    });
    await flushMicrotasks();

    expect(resolveCalls).toHaveLength(1);
    expect(video?.getAttribute("src")).toBeNull();
    expect(
      container.querySelector('[data-testid="player-loading"]')?.textContent,
    ).toContain("Loading episodes...");
  });

  it("surfaces a sanitized playback error on <video> error events without leaking stream tokens and clears it on stream change", async () => {
    const media = makeMedia("media-3", "Codec Test");
    const ep1 = makeEpisode("media-3", "ep-3-1", 1);
    const ep2 = makeEpisode("media-3", "ep-3-2", 2);

    const streamUrl1 =
      "https://cdn.example.invalid/ep1.mkv?token=secret-stream-token-999&sig=abc123";
    const streamUrl2 =
      "https://cdn.example.invalid/ep2.mp4?token=another-secret-token";

    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        if (url.endsWith("/suyori.api.v1.PlaybackService/ResolvePlayback")) {
          const req = body as ResolvePlaybackRequest;
          const streamUrl =
            req.canonicalEpisodeId === "ep-3-2" ? streamUrl2 : streamUrl1;
          return jsonResponse({
            primaryStream: {
              sessionId: `sess-${req.canonicalEpisodeId ?? "none"}`,
              deliveryMode: "DELIVERY_MODE_DIRECT_STREAM",
              streamUrl,
            },
          });
        }
        return jsonResponse({ released: true });
      },
    );

    const client = new SuyoriConnectClient({
      baseUrl: "http://127.0.0.1:8080",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await act(async () => {
      root.render(
        <PlayerView
          client={client}
          profileId="profile-1"
          media={media}
          episode={ep1}
          mediaReady={true}
        />,
      );
    });
    await flushMicrotasks();

    const video = container.querySelector<HTMLVideoElement>(
      '[data-testid="player-video"]',
    );
    expect(video).not.toBeNull();
    expect(video!.getAttribute("src")).toBe(streamUrl1);

    Object.defineProperty(video!, "error", {
      configurable: true,
      value: {
        code: 4,
        message: `DEMUXER_ERROR_COULD_NOT_OPEN: ${streamUrl1}`,
      },
    });

    await act(async () => {
      video!.dispatchEvent(new Event("error"));
    });

    const banner = container.querySelector(
      '[data-testid="video-playback-error"]',
    );
    expect(banner).not.toBeNull();
    expect(banner!.getAttribute("role")).toBe("alert");
    expect(banner!.textContent).toContain("container or codec");
    expect(banner!.textContent).toContain("DEMUXER_ERROR_COULD_NOT_OPEN");
    expect(banner!.textContent).not.toContain("secret-stream-token-999");
    expect(banner!.textContent).not.toContain("abc123");
    expect(banner!.textContent).not.toContain("?token=");
    expect(banner!.textContent).not.toContain("cdn.example.invalid");

    // Switching episodes changes streamUrl and resets the video playback error banner
    await act(async () => {
      root.render(
        <PlayerView
          client={client}
          profileId="profile-1"
          media={media}
          episode={ep2}
          mediaReady={true}
        />,
      );
    });
    await flushMicrotasks();

    expect(
      container.querySelector('[data-testid="video-playback-error"]'),
    ).toBeNull();
  });
});
