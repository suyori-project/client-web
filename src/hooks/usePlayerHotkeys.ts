import { useEffect } from "react";
import type { ResolvePlaybackResponse } from "../api/types.ts";
import {
  findActiveSegment,
  seekPastSegment,
} from "../components/SkipSegment.tsx";
import type { ActivePopover } from "../components/player/PlayerHudOverlay.tsx";
import type { PlaybackEngine } from "../player/engine/types.ts";

const NON_TEXT_INPUT_TYPES = new Set([
  "range",
  "checkbox",
  "radio",
  "button",
  "submit",
  "reset",
]);

const RANGE_NATIVE_KEYS = new Set([
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

export interface UsePlayerHotkeysOptions {
  engine: PlaybackEngine;
  playback: ResolvePlaybackResponse | null;
  currentTime: number;
  canSeek?: () => boolean;
  following: boolean;
  volume: number;
  muted: boolean;
  modalOpen: boolean;
  activePopover: ActivePopover;
  showStats: boolean;
  onTogglePlay: () => void;
  onSkipBy: (delta: number) => void;
  onChangeVolume: (volume: number) => void;
  onToggleMute: () => void;
  onToggleFullscreen: () => void;
  onToggleSubtitles: () => void;
  onOpenVersions: () => void;
  onToggleStats: () => void;
  onClosePopover: () => void;
  onCloseStats: () => void;
  onBack?: () => void;
  onRevealHud: () => void;
}

export function usePlayerHotkeys({
  engine,
  playback,
  currentTime,
  canSeek,
  following,
  volume,
  muted,
  modalOpen,
  activePopover,
  showStats,
  onTogglePlay,
  onSkipBy,
  onChangeVolume,
  onToggleMute,
  onToggleFullscreen,
  onToggleSubtitles,
  onOpenVersions,
  onToggleStats,
  onClosePopover,
  onCloseStats,
  onBack,
  onRevealHud,
}: UsePlayerHotkeysOptions) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        modalOpen ||
        document.querySelector('[role="dialog"][aria-modal="true"]')
      ) {
        return;
      }

      const target = event.target as HTMLElement | null;
      const key = event.key;
      const lower = key.toLowerCase();

      // Handle Escape before text-input suppression so focused popover inputs
      // (Watch Together room code, sliders, switches) still close cleanly.
      if (key === "Escape") {
        if (activePopover) {
          event.preventDefault();
          event.stopPropagation();
          event.stopImmediatePropagation();
          if (typeof target?.blur === "function") target.blur();
          onClosePopover();
        } else if (showStats) {
          event.preventDefault();
          event.stopPropagation();
          event.stopImmediatePropagation();
          onCloseStats();
        } else if (document.fullscreenElement) {
          event.preventDefault();
          event.stopPropagation();
          event.stopImmediatePropagation();
          void document.exitFullscreen?.().catch(() => {});
        } else if (onBack) {
          event.preventDefault();
          onBack();
        }
        return;
      }

      const hasModifier = event.ctrlKey || event.metaKey || event.altKey;
      const isStatsChord =
        (event.ctrlKey || event.metaKey) && event.shiftKey && lower === "d";
      if (isStatsChord) {
        event.preventDefault();
        onToggleStats();
        return;
      }
      if (hasModifier) return;

      const tag = target?.tagName;
      const inputType =
        tag === "INPUT"
          ? ((target as HTMLInputElement).type || "text").toLowerCase()
          : "";
      const isTextEntry =
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        Boolean(target?.isContentEditable) ||
        (tag === "INPUT" && !NON_TEXT_INPUT_TYPES.has(inputType));
      if (isTextEntry) return;

      if (tag === "INPUT" && inputType === "range" && RANGE_NATIVE_KEYS.has(key)) {
        return;
      }
      if (
        tag === "INPUT" &&
        (inputType === "checkbox" || inputType === "radio") &&
        key === " "
      ) {
        return;
      }

      const onInteractive =
        typeof target?.closest === "function" &&
        Boolean(
          target.closest(
            "button, a, [role='button'], [role='menuitem'], [role='tab']",
          ),
        );
      if (key === " " && onInteractive) return;

      if (key === " " || lower === "k") {
        event.preventDefault();
        onTogglePlay();
      } else if (key === "ArrowLeft" || lower === "j") {
        event.preventDefault();
        onSkipBy(event.shiftKey ? -30 : -10);
      } else if (key === "ArrowRight" || lower === "l") {
        event.preventDefault();
        onSkipBy(event.shiftKey ? 30 : 10);
      } else if (key === "ArrowUp") {
        event.preventDefault();
        onChangeVolume((muted ? 0 : volume) + 0.05);
      } else if (key === "ArrowDown") {
        event.preventDefault();
        onChangeVolume((muted ? 0 : volume) - 0.05);
      } else if (lower === "m") {
        event.preventDefault();
        onToggleMute();
      } else if (lower === "f") {
        event.preventDefault();
        onToggleFullscreen();
      } else if (lower === "c") {
        event.preventDefault();
        onToggleSubtitles();
      } else if (lower === "s") {
        const seg = findActiveSegment(playback?.segments, currentTime);
        const canSkip = canSeek
          ? canSeek()
          : engine.duration > 0 && (engine.kind !== "webgpu" || engine.ready);
        if (seg && !following && canSkip) {
          event.preventDefault();
          seekPastSegment(engine, seg);
          onRevealHud();
        }
      } else if (lower === "v") {
        event.preventDefault();
        onOpenVersions();
      } else if (lower === "i") {
        event.preventDefault();
        onToggleStats();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    modalOpen,
    engine,
    playback,
    currentTime,
    canSeek,
    following,
    volume,
    muted,
    activePopover,
    showStats,
    onTogglePlay,
    onSkipBy,
    onChangeVolume,
    onToggleMute,
    onToggleFullscreen,
    onToggleSubtitles,
    onOpenVersions,
    onToggleStats,
    onClosePopover,
    onCloseStats,
    onBack,
    onRevealHud,
  ]);
}
