// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SuyoriConnectClient } from "../api/connectClient.ts";
import { playbackSessions } from "../api/playbackSessions.ts";
import type {
  CanonicalMedia,
  EpisodeMetadata,
  ResolvePlaybackResponse,
} from "../api/types.ts";
import { PlayerView } from "../components/PlayerView.tsx";
import * as assRenderer from "../player/assRenderer.ts";
import * as capabilities from "../player/capabilities.ts";
import { WebGpuPlaybackEngine } from "../player/engine/WebGpuPlaybackEngine.ts";
import { BACKGROUND_PAUSED_SUSPEND_MS } from "../player/usePlaybackSession.ts";
import * as webgpuLoader from "../player/webgpu/loader.ts";
import type {
  WebGpuEmbeddedModule,
  WebGpuEmbeddedPlayer,
  WebGpuOpenResult,
  WebGpuPlayerEvents,
  WebGpuStats,
} from "../player/webgpu/types.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const media: CanonicalMedia = {
  ref: { canonicalId: "m17-wg", domain: "MEDIA_DOMAIN_ANIME" },
  metadata: {
    domain: "MEDIA_DOMAIN_ANIME",
    titles: [{ language: "en", value: "Dungeon Meshi" }],
  },
};

const episode: EpisodeMetadata = {
  episodeRef: {
    canonicalMediaId: "m17-wg",
    canonicalEpisodeId: "ep-1",
    seasonNumber: 1,
    episodeNumber: 1,
  },
  titles: [{ language: "en", value: "Hot Pot" }],
  runtimeSeconds: 1426,
  stillUrl: "/fixtures/ep1-still.jpg",
};

function makePlayback(id = "wg1"): ResolvePlaybackResponse {
  return {
    selectedOptionId: `opt-${id}`,
    primaryStream: {
      sessionId: `sess-${id}`,
      streamUrl: `https://media.example.org/${id}.mp4`,
      deliveryMode: "DELIVERY_MODE_DIRECT_STREAM",
      container: "mp4",
      videoCodec: "hevc",
      audioCodec: "aac",
      width: 1920,
      height: 1080,
    },
    subtitles: [
      {
        trackId: `sub-ass-${id}`,
        language: "en",
        label: "English ASS",
        format: "ass",
      },
    ],
  };
}

describe("WebGPU mobile unlock, PiP, in-place ASS delay, keepalive unload & background suspend", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  });

  it("transitions WebGPU AudioContext resume timeout to needsUserGesture Tap-to-Play without latching webgpuFailed, and unlocks on tap", async () => {
    let openCalls = 0;
    let activeEvents: WebGpuPlayerEvents | null = null;
    const onFallback = vi.fn();

    const mod: WebGpuEmbeddedModule = {
      isEmbeddedPlayerSupported: () => true,
      warmUp: async () => {},
      createEmbeddedPlayer: (_surface, events) => {
        activeEvents = events;
        const player: WebGpuEmbeddedPlayer = {
          open: async (): Promise<WebGpuOpenResult> => {
            openCalls += 1;
            if (openCalls === 1) {
              return {
                eligible: false,
                reason: "Prewarmed AudioContext resume exceeded its bounded timeout",
              };
            }
            return {
              eligible: true,
              audio: [],
              audioOrdinal: 0,
              width: 1920,
              height: 1080,
              durationMs: 1_426_000,
              route: "webcodecs frame-pool, audio decoded-pcm",
            };
          },
          play: () => events.onState("playing"),
          pause: () => events.onState("paused"),
          seek: () => {},
          setVolume: () => {},
          setMuted: () => {},
          setRate: () => {},
          setPasses: async () => ({ activePasses: [] }),
          setHDROutput: async () => {},
          pictureStream: () => null,
          setPictureInPicture: () => {},
          setAudio: async () => ({
            eligible: true,
            audio: [],
            audioOrdinal: 0,
            width: 1920,
            height: 1080,
            durationMs: 1_426_000,
            route: "webcodecs frame-pool, audio decoded-pcm",
          }),
          presentedMs: () => 5000,
          stats: () => null,
          destroy: () => {},
        };
        return player;
      },
    };

    vi.spyOn(webgpuLoader, "loadWebGpuEngine").mockResolvedValue(mod);
    const probed = await capabilities.probeBrowserCapabilities({
      webgpuSupported: true,
    });
    vi.spyOn(capabilities, "probeBrowserCapabilities").mockResolvedValue(
      structuredClone(probed),
    );

    const client = new SuyoriConnectClient();
    vi.spyOn(client.playback, "resolvePlayback").mockResolvedValue(makePlayback());
    vi.spyOn(client.playback, "stopPlaybackSession").mockResolvedValue({
      released: true,
    });
    vi.spyOn(client.playback, "reportPlaybackProgressKeepalive").mockResolvedValue(
      {},
    );
    vi.spyOn(client.playback, "listPlaybackOptions").mockResolvedValue({
      options: [],
    });
    vi.spyOn(client.playback, "fetchSubtitle").mockResolvedValue({
      format: "vtt",
      payload: btoa("WEBVTT\n\n"),
    });

    await act(async () => {
      root.render(
        <PlayerView
          client={client}
          profileId="p1"
          media={media}
          episode={episode}
          resumePositionSeconds={29}
        />,
      );
    });
    await vi.waitFor(() =>
      expect(host.querySelector('[data-testid="player-tap-to-play"]')).not.toBeNull(),
    );

    // Stayed on WebGPU (did NOT permanently fall back to HTML5!), displays
    // metadata fallback duration (23:46) and subtle still behind Tap-to-Play.
    expect(
      host.querySelector('[data-testid="cinema-player"]')?.getAttribute("data-engine"),
    ).toBe("webgpu");
    expect(host.querySelector('[data-testid="player-time"]')?.textContent).toBe(
      "00:29 / 23:46",
    );
    expect(
      host.querySelector('[data-testid="player-gesture-backdrop"]'),
    ).not.toBeNull();
    expect(onFallback).not.toHaveBeenCalled();

    // Tapping Tap-to-Play reopens WebGPU inside the user gesture and plays!
    await act(async () => {
      host
        .querySelector<HTMLButtonElement>('[data-testid="player-tap-to-play"]')!
        .click();
    });
    await vi.waitFor(() => expect(openCalls).toBe(2));
    expect(host.querySelector('[data-testid="player-tap-to-play"]')).toBeNull();
    expect(
      host.querySelector('[data-testid="cinema-player"]')?.getAttribute("data-engine"),
    ).toBe("webgpu");
    expect(activeEvents).not.toBeNull();
  });

  it("updates ASS subtitle delay in-place via setDelaySeconds without tearing down or remounting mountAss", async () => {
    const setDelaySeconds = vi.fn();
    const updateTrackContent = vi.fn(async (_sub: string) => {});
    const mountSpy = vi
      .spyOn(assRenderer, "mountAss")
      .mockResolvedValue({ setDelaySeconds, updateTrackContent });

    const client = new SuyoriConnectClient();
    vi.spyOn(client.playback, "resolvePlayback").mockResolvedValue(makePlayback());
    vi.spyOn(client.playback, "stopPlaybackSession").mockResolvedValue({
      released: true,
    });
    vi.spyOn(client.playback, "reportPlaybackProgressKeepalive").mockResolvedValue(
      {},
    );
    vi.spyOn(client.playback, "listPlaybackOptions").mockResolvedValue({
      options: [],
    });
    vi.spyOn(client.playback, "fetchSubtitle").mockResolvedValue({
      format: "ass",
      payload: btoa("[Script Info]\nTitle: Test\n[Events]\n"),
    });

    await act(async () => {
      root.render(
        <PlayerView
          client={client}
          profileId="p1"
          media={media}
          episode={episode}
        />,
      );
    });
    await vi.waitFor(() => expect(mountSpy).toHaveBeenCalledTimes(1));

    // Open tracks popover and step subtitle delay twice -> ZERO mountAss remounts!
    await act(async () => {
      host
        .querySelector<HTMLButtonElement>('[data-testid="player-tracks-button"]')!
        .click();
    });
    const incBtn = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Increase subtitle delay"]',
    )!;
    await act(async () => incBtn.click());
    await act(async () => incBtn.click());

    expect(mountSpy).toHaveBeenCalledTimes(1);
    expect(setDelaySeconds).toHaveBeenCalledWith(0.5);
    expect(setDelaySeconds).toHaveBeenCalledWith(1);
  });

  it("implements WebGpuPlaybackEngine.togglePip() via pictureStream() + setPictureInPicture() and cleans up on destroy", async () => {
    const stopStream = vi.fn();
    const setPip = vi.fn();
    const reqPip = vi.fn(async () => ({}) as PictureInPictureWindow);
    const fakeStream = new MediaStream();
    const stats: WebGpuStats = {
      route: "webcodecs frame-pool, audio decoded-pcm",
      video: null,
      audio: null,
      dolbyVisionProfile: null,
      toneMapped: false,
      audioOutputLayout: "stereo",
      audioObjects: null,
      audioUnderflows: 0,
      framesPresented: 2,
      framesDropped: 0,
      passes: [],
      framesLate: 0,
      videoAheadMs: 1000,
      audioAheadMs: 1000,
      clockMs: 1000,
      presentedMs: 1000,
    };

    const mod: WebGpuEmbeddedModule = {
      isEmbeddedPlayerSupported: () => true,
      warmUp: async () => {},
      createEmbeddedPlayer: () => ({
        open: async () => ({
          eligible: true,
          audio: [],
          audioOrdinal: 0,
          width: 1920,
          height: 1080,
          durationMs: 600_000,
          route: stats.route,
        }),
        play: () => {},
        pause: () => {},
        seek: () => {},
        setVolume: () => {},
        setMuted: () => {},
        setRate: () => {},
        setPasses: async () => ({ activePasses: [] }),
        setHDROutput: async () => {},
        pictureStream: () => ({ stream: fakeStream, stop: stopStream }),
        setPictureInPicture: setPip,
        setAudio: async () => ({
          eligible: true,
          audio: [],
          audioOrdinal: 0,
          width: 1920,
          height: 1080,
          durationMs: 600_000,
          route: stats.route,
        }),
        presentedMs: () => 1000,
        stats: () => stats,
        destroy: () => {},
      }),
    };

    Object.defineProperty(document, "pictureInPictureEnabled", {
      configurable: true,
      value: true,
    });
    const origCreate = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(((tag: string) => {
      const el = origCreate(tag);
      if (tag === "video") {
        (el as HTMLVideoElement).requestPictureInPicture = reqPip;
        vi.spyOn(el as HTMLVideoElement, "play").mockResolvedValue();
      }
      return el;
    }) as typeof document.createElement);

    const stage = document.createElement("div");
    const video = document.createElement("video");
    const engine = new WebGpuPlaybackEngine({
      onFallback: vi.fn(),
      loadEngineModule: async () => mod,
    });
    engine.bindSurface(stage, video);
    engine.load({
      streamUrl: "https://media.example.org/test.mp4",
      container: "mp4",
      startSeconds: 0,
      paused: false,
      playbackRate: 1,
      volume: 1,
      muted: false,
      shaderPreset: "off",
      hdrOutput: false,
      hdrDisplaySupported: false,
    });
    await vi.waitFor(() => expect(engine.ready).toBe(true));

    await engine.togglePip();
    expect(reqPip).toHaveBeenCalledOnce();
    expect(setPip).toHaveBeenCalledWith(true);

    engine.destroy();
    expect(stopStream).toHaveBeenCalledOnce();
    expect(setPip).toHaveBeenCalledWith(false);
  });

  it("fires StopPlaybackSession + final ReportPlaybackProgress with keepalive: true and NO AbortSignal on pagehide", async () => {
    const fetchCalls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      fetchCalls.push({ url, init });
      if (url.endsWith("/ResolvePlayback")) {
        return new Response(JSON.stringify(makePlayback("unload")), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ released: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const client = new SuyoriConnectClient({
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    await act(async () => {
      root.render(
        <PlayerView
          client={client}
          profileId="p1"
          media={media}
          episode={episode}
        />,
      );
    });
    await vi.waitFor(() =>
      expect(fetchCalls.some((c) => c.url.endsWith("/ResolvePlayback"))).toBe(true),
    );

    const video = host.querySelector<HTMLVideoElement>('[data-testid="player-video"]')!;
    Object.defineProperties(video, {
      duration: { configurable: true, value: 1426 },
      paused: { configurable: true, writable: true, value: false },
      readyState: { configurable: true, value: 4 },
    });
    video.currentTime = 42;
    await act(async () => {
      video.dispatchEvent(new Event("loadedmetadata"));
      video.dispatchEvent(new Event("playing"));
    });

    await act(async () => {
      window.dispatchEvent(new Event("pagehide"));
    });

    const progressCall = fetchCalls.find((c) =>
      c.url.endsWith("/ReportPlaybackProgress"),
    );
    const stopCall = fetchCalls.find((c) =>
      c.url.endsWith("/StopPlaybackSession"),
    );
    expect(progressCall?.init?.keepalive).toBe(true);
    expect(progressCall?.init?.signal).toBeUndefined();
    expect(stopCall?.init?.keepalive).toBe(true);
    expect(stopCall?.init?.signal).toBeUndefined();
  });

  it("tracks reportPlaybackFailure in playbackSessions and releases aborted failover sessions before logout", async () => {
    const stopped: Array<{ profileId: string; playbackSessionId: string }> = [];
    let finishFailure!: (res: { playback: ResolvePlaybackResponse }) => void;
    const sessions = playbackSessions(
      async () => makePlayback("init"),
      async (req) => {
        stopped.push(req);
        return { released: true };
      },
      async () =>
        new Promise((resolve) => {
          finishFailure = resolve;
        }),
    );

    const ac = new AbortController();
    const pending = sessions.reportPlaybackFailure(
      {
        profileId: "p1",
        playbackSessionId: "sess-old",
        reason: "PLAYBACK_FAILURE_REASON_DECODE",
      },
      ac.signal,
    );
    ac.abort();
    await expect(pending).rejects.toThrow();

    const logout = sessions.beforeLogout();
    finishFailure({ playback: makePlayback("orphan-failover") });
    await logout;

    expect(stopped).toEqual([
      { profileId: "p1", playbackSessionId: "sess-orphan-failover" },
    ]);
  });

  it("suspends background-paused tab after 75s without interrupting active background playback", async () => {
    vi.useFakeTimers();
    let vis: DocumentVisibilityState = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => vis);

    const client = new SuyoriConnectClient();
    vi.spyOn(client.playback, "resolvePlayback").mockResolvedValue(
      makePlayback("bg"),
    );
    const stopSpy = vi
      .spyOn(client.playback, "stopPlaybackSession")
      .mockResolvedValue({ released: true });
    vi.spyOn(client.playback, "reportPlaybackProgressKeepalive").mockResolvedValue(
      {},
    );
    vi.spyOn(client.playback, "listPlaybackOptions").mockResolvedValue({
      options: [],
    });

    await act(async () => {
      root.render(
        <PlayerView
          client={client}
          profileId="p1"
          media={media}
          episode={episode}
        />,
      );
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    const video = host.querySelector<HTMLVideoElement>('[data-testid="player-video"]')!;
    Object.defineProperties(video, {
      duration: { configurable: true, value: 1426 },
      paused: { configurable: true, writable: true, value: false },
      readyState: { configurable: true, value: 4 },
    });
    await act(async () => {
      video.dispatchEvent(new Event("loadedmetadata"));
      video.dispatchEvent(new Event("playing"));
    });

    // Hidden while PLAYING: never suspends even after 90s!
    vis = "hidden";
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(BACKGROUND_PAUSED_SUSPEND_MS + 15_000);
    });
    expect(stopSpy).not.toHaveBeenCalled();

    // Pause while hidden -> suspends cleanly after 75s!
    Object.defineProperty(video, "paused", { configurable: true, value: true });
    await act(async () => {
      video.dispatchEvent(new Event("pause"));
      await vi.advanceTimersByTimeAsync(BACKGROUND_PAUSED_SUSPEND_MS - 1_000);
    });
    expect(stopSpy).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(stopSpy).toHaveBeenCalledWith({
      profileId: "p1",
      playbackSessionId: "sess-bg",
    });
    expect(host.querySelector('[data-testid="player-replay"]')?.textContent).toBe(
      "Resume",
    );
  });

  it("mounts progressive ASS immediately on X-Suyori-Subtitle-Complete: false, refreshes in-place on poll, and locks html.suyori-player-open", async () => {
    vi.useFakeTimers();
    const setDelaySeconds = vi.fn();
    const updateTrackContent = vi.fn(async (_sub: string) => {});
    const mountSpy = vi
      .spyOn(assRenderer, "mountAss")
      .mockResolvedValue({ setDelaySeconds, updateTrackContent });

    const seenHeaders: Array<Record<string, string>> = [];
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(async (_url: RequestInfo | URL, init?: RequestInit) => {
        seenHeaders.push((init?.headers as Record<string, string>) ?? {});
        return new Response(
          "[Script Info]\n[Events]\nDialogue: 0,0:00:01.00,0:00:04.00,Default,,0,0,0,,Line 1",
          {
            status: 200,
            headers: { "X-Suyori-Subtitle-Complete": "false" },
          },
        );
      })
      .mockImplementationOnce(async (_url: RequestInfo | URL, init?: RequestInit) => {
        seenHeaders.push((init?.headers as Record<string, string>) ?? {});
        return new Response(
          "[Script Info]\n[Events]\nDialogue: 0,0:00:01.00,0:00:04.00,Default,,0,0,0,,Line 1\nDialogue: 0,0:00:05.00,0:00:09.00,Default,,0,0,0,,Line 2",
          {
            status: 200,
            headers: { "X-Suyori-Subtitle-Complete": "true" },
          },
        );
      });
    vi.stubGlobal("fetch", fetchMock);

    const client = new SuyoriConnectClient();
    const pb = makePlayback("prog-ass");
    pb.subtitles = [
      {
        trackId: "sub-prog-1",
        language: "en",
        label: "English ASS",
        format: "ass",
        url: "https://media.example.org/media/assets/sub-prog.ass",
      },
    ];
    vi.spyOn(client.playback, "resolvePlayback").mockResolvedValue(pb);
    vi.spyOn(client.playback, "stopPlaybackSession").mockResolvedValue({
      released: true,
    });
    vi.spyOn(client.playback, "reportPlaybackProgressKeepalive").mockResolvedValue(
      {},
    );
    vi.spyOn(client.playback, "listPlaybackOptions").mockResolvedValue({
      options: [],
    });

    await act(async () => {
      root.render(
        <PlayerView
          client={client}
          profileId="p1"
          media={media}
          episode={episode}
        />,
      );
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(document.documentElement.classList.contains("suyori-player-open")).toBe(
      true,
    );
    expect(mountSpy).toHaveBeenCalledTimes(1);
    expect(seenHeaders[0]?.["X-Suyori-Subtitle-Progressive"]).toBe("1");

    // After 4s poll returns complete track -> updateTrackContent in-place, zero remounts!
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_100);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(seenHeaders[1]?.["X-Suyori-Subtitle-Progressive"]).toBe("1");
    expect(mountSpy).toHaveBeenCalledTimes(1);
    expect(updateTrackContent).toHaveBeenCalledTimes(1);
    expect(updateTrackContent.mock.calls[0]?.[0]).toContain("Line 2");

    // Once complete=true, polling stops cleanly.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(12_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await act(async () => root.unmount());
    expect(document.documentElement.classList.contains("suyori-player-open")).toBe(
      false,
    );
  });
});
