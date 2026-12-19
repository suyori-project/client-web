import type {
  RankedStreamOption,
  ResolvePlaybackResponse,
} from "../api/types.ts";

export const quickFilters = [
  { id: "direct", label: "Direct play" },
  { id: "sdr", label: "SDR" },
  { id: "stereo", label: "Stereo / AAC" },
  { id: "dual", label: "Dual audio" },
  { id: "hide-remux", label: "Hide remux" },
] as const;
export type QuickFilter = (typeof quickFilters)[number]["id"];

function matches(
  filter: QuickFilter,
  option: RankedStreamOption,
  playback: ResolvePlaybackResponse,
) {
  if (
    !option.optionId ||
    option.availability === "AVAILABILITY_STATE_UNAVAILABLE"
  )
    return false;
  const current =
    option.optionId === playback.selectedOptionId
      ? playback.primaryStream
      : undefined;
  const mode = current?.deliveryMode ?? option.predictedMode;
  switch (filter) {
    case "direct":
      return (
        mode === "DELIVERY_MODE_DIRECT_STREAM" ||
        mode === "DELIVERY_MODE_DIRECT_REDIRECT"
      );
    case "sdr":
      return (current?.hdrProfile ?? option.hdrProfile) === "HDR_PROFILE_SDR";
    case "stereo":
      return (
        option.audioChannels === 2 ||
        (current?.audioCodec ?? option.audioCodec)?.toLowerCase() === "aac"
      );
    case "dual":
      return option.dualAudio === true;
    case "hide-remux":
      return mode !== "DELIVERY_MODE_LOSSLESS_REMUX";
  }
}

// Preserve Core's ranking within each subset. Opaque IDs are the only
// values sent back to ResolvePlayback, never a URL or a display label.
export function versions(
  playback: ResolvePlaybackResponse,
  filter?: QuickFilter,
) {
  const all = playback.alternativeOptions ?? playback.fallbackOptions ?? [];
  return filter
    ? all.filter((option) => matches(filter, option, playback))
    : all;
}
