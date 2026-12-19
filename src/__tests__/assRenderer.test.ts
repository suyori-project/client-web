// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountAss } from "../player/assRenderer.ts";
import { EmbeddedTrack } from "../player/matroska/embedded.ts";
import { element, join } from "../player/matroska/ebml.ts";

const processChunk = vi.hoisted(() => vi.fn(async () => {}));

const { create, ready, setVideo, manualRender, destroy, terminate } =
  vi.hoisted(() => ({
    create: vi.fn(),
    ready: vi.fn(async () => {}),
    setVideo: vi.fn(async () => {}),
    manualRender: vi.fn(async () => {}),
    destroy: vi.fn(async () => {}),
    terminate: vi.fn(),
  }));

vi.mock("jassub", () => ({
  default: class {
    _worker = Object.assign(new EventTarget(), { terminate });
    renderer = { processChunk };
    ready = ready();
    setVideo = setVideo;
    manualRender = manualRender;
    destroy = destroy;
    constructor(options: unknown) {
      create(options);
    }
  },
}));

describe("styled subtitle renderer lifetime", () => {
  let video: HTMLVideoElement;
  let controller: AbortController;

  beforeEach(() => {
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
});
