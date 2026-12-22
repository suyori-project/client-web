// @vitest-environment happy-dom
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { browser, deferred, first, second } from "./browser.tsx";

const media = {
  ref: { canonicalId: "title", domain: "MEDIA_DOMAIN_MOVIE" },
  metadata: { titles: [{ language: "en", value: "Title" }] },
};

const stream = (sessionId: string) => ({
  primaryStream: {
    sessionId,
    streamUrl: `https://media.example.org/${sessionId}.webm`,
    deliveryMode: "DELIVERY_MODE_DIRECT_STREAM",
    container: "webm",
  },
  selectedOptionId: "original",
});

describe("Playback lifecycle", () => {
  const ui = browser();
  const reports = () => ui.calls("ReportPlaybackProgress");
  const stops = () => ui.calls("StopPlaybackSession");
  const session = { profileId: first.profileId, playbackSessionId: "s1" };
  const open = async () => {
    await ui.open();
    await ui.click("media-card");
    await ui.click("detail-play-button");
    return ui.find("video") as unknown as HTMLVideoElement;
  };
  const openPending = async () => {
    const late = deferred();
    const normal = ui.rpc.getMockImplementation()!;
    ui.rpc.mockImplementation((name, body) => {
      if (name !== "ResolvePlayback") return normal(name, body);
      ui.rpc.mockImplementation(normal);
      return late.promise;
    });
    const video = await open();
    expect(ui.calls("ResolvePlayback")).toHaveLength(1);
    expect(video.getAttribute("src")).toBeNull();
    return late;
  };

  beforeEach(() => {
    let next = 0;
    ui.rpc.mockImplementation((name) => {
      switch (name) {
        case "GetLayout":
          return { shelves: [{ shelfId: "featured", items: [media] }] };
        case "GetMedia":
          return { media };
        case "ResolvePlayback":
          return stream(`s${++next}`);
        case "StopPlaybackSession":
          return { released: true };
      }
    });
  });

  it("reports playing immediately, continues the heartbeat, seeks, pauses and releases once on end", async () => {
    const timers = vi.spyOn(window, "setInterval");
    const video = await open();
    const tick = timers.mock.calls.find(([, delay]) => delay === 10_000)?.[0];
    if (typeof tick !== "function") throw new Error("Missing heartbeat");

    const event = (name: string, position: number, paused: boolean) =>
      act(async () => {
        Object.defineProperties(video, {
          currentTime: { configurable: true, value: position },
          paused: { configurable: true, value: paused },
          duration: { configurable: true, value: 35 },
          ended: { configurable: true, value: position === 35 },
          readyState: { configurable: true, value: 4 },
        });
        video.dispatchEvent(new Event(name));
      });

    expect(reports()).toHaveLength(0);
    await event("playing", 1, false);
    expect(reports()).toMatchObject([
      { ...session, paused: false, positionSeconds: 1 },
    ]);
    await act(async () => tick());
    expect(reports()).toHaveLength(2);
    await event("seeked", 22, false);
    await event("pause", 23, true);
    await act(async () => tick());
    expect(reports().slice(2)).toMatchObject([
      { ...session, paused: false, positionSeconds: 22 },
      { ...session, paused: true, positionSeconds: 23 },
    ]);
    await event("pause", 35, true);
    await event("ended", 35, true);
    expect(reports().slice(4)).toMatchObject([
      { ...session, paused: true, positionSeconds: 35 },
    ]);
    expect(stops()).toEqual([session]);
    await event("playing", 1, false);
    await act(async () => tick());
    expect(reports()).toHaveLength(5);
    await ui.click("player-replay");
    expect(ui.calls("ResolvePlayback").at(-1)).toMatchObject({
      preferredOptionId: "original",
    });
    await event("playing", 1, false);
    expect(reports().at(-1)).toMatchObject({
      profileId: first.profileId,
      playbackSessionId: "s2",
    });
    await ui.click("player-back-button");
    await ui.click("nav-settings");
    expect(stops()).toEqual([session, { ...session, playbackSessionId: "s2" }]);
  });

  it("releases a broken stream immediately and retries with a fresh session", async () => {
    const video = await open();
    Object.defineProperty(video, "error", { value: { code: 3 } });
    await act(async () => {
      video.dispatchEvent(new Event("error"));
      video.dispatchEvent(new Event("error"));
    });
    expect(stops()).toEqual([session]);
    expect(video.getAttribute("src")).toBeNull();
    expect(ui.field("player-replay").textContent).toBe("Retry");
    expect(ui.field("video-playback-error").textContent).toContain("decode");
    await ui.click("player-replay");
    expect(video.src).toContain("s2.webm");
    expect(ui.find('[data-testid="video-playback-error"]')).toBeNull();
  });

  it("suspends a cached page and only resumes after a fresh request", async () => {
    const video = await open();
    video.currentTime = 12;
    await act(async () => {
      window.dispatchEvent(new Event("pagehide"));
      window.dispatchEvent(new Event("pagehide"));
    });
    expect(stops()).toEqual([session]);
    expect(video.getAttribute("src")).toBeNull();
    expect(ui.field("player-replay").textContent).toBe("Resume");
    await ui.click("player-replay");
    expect(video.src).toContain("s2.webm");
    video.currentTime = 0;
    Object.defineProperty(video, "duration", { value: 35 });
    await act(async () => {
      video.dispatchEvent(new Event("loadedmetadata"));
    });
    expect(video.currentTime).toBe(12);
    await ui.click("player-back-button");
    await ui.switchProfile(second.profileId);
    expect(stops()).toEqual([session, { ...session, playbackSessionId: "s2" }]);
    expect(ui.find("video")).toBeNull();
  });

  it("releases a late session in its original profile without replacing the new viewer", async () => {
    const late = await openPending();
    await ui.click("player-back-button");
    await ui.switchProfile(second.profileId);
    expect(stops()).toHaveLength(0);
    await act(async () => late.resolve(stream("s1")));
    expect(stops()).toEqual([session]);
    expect(ui.find("video")).toBeNull();
    expect(reports()).toHaveLength(0);
  });

  it("keeps the new player active when a previous visit resolves late", async () => {
    const late = await openPending();
    await ui.click("player-back-button");
    await ui.click("detail-play-button");
    const video = ui.find("video")!;
    expect(video.getAttribute("src")).toContain("s1.webm");
    await act(async () => late.resolve(stream("old")));
    const old = { ...session, playbackSessionId: "old" };
    expect(stops()).toEqual([old]);
    expect(video.getAttribute("src")).toContain("s1.webm");
    await ui.click("player-back-button");
    expect(stops()).toEqual([old, session]);
  });

  it("finishes late cleanup after returning to Browse before signing out", async () => {
    const late = await openPending();
    const release = deferred();
    await ui.click("player-back-button");
    await ui.click("nav-browse");
    expect(ui.find("video")).toBeNull();
    await ui.click("rail-avatar");
    await ui.click("logout-button");
    expect(ui.calls("Logout")).toHaveLength(0);
    ui.rpc.mockImplementationOnce(() => release.promise);
    await act(async () => late.resolve(stream("s1")));
    expect(stops()).toEqual([session]);
    expect(ui.calls("Logout")).toHaveLength(0);
    await act(async () => release.resolve(new Response("{}", { status: 503 })));
    expect(ui.calls("Logout")).toHaveLength(1);
    expect(stops()).toEqual([session]);
    expect(reports()).toHaveLength(0);
  });

  it("awaits session release before logout and still signs out after a release failure", async () => {
    await open();
    const release = deferred();
    ui.rpc.mockImplementationOnce(() => release.promise);
    await ui.click("player-back-button");
    await ui.click("rail-avatar");
    await ui.click("logout-button");
    expect(stops()).toEqual([session]);
    expect(ui.calls("Logout")).toHaveLength(0);
    await act(async () => release.resolve(new Response("{}", { status: 503 })));
    expect(ui.calls("Logout")).toHaveLength(1);
    expect(stops()).toEqual([session]);
  });
});
