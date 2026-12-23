import { describe, expect, it } from "vitest";
import { probeBrowserCapabilities } from "../player/capabilities.ts";

describe("probeBrowserCapabilities", () => {
  it("reports HTML5 codecs and keeps 8 bits without MediaCapabilities", async () => {
    const result = await probeBrowserCapabilities({
      decodingInfo: undefined,
      createVideoElement: () => ({
        canPlayType: (mime) => {
          if (
            mime.includes("video/mp4") ||
            mime.includes("video/webm") ||
            mime.includes('audio/mp4; codecs="mp4a.40.2"') ||
            mime.includes('audio/webm; codecs="opus"')
          ) {
            return "probably";
          }
          return "";
        },
      }),
      matchMedia: (query) => ({
        matches:
          query.includes("dynamic-range: high") ||
          query.includes("color-gamut: rec2020"),
      }),
      screenHeight: 2160,
      maxAudioChannels: 6,
      styledSubtitles: true,
    });

    expect(result.rendererMode).toBe("html5");
    expect(result.diagnostics.html5VideoAvailable).toBe(true);
    expect(result.diagnostics.hdrDisplaySupported).toBe(true);

    expect(result.capabilities).toMatchObject({
      clientId: "suyori-client-web",
      platform: "web",
      playerEngine: "html5-video",
      maxHeight: 2160,
      maxAudioChannels: 6,
      supportsEmbeddedFonts: true,
      supportsChapters: true,
      supportsDirectRedirect: false,
      supportsCustomHeaders: false,
      supportsWebgpu: false,
      supportsToneMapping: false,
      supplementalVideoCodecs: [],
      supplementalAudioCodecs: [],
      supportedSubtitleRenderers: ["jassub", "webvtt"],
      maxBitDepth: 8,
    });
    expect(result.capabilities.directContainers).toEqual(
      expect.arrayContaining(["mp4", "webm"]),
    );
    expect(result.capabilities.videoCodecs).toEqual(
      expect.arrayContaining(["h264", "vp9", "av1"]),
    );
    expect(result.capabilities.audioCodecs).toEqual(
      expect.arrayContaining(["aac", "opus"]),
    );
    expect(result.capabilities.subtitleFormats).toEqual([
      "webvtt",
      "vtt",
      "srt",
      "ass",
      "ssa",
    ]);
    expect(result.capabilities.hdrProfiles).toEqual([
      "HDR_PROFILE_SDR",
      "HDR_PROFILE_HDR10",
      "HDR_PROFILE_HLG",
    ]);
  });

  it("does not fabricate codecs, container or styled subtitle support without browser APIs", async () => {
    const result = await probeBrowserCapabilities({
      createVideoElement: () => null,
      matchMedia: () => ({ matches: false }),
      screenHeight: 1440,
    });

    expect(result.rendererMode).toBe("html5");
    expect(result.diagnostics.html5VideoAvailable).toBe(false);
    expect(result.diagnostics.hdrDisplaySupported).toBe(false);
    expect(result.capabilities.directContainers).toEqual([]);
    expect(result.capabilities.videoCodecs).toEqual([]);
    expect(result.capabilities.audioCodecs).toEqual([]);
    expect(result.capabilities.subtitleFormats).toEqual([
      "webvtt",
      "vtt",
      "srt",
    ]);
    expect(result.capabilities.supportsEmbeddedFonts).toBe(false);
    expect(result.capabilities.hdrProfiles).toEqual(["HDR_PROFILE_SDR"]);
    expect(result.capabilities.supportsCustomHeaders).toBe(false);
    expect(result.capabilities.maxBitDepth).toBe(8);
    expect(result.capabilities.maxHeight).toBe(1440);
  });

  it("reports only codecs the video element actually claims to support", async () => {
    const result = await probeBrowserCapabilities({
      createVideoElement: () => ({
        canPlayType: (mime) => {
          if (
            mime === "video/mp4" ||
            (mime.startsWith("video/mp4") && mime.includes("avc1"))
          ) {
            return "probably";
          }
          if (mime.startsWith("audio/mp4") && mime.includes("mp4a.40.2")) {
            return "probably";
          }
          return "";
        },
      }),
      matchMedia: undefined,
      screenHeight: 1080,
    });

    expect(result.rendererMode).toBe("html5");
    expect(result.capabilities.directContainers).toEqual(["mp4"]);
    expect(result.capabilities.videoCodecs).toEqual(["h264"]);
    expect(result.capabilities.audioCodecs).toEqual(["aac"]);
    expect(result.capabilities.supportsCustomHeaders).toBe(false);
  });

  it("can negotiate AV1 + Opus in MP4 independently of WebM or H.264/AAC", async () => {
    const { capabilities } = await probeBrowserCapabilities({
      createVideoElement: () => ({
        canPlayType: (mime) =>
          mime.includes("/mp4") &&
          (mime.includes("av01") || mime.includes("opus"))
            ? "probably"
            : "",
      }),
    });
    expect(capabilities.directContainers).toEqual(["mp4"]);
    expect(capabilities.videoCodecs).toEqual(["av1"]);
    expect(capabilities.audioCodecs).toEqual(["opus"]);
  });

  it("floors maxHeight at 1080 so 720p displays still direct-play 1080p streams", async () => {
    const result = await probeBrowserCapabilities({
      createVideoElement: () => null,
      matchMedia: undefined,
      screenHeight: 720,
    });

    expect(result.capabilities.maxHeight).toBe(1080);
  });
});
