import { useState } from "react";
import type { SubtitleTrack } from "../../api/types.ts";
import { CheckIcon, LayersIcon, PlusIcon, XIcon } from "../../ui/Icons.tsx";
import { MinusIcon } from "../../ui/PlayerIcons.tsx";
import { PopoverScrollBody } from "./PopoverScrollBody.tsx";

export interface BrowserAudioTrack {
  id: string;
  label: string;
  language: string;
  enabled: boolean;
}

export interface TrackPickerPopoverProps {
  subtitles: SubtitleTrack[];
  selectedSubtitleId: string;
  onSelectSubtitle: (trackId: string) => void;
  assStyling: boolean;
  onToggleAssStyling: (enabled: boolean) => void;
  subtitleDelay: number;
  onChangeSubtitleDelay: (delay: number) => void;
  audioTracks: BrowserAudioTrack[];
  onSelectAudioTrack: (id: string) => void;
  audioSummary?: string;
  onOpenVersions: () => void;
  onClose: () => void;
}

export function TrackPickerPopover({
  subtitles,
  selectedSubtitleId,
  onSelectSubtitle,
  assStyling,
  onToggleAssStyling,
  subtitleDelay,
  onChangeSubtitleDelay,
  audioTracks,
  onSelectAudioTrack,
  audioSummary,
  onOpenVersions,
  onClose,
}: TrackPickerPopoverProps) {
  const [tab, setTab] = useState<"subtitles" | "audio">("subtitles");

  return (
    <div
      className="player-popover track-popover"
      role="dialog"
      aria-label="Audio and Subtitles"
      data-testid="track-picker-popover"
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="player-popover-header">
        <div className="player-popover-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "subtitles"}
            className={`player-popover-tab${tab === "subtitles" ? " active" : ""}`}
            onClick={() => setTab("subtitles")}
          >
            Subtitles
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "audio"}
            className={`player-popover-tab${tab === "audio" ? " active" : ""}`}
            onClick={() => setTab("audio")}
          >
            Audio
          </button>
        </div>
        <button
          type="button"
          className="hud-icon-btn hud-icon-btn-sm"
          aria-label="Close tracks"
          onClick={onClose}
        >
          <XIcon size={15} />
        </button>
      </div>

      {tab === "subtitles" ? (
        <PopoverScrollBody contentKey={`subtitles-${subtitles.length}`}>
          <div className="popover-list">
            <button
              type="button"
              data-testid="subtitle-option-off"
              className={`popover-item${selectedSubtitleId === "" ? " active" : ""}`}
              onClick={() => onSelectSubtitle("")}
            >
              <span>Off</span>
              {selectedSubtitleId === "" && <CheckIcon size={15} />}
            </button>
            {subtitles.map((track) => {
              const active = track.trackId === selectedSubtitleId;
              const displayLabel = track.label || track.language || "Subtitle";
              const hasSdhInLabel = /\((?:cc|sdh)\)|\bsdh\b/i.test(displayLabel);
              const tags = [
                track.language?.toUpperCase(),
                (track.format || "text").toUpperCase(),
                track.forced ? "Forced" : "",
                track.hearingImpaired && !hasSdhInLabel ? "SDH" : "",
              ]
                .filter(Boolean)
                .join(" · ");
              return (
                <button
                  key={track.trackId}
                  type="button"
                  data-testid="subtitle-option-item"
                  className={`popover-item${active ? " active" : ""}`}
                  onClick={() => onSelectSubtitle(track.trackId)}
                >
                  <span className="popover-item-stack">
                    <span>{displayLabel}</span>
                    {tags && <span className="popover-item-meta">{tags}</span>}
                  </span>
                  {active && <CheckIcon size={15} />}
                </button>
              );
            })}
          </div>

          <div className="popover-divider" />

          <label className="popover-toggle-row">
            <span>Original ASS styling</span>
            <input
              type="checkbox"
              className="cinema-switch"
              data-testid="ass-styling-toggle"
              checked={assStyling}
              onChange={(e) => onToggleAssStyling(e.target.checked)}
            />
          </label>

          <div className="popover-stepper-row">
            <span>Subtitle delay</span>
            <div className="popover-stepper">
              <button
                type="button"
                className="stepper-btn"
                aria-label="Decrease subtitle delay"
                onClick={() =>
                  onChangeSubtitleDelay(
                    Math.round((subtitleDelay - 0.5) * 10) / 10,
                  )
                }
              >
                <MinusIcon size={13} />
              </button>
              <button
                type="button"
                className="stepper-value tabular"
                title="Reset delay"
                onClick={() => onChangeSubtitleDelay(0)}
              >
                {subtitleDelay > 0 ? `+${subtitleDelay.toFixed(1)}s` : `${subtitleDelay.toFixed(1)}s`}
              </button>
              <button
                type="button"
                className="stepper-btn"
                aria-label="Increase subtitle delay"
                onClick={() =>
                  onChangeSubtitleDelay(
                    Math.round((subtitleDelay + 0.5) * 10) / 10,
                  )
                }
              >
                <PlusIcon size={13} />
              </button>
            </div>
          </div>
        </PopoverScrollBody>
      ) : (
        <PopoverScrollBody contentKey={`audio-${audioTracks.length}`}>
          {audioTracks.length > 0 ? (
            <div className="popover-list">
              {audioTracks.map((track) => {
                const displayLabel =
                  track.label || track.language || "Audio Track";
                const showLanguageMeta = Boolean(
                  track.language &&
                    displayLabel.trim().toLowerCase() !==
                      track.language.trim().toLowerCase(),
                );
                return (
                  <button
                    key={track.id}
                    type="button"
                    className={`popover-item${track.enabled ? " active" : ""}`}
                    onClick={() => onSelectAudioTrack(track.id)}
                  >
                    <span className="popover-item-stack">
                      <span>{displayLabel}</span>
                      {showLanguageMeta && (
                        <span className="popover-item-meta">
                          {track.language.toUpperCase()}
                        </span>
                      )}
                    </span>
                    {track.enabled && <CheckIcon size={15} />}
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="popover-empty">
              <p className="muted">
                {audioSummary
                  ? `Active audio: ${audioSummary}`
                  : "Single audio track in this stream."}
              </p>
              <button
                type="button"
                className="action-pill action-pill-secondary action-pill-sm"
                onClick={() => {
                  onClose();
                  onOpenVersions();
                }}
              >
                <LayersIcon size={14} />
                <span>Choose another version</span>
              </button>
            </div>
          )}
        </PopoverScrollBody>
      )}
    </div>
  );
}
