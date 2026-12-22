import { useEffect, type RefObject } from "react";
import type { ResolvePlaybackResponse } from "../api/types.ts";
import {
  findActiveSegment,
  seekPastSegment,
} from "../components/SkipSegment.tsx";
import type { ActivePopover } from "../components/player/PlayerHudOverlay.tsx";

export interface UsePlayerHotkeysOptions {
  videoRef: RefObject<HTMLVideoElement | null>;
  playback: ResolvePlaybackResponse | null;
  currentTime: number;
  following: boolean;
  volume: number;
  muted: boolean;
  versionsOpen: boolean;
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
  videoRef,
  playback,
  currentTime,
  following,
  volume,
  muted,
  versionsOpen,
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
      if (versionsOpen) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      const key = event.key;
      const lower = key.toLowerCase();
      const hasModifier = event.ctrlKey || event.metaKey || event.altKey;
      const isStatsChord =
        (event.ctrlKey || event.metaKey) && event.shiftKey && lower === "d";

      if (isStatsChord) {
        event.preventDefault();
        onToggleStats();
        return;
      }
      if (hasModifier) return;

      const onInteractive =
        typeof target?.closest === "function" &&
        Boolean(
          target.closest(
            "button, a, [role='button'], [role='menuitem'], [role='tab']",
          ),
        );

      if (key === " " && onInteractive) {
        return;
      }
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
        if (seg && videoRef.current && !following) {
          event.preventDefault();
          seekPastSegment(videoRef.current, seg);
          onRevealHud();
        }
      } else if (lower === "v") {
        event.preventDefault();
        onOpenVersions();
      } else if (lower === "i") {
        event.preventDefault();
        onToggleStats();
      } else if (key === "Escape") {
        if (activePopover) {
          event.preventDefault();
          event.stopPropagation();
          event.stopImmediatePropagation();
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
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    versionsOpen,
    videoRef,
    playback,
    currentTime,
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
