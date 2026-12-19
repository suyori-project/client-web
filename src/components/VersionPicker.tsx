import { useId, useState } from "react";
import type {
  RankedStreamOption,
  ResolvePlaybackResponse,
} from "../api/types.ts";
import {
  quickFilters,
  versions,
  type QuickFilter,
} from "../player/quickFilters.ts";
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
  const [filter, setFilter] = useState<QuickFilter>();
  const all = versions(playback);
  if (!all.length) return null;
  const options = versions(playback, filter);
  function toggle(next: QuickFilter) {
    if (filter === next) {
      setFilter(undefined);
      return;
    }
    setFilter(next);
    const choices = versions(playback, next);
    if (
      choices[0] &&
      !choices.some((o) => o.optionId === playback.selectedOptionId)
    ) {
      onChoose(choices[0].optionId);
    }
  }
  return (
    <div className="version-picker">
      <div className="button-row">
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
        {(all.length > 1 || filter) && (
          <div
            role="group"
            aria-label="Quick filters"
            className="button-row quick-filters"
          >
            {quickFilters.map(({ id, label }) => (
              <button
                key={id}
                type="button"
                data-testid={`quick-${id}`}
                aria-pressed={filter === id}
                className="btn btn-sm btn-ghost"
                disabled={disabled}
                onClick={() => toggle(id)}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </div>
      {filter && !options.length && (
        <p className="muted" role="status">
          No matching version. Select the filter again to show all versions.
        </p>
      )}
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
