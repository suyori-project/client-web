import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";

export interface SeekGestureFeedback {
  side: "left" | "right";
  totalSeconds: number;
  seq: number;
}

export interface CenterPulseFeedback {
  kind: "play" | "pause";
  seq: number;
}

export interface UseStageGesturesOptions {
  modalOpen: boolean;
  hasActivePopover: boolean;
  playing: boolean;
  canTogglePlay: () => boolean;
  canSeek: () => boolean;
  onClosePopover: () => void;
  onToggleHud: () => void;
  onRevealHud: () => void;
  onTogglePlay: () => void;
  onSeekBy: (deltaSeconds: number) => void;
  onToggleFullscreen: () => void;
}

type TapZone = "left" | "center" | "right";

const TOUCH_DOUBLE_TAP_MS = 260;
const TOUCH_COMBO_WINDOW_MS = 650;
const MOUSE_DOUBLE_CLICK_MS = 220;
const PULSE_DURATION_MS = 550;
const MAX_TAP_DRAG_PX = 18;
const MAX_TOUCH_DOUBLE_TAP_DIST_PX = 72;
const MAX_MOUSE_DOUBLE_CLICK_DIST_PX = 16;

const INTERACTIVE_SELECTOR = [
  "button",
  "input",
  "select",
  "textarea",
  "a",
  "[role='dialog']",
  "[role='menu']",
  ".cinema-hud-top",
  ".cinema-hud-bottom",
  ".cinema-center-transport",
  ".skip-segment-pill",
  ".up-next-card",
  ".cinema-tap-to-play",
  ".cinema-cache-pill",
  ".cinema-recovery-overlay",
  ".stats-popover",
  ".player-popover",
].join(", ");

function isInteractiveTarget(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest(INTERACTIVE_SELECTOR));
}

function detectInitialCoarsePointer(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  try {
    return window.matchMedia("(pointer: coarse)").matches;
  } catch {
    return false;
  }
}

function isTouchPointer(pointerType: string): boolean {
  return pointerType === "touch" || pointerType === "pen";
}

function resolveTapZone(
  stage: HTMLElement,
  clientX: number,
): TapZone {
  const rect = stage.getBoundingClientRect();
  if (!rect.width) return "center";
  const relX = (clientX - rect.left) / rect.width;
  if (relX < 0.33) return "left";
  if (relX > 0.67) return "right";
  return "center";
}

/**
 * Pointer-type-aware stage gesture controller.
 * - Touch/pen single tap: toggles HUD visibility only (never pauses video).
 * - Touch/pen double-tap left/right 33%: seeks ±10s with combo stacking and
 *   translucent zone ripple feedback without pausing or toggling HUD.
 * - Touch/pen double-tap center 34%: toggles play/pause cleanly.
 * - Mouse single click (220ms disambiguated): toggles play/pause with center pulse.
 * - Mouse double click: toggles fullscreen without flashing pause.
 */
export function useStageGestures({
  modalOpen,
  hasActivePopover,
  playing,
  canTogglePlay,
  canSeek,
  onClosePopover,
  onToggleHud,
  onRevealHud,
  onTogglePlay,
  onSeekBy,
  onToggleFullscreen,
}: UseStageGesturesOptions) {
  const [coarsePointer, setCoarsePointer] = useState(detectInitialCoarsePointer);
  const [seekFeedback, setSeekFeedback] = useState<SeekGestureFeedback | null>(null);
  const [centerPulse, setCenterPulse] = useState<CenterPulseFeedback | null>(null);

  const downRef = useRef<{
    pointerId: number;
    pointerType: string;
    x: number;
    y: number;
  } | null>(null);
  const lastTouchTapRef = useRef<{
    time: number;
    x: number;
    y: number;
    zone: TapZone;
  } | null>(null);
  const lastMouseClickRef = useRef<{
    time: number;
    x: number;
    y: number;
  } | null>(null);
  const activeComboRef = useRef<{
    side: "left" | "right";
    totalSeconds: number;
    expiresAt: number;
  } | null>(null);
  const singleTapTimerRef = useRef<number | undefined>(undefined);
  const comboTimerRef = useRef<number | undefined>(undefined);
  const pulseTimerRef = useRef<number | undefined>(undefined);
  const seqRef = useRef(0);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mq = window.matchMedia("(pointer: coarse)");
    const onChange = (ev: MediaQueryListEvent) => setCoarsePointer(ev.matches);
    setCoarsePointer(mq.matches);
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, []);

  useEffect(() => {
    return () => {
      window.clearTimeout(singleTapTimerRef.current);
      window.clearTimeout(comboTimerRef.current);
      window.clearTimeout(pulseTimerRef.current);
    };
  }, []);

  const clearSingleTapTimer = useCallback(() => {
    if (singleTapTimerRef.current !== undefined) {
      window.clearTimeout(singleTapTimerRef.current);
      singleTapTimerRef.current = undefined;
    }
  }, []);

  const triggerSeekCombo = useCallback(
    (side: "left" | "right", delta: number, nextTotal: number) => {
      onSeekBy(delta);
      const now = Date.now();
      activeComboRef.current = {
        side,
        totalSeconds: nextTotal,
        expiresAt: now + TOUCH_COMBO_WINDOW_MS,
      };
      setSeekFeedback({
        side,
        totalSeconds: nextTotal,
        seq: ++seqRef.current,
      });
      window.clearTimeout(comboTimerRef.current);
      comboTimerRef.current = window.setTimeout(() => {
        activeComboRef.current = null;
        setSeekFeedback(null);
      }, TOUCH_COMBO_WINDOW_MS);
    },
    [onSeekBy],
  );

  const triggerCenterPulse = useCallback((kind: "play" | "pause") => {
    setCenterPulse({ kind, seq: ++seqRef.current });
    window.clearTimeout(pulseTimerRef.current);
    pulseTimerRef.current = window.setTimeout(() => {
      setCenterPulse(null);
    }, PULSE_DURATION_MS);
  }, []);

  const onPointerDown = useCallback(
    (e: PointerEvent<HTMLElement>) => {
      const pType = e.pointerType || "mouse";
      if (isTouchPointer(pType)) {
        setCoarsePointer(true);
      } else if (pType === "mouse") {
        setCoarsePointer(false);
        if (e.button !== 0) return;
      }
      if (modalOpen || isInteractiveTarget(e.target)) {
        downRef.current = null;
        return;
      }
      downRef.current = {
        pointerId: e.pointerId,
        pointerType: pType,
        x: e.clientX,
        y: e.clientY,
      };
    },
    [modalOpen],
  );

  const onPointerUp = useCallback(
    (e: PointerEvent<HTMLElement>) => {
      const start = downRef.current;
      downRef.current = null;
      if (!start || start.pointerId !== e.pointerId) return;
      if (modalOpen || isInteractiveTarget(e.target)) return;

      const moved = Math.hypot(e.clientX - start.x, e.clientY - start.y);
      if (moved > MAX_TAP_DRAG_PX) return;

      if (hasActivePopover) {
        clearSingleTapTimer();
        lastTouchTapRef.current = null;
        lastMouseClickRef.current = null;
        onClosePopover();
        return;
      }

      const now = Date.now();
      const pType = e.pointerType || start.pointerType || "mouse";

      if (isTouchPointer(pType)) {
        const zone = resolveTapZone(e.currentTarget, e.clientX);
        const combo = activeComboRef.current;
        if (
          combo &&
          now < combo.expiresAt &&
          (zone === "left" || zone === "right") &&
          zone === combo.side
        ) {
          clearSingleTapTimer();
          lastTouchTapRef.current = null;
          if (canSeek()) {
            const delta = zone === "left" ? -10 : 10;
            triggerSeekCombo(zone, delta, combo.totalSeconds + delta);
          }
          return;
        }

        const prev = lastTouchTapRef.current;
        const isDoubleTap =
          prev !== null &&
          now - prev.time <= TOUCH_DOUBLE_TAP_MS &&
          prev.zone === zone &&
          Math.hypot(e.clientX - prev.x, e.clientY - prev.y) <=
            MAX_TOUCH_DOUBLE_TAP_DIST_PX;

        if (isDoubleTap) {
          clearSingleTapTimer();
          lastTouchTapRef.current = null;
          if (zone === "left" || zone === "right") {
            if (canSeek()) {
              const delta = zone === "left" ? -10 : 10;
              triggerSeekCombo(zone, delta, delta);
            }
          } else if (canTogglePlay()) {
            const nextKind = playing ? "pause" : "play";
            onTogglePlay();
            triggerCenterPulse(nextKind);
          }
          return;
        }

        lastTouchTapRef.current = { time: now, x: e.clientX, y: e.clientY, zone };
        clearSingleTapTimer();
        singleTapTimerRef.current = window.setTimeout(() => {
          singleTapTimerRef.current = undefined;
          lastTouchTapRef.current = null;
          onToggleHud();
        }, TOUCH_DOUBLE_TAP_MS);
        return;
      }

      // Desktop / fine-pointer mouse handling: disambiguate single-click from double-click.
      const prevMouse = lastMouseClickRef.current;
      const isDoubleClick =
        prevMouse !== null &&
        now - prevMouse.time <= MOUSE_DOUBLE_CLICK_MS &&
        Math.hypot(e.clientX - prevMouse.x, e.clientY - prevMouse.y) <=
          MAX_MOUSE_DOUBLE_CLICK_DIST_PX;

      if (isDoubleClick) {
        clearSingleTapTimer();
        lastMouseClickRef.current = null;
        onToggleFullscreen();
        return;
      }

      lastMouseClickRef.current = { time: now, x: e.clientX, y: e.clientY };
      clearSingleTapTimer();
      const pulseKind = playing ? "pause" : "play";
      singleTapTimerRef.current = window.setTimeout(() => {
        singleTapTimerRef.current = undefined;
        lastMouseClickRef.current = null;
        if (canTogglePlay()) {
          onTogglePlay();
          triggerCenterPulse(pulseKind);
        }
      }, MOUSE_DOUBLE_CLICK_MS);
    },
    [
      modalOpen,
      hasActivePopover,
      playing,
      canTogglePlay,
      canSeek,
      clearSingleTapTimer,
      onClosePopover,
      onToggleHud,
      onTogglePlay,
      onToggleFullscreen,
      triggerSeekCombo,
      triggerCenterPulse,
    ],
  );

  const onPointerCancel = useCallback(() => {
    downRef.current = null;
  }, []);

  const onPointerMove = useCallback(
    (e: PointerEvent<HTMLElement>) => {
      if (e.pointerType !== "touch") {
        onRevealHud();
      }
    },
    [onRevealHud],
  );

  return {
    coarsePointer,
    seekFeedback,
    centerPulse,
    stageGestureProps: {
      onPointerDown,
      onPointerUp,
      onPointerCancel,
      onPointerMove,
    },
  };
}
