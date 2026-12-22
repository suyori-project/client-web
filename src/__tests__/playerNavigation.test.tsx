// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SuyoriConnectClient } from "../api/connectClient.ts";
import type { RankedStreamOption, ResolvePlaybackResponse } from "../api/types.ts";
import { PlayerView } from "../components/PlayerView.tsx";
import { PlayerTimeline } from "../components/PlayerTimeline.tsx";
import { previewTile, TrickplayPreview } from "../components/TrickplayPreview.tsx";
import * as capabilities from "../player/capabilities.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const optionsList: RankedStreamOption[] = [
  {
    optionId: "first",
    releaseTitle: "Source A https://media.example.org/file?key=private",
    height: 1080,
    audioCodec: "opus",
    videoCodec: "av1",
    availability: "AVAILABILITY_STATE_INSTANT_CACHED",
    badges: ["ASS"],
    dualAudio: true,
    subtitleLanguages: ["en"],
  },
  {
    optionId: "second",
    releaseTitle: "Source B",
    predictedMode: "DELIVERY_MODE_LOSSLESS_REMUX",
    availability: "AVAILABILITY_STATE_INSTANT_CACHED",
    height: 2160,
    videoCodec: "hevc",
    audioCodec: "truehd",
    audioChannels: 8,
    hdrProfile: "HDR_PROFILE_HDR10",
  },
  {
    optionId: "third",
    releaseTitle: "Source C",
    predictedMode: "DELIVERY_MODE_DIRECT_STREAM",
    availability: "AVAILABILITY_STATE_INSTANT_CACHED",
    height: 720,
    videoCodec: "h264",
    audioCodec: "aac",
    audioChannels: 2,
  },
];

const source = (id: string): ResolvePlaybackResponse => ({
  primaryStream: {
    sessionId: id,
    streamUrl: `https://media.example.org/${id}.webm`,
    deliveryMode: "DELIVERY_MODE_DIRECT_STREAM",
    container: "webm",
    videoCodec: "av1",
    audioCodec: "opus",
  },
  selectedOptionId: id,
  alternativeOptions: optionsList,
});

const sheet = {
  intervalSeconds: 5,
  tileWidth: 120,
  tileHeight: 68,
  columns: 2,
  rows: 2,
  spriteUrls: [
    "https://media.example.org/a.jpg?sig=private",
    "https://media.example.org/b.jpg",
  ],
};

describe("player navigation", () => {
  let host: HTMLDivElement;
  let root: Root;
  let client: SuyoriConnectClient;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    client = new SuyoriConnectClient();
    vi.spyOn(client.playback, "stopPlaybackSession").mockResolvedValue({
      released: true,
    });
    vi.spyOn(client.playback, "listPlaybackOptions").mockResolvedValue({
      options: optionsList,
    });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const select = (id: string) =>
    host.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!;

  const open = () =>
    act(async () =>
      root.render(
        <PlayerView
          profileId="profile"
          client={client}
          media={{
            ref: { canonicalId: "title", domain: "MEDIA_DOMAIN_ANIME" },
          }}
          episode={{
            episodeRef: {
              canonicalMediaId: "title",
              canonicalEpisodeId: "episode",
            },
          }}
        />,
      ),
    );

  it("opens in-player Versions via ListPlaybackOptions, switches stream, releases predecessor and resumes time", async () => {
    const resolve = vi
      .spyOn(client.playback, "resolvePlayback")
      .mockResolvedValueOnce(source("first"))
      .mockResolvedValueOnce(source("second"));
    await open();
    const video = host.querySelector("video")!;
    expect(video.hasAttribute("controls")).toBe(false);
    video.currentTime = 6;

    await act(async () => select("player-versions-button").click());
    expect(client.playback.listPlaybackOptions).toHaveBeenCalledWith(
      expect.objectContaining({
        profileId: "profile",
        canonicalMediaId: "title",
        canonicalEpisodeId: "episode",
      }),
      expect.any(AbortSignal),
    );
    const rows = host.querySelectorAll<HTMLButtonElement>(
      '[data-testid="stream-option-row"]',
    );
    expect(rows).toHaveLength(3);
    expect(rows[0]!.classList.contains("selected")).toBe(true);
    await act(async () => rows[1]!.click());

    expect(resolve.mock.calls[1]![0]).toMatchObject({
      profileId: "profile",
      canonicalMediaId: "title",
      canonicalEpisodeId: "episode",
      preferredOptionId: "second",
    });
    expect(client.playback.stopPlaybackSession).toHaveBeenCalledWith({
      profileId: "profile",
      playbackSessionId: "first",
    });

    video.currentTime = 0;
    Object.defineProperty(video, "duration", { value: 20, configurable: true });
    await act(async () => {
      video.dispatchEvent(new Event("loadedmetadata"));
    });
    expect(video.currentTime).toBe(6);
  });

  it("filters in-player versions with quick filters and resets cleanly", async () => {
    vi.spyOn(client.playback, "resolvePlayback").mockResolvedValueOnce(
      source("first"),
    );
    await open();
    await act(async () => select("player-versions-button").click());
    expect(
      host.querySelectorAll('[data-testid="stream-option-row"]'),
    ).toHaveLength(3);

    const chip4k = Array.from(
      host.querySelectorAll<HTMLButtonElement>(".filter-chip"),
    ).find((b) => b.textContent === "4K")!;
    await act(async () => chip4k.click());
    expect(
      host.querySelectorAll('[data-testid="stream-option-row"]'),
    ).toHaveLength(1);
    expect(
      host.querySelector('[data-testid="stream-option-row"]')!.textContent,
    ).toContain("2160p");

    await act(async () => chip4k.click());
    expect(
      host.querySelectorAll('[data-testid="stream-option-row"]'),
    ).toHaveLength(3);
  });

  it("keeps the prior stream and sanitizes errors on a failed switch", async () => {
    vi.spyOn(client.playback, "resolvePlayback")
      .mockResolvedValueOnce(source("first"))
      .mockRejectedValueOnce(
        new Error("Unavailable https://example.org/file?sig=private"),
      );
    await open();
    await act(async () => select("player-versions-button").click());
    const rows = host.querySelectorAll<HTMLButtonElement>(
      '[data-testid="stream-option-row"]',
    );
    await act(async () => rows[1]!.click());
    expect(host.querySelector("video")!.src).toContain("first.webm");
    expect(host.querySelector('[role="alert"]')!.textContent).toBe(
      "Unavailable",
    );
    expect(client.playback.stopPlaybackSession).not.toHaveBeenCalled();
  });

  it("withdraws MKV once on source validation failure and reports HTML5 inside Stats for Nerds", async () => {
    const probed = await capabilities.probeBrowserCapabilities();
    probed.capabilities.directContainers = ["mkv", "mp4"];
    probed.diagnostics.demux.mseCodecs = ["av1"];
    vi.spyOn(capabilities, "probeBrowserCapabilities").mockImplementation(
      async () => structuredClone(probed),
    );
    const mkv = source("first");
    mkv.primaryStream!.container = "mkv";
    mkv.primaryStream!.supportsByteRange = false;
    const remux = source("worker");
    remux.primaryStream!.container = "mp4";
    remux.primaryStream!.deliveryMode = "DELIVERY_MODE_LOSSLESS_REMUX";
    const resolve = vi
      .spyOn(client.playback, "resolvePlayback")
      .mockResolvedValueOnce(mkv)
      .mockResolvedValueOnce(remux);
    await open();
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(resolve.mock.calls[1]![0]).toMatchObject({
      client: { directContainers: ["mp4"] },
      preferredOptionId: "first",
    });
    expect(client.playback.stopPlaybackSession).toHaveBeenCalledWith({
      profileId: "profile",
      playbackSessionId: "first",
    });
    // Hidden from default canvas; visible only inside Stats for Nerds.
    expect(host.querySelector('[data-testid="stats-for-nerds"]')).toBeNull();
    await act(async () => select("player-settings-button").click());
    await act(async () => select("toggle-stats-for-nerds").click());
    expect(select("stats-renderer").textContent).toContain("HTML5");
    expect(host.querySelector("video")!.src).toContain("worker");
  });

  it("seeks via the chapter menu and markers even when a zero timestamp is omitted", async () => {
    const onSeek = vi.fn();
    const chapters = [
      { title: "Opening", startSeconds: 0, endSeconds: 7 },
      { title: "Arrival", startSeconds: 7, endSeconds: 16 },
    ];
    Reflect.deleteProperty(chapters[0]!, "startSeconds");
    await act(async () =>
      root.render(
        <PlayerTimeline
          chapters={chapters}
          currentTime={1}
          duration={16}
          onSeek={onSeek}
        />,
      ),
    );
    const menu = select("chapter-select");
    expect(menu.value).toBe("0");
    menu.value = "7";
    await act(async () => {
      menu.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(onSeek).toHaveBeenLastCalledWith(7);
    await act(async () => select("chapter-marker").click());
    expect(onSeek).toHaveBeenLastCalledWith(0);
    expect(
      host.querySelectorAll('[data-testid="chapter-marker"]'),
    ).toHaveLength(2);
  });

  it("crops the correct sprite tile, reuses the decoded image, and never renders a signed URL", async () => {
    expect(previewTile(sheet, 20)).toMatchObject({
      url: sheet.spriteUrls[1],
      x: 0,
      y: 0,
    });
    expect(previewTile({ ...sheet, intervalSeconds: 0 }, 0)).toBeUndefined();
    const fetchAsset = vi.fn(async () => new Response(Uint8Array.of(1)));
    const bitmap = { width: 240, height: 136, close: vi.fn() };
    const drawImage = vi.fn();
    vi.stubGlobal("fetch", fetchAsset);
    vi.stubGlobal("createImageBitmap", async () => bitmap);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage,
    } as unknown as CanvasRenderingContext2D);
    await act(async () =>
      root.render(<TrickplayPreview sheet={sheet} time={16} />),
    );
    expect(drawImage).toHaveBeenCalledWith(
      bitmap,
      120,
      68,
      120,
      68,
      0,
      0,
      120,
      68,
    );
    expect(host.innerHTML).not.toContain("private");
    await act(async () =>
      root.render(<TrickplayPreview sheet={sheet} time={6} />),
    );
    expect(drawImage).toHaveBeenLastCalledWith(
      bitmap,
      120,
      0,
      120,
      68,
      0,
      0,
      120,
      68,
    );
    expect(fetchAsset).toHaveBeenCalledOnce();
    await act(async () => root.render(null));
    expect(bitmap.close).toHaveBeenCalledOnce();
  });
});
