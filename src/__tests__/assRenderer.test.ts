// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearSessionFontCache, mountAss } from "../player/assRenderer.ts";
import { patchOffscreenCanvasGetContext } from "../player/jassubContextPatch.ts";
import { EmbeddedTrack } from "../player/matroska/embedded.ts";
import { element, join } from "../player/matroska/ebml.ts";

const processChunk = vi.hoisted(() => vi.fn(async () => {}));
const processData = vi.hoisted(() => vi.fn(async () => {}));
const setTrack = vi.hoisted(() => vi.fn(async () => {}));

const {
  create,
  ready,
  setVideo,
  manualRender,
  resize,
  destroy,
  terminate,
  instances,
} = vi.hoisted(() => ({
  create: vi.fn(),
  ready: vi.fn(async () => {}),
  setVideo: vi.fn(async () => {}),
  manualRender: vi.fn(async () => {}),
  resize: vi.fn(async () => {}),
  destroy: vi.fn(async () => {}),
  terminate: vi.fn(),
  instances: [] as Array<{
    busy: boolean;
    renderer: {
      processChunk: typeof processChunk;
      processData?: typeof processData;
      setTrack: typeof setTrack;
    };
    resize: (...args: unknown[]) => Promise<void>;
  }>,
}));

vi.mock("jassub", () => ({
  default: class {
    busy = false;
    _worker = Object.assign(new EventTarget(), { terminate });
    renderer: {
      processChunk: typeof processChunk;
      processData?: typeof processData;
      setTrack: typeof setTrack;
    } = { processChunk, processData, setTrack };
    ready = ready();
    setVideo = setVideo;
    manualRender = manualRender;
    resize = resize;
    destroy = destroy;
    constructor(options: unknown) {
      create(options);
      instances.push(this);
    }
  },
}));

describe("styled subtitle renderer lifetime", () => {
  let video: HTMLVideoElement;
  let controller: AbortController;

  beforeEach(() => {
    clearSessionFontCache();
    instances.length = 0;
    vi.stubGlobal("OffscreenCanvas", class {});
    vi.stubGlobal("Worker", class {});
    Object.defineProperty(
      HTMLCanvasElement.prototype,
      "transferControlToOffscreen",
      {
        configurable: true,
        value: vi.fn(),
      },
    );
    Object.defineProperty(document, "baseURI", {
      configurable: true,
      value: "https://media.example.org/",
    });
    video = document.createElement("video");
    Object.defineProperties(video, {
      videoWidth: { value: 640 },
      videoHeight: { value: 360 },
    });
    video.currentTime = 2;
    document.body.append(video);
    controller = new AbortController();
  });

  afterEach(() => {
    controller.abort();
    clearSessionFontCache();
    video.remove();
    Reflect.deleteProperty(
      HTMLCanvasElement.prototype,
      "transferControlToOffscreen",
    );
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("passes attached fonts and Matroska subtitle packets to libass and detaches the stream on release", async () => {
    const encode = (text: string) => new TextEncoder().encode(text);
    const font = Uint8Array.of(0, 1, 2, 3);
    const embedded = new EmbeddedTrack(
      join([
        element(0xd7, [Uint8Array.of(3)]),
        element(0x86, [encode("S_TEXT/ASS")]),
        element(0x63a2, [encode("[Script Info]\n[Events]")]),
      ]),
      [font],
    );
    const packet = "0,0,Default,,0,0,0,,First";
    embedded.add(encode(packet), 500, 3000);
    await mountAss(
      video,
      embedded.header,
      [],
      controller.signal,
      vi.fn(),
      embedded,
    );
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        subContent: embedded.header,
        workerUrl: expect.stringMatching(/^https:\/\/media\.example\.org\//),
        fonts: [font, expect.stringContaining(".woff2")],
      }),
    );
    expect(processChunk).toHaveBeenCalledWith(packet, 500, 3000);
    embedded.add(encode("1,0,Default,,0,0,0,,Second"), 3500, 1000);
    controller.abort();
    embedded.add(encode("2,0,Default,,0,0,0,,Third"), 4500, 1000);
    expect(processChunk).toHaveBeenCalledTimes(2);
  });

  it("loads a shared font once, paints paused seeks and removes the canvas on abort", async () => {
    const fetchFont = vi.fn(async () => new Response(Uint8Array.of(1, 2)));
    vi.stubGlobal("fetch", fetchFont);
    const failed = vi.fn();
    await mountAss(
      video,
      "[Script Info]",
      ["/a.ttf", "/a.ttf"],
      controller.signal,
      failed,
    );
    expect(fetchFont).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        subContent: "[Script Info]",
        queryFonts: false,
        fonts: [Uint8Array.of(1, 2), expect.stringContaining(".woff2")],
      }),
    );
    expect(setVideo).toHaveBeenCalledWith(video);
    expect(video.nextElementSibling?.getAttribute("data-testid")).toBe(
      "ass-overlay",
    );
    expect(manualRender).toHaveBeenCalledWith(
      expect.objectContaining({ mediaTime: 2 }),
      true,
    );
    video.currentTime = 8;
    video.dispatchEvent(new Event("seeked"));
    expect(manualRender).toHaveBeenCalledWith(
      expect.objectContaining({ mediaTime: 8 }),
      true,
    );
    controller.abort();
    expect(video.nextElementSibling).toBeNull();
    expect(destroy).toHaveBeenCalledOnce();
    video.dispatchEvent(new Event("seeked"));
    expect(manualRender).toHaveBeenCalledTimes(2);
    expect(failed).not.toHaveBeenCalled();
  });

  it("requests plain captions after worker failure and frees the incomplete renderer", async () => {
    ready.mockRejectedValueOnce(new Error("libass unavailable"));
    const fallback = vi.fn();
    await mountAss(video, "bad track", [], controller.signal, fallback);
    expect(fallback).toHaveBeenCalledOnce();
    expect(destroy).toHaveBeenCalledOnce();
    expect(terminate).toHaveBeenCalledOnce();
    expect(video.nextElementSibling).toBeNull();
  });

  it("never reattaches an overlay after a track change during startup", async () => {
    let resolve!: () => void;
    ready.mockImplementationOnce(
      () =>
        new Promise<void>((done) => {
          resolve = done;
        }),
    );
    const fallback = vi.fn();
    const mounting = mountAss(video, "script", [], controller.signal, fallback);
    await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());
    controller.abort();
    resolve();
    await mounting;
    expect(fallback).not.toHaveBeenCalled();
    expect(destroy).toHaveBeenCalledOnce();
    expect(terminate).toHaveBeenCalledOnce();
    expect(setVideo).not.toHaveBeenCalled();
  });

  it("initializes overlay canvas dimensions to the video aspect ratio and passes a same-origin workerUrl", async () => {
    await mountAss(video, "[Script Info]", [], controller.signal, vi.fn());
    const opts = create.mock.calls[0]![0] as {
      canvas: HTMLCanvasElement;
      workerUrl: string;
    };
    expect(opts.canvas.className).toBe("ass-overlay");
    expect(opts.canvas.width).toBe(640);
    expect(opts.canvas.height).toBe(360);
    expect(opts.workerUrl).toMatch(/^https:\/\/media\.example\.org\//);
    expect(opts.workerUrl).not.toMatch(/^data:/);
    expect(opts.workerUrl).not.toContain("node_modules");
  });

  it("drives external-clock WebGPU ASS sync via requestAnimationFrame, updates timeOffset in-place, and repaints on orientationchange", async () => {
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());

    let presentedTime = 5.0;
    const target = {
      mountOverlayCanvas: (canvas: HTMLCanvasElement) => {
        document.body.appendChild(canvas);
        return () => canvas.remove();
      },
      getTimeSeconds: () => 0,
      getPresentedTimeSeconds: () => presentedTime,
      getVideoSize: () => ({ width: 1920, height: 1080 }),
      subscribeTime: () => () => {},
      subscribeSeeked: () => () => {},
      getNativeVideoElement: () => null,
    };

    const handle = await mountAss(
      target,
      "[Script Info]",
      [],
      controller.signal,
      vi.fn(),
    );
    expect(handle).toBeTruthy();
    expect(manualRender).toHaveBeenLastCalledWith(
      expect.objectContaining({ mediaTime: 5 }),
      true,
    );

    // Advance presentedMs -> rAF frame polls getPresentedTimeSeconds() smoothly.
    presentedTime = 5.25;
    rafCallbacks.shift()?.(16);
    await Promise.resolve();
    expect(manualRender).toHaveBeenLastCalledWith(
      expect.objectContaining({ mediaTime: 5.25 }),
      false,
    );

    // In-place delay update adjusts mediaTime without creating a second renderer!
    handle?.setDelaySeconds(1.0);
    await Promise.resolve();
    expect(create).toHaveBeenCalledTimes(1);
    expect(manualRender).toHaveBeenLastCalledWith(
      expect.objectContaining({ mediaTime: 4.25 }),
      true,
    );

    // orientationchange triggers resize(true) and a forced repaint.
    const callsBeforeOrientation = manualRender.mock.calls.length;
    const resizeBefore = resize.mock.calls.length;
    window.dispatchEvent(new Event("orientationchange"));
    window.dispatchEvent(new Event("resize"));
    await Promise.resolve();
    expect(resize).toHaveBeenCalledWith(true);
    expect(resize.mock.calls.length).toBeGreaterThanOrEqual(resizeBefore + 2);
    expect(manualRender.mock.calls.length).toBeGreaterThan(callsBeforeOrientation);

    // updateTrackContent appends strictly extending ASS in-place via processData without remounting.
    await handle?.updateTrackContent("[Script Info]\n[Events]\nDialogue: 0,0:00:05.00,0:00:08.00,Default,,0,0,0,,Updated");
    expect(create).toHaveBeenCalledTimes(1);
    expect(processData).toHaveBeenCalledWith(
      "\n[Events]\nDialogue: 0,0:00:05.00,0:00:08.00,Default,,0,0,0,,Updated",
    );
    expect(setTrack).not.toHaveBeenCalled();
  });

  it("streams append-only ASS deltas via processData, falls back to setTrack on prefix change or missing processData, and skips identical updates", async () => {
    const initial =
      "[Script Info]\nPlayResX: 1920\n[Events]\nDialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,Line 1\n";
    const handle = await mountAss(
      video,
      initial,
      [],
      controller.signal,
      vi.fn(),
    );
    expect(handle).toBeTruthy();
    await Promise.resolve();
    manualRender.mockClear();
    processData.mockClear();
    setTrack.mockClear();

    // 1. Identical content is a no-op: calls neither processData nor setTrack and does not repaint.
    await handle!.updateTrackContent(initial);
    expect(processData).not.toHaveBeenCalled();
    expect(setTrack).not.toHaveBeenCalled();
    expect(manualRender).not.toHaveBeenCalled();

    // 2. Append-only delta invokes processData(delta) ONLY and triggers forced repaint.
    const delta1 = "Dialogue: 0,0:00:04.00,0:00:06.00,Default,,0,0,0,,Line 2\n";
    const appended1 = initial + delta1;
    await handle!.updateTrackContent(appended1);
    expect(processData).toHaveBeenCalledTimes(1);
    expect(processData).toHaveBeenLastCalledWith(delta1);
    expect(setTrack).not.toHaveBeenCalled();
    expect(manualRender).toHaveBeenCalledTimes(1);
    expect(manualRender).toHaveBeenLastCalledWith(
      expect.objectContaining({ mediaTime: 2 }),
      true,
    );

    // Repeating the updated content is again a no-op.
    await Promise.resolve();
    manualRender.mockClear();
    await handle!.updateTrackContent(appended1);
    expect(processData).toHaveBeenCalledTimes(1);
    expect(setTrack).not.toHaveBeenCalled();
    expect(manualRender).not.toHaveBeenCalled();

    // 3. Prefix change (e.g. Pass 2 resume backfill merge inserting earlier dialogue) falls back to setTrack.
    const backfilled =
      "[Script Info]\nPlayResX: 1920\n[Events]\nDialogue: 0,0:00:00.20,0:00:00.90,Default,,0,0,0,,Earlier\nDialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,Line 1\n" +
      delta1;
    await handle!.updateTrackContent(backfilled);
    expect(setTrack).toHaveBeenCalledTimes(1);
    expect(setTrack).toHaveBeenLastCalledWith(backfilled);
    expect(processData).toHaveBeenCalledTimes(1);
    expect(manualRender).toHaveBeenCalledTimes(1);

    // 4. Subsequent append after setTrack resumes incremental processData against the new baseline.
    await Promise.resolve();
    manualRender.mockClear();
    const delta2 = "Dialogue: 0,0:00:07.00,0:00:09.00,Default,,0,0,0,,Line 3\n";
    await handle!.updateTrackContent(backfilled + delta2);
    expect(processData).toHaveBeenCalledTimes(2);
    expect(processData).toHaveBeenLastCalledWith(delta2);
    expect(setTrack).toHaveBeenCalledTimes(1);
    expect(manualRender).toHaveBeenCalledTimes(1);

    // 5. When processData is unavailable on renderer, append falls back to setTrack cleanly.
    await Promise.resolve();
    manualRender.mockClear();
    instances.at(-1)!.renderer.processData = undefined;
    const delta3 = "Dialogue: 0,0:00:10.00,0:00:12.00,Default,,0,0,0,,Line 4\n";
    await handle!.updateTrackContent(backfilled + delta2 + delta3);
    expect(setTrack).toHaveBeenCalledTimes(2);
    expect(setTrack).toHaveBeenLastCalledWith(backfilled + delta2 + delta3);
    expect(manualRender).toHaveBeenCalledTimes(1);
  });

  it("caches fetched font Uint8Arrays per sessionId across track switches and evicts when sessionId changes", async () => {
    const fontBytesA = Uint8Array.of(10, 20, 30, 40);
    const fontBytesB = Uint8Array.of(50, 60, 70);
    const fetchFont = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/font-a.ttf")) {
        return new Response(fontBytesA, { status: 200 });
      }
      return new Response(fontBytesB, { status: 200 });
    });
    vi.stubGlobal("fetch", fetchFont);

    // Track 1 in session A fetches both fonts once.
    const ctrl1 = new AbortController();
    await mountAss(
      video,
      "[Script Info]\n; Track 1",
      ["/fonts/font-a.ttf", "/fonts/font-b.ttf"],
      ctrl1.signal,
      vi.fn(),
      undefined,
      { sessionId: "session-a" },
    );
    expect(fetchFont).toHaveBeenCalledTimes(2);
    expect(create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        fonts: [fontBytesA, fontBytesB, expect.stringContaining(".woff2")],
      }),
    );
    ctrl1.abort();

    // Track 2 in the SAME session A reuses both cached Uint8Arrays with ZERO HTTP fetches.
    const ctrl2 = new AbortController();
    await mountAss(
      video,
      "[Script Info]\n; Track 2",
      ["/fonts/font-a.ttf", "https://media.example.org/fonts/font-b.ttf"],
      ctrl2.signal,
      vi.fn(),
      undefined,
      { sessionId: "session-a" },
    );
    expect(fetchFont).toHaveBeenCalledTimes(2);
    expect(create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        fonts: [fontBytesA, fontBytesB, expect.stringContaining(".woff2")],
      }),
    );
    ctrl2.abort();

    // Switching to session B evicts session A cache and fetches cleanly.
    const ctrl3 = new AbortController();
    await mountAss(
      video,
      "[Script Info]\n; Session B",
      ["/fonts/font-a.ttf"],
      ctrl3.signal,
      vi.fn(),
      undefined,
      { sessionId: "session-b" },
    );
    expect(fetchFont).toHaveBeenCalledTimes(3);
    expect(create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        fonts: [fontBytesA, expect.stringContaining(".woff2")],
      }),
    );
    ctrl3.abort();

    // Calling without sessionId does not reuse or populate cross-session cache.
    const ctrl4 = new AbortController();
    await mountAss(
      video,
      "[Script Info]\n; Unscoped",
      ["/fonts/font-a.ttf"],
      ctrl4.signal,
      vi.fn(),
    );
    expect(fetchFont).toHaveBeenCalledTimes(4);
    ctrl4.abort();
  });

  it("skips individual failed or oversized fonts without aborting ASS rendering", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/missing.ttf")) {
        return new Response("not found", { status: 404 });
      }
      if (url.endsWith("/huge.ttf")) {
        return new Response(Uint8Array.of(9, 9), {
          status: 200,
          headers: { "Content-Length": String(40 * 1024 * 1024) },
        });
      }
      return new Response(Uint8Array.of(5, 6, 7), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const failed = vi.fn();

    const handle = await mountAss(
      video,
      "[Script Info]",
      ["/missing.ttf", "/huge.ttf", "/valid.ttf"],
      controller.signal,
      failed,
    );
    expect(handle).toBeTruthy();
    expect(failed).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        fonts: [Uint8Array.of(5, 6, 7), expect.stringContaining(".woff2")],
      }),
    );
  });

  it("mounts the overlay canvas into the DOM BEFORE constructing JASSUB and unmounts on constructor failure or startup abort", async () => {
    let connectedAtConstruct = false;
    let siblingMatchesAtConstruct = false;
    create.mockImplementationOnce((opts: { canvas: HTMLCanvasElement }) => {
      connectedAtConstruct = opts.canvas.isConnected;
      siblingMatchesAtConstruct = video.nextElementSibling === opts.canvas;
    });

    await mountAss(video, "[Script Info]", [], controller.signal, vi.fn());
    expect(connectedAtConstruct).toBe(true);
    expect(siblingMatchesAtConstruct).toBe(true);
    controller.abort();
    expect(video.nextElementSibling).toBeNull();

    // AssRenderTarget mountOverlayCanvas also runs BEFORE JASSUB constructor.
    const events: string[] = [];
    const targetController = new AbortController();
    create.mockImplementationOnce((opts: { canvas: HTMLCanvasElement }) => {
      events.push(`construct:${opts.canvas.isConnected}`);
    });
    const unmountSpy = vi.fn();
    await mountAss(
      {
        mountOverlayCanvas: (canvas) => {
          document.body.appendChild(canvas);
          events.push("mount");
          return () => {
            unmountSpy();
            canvas.remove();
          };
        },
        getTimeSeconds: () => 0,
        getVideoSize: () => ({ width: 1280, height: 720 }),
        subscribeTime: () => () => {},
        subscribeSeeked: () => () => {},
        getNativeVideoElement: () => null,
      },
      "[Script Info]",
      [],
      targetController.signal,
      vi.fn(),
    );
    expect(events).toEqual(["mount", "construct:true"]);
    targetController.abort();
    expect(unmountSpy).toHaveBeenCalledOnce();

    // Synchronous constructor error unmounts the pre-attached canvas cleanly and calls onFailure.
    const syncFailController = new AbortController();
    const onFailure = vi.fn();
    create.mockImplementationOnce((opts: { canvas: HTMLCanvasElement }) => {
      expect(opts.canvas.isConnected).toBe(true);
      throw new Error("transferControlToOffscreen failed");
    });
    await mountAss(video, "[Script Info]", [], syncFailController.signal, onFailure);
    expect(onFailure).toHaveBeenCalledOnce();
    expect(video.nextElementSibling).toBeNull();
  });

  it("guards resize() against zero video dimensions and repaints on loadedmetadata, video resize, and fullscreenchange until closed", async () => {
    let width = 0;
    let height = 0;
    const zeroVideo = document.createElement("video");
    Object.defineProperties(zeroVideo, {
      videoWidth: { configurable: true, get: () => width },
      videoHeight: { configurable: true, get: () => height },
    });
    zeroVideo.currentTime = 3;
    document.body.append(zeroVideo);

    try {
      await mountAss(zeroVideo, "[Script Info]", [], controller.signal, vi.fn());
      const inst = instances.at(-1)!;

      // With 0x0 dimensions, neither viewport events nor direct JASSUB ResizeObserver resize() invokes raw resize.
      window.dispatchEvent(new Event("resize"));
      window.dispatchEvent(new Event("orientationchange"));
      document.dispatchEvent(new Event("fullscreenchange"));
      zeroVideo.dispatchEvent(new Event("loadedmetadata"));
      zeroVideo.dispatchEvent(new Event("resize"));
      await inst.resize(true);
      expect(resize).not.toHaveBeenCalled();
      expect(manualRender).not.toHaveBeenCalled();

      // Once metadata arrives with valid video dimensions, loadedmetadata triggers resize(true) + forced repaint.
      width = 1920;
      height = 1080;
      zeroVideo.dispatchEvent(new Event("loadedmetadata"));
      expect(resize).toHaveBeenCalledTimes(1);
      expect(resize).toHaveBeenLastCalledWith(true);
      expect(manualRender).toHaveBeenCalledWith(
        expect.objectContaining({ width: 1920, height: 1080, mediaTime: 3 }),
        true,
      );

      // Native video resize and document fullscreenchange also trigger resize + repaint.
      await Promise.resolve();
      zeroVideo.dispatchEvent(new Event("resize"));
      expect(resize).toHaveBeenCalledTimes(2);
      await Promise.resolve();
      document.dispatchEvent(new Event("fullscreenchange"));
      expect(resize).toHaveBeenCalledTimes(3);

      // After abort/close, all listeners are removed and subsequent events are ignored.
      controller.abort();
      zeroVideo.dispatchEvent(new Event("loadedmetadata"));
      zeroVideo.dispatchEvent(new Event("resize"));
      document.dispatchEvent(new Event("fullscreenchange"));
      expect(resize).toHaveBeenCalledTimes(3);
    } finally {
      zeroVideo.remove();
    }
  });

  it("retries forced repaints via requestAnimationFrame (and setTimeout fallback) when renderer.busy clears", async () => {
    const rafQueue: Array<{ id: number; cb: FrameRequestCallback }> = [];
    let nextRafId = 1;
    const cancelRaf = vi.fn((id: number) => {
      const idx = rafQueue.findIndex((item) => item.id === id);
      if (idx >= 0) rafQueue.splice(idx, 1);
    });
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafQueue.push({ id, cb });
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", cancelRaf);

    const handle = await mountAss(
      video,
      "[Script Info]",
      [],
      controller.signal,
      vi.fn(),
    );
    await Promise.resolve();
    const inst = instances.at(-1)!;
    manualRender.mockClear();

    // Simulate JASSUB internal rVFC holding renderer.busy === true while assRenderer.ts rendering === false.
    inst.busy = true;
    handle?.setDelaySeconds(0.5);
    expect(manualRender).not.toHaveBeenCalled();
    expect(rafQueue).toHaveLength(1);

    // Still busy on first retry frame -> schedules another retry without dropping pendingForce.
    rafQueue.shift()!.cb(16);
    expect(manualRender).not.toHaveBeenCalled();
    expect(rafQueue).toHaveLength(1);

    // Busy clears before next frame -> forced repaint executes with updated delay!
    inst.busy = false;
    rafQueue.shift()!.cb(32);
    expect(manualRender).toHaveBeenCalledTimes(1);
    expect(manualRender).toHaveBeenCalledWith(
      expect.objectContaining({ mediaTime: 1.5 }),
      true,
    );

    // Closing while a busy retry is queued cancels the retry cleanly.
    await Promise.resolve();
    manualRender.mockClear();
    inst.busy = true;
    video.dispatchEvent(new Event("seeked"));
    expect(rafQueue).toHaveLength(1);
    controller.abort();
    expect(cancelRaf).toHaveBeenCalled();
    expect(rafQueue).toHaveLength(0);
    expect(manualRender).not.toHaveBeenCalled();

    // Fallback to setTimeout(16) when requestAnimationFrame is unavailable.
    vi.useFakeTimers();
    try {
      vi.stubGlobal("requestAnimationFrame", undefined);
      vi.stubGlobal("cancelAnimationFrame", undefined);
      const fallbackCtrl = new AbortController();
      const handle2 = await mountAss(
        video,
        "[Script Info]",
        [],
        fallbackCtrl.signal,
        vi.fn(),
      );
      await Promise.resolve();
      const inst2 = instances.at(-1)!;
      manualRender.mockClear();
      inst2.busy = true;
      await handle2?.updateTrackContent("[Script Info]\n[Events]");
      expect(manualRender).not.toHaveBeenCalled();

      inst2.busy = false;
      await vi.advanceTimersByTimeAsync(16);
      expect(manualRender).toHaveBeenCalledTimes(1);
      expect(manualRender).toHaveBeenCalledWith(
        expect.objectContaining({ mediaTime: 2 }),
        true,
      );
      fallbackCtrl.abort();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("JASSUB OffscreenCanvas desynchronized patch", () => {
  it("forces desynchronized: false on WebGL2/WebGL1/2D contexts while preserving alpha and premultipliedAlpha", () => {
    const calls: Array<{ contextId: string; options: unknown; self: unknown }> = [];
    const fakeProto = {
      getContext(
        this: unknown,
        contextId: string,
        options?: Record<string, unknown>,
      ) {
        calls.push({ contextId, options, self: this });
        return { kind: contextId };
      },
    };

    expect(patchOffscreenCanvasGetContext(fakeProto)).toBe(true);
    // Idempotent: second patch is a no-op.
    expect(patchOffscreenCanvasGetContext(fakeProto)).toBe(false);

    const instance = Object.create(fakeProto) as typeof fakeProto;
    const gl2Opts = {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      preserveDrawingBuffer: false,
      stencil: false,
      desynchronized: true,
      powerPreference: "default",
    };
    const ctx2 = instance.getContext("webgl2", gl2Opts);
    expect(ctx2).toEqual({ kind: "webgl2" });
    // Caller's options object must not be mutated.
    expect(gl2Opts.desynchronized).toBe(true);
    expect(calls[0]).toEqual({
      contextId: "webgl2",
      self: instance,
      options: {
        alpha: true,
        premultipliedAlpha: true,
        antialias: false,
        depth: false,
        preserveDrawingBuffer: false,
        stencil: false,
        desynchronized: false,
        powerPreference: "default",
      },
    });

    instance.getContext("webgl", {
      alpha: true,
      premultipliedAlpha: true,
      desynchronized: true,
    });
    expect(calls[1]?.options).toEqual({
      alpha: true,
      premultipliedAlpha: true,
      desynchronized: false,
    });

    instance.getContext("2d", { alpha: true, desynchronized: true, willReadFrequently: false });
    expect(calls[2]?.options).toEqual({
      alpha: true,
      desynchronized: false,
      willReadFrequently: false,
    });

    // Omitted options on 2d/webgl still force desynchronized: false.
    instance.getContext("2d");
    expect(calls[3]?.options).toEqual({ desynchronized: false });

    // Unrelated context types without desynchronized pass through untouched.
    instance.getContext("webgpu");
    expect(calls[4]?.options).toBeUndefined();
  });
});
