import { PlusIcon, XIcon } from "../../ui/Icons.tsx";
import { ActivityIcon, MinusIcon, UsersIcon } from "../../ui/PlayerIcons.tsx";
import {
  SHADER_PRESETS,
  type ShaderPresetId,
} from "../../player/webgpu/types.ts";
import { PopoverScrollBody } from "./PopoverScrollBody.tsx";

const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;

export interface PlayerSettingsMenuProps {
  playbackRate: number;
  onChangePlaybackRate: (rate: number) => void;
  autoNext: boolean;
  onToggleAutoNext: (enabled: boolean) => void;
  autoSkipIntro: boolean;
  onToggleAutoSkipIntro: (enabled: boolean) => void;
  autoSkipOutro: boolean;
  onToggleAutoSkipOutro: (enabled: boolean) => void;
  assStyling: boolean;
  onToggleAssStyling: (enabled: boolean) => void;
  subtitleDelay: number;
  onChangeSubtitleDelay: (delay: number) => void;
  webgpuActive?: boolean;
  shaderPreset?: ShaderPresetId;
  shaderLoading?: boolean;
  onChangeShaderPreset?: (preset: ShaderPresetId) => void;
  hdrDisplaySupported?: boolean;
  hdrOutput?: boolean;
  onToggleHdrOutput?: (enabled: boolean) => void;
  showStats: boolean;
  watchTogetherDisabled?: boolean;
  onToggleStats: () => void;
  onOpenWatchTogether: () => void;
  onClose: () => void;
}

export function PlayerSettingsMenu({
  playbackRate,
  onChangePlaybackRate,
  autoNext,
  onToggleAutoNext,
  autoSkipIntro,
  onToggleAutoSkipIntro,
  autoSkipOutro,
  onToggleAutoSkipOutro,
  assStyling,
  onToggleAssStyling,
  subtitleDelay,
  onChangeSubtitleDelay,
  webgpuActive = false,
  shaderPreset = "off",
  shaderLoading = false,
  onChangeShaderPreset,
  hdrDisplaySupported = false,
  hdrOutput = true,
  onToggleHdrOutput,
  showStats,
  watchTogetherDisabled = false,
  onToggleStats,
  onOpenWatchTogether,
  onClose,
}: PlayerSettingsMenuProps) {
  return (
    <div
      className="player-popover settings-popover"
      role="dialog"
      aria-label="Playback settings"
      data-testid="player-settings-menu"
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="player-popover-header">
        <span className="player-popover-title">Playback settings</span>
        <button
          type="button"
          className="hud-icon-btn hud-icon-btn-sm"
          aria-label="Close settings"
          onClick={onClose}
        >
          <XIcon size={15} />
        </button>
      </div>

      <PopoverScrollBody contentKey={webgpuActive ? "webgpu" : "html5"}>
        <div className="popover-group">
          <span className="popover-label">Playback speed</span>
          <div className="speed-grid" role="group" aria-label="Playback speed">
            {SPEED_OPTIONS.map((rate) => (
              <button
                key={rate}
                type="button"
                className={`speed-pill tabular${playbackRate === rate ? " active" : ""}`}
                aria-pressed={playbackRate === rate}
                onClick={() => onChangePlaybackRate(rate)}
              >
                {rate === 1 ? "1×" : `${rate}×`}
              </button>
            ))}
          </div>
        </div>

        {webgpuActive && onChangeShaderPreset && (
          <>
            <div className="popover-divider" />

            <div className="popover-group">
              <div className="popover-label-row">
                <label className="popover-label" htmlFor="player-shader-select">
                  Picture enhancement
                </label>
                {shaderLoading && (
                  <span className="popover-item-state">Applying…</span>
                )}
              </div>
              <select
                id="player-shader-select"
                className="popover-select"
                data-testid="shader-preset-select"
                value={shaderPreset}
                onChange={(e) =>
                  onChangeShaderPreset(e.currentTarget.value as ShaderPresetId)
                }
              >
                {SHADER_PRESETS.map((preset) => (
                  <option key={preset.id} value={preset.id}>
                    {preset.label}
                  </option>
                ))}
              </select>
            </div>

            {hdrDisplaySupported && onToggleHdrOutput && (
              <label className="popover-toggle-row">
                <span>HDR output</span>
                <input
                  type="checkbox"
                  className="cinema-switch"
                  data-testid="hdr-output-toggle"
                  checked={hdrOutput}
                  onChange={(e) => onToggleHdrOutput(e.target.checked)}
                />
              </label>
            )}
          </>
        )}

        <div className="popover-divider" />

        <label className="popover-toggle-row">
          <span>Auto-play next episode</span>
          <input
            type="checkbox"
            className="cinema-switch"
            checked={autoNext}
            onChange={(e) => onToggleAutoNext(e.target.checked)}
          />
        </label>

        <label className="popover-toggle-row">
          <span>Auto-skip intro</span>
          <input
            type="checkbox"
            className="cinema-switch"
            checked={autoSkipIntro}
            onChange={(e) => onToggleAutoSkipIntro(e.target.checked)}
          />
        </label>

        <label className="popover-toggle-row">
          <span>Auto-skip outro</span>
          <input
            type="checkbox"
            className="cinema-switch"
            checked={autoSkipOutro}
            onChange={(e) => onToggleAutoSkipOutro(e.target.checked)}
          />
        </label>

        <div className="popover-divider" />

        <label className="popover-toggle-row">
          <span>Original ASS styling</span>
          <input
            type="checkbox"
            className="cinema-switch"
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
              {subtitleDelay > 0
                ? `+${subtitleDelay.toFixed(1)}s`
                : `${subtitleDelay.toFixed(1)}s`}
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

        <div className="popover-divider" />

        <button
          type="button"
          className="popover-item hud-mobile-only"
          data-testid="settings-watch-together"
          disabled={watchTogetherDisabled}
          onClick={onOpenWatchTogether}
        >
          <span className="popover-item-inline">
            <UsersIcon size={15} />
            <span>Watch Together</span>
          </span>
        </button>

        <button
          type="button"
          className={`popover-item${showStats ? " active" : ""}`}
          data-testid="toggle-stats-for-nerds"
          onClick={() => {
            onToggleStats();
            onClose();
          }}
        >
          <span className="popover-item-inline">
            <ActivityIcon size={15} />
            <span>Stats for Nerds</span>
          </span>
          <span className="popover-item-state">{showStats ? "On" : "Off"}</span>
        </button>
      </PopoverScrollBody>
    </div>
  );
}
