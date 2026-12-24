import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

const HUD_AUTO_HIDE_MS = 2_800;

export function useHudVisibility(holdOpen: boolean) {
  const [hudVisible, setHudVisible] = useState(true);
  const timerRef = useRef<number | undefined>(undefined);

  const revealHud = useCallback(() => {
    setHudVisible(true);
    if (timerRef.current !== undefined) {
      window.clearTimeout(timerRef.current);
      timerRef.current = undefined;
    }
    if (!holdOpen) {
      timerRef.current = window.setTimeout(() => {
        setHudVisible(false);
      }, HUD_AUTO_HIDE_MS);
    }
  }, [holdOpen]);

  useEffect(() => {
    revealHud();
    return () => {
      if (timerRef.current !== undefined) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, [holdOpen, revealHud]);

  return { hudVisible, revealHud };
}

export function useFullscreen(
  stageRef: RefObject<HTMLElement | null>,
  revealHud: () => void,
) {
  const [fullscreen, setFullscreen] = useState(false);

  useEffect(() => {
    const onFs = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, []);

  const toggleFullscreen = useCallback(() => {
    const el = stageRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen?.().catch(() => {});
    } else {
      void el.requestFullscreen?.().catch(() => {});
    }
    revealHud();
  }, [stageRef, revealHud]);

  return { fullscreen, toggleFullscreen };
}
