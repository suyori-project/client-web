import { describe, expect, it } from "vitest";
import type { ResolvePlaybackResponse } from "../api/types.ts";
import { versions, type QuickFilter } from "../player/quickFilters.ts";

const playback: ResolvePlaybackResponse = {
  selectedOptionId: "current",
  primaryStream: {
    sessionId: "current",
    streamUrl: "/file",
    deliveryMode: "DELIVERY_MODE_LOSSLESS_REMUX",
    hdrProfile: "HDR_PROFILE_HDR10",
  },
  alternativeOptions: [
    {
      optionId: "current",
      releaseTitle: "Current",
      predictedMode: "DELIVERY_MODE_DIRECT_STREAM",
      hdrProfile: "HDR_PROFILE_SDR",
      audioChannels: 6,
    },
    {
      optionId: "offline",
      releaseTitle: "Offline",
      availability: "AVAILABILITY_STATE_UNAVAILABLE",
      audioChannels: 2,
      dualAudio: true,
    },
    {
      optionId: "redirect",
      releaseTitle: "Redirect",
      predictedMode: "DELIVERY_MODE_DIRECT_REDIRECT",
      hdrProfile: "HDR_PROFILE_SDR",
      audioCodec: "AAC",
    },
    {
      optionId: "direct",
      releaseTitle: "Direct",
      predictedMode: "DELIVERY_MODE_DIRECT_STREAM",
      dualAudio: true,
      audioCodec: "opus",
      audioChannels: 2,
    },
    {
      optionId: "worker",
      releaseTitle: "Worker",
      predictedMode: "DELIVERY_MODE_AUDIO_TRANSCODE",
    },
    { optionId: "", releaseTitle: "No ID", dualAudio: true },
  ],
};

describe("Quick filter ranking", () => {
  it.each<[QuickFilter, string[]]>([
    ["direct", ["redirect", "direct"]],
    ["sdr", ["redirect"]],
    ["stereo", ["redirect", "direct"]],
    ["dual", ["direct"]],
    ["hide-remux", ["redirect", "direct", "worker"]],
  ])(
    "respects actual delivery, excludes unavailable options and preserves Core order for %s",
    (filter, ids) => {
      expect(
        versions(playback, filter).map((option) => option.optionId),
      ).toEqual(ids);
      expect(versions(playback)).toBe(playback.alternativeOptions);
    },
  );
});
