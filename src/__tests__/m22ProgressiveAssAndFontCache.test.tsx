// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SuyoriConnectClient } from "../api/connectClient.ts";
import type { SubtitleTrack } from "../api/types.ts";
import * as assRenderer from "../player/assRenderer.ts";
import { Html5PlaybackEngine } from "../player/engine/Html5PlaybackEngine.ts";
import * as mediaAssets from "../player/mediaAssets.ts";
import { useSubtitleTrack } from "../player/useSubtitleTrack.ts";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

function SubtitleHookHarness({
  client,
  profileId,
  track,
  engine,
  sharedFontUrls,
  sessionId,
}: {
  client: SuyoriConnectClient;
  profileId: string;
  track: SubtitleTrack | undefined;
  engine: Html5PlaybackEngine;
  sharedFontUrls?: string[];
  sessionId?: string;
}) {
  const result = useSubtitleTrack(
    client,
    profileId,
    track,
    engine,
    0,
    sharedFontUrls,
    { sessionId },
  );
  return <div data-testid="ass-active">{String(result.assActive)}</div>;
}

describe("M22 conditional ETag/304 progressive subtitle polling and sessionId font-cache threading", () => {
  let host: HTMLDivElement;
  let root: Root;
  let engine: Html5PlaybackEngine;
  let client: SuyoriConnectClient;

  beforeEach(() => {
    assRenderer.clearSessionFontCache();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    engine = new Html5PlaybackEngine();
    client = new SuyoriConnectClient();
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    await act(async () => root.unmount());
    engine.destroy();
    host.remove();
    assRenderer.clearSessionFontCache();
    vi.restoreAllMocks();
  });

  it("allows 304 Not Modified in fetchMediaAsset only when If-None-Match or allowNotModified is provided", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(null, {
          status: 304,
          headers: {
            ETag: '"v1"',
            "X-Suyori-Subtitle-Complete": "false",
          },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const ac = new AbortController();

    // Without If-None-Match or allowNotModified -> preserves MediaAssetHttpError(304).
    await expect(
      mediaAssets.fetchMediaAsset("/media/subtitles/1.ass", ac.signal),
    ).rejects.toMatchObject({
      name: "MediaAssetHttpError",
      status: 304,
    });

    // With If-None-Match header -> returns 304 Response cleanly.
    const resByHeader = await mediaAssets.fetchMediaAsset(
      "/media/subtitles/1.ass",
      ac.signal,
      undefined,
      0,
      "GET",
      { "If-None-Match": '"v1"' },
    );
    expect(resByHeader.status).toBe(304);
    expect(resByHeader.headers.get("etag")).toBe('"v1"');

    // With explicit allowNotModified flag -> returns 304 Response cleanly.
    const resByFlag = await mediaAssets.fetchMediaAsset(
      "/media/subtitles/1.ass",
      ac.signal,
      undefined,
      0,
      "GET",
      undefined,
      true,
    );
    expect(resByFlag.status).toBe(304);
  });

  it("sends If-None-Match on progressive polls, skips decode/update on 304 incomplete, updates incrementally on 200, and stops on 304 complete", async () => {
    vi.useFakeTimers();
    const setDelaySeconds = vi.fn();
    const updateTrackContent = vi.fn(async (_next: string) => {});
    const mountAssSpy = vi
      .spyOn(assRenderer, "mountAss")
      .mockResolvedValue({ setDelaySeconds, updateTrackContent });
    const readAssetBytesSpy = vi.spyOn(mediaAssets, "readAssetBytes");
    const decodeSpy = vi.spyOn(TextDecoder.prototype, "decode");

    const line1 =
      "[Script Info]\n[Events]\nDialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,First cue\n";
    const line2 =
      "Dialogue: 0,0:00:04.00,0:00:06.00,Default,,0,0,0,,Second cue\n";

    const sentHeaders: Array<Record<string, string>> = [];
    const fetchMock = vi
      .fn()
      // 1. Initial GET: 200 OK with ETag "v1" and incomplete flag.
      .mockImplementationOnce(
        async (_url: RequestInfo | URL, init?: RequestInit) => {
          sentHeaders.push((init?.headers as Record<string, string>) ?? {});
          return new Response(line1, {
            status: 200,
            headers: {
              ETag: '"v1"',
              "X-Suyori-Subtitle-Complete": "false",
            },
          });
        },
      )
      // 2. Poll #1: 304 Not Modified with complete=false -> skip decode/update, keep polling.
      .mockImplementationOnce(
        async (_url: RequestInfo | URL, init?: RequestInit) => {
          sentHeaders.push((init?.headers as Record<string, string>) ?? {});
          return new Response(null, {
            status: 304,
            headers: {
              ETag: '"v1"',
              "X-Suyori-Subtitle-Complete": "false",
            },
          });
        },
      )
      // 3. Poll #2: 200 OK with updated ETag "v2", appended line, still incomplete.
      .mockImplementationOnce(
        async (_url: RequestInfo | URL, init?: RequestInit) => {
          sentHeaders.push((init?.headers as Record<string, string>) ?? {});
          return new Response(line1 + line2, {
            status: 200,
            headers: {
              ETag: '"v2"',
              "X-Suyori-Subtitle-Complete": "false",
            },
          });
        },
      )
      // 4. Poll #3: 304 Not Modified with complete=true -> skip decode/update, terminate loop.
      .mockImplementationOnce(
        async (_url: RequestInfo | URL, init?: RequestInit) => {
          sentHeaders.push((init?.headers as Record<string, string>) ?? {});
          return new Response(null, {
            status: 304,
            headers: {
              ETag: '"v2"',
              "X-Suyori-Subtitle-Complete": "true",
            },
          });
        },
      );
    vi.stubGlobal("fetch", fetchMock);

    const track: SubtitleTrack = {
      trackId: "sub-m22-1",
      language: "en",
      label: "English (ASS)",
      format: "ass",
      url: "https://media.example.org/media/subtitles/m22.ass",
    };

    await act(async () => {
      root.render(
        <SubtitleHookHarness
          client={client}
          profileId="p1"
          track={track}
          engine={engine}
          sharedFontUrls={["https://media.example.org/fonts/main.ttf"]}
          sessionId="sess-m22-1"
        />,
      );
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    // Initial GET fetched body once, mounted ASS with sessionId threaded through.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sentHeaders[0]).toEqual({ "X-Suyori-Subtitle-Progressive": "1" });
    expect(mountAssSpy).toHaveBeenCalledTimes(1);
    expect(mountAssSpy.mock.calls[0]?.[6]).toMatchObject({
      delaySeconds: 0,
      sessionId: "sess-m22-1",
    });
    expect(readAssetBytesSpy).toHaveBeenCalledTimes(1);
    expect(decodeSpy).toHaveBeenCalledTimes(1);
    expect(updateTrackContent).not.toHaveBeenCalled();

    // Poll #1 (1000ms): sends If-None-Match: "v1", gets 304 + complete=false.
    // Must NOT call readAssetBytes, TextDecoder.decode, or updateTrackContent.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sentHeaders[1]).toEqual({
      "X-Suyori-Subtitle-Progressive": "1",
      "If-None-Match": '"v1"',
    });
    expect(readAssetBytesSpy).toHaveBeenCalledTimes(1);
    expect(decodeSpy).toHaveBeenCalledTimes(1);
    expect(updateTrackContent).not.toHaveBeenCalled();

    // Poll #2 (1000ms): still sends If-None-Match: "v1", gets 200 OK with ETag "v2" and appended line.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(sentHeaders[2]).toEqual({
      "X-Suyori-Subtitle-Progressive": "1",
      "If-None-Match": '"v1"',
    });
    expect(readAssetBytesSpy).toHaveBeenCalledTimes(2);
    expect(decodeSpy).toHaveBeenCalledTimes(2);
    expect(updateTrackContent).toHaveBeenCalledTimes(1);
    expect(updateTrackContent).toHaveBeenLastCalledWith(line1 + line2);

    // Poll #3 (1000ms): sends updated If-None-Match: "v2", gets 304 + complete=true -> stops cleanly!
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(sentHeaders[3]).toEqual({
      "X-Suyori-Subtitle-Progressive": "1",
      "If-None-Match": '"v2"',
    });
    expect(readAssetBytesSpy).toHaveBeenCalledTimes(2);
    expect(decodeSpy).toHaveBeenCalledTimes(2);
    expect(updateTrackContent).toHaveBeenCalledTimes(1);

    // Advancing timers well past subsequent poll intervals issues ZERO more requests.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});
