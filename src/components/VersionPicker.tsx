import { useId, useState } from "react";
import type {
  RankedStreamOption,
  ResolvePlaybackResponse,
} from "../api/types.ts";
import { sanitizeMediaErrorMessage as safe } from "../player/videoError.ts";

interface PickerProps {
  playback: ResolvePlaybackResponse;
  disabled: boolean;
  onChoose: (optionId: string) => void;
}

function versionDetails(option: RankedStreamOption) {
  const technical = [
    option.height && `${option.height}p`,
    safe(option.videoCodec).toUpperCase(),
    safe(option.audioCodec).toUpperCase(),
    option.audioChannels && `${option.audioChannels} ch`,
    option.dualAudio && "Dual audio",
    safe(option.hdrProfile).replace("HDR_PROFILE_", "").replaceAll("_", " "),
  ];
  return technical.filter(Boolean).join(" · ");
}

export function VersionPicker({ playback, disabled, onChoose }: PickerProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const options = playback.alternativeOptions ?? playback.fallbackOptions ?? [];
  if (!options.length) return null;
  return (
    <div className="version-picker">
      <button
        type="button"
        className="btn btn-secondary btn-sm"
        data-testid="version-picker"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        Versions ({options.length})
      </button>
      {open && (
        <section
          id={id}
          className="version-drawer"
          aria-label="Available versions"
        >
          {options.map((option, index) => {
            const selected = option.optionId === playback.selectedOptionId;
            const attributes = [
              ...(option.badges ?? []).map(safe),
              safe(
                selected
                  ? playback.primaryStream?.deliveryMode
                  : option.predictedMode,
              )
                .replace("DELIVERY_MODE_", "")
                .replaceAll("_", " "),
            ].filter(Boolean);
            return (
              <button
                key={option.optionId}
                type="button"
                className="version-option"
                data-testid="version-option"
                aria-pressed={selected}
                disabled={disabled || selected || !option.optionId}
                onClick={() => onChoose(option.optionId)}
              >
                <strong>
                  {safe(option.releaseTitle) || `Version ${index + 1}`}
                </strong>
                <span>{versionDetails(option)}</span>
                <span className="button-row">
                  {selected && <span className="pill pill-info">Playing</span>}
                  {Array.from(new Set(attributes)).map((value) => (
                    <span key={value} className="pill">
                      {value}
                    </span>
                  ))}
                </span>
              </button>
            );
          })}
        </section>
      )}
    </div>
  );
}
