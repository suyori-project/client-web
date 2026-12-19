// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { probeBrowserCapabilities } from "../player/capabilities.ts";
import { probeDemuxSupport } from "../player/matroska/support.ts";
import { RangeReader } from "../player/matroska/ranges.ts";
import {
  element,
  elements,
  field,
  join,
  uint,
  vint,
} from "../player/matroska/ebml.ts";
import { CLUSTER, readMetadata } from "../player/matroska/metadata.ts";
import { nextCluster } from "../player/matroska/cluster.ts";

const bytes = (...data: number[]) => Uint8Array.of(...data);
const string = (id: number, value: string) =>
  element(id, [new TextEncoder().encode(value)]);
const number = (id: number, value: number) => element(id, [bytes(value)]);
const track = (id: number, type: number, codec: string) =>
  element(0xae, [
    number(0xd7, id),
    number(0x83, type),
    string(0x86, codec),
    ...(type === 17 ? [string(0x63a2, "[Script Info]\n[Events]\n")] : []),
  ]);

// A minimal packet fixture for inspecting EBML output. Browser decode tests
// exercise actual compressed AV1/Opus media in the container suite.
function fixture(codec = "V_AV1") {
  const duration = new Uint8Array(8);
  new DataView(duration.buffer).setFloat64(0, 3000);
  return join([
    element(0x1a45dfa3, [string(0x4282, "matroska")]),
    element(0x18538067, [
      element(0x1549a966, [element(0x4489, [duration])]),
      element(0x1654ae6b, [
        track(1, 1, codec),
        track(2, 2, "A_OPUS"),
        track(3, 17, "S_TEXT/ASS"),
        track(4, 2, "A_OPUS"),
      ]),
      element(0x1941a469, [
        element(0x61a7, [
          string(0x466e, "font.ttf"),
          element(0x465c, [bytes(0, 1, 2, 3)]),
        ]),
      ]),
      element(0x1043a770, [
        element(0x45b9, [
          element(0xb6, [element(0x80, [string(0x85, "Start")])]),
        ]),
      ]),
      element(CLUSTER, [
        number(0xe7, 100),
        element(0xa3, [bytes(0x82, 0, 1, 0x80, 0x22)]),
        element(0xa3, [bytes(0x81, 0xff, 0xff, 0x80, 0x11)]),
        element(0xa3, [bytes(0x84, 0, 2, 0x80, 0x44)]),
        element(0xa0, [
          element(0xa1, [
            bytes(0x83, 0, 0, 0),
            new TextEncoder().encode("0,0,Default,,0,0,0,,Hello"),
          ]),
          number(0x9b, 200),
        ]),
        element(0xa0, [
          element(0xa1, [bytes(0x82, 0, 21, 0, 0x23)]),
          number(0x9b, 7),
          number(0x75a2, 13),
        ]),
      ]),
    ]),
  ]);
}

function reader(bytes: Uint8Array<ArrayBuffer>, status = 206) {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(bytes, {
          status,
          headers: {
            "content-range": `bytes 0-${bytes.length - 1}/${bytes.length}`,
          },
        }),
    ),
  );
  return new RangeReader(
    "https://media.example.org/a.mkv",
    bytes.length,
    new AbortController().signal,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Matroska playback", () => {
  it("converts selected tracks to timestamp-ordered WebM while preserving packets, subtitle timing and attached fonts", async () => {
    const input = reader(fixture());
    const meta = await readMetadata(input);
    expect(meta.mime).toBe('video/webm; codecs="av01.0.08M.08,opus"');
    expect(meta.duration).toBe(3);
    expect(meta.chapters[0]).toMatchObject({ title: "Start", startSeconds: 0 });
    const subtitle = meta.subtitles.get(3)!;
    expect(subtitle.fonts).toEqual([bytes(0, 1, 2, 3)]);
    const receive = vi.fn();
    const close = subtitle.subscribe(receive);
    const cluster = await nextCluster(input, meta, meta.firstCluster);
    await nextCluster(input, meta, meta.firstCluster);
    expect(receive).toHaveBeenCalledExactlyOnceWith({
      data: "0,0,Default,,0,0,0,,Hello",
      start: 100,
      duration: 200,
    });
    close();
    expect(subtitle.toScript()).toContain(
      "Dialogue: 0,0:00:00.10,0:00:00.30,Default,,0,0,0,,Hello",
    );
    const payload = field(cluster!.data, CLUSTER)!;
    expect([...elements(payload, 0xa3)].map((block) => block.data)).toEqual([
      bytes(0x81, 0xff, 0xff, 0x80, 0x11),
      bytes(0x82, 0, 1, 0x80, 0x22),
    ]);
    const last = field(payload, 0xa0)!;
    expect(field(last, 0xa1)).toEqual(bytes(0x82, 0, 21, 0, 0x23));
    expect(field(last, 0x9b)).toBeUndefined();
    expect(uint(field(last, 0x75a2))).toBe(13);
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledWith(
      expect.any(URL),
      expect.objectContaining({
        headers: { Range: `bytes=0-${input.size - 1}` },
        referrerPolicy: "no-referrer",
      }),
    );
  });

  it("rejects invalid headers, truncated lengths, mismatched byte ranges and unsupported codecs", async () => {
    expect(() => vint(bytes(0))).toThrow();
    expect(() => vint(bytes(0x40))).toThrow();
    expect(() => [...elements(bytes(0x81, 0x82, 0))]).toThrow();
    expect(vint(bytes(0x01, 255, 255, 255, 255, 255, 255, 255)).value).toBe(-1);
    await expect(readMetadata(reader(fixture(), 200))).rejects.toThrow(
      "Byte ranges unavailable",
    );
    await expect(
      readMetadata(reader(fixture("V_MPEGH/ISO/HEVC"))),
    ).rejects.toThrow("Unsupported Matroska");
    const file = reader(fixture());
    await expect(file.read(0, file.size + 1)).rejects.toThrow(
      "Unsupported Matroska",
    );
  });

  it("replays distinct cues when concatenated segments restart ReadOrder", async () => {
    const input = reader(fixture());
    const meta = await readMetadata(input);
    await nextCluster(input, meta, meta.firstCluster);
    const track = meta.subtitles.get(3)!;
    const next = new TextEncoder().encode("0,0,Default,,0,0,0,,Later");
    track.add(next, 1800, 250);
    track.add(next, 1800, 250);
    const receive = vi.fn();
    track.subscribe(receive)();
    expect(receive).toHaveBeenCalledTimes(2);
    expect(receive.mock.calls[1]![0]).toMatchObject({
      start: 1800,
      data: expect.stringMatching(/^[1-9]\d*,.*Later$/),
    });
  });

  it("requires supported video, audio and MSE configurations without equating missing external textures with MSE failure", async () => {
    const decoder = { isConfigSupported: async () => ({ supported: true }) };
    const api = {
      VideoDecoder: decoder,
      AudioDecoder: decoder,
      MediaSource: { isTypeSupported: (mime: string) => mime.includes("av01") },
    };
    const env = {
      createVideoElement: () => ({ canPlayType: () => "probably" as const }),
      styledSubtitles: true,
    };
    const support = await probeDemuxSupport(api);
    expect(support).toEqual({
      videoDecoder: true,
      audioDecoder: true,
      externalTextureApi: false,
      mseCodecs: ["av1"],
    });
    const result = await probeBrowserCapabilities({
      ...env,
      demuxSupport: support,
    });
    expect(result.capabilities.directContainers).toContain("mkv");
    expect(result.rendererMode).toBe("html5");
    for (const missing of ["AudioDecoder", "VideoDecoder", "MediaSource"]) {
      const demuxSupport = await probeDemuxSupport({
        ...api,
        [missing]: undefined,
      });
      const fallback = await probeBrowserCapabilities({ ...env, demuxSupport });
      expect(fallback.capabilities.directContainers).not.toContain("mkv");
    }
    const rejected = await probeDemuxSupport({
      ...api,
      VideoDecoder: {
        isConfigSupported: async () => {
          throw new TypeError();
        },
      },
    });
    expect(rejected.mseCodecs).toHaveLength(0);
  });
});
