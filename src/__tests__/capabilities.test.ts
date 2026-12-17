import { describe, expect, it, vi } from "vitest";
import { probeBrowserCapabilities } from "../player/capabilities.ts";

describe("probeBrowserCapabilities", () => {
  it("selects WebGPU renderer when adapter, device, externalTexture, and WebCodecs succeed", async () => {
    const destroy = vi.fn();
    const popErrorScope = vi.fn().mockResolvedValue(null);
    const pushErrorScope = vi.fn();
    const importExternalTexture = vi.fn().mockReturnValue({ label: "ext" });

    const result = await probeBrowserCapabilities({
      gpu: {
        requestAdapter: async () => ({
          requestDevice: async () => ({
            importExternalTexture,
            pushErrorScope,
            popErrorScope,
            destroy,
          }),
        }),
      },
      videoDecoder: {
        isConfigSupported: async ({ codec }) => ({
          supported: codec.startsWith("avc1") || codec.startsWith("av01"),
        }),
      },
      audioDecoder: {
        isConfigSupported: async ({ codec }) => ({
          supported: codec === "mp4a.40.2" || codec === "opus",
        }),
      },
      videoFrameAvailable: true,
      createExternalTextureSource: () => ({ width: 2, height: 2 }),
      createVideoElement: () => ({
        canPlayType: (mime) =>
          mime.includes("mp4") || mime.includes("webm") ? "probably" : "",
      }),
      matchMedia: (query) => ({
        matches:
          query.includes("dynamic-range: high") ||
          query.includes("color-gamut: rec2020"),
      }),
      screenHeight: 2160,
      maxAudioChannels: 6,
    });

    expect(result.rendererMode).toBe("webgpu");
    expect(result.diagnostics.webGpuAvailable).toBe(true);
    expect(result.diagnostics.webGpuExternalTextureSupported).toBe(true);
    expect(result.diagnostics.fallbackReason).toBeUndefined();
    expect(pushErrorScope).toHaveBeenCalledWith("validation");
    expect(popErrorScope).toHaveBeenCalledOnce();
    expect(destroy).toHaveBeenCalledOnce();

    expect(result.capabilities).toMatchObject({
      clientId: "suyori-client-web",
      platform: "web",
      playerEngine: "webgpu-webcodecs",
      maxHeight: 2160,
      maxAudioChannels: 6,
      supportsEmbeddedFonts: true,
      supportsChapters: true,
      supportsDirectRedirect: true,
    });
    expect(result.capabilities.videoCodecs).toContain("h264");
    expect(result.capabilities.videoCodecs).toContain("av1");
    expect(result.capabilities.audioCodecs).toContain("aac");
    expect(result.capabilities.audioCodecs).toContain("opus");
    expect(result.capabilities.subtitleFormats).toContain("ass");
    expect(result.capabilities.hdrProfiles).toEqual([
      "HDR_PROFILE_SDR",
      "HDR_PROFILE_HDR10",
      "HDR_PROFILE_HLG",
    ]);
  });

  it("falls back cleanly to HTML5 <video> + JASSUB when WebGPU externalTexture triggers a validation error", async () => {
    const destroy = vi.fn();

    const result = await probeBrowserCapabilities({
      gpu: {
        requestAdapter: async () => ({
          requestDevice: async () => ({
            importExternalTexture: () => ({}),
            pushErrorScope: () => {},
            popErrorScope: async () => ({
              message: "GPUValidationError: external texture unsupported on driver",
            }),
            destroy,
          }),
        }),
      },
      videoDecoder: {
        isConfigSupported: async ({ codec }) => ({
          supported: codec.startsWith("avc1"),
        }),
      },
      audioDecoder: {
        isConfigSupported: async ({ codec }) => ({
          supported: codec === "mp4a.40.2",
        }),
      },
      videoFrameAvailable: true,
      createExternalTextureSource: () => ({}),
      createVideoElement: () => ({
        canPlayType: (mime) => (mime.includes("mp4") ? "probably" : ""),
      }),
      screenHeight: 1080,
    });

    expect(result.rendererMode).toBe("html5_video_jassub");
    expect(result.capabilities.playerEngine).toBe("html5-video-jassub");
    expect(result.diagnostics.webGpuAvailable).toBe(true);
    expect(result.diagnostics.webGpuExternalTextureSupported).toBe(false);
    expect(result.diagnostics.fallbackReason).toContain("GPUValidationError");
    expect(destroy).toHaveBeenCalledOnce();
  });

  it("falls back cleanly when WebGPU device lacks importExternalTexture or throws", async () => {
    const missingMethodResult = await probeBrowserCapabilities({
      gpu: {
        requestAdapter: async () => ({
          requestDevice: async () => ({}),
        }),
      },
      videoDecoder: null,
      audioDecoder: null,
      createVideoElement: () => ({
        canPlayType: (mime) =>
          mime.includes("video/mp4") || mime.includes("audio/mp4")
            ? "maybe"
            : "",
      }),
    });

    expect(missingMethodResult.rendererMode).toBe("html5_video_jassub");
    expect(missingMethodResult.diagnostics.webGpuExternalTextureSupported).toBe(
      false,
    );
    expect(missingMethodResult.capabilities.directContainers).toContain("mp4");
    expect(missingMethodResult.capabilities.hdrProfiles).toEqual([
      "HDR_PROFILE_SDR",
    ]);

    const throwingResult = await probeBrowserCapabilities({
      gpu: {
        requestAdapter: async () => ({
          requestDevice: async () => ({
            importExternalTexture: () => {
              throw new Error("OperationError: externalTexture disabled");
            },
            pushErrorScope: () => {},
            popErrorScope: async () => null,
          }),
        }),
      },
      videoFrameAvailable: true,
      createExternalTextureSource: () => ({}),
      videoDecoder: {
        isConfigSupported: async () => ({ supported: true }),
      },
    });

    expect(throwingResult.rendererMode).toBe("html5_video_jassub");
    expect(throwingResult.diagnostics.fallbackReason).toContain("OperationError");
  });

  it("produces valid baseline ClientCapabilities when navigator.gpu and WebCodecs are absent", async () => {
    const result = await probeBrowserCapabilities({
      gpu: null,
      videoDecoder: null,
      audioDecoder: null,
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
      matchMedia: () => ({ matches: false }),
      screenHeight: 1440,
    });

    expect(result.rendererMode).toBe("html5_video_jassub");
    expect(result.capabilities.directContainers).toEqual(["mp4"]);
    expect(result.capabilities.videoCodecs).toEqual(["h264"]);
    expect(result.capabilities.audioCodecs).toEqual(["aac"]);
    expect(result.capabilities.subtitleFormats).toEqual([
      "ass",
      "webvtt",
      "srt",
    ]);
    expect(result.capabilities.maxHeight).toBe(1440);
  });
});
