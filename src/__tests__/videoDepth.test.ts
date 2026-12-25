import { afterEach, describe, expect, it, vi } from "vitest";

import {
  probeBrowserCapabilities,
  type CapabilityProbeEnv,
} from "../player/capabilities.ts";

const main10 = 'video/mp4; codecs="hvc1.2.4.L120.B0"';
const av1Mp4 = 'video/mp4; codecs="av01.0.08M.10"';
const av1Webm = 'video/webm; codecs="av01.0.08M.10"';
const vp9Webm = 'video/webm; codecs="vp09.02.41.10"';
const supported: MediaCapabilitiesDecodingInfo = {
  supported: true,
  smooth: true,
  powerEfficient: false,
  keySystemAccess: null,
};

function mp4(mime: string) {
  return [
    "video/mp4",
    'video/mp4; codecs="hvc1.1.6.L120.90"',
    'audio/mp4; codecs="mp4a.40.2"',
    main10,
  ].includes(mime)
    ? ("probably" as const)
    : ("" as const);
}

function probe(overrides: CapabilityProbeEnv = {}) {
  return probeBrowserCapabilities({
    createVideoElement: () => ({ canPlayType: mp4 }),
    decodingInfo: async () => supported,
    styledSubtitles: true,
    demuxSupport: {
      audioDecoder: false,
      videoDecoder: false,
      externalTextureApi: false,
      mseCodecs: [],
    },
    ...overrides,
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("browser video depth", () => {
  it("confirms unencrypted Main 10 file playback without adding HDR, MSE or any other codec", async () => {
    vi.useFakeTimers();
    const decodingInfo = vi.fn(async () => supported);
    const { capabilities, diagnostics } = await probe({ decodingInfo });
    expect(decodingInfo).toHaveBeenCalledExactlyOnceWith({
      type: "file",
      video: {
        contentType: main10,
        width: 1920,
        height: 1080,
        bitrate: 8_000_000,
        framerate: 30,
      },
    });
    expect(vi.getTimerCount()).toBe(0);
    expect(capabilities).toMatchObject({
      maxBitDepth: 10,
      videoCodecs: ["hevc"],
      audioCodecs: ["aac"],
      directContainers: ["mp4"],
      hdrProfiles: ["HDR_PROFILE_SDR"],
    });
    expect(diagnostics.demux.mseCodecs).toEqual([]);
    expect(diagnostics.hdrDisplaySupported).toBe(false);
  });

  it.each(["maybe", ""] as const)(
    "requires a confident Main 10 video element result, received %j",
    async (answer) => {
      const decodingInfo = vi.fn(async () => supported);
      const { capabilities } = await probe({
        createVideoElement: () => ({
          canPlayType: (mime) => (mime === main10 ? answer : mp4(mime)),
        }),
        decodingInfo,
      });
      expect(capabilities.videoCodecs).toEqual(["hevc"]);
      expect(capabilities.maxBitDepth).toBe(8);
      expect(decodingInfo).not.toHaveBeenCalled();
    },
  );

  it.each(["video/mp4", 'video/mp4; codecs="hvc1.1.6.L120.90"'])(
    "cannot use Main 10 to bypass a missing baseline %s",
    async (missing) => {
      const decodingInfo = vi.fn(async () => supported);
      const { capabilities } = await probe({
        createVideoElement: () => ({
          canPlayType: (mime) => (mime === missing ? "" : mp4(mime)),
        }),
        decodingInfo,
      });
      expect(capabilities.maxBitDepth).toBe(8);
      expect(decodingInfo).not.toHaveBeenCalled();
    },
  );

  it("falls back if browser policy blocks either decoder API", async () => {
    const blocked = () => {
      throw new DOMException("Unavailable", "NotAllowedError");
    };
    for (const decodingInfo of [undefined, blocked, async () => blocked()]) {
      const { capabilities } = await probe({ decodingInfo });
      expect(capabilities.maxBitDepth).toBe(8);
    }
    const { capabilities } = await probe({
      createVideoElement: () => ({
        canPlayType: (mime) => (mime === main10 ? blocked() : mp4(mime)),
      }),
    });
    expect(capabilities.maxBitDepth).toBe(8);
    expect(capabilities.videoCodecs).toEqual(["hevc"]);
    vi.stubGlobal("navigator", {
      get mediaCapabilities() {
        return blocked();
      },
    });
    const result = await probeBrowserCapabilities({
      createVideoElement: () => ({ canPlayType: mp4 }),
    });
    expect(result.capabilities.maxBitDepth).toBe(8);
  });

  it("rejects a synchronous object in place of a decoding promise", async () => {
    vi.stubGlobal("navigator", {
      mediaCapabilities: { decodingInfo: () => supported },
    });
    const result = await probeBrowserCapabilities({
      createVideoElement: () => ({ canPlayType: mp4 }),
    });
    expect(result.capabilities.maxBitDepth).toBe(8);
  });

  it.each([
    null,
    {},
    { supported: true },
    { ...supported, supported: false },
    { ...supported, supported: "true" },
    { ...supported, smooth: false },
    { ...supported, powerEfficient: "false" },
    { ...supported, keySystemAccess: {} },
  ])("rejects negative or incomplete file results %j", async (info) => {
    const { capabilities } = await probe({
      decodingInfo: async () => info as MediaCapabilitiesDecodingInfo,
      matchMedia: () => ({ matches: true }),
    });
    expect(capabilities.maxBitDepth).toBe(8);
    expect(capabilities.hdrProfiles).toContain("HDR_PROFILE_HDR10");
  });

  it("uses one deadline even if several decoder requests never settle", async () => {
    vi.useFakeTimers();
    const decodingInfo = vi.fn(() => new Promise<never>(() => {}));
    const pending = probe({
      createVideoElement: () => ({ canPlayType: () => "probably" }),
      decodingInfo,
    });
    expect(decodingInfo.mock.calls.length).toBeGreaterThan(1);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(300);
    expect((await pending).capabilities.maxBitDepth).toBe(8);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("shared depth ceiling", () => {
  const mixed: CapabilityProbeEnv = {
    createVideoElement: () => ({ canPlayType: () => "probably" }),
    demuxSupport: {
      audioDecoder: true,
      videoDecoder: true,
      externalTextureApi: false,
      mseCodecs: ["av1", "vp9"],
    },
  };

  it.each([
    ["file", av1Mp4],
    ["file", av1Webm],
    ["file", vp9Webm],
    ["media-source", av1Webm],
    ["media-source", vp9Webm],
  ])("keeps 8 bits if %s rejects %s", async (type, mime) => {
    const { capabilities } = await probe({
      ...mixed,
      decodingInfo: async (config) => ({
        ...supported,
        supported: !(config.type === type && config.video?.contentType === mime),
      }),
    });
    expect(capabilities.maxBitDepth).toBe(8);
    expect(capabilities.videoCodecs).toEqual(["h264", "hevc", "vp9", "av1"]);
    expect(capabilities.directContainers).toEqual(["mp4", "webm", "hls", "mkv"]);
  });

  it("never adds HEVC or MP4 to the WebM demux path", async () => {
    const seen: MediaDecodingConfiguration[] = [];
    const { capabilities, diagnostics } = await probe({
      ...mixed,
      decodingInfo: async (config) => {
        seen.push(config);
        return supported;
      },
    });
    expect(capabilities.maxBitDepth).toBe(10);
    const mse = seen.filter((config) => config.type === "media-source");
    expect(mse.map((config) => config.video?.contentType)).toEqual([
      av1Webm,
      vp9Webm,
    ]);
    expect(diagnostics.demux.mseCodecs).toEqual(["av1", "vp9"]);
  });
});
