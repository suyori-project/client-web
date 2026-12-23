import { afterEach, describe, expect, it, vi } from "vitest";
import { probeBrowserCapabilities } from "../player/capabilities.ts";
import { PgsDecoder } from "../player/pgsRenderer.ts";
import { sanitizeMediaErrorMessage } from "../player/videoError.ts";
import {
  getShaderPresetLabel,
  loadShaderPassSources,
  probeWebGpuRuntime,
  resetWebGpuLoaderCache,
} from "../player/webgpu/loader.ts";
import { scanContent } from "../../scripts/check-provider-agnosticism.mjs";

afterEach(() => {
  resetWebGpuLoaderCache();
  vi.restoreAllMocks();
});

describe("WebGPU-Player capabilities (sdk-ts v1.1.0)", () => {
  it("reports WebGPU engine, supplemental decoders, subtitle renderers, HDR/DV, and tone mapping when WebGPU is available", async () => {
    const result = await probeBrowserCapabilities({
      webgpuSupported: true,
      createVideoElement: () => ({ canPlayType: () => "" }),
      matchMedia: () => ({ matches: false }),
      styledSubtitles: true,
      screenHeight: 2160,
      maxAudioChannels: 2,
    });

    expect(result.rendererMode).toBe("webgpu");
    expect(result.diagnostics.webgpuAvailable).toBe(true);
    expect(result.capabilities).toMatchObject({
      playerEngine: "webgpu-player",
      supportsWebgpu: true,
      supportsToneMapping: true,
      supportsDirectRedirect: false,
      supportsEmbeddedFonts: true,
      supportsChapters: true,
      maxBitDepth: 10,
      maxHeight: 2160,
      maxAudioChannels: 6,
    });
    expect(result.capabilities.directContainers).toEqual(
      expect.arrayContaining(["mkv", "mp4", "webm", "mov", "ts"]),
    );
    expect(result.capabilities.videoCodecs).toEqual(
      expect.arrayContaining(["h264", "hevc", "vp9", "av1"]),
    );
    expect(result.capabilities.audioCodecs).toEqual(
      expect.arrayContaining([
        "aac",
        "opus",
        "flac",
        "ac3",
        "eac3",
        "dts",
        "truehd",
      ]),
    );
    expect(result.capabilities.supplementalVideoCodecs).toEqual(
      expect.arrayContaining(["hevc", "av1", "mpeg2", "mpeg4", "vc1"]),
    );
    expect(result.capabilities.supplementalAudioCodecs).toEqual(
      expect.arrayContaining(["ac3", "eac3", "dts", "truehd"]),
    );
    expect(result.capabilities.supportedSubtitleRenderers).toEqual([
      "jassub",
      "pgs",
      "webvtt",
    ]);
    expect(result.capabilities.subtitleFormats).toEqual(
      expect.arrayContaining(["ass", "ssa", "pgs", "srt", "webvtt"]),
    );
    expect(result.capabilities.hdrProfiles).toEqual(
      expect.arrayContaining([
        "HDR_PROFILE_SDR",
        "HDR_PROFILE_HDR10",
        "HDR_PROFILE_HDR10_PLUS",
        "HDR_PROFILE_HLG",
        "HDR_PROFILE_DOLBY_VISION",
      ]),
    );
  });

  it("probes WebGPU runtime honestly and fails closed without adapter or secure context", async () => {
    expect(
      await probeWebGpuRuntime({
        isSecureContext: false,
        gpu: { requestAdapter: async () => ({}) },
        hasVideoDecoder: true,
        hasAudioWorklet: true,
      }),
    ).toBe(false);

    expect(
      await probeWebGpuRuntime({
        isSecureContext: true,
        gpu: { requestAdapter: async () => null },
        hasVideoDecoder: true,
        hasAudioWorklet: true,
      }),
    ).toBe(false);

    expect(
      await probeWebGpuRuntime({
        isSecureContext: true,
        gpu: { requestAdapter: async () => ({ name: "mock-adapter" }) },
        hasVideoDecoder: true,
        hasAudioWorklet: true,
      }),
    ).toBe(true);
  });
});

describe("lazy WGSL shader loading", () => {
  it("performs zero network fetches when shader preset is off and caches on-demand WGSL files", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("//! shape: pass\n@compute fn main() {}", { status: 200 }),
    );

    expect(await loadShaderPassSources("off")).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();

    const first = await loadShaderPassSources("anime4k-balanced");
    expect(first).toHaveLength(1);
    expect(first[0]).toContain("//! shape: pass");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0]?.[0])).toContain(
      "/webgpu-passes/anime4k-l.wgsl",
    );

    // Second call uses the in-memory cache with zero duplicate requests.
    const second = await loadShaderPassSources("anime4k-balanced");
    expect(second).toEqual(first);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(getShaderPresetLabel("anime4k-balanced")).toBe("Anime4K Balanced");
  });
});

describe("HDMV PGS binary subtitle decoder", () => {
  it("decodes PCS + PDS + ODS RLE + END segments into RGBA bitmap display sets", () => {
    const segment = (type: number, body: number[]) => {
      const out = new Uint8Array(3 + body.length);
      out[0] = type;
      out[1] = (body.length >> 8) & 0xff;
      out[2] = body.length & 0xff;
      out.set(body, 3);
      return out;
    };

    // PCS: 1920x1080, fps=0x10, compNum=1, state=0x80 (epoch start), paletteUpdate=0, paletteId=0, count=1, objId=1 at (100,200)
    const pcs = segment(0x16, [
      0x07, 0x80, 0x04, 0x38, 0x10, 0x00, 0x01, 0x80, 0x00, 0x00, 0x01, 0x00,
      0x01, 0x00, 0x00, 0x00, 0x64, 0x00, 0xc8,
    ]);
    // PDS: paletteId=0, version=0, entry 1 = bright white opaque (Y=235, Cr=128, Cb=128, A=255)
    const pds = segment(0x14, [0x00, 0x00, 0x01, 235, 128, 128, 255]);
    // ODS: objId=1, version=0, first+last=0xc0, dataLen=8 (4 + 4 bytes RLE), 2x1 bitmap: [color 1, color 1, EOL 0x00 0x00]
    const ods = segment(0x15, [
      0x00, 0x01, 0x00, 0xc0, 0x00, 0x00, 0x08, 0x00, 0x02, 0x00, 0x01, 0x01,
      0x01, 0x00, 0x00,
    ]);
    const end = segment(0x80, []);

    const packet = new Uint8Array(
      pcs.length + pds.length + ods.length + end.length,
    );
    packet.set(pcs, 0);
    packet.set(pds, pcs.length);
    packet.set(ods, pcs.length + pds.length);
    packet.set(end, pcs.length + pds.length + ods.length);

    const decoder = new PgsDecoder();
    const sets = decoder.feed(packet, 1500);
    expect(sets).toHaveLength(1);
    const set = sets[0]!;
    expect(set.ptsMs).toBe(1500);
    expect(set.videoWidth).toBe(1920);
    expect(set.videoHeight).toBe(1080);
    expect(set.objects).toHaveLength(1);
    const obj = set.objects[0]!;
    expect(obj.x).toBe(100);
    expect(obj.y).toBe(200);
    expect(obj.width).toBe(2);
    expect(obj.height).toBe(1);
    // Both pixels decoded to opaque white (255, 255, 255, 255).
    expect(Array.from(obj.rgba)).toEqual([
      255, 255, 255, 255, 255, 255, 255, 255,
    ]);
  });
});

describe("media-relay error redaction and provider agnosticism guard", () => {
  it("strips /media/ relay paths and tickets from playback error messages", () => {
    expect(
      sanitizeMediaErrorMessage(
        "DEMUXER_ERROR on /media/streams/ticket-secret-123?exp=1700000000&sig=abc",
      ),
    ).toBe("DEMUXER_ERROR on");
  });

  it("flags hardcoded plugin routes, legacy plugin-runner upstreams, and provider names", () => {
    const violations = scanContent(
      "sample.ts",
      [
        'const url = "/plugins/storage_local/files/test.mkv";',
        "const env = process.env.SUYORI_PLUGIN_RUNNER_UPSTREAM;",
        'const cdn = "https://cdn.example.invalid/video.mkv";',
      ].join("\n"),
    );
    expect(violations.map((v) => v.rule)).toEqual(
      expect.arrayContaining([
        "hardcoded-plugin-id",
        "hardcoded-plugin-route",
        "legacy-plugin-runner-upstream",
        "external-http-url",
      ]),
    );
  });
});
