import type { RankedStreamOption } from "../../api/types.ts";
import { BadgePill, type BadgeTone } from "../../ui/ActionPill.tsx";
import {
  CloudDownloadIcon,
  HardDriveIcon,
  PlayIcon,
  ZapIcon,
} from "../../ui/Icons.tsx";
import { formatBitrate, formatFileSize } from "../../ui/mediaHelpers.ts";

export interface StreamRowProps {
  option: RankedStreamOption;
  selected?: boolean;
  onSelect: (option: RankedStreamOption) => void;
}

function hdrLabel(option: RankedStreamOption): { text: string; tone: BadgeTone } | null {
  switch (option.hdrProfile) {
    case "HDR_PROFILE_DOLBY_VISION":
      return {
        text:
          option.dolbyVisionProfile === "DOLBY_VISION_PROFILE_DV_HDR10"
            ? "DV P8.1"
            : "DV",
        tone: "dv",
      };
    case "HDR_PROFILE_HDR10_PLUS":
      return { text: "HDR10+", tone: "hdr" };
    case "HDR_PROFILE_HDR10":
      return { text: "HDR10", tone: "hdr" };
    case "HDR_PROFILE_HLG":
      return { text: "HLG", tone: "hdr" };
    default:
      return null;
  }
}

export function StreamRow({ option, selected = false, onSelect }: StreamRowProps) {
  const isCached =
    option.availability === "AVAILABILITY_STATE_INSTANT_CACHED" ||
    option.availability === "AVAILABILITY_STATE_ON_DEMAND_STREAMABLE";
  const isUncached =
    option.availability === "AVAILABILITY_STATE_UNCACHED_DOWNLOAD_REQUIRED";

  const resLabel = option.height ? `${option.height}p` : "";
  const resTone: BadgeTone =
    (option.height ?? 0) >= 2160
      ? "4k"
      : (option.height ?? 0) >= 1080
        ? "1080p"
        : "neutral";

  const hdr = hdrLabel(option);
  const isRemux =
    option.sourceTier?.toLowerCase() === "remux" ||
    option.predictedMode === "DELIVERY_MODE_LOSSLESS_REMUX";
  const hasAss = (option.badges ?? []).some((b) =>
    b.toLowerCase().includes("ass"),
  );

  const specParts = [
    option.sourceTier && !(isRemux && option.sourceTier.toLowerCase() === "remux")
      ? option.sourceTier.toUpperCase()
      : "",
    option.videoCodec
      ? `${option.videoCodec.toUpperCase()}${option.bitDepth ? ` ${option.bitDepth}-bit` : ""}`
      : "",
    option.audioCodec
      ? `${option.audioCodec.toUpperCase()}${option.audioChannels ? ` ${option.audioChannels === 6 ? "5.1" : option.audioChannels === 8 ? "7.1" : `${option.audioChannels}.0`}` : ""}`
      : "",
    (option.audioLanguages?.length ?? 0) > 0
      ? `${option.audioLanguages!.slice(0, 3).map((l) => l.toUpperCase()).join(", ")} audio`
      : "",
    (option.subtitleLanguages?.length ?? 0) > 0
      ? `${option.subtitleLanguages!.slice(0, 3).map((l) => l.toUpperCase()).join(", ")} subs`
      : "",
  ].filter(Boolean);

  const sizeText = option.isSeasonPack && option.perEpisodeSizeBytes
    ? `${formatFileSize(option.perEpisodeSizeBytes)} / ep`
    : formatFileSize(option.sizeBytes);
  const bitrateText = formatBitrate(option.bitrateKbps);
  const metrics = [sizeText, bitrateText].filter(Boolean).join(" · ");

  return (
    <button
      type="button"
      className={`stream-row${selected ? " selected" : ""}`}
      data-testid="stream-option-row"
      onClick={() => onSelect(option)}
    >
      <span className="stream-row-play" aria-hidden="true">
        {isUncached ? <CloudDownloadIcon size={16} /> : <PlayIcon size={15} />}
      </span>

      <span className="stream-row-content">
        <span className="stream-row-badges">
          {resLabel && <BadgePill tone={resTone}>{resLabel}</BadgePill>}
          {isCached && (
            <BadgePill tone="cached">
              <ZapIcon size={11} />
              <span>Cached</span>
            </BadgePill>
          )}
          {isUncached && (
            <BadgePill tone="neutral">
              <CloudDownloadIcon size={11} />
              <span>Cache &amp; Play</span>
            </BadgePill>
          )}
          {option.releaseGroup && (
            <BadgePill tone="neutral">{option.releaseGroup}</BadgePill>
          )}
          {isRemux && <BadgePill tone="remux">REMUX</BadgePill>}
          {hdr && <BadgePill tone={hdr.tone}>{hdr.text}</BadgePill>}
          {hasAss && <BadgePill tone="ass">ASS</BadgePill>}
          {option.dualAudio && (
            <BadgePill tone="dual-audio">Dual Audio</BadgePill>
          )}
          {option.revisionTag && (
            <BadgePill tone="neutral">{option.revisionTag}</BadgePill>
          )}
          {selected && <BadgePill tone="accent">Playing</BadgePill>}
        </span>

        {specParts.length > 0 && (
          <span className="stream-row-specs">{specParts.join(" · ")}</span>
        )}

        {metrics && (
          <span className="stream-row-metrics tabular">
            <HardDriveIcon size={13} />
            <span>{metrics}</span>
          </span>
        )}

        <span className="stream-row-filename">{option.releaseTitle}</span>
      </span>
    </button>
  );
}
