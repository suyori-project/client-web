import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

const HUD_AUTO_HIDE_MS = 2_800;

export function useHudVisibility(holdOpen: boolean) {
  const [hudVisible, setHudVisible] = useState(true);
  const timerRef = useRef<number | undefined>(undefined);
  const hudVisibleRef = useRef(true);
  hudVisibleRef.current = hudVisible;

  const clearTimer = useCallback(() => {
    if (timerRef.current !== undefined) {
      window.clearTimeout(timerRef.current);
      timerRef.current = undefined;
    }
  }, []);

  const revealHud = useCallback(() => {
    setHudVisible(true);
    clearTimer();
    if (!holdOpen) {
      timerRef.current = window.setTimeout(() => {
        setHudVisible(false);
      }, HUD_AUTO_HIDE_MS);
    }
  }, [holdOpen, clearTimer]);

  const hideHud = useCallback(() => {
    if (holdOpen) return;
    clearTimer();
    setHudVisible(false);
  }, [holdOpen, clearTimer]);

  const toggleHud = useCallback(() => {
    if (hudVisibleRef.current && !holdOpen) {
      hideHud();
    } else {
      revealHud();
    }
  }, [holdOpen, hideHud, revealHud]);

  useEffect(() => {
    revealHud();
    return clearTimer;
  }, [holdOpen, revealHud, clearTimer]);

  return { hudVisible, revealHud, hideHud, toggleHud };
}

type OrientationWithLock = ScreenOrientation & {
  lock?: (orientation: string) => Promise<void>;
  unlock?: () => void;
};

function isCoarsePointerDevice(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  try {
    return window.matchMedia("(pointer: coarse)").matches;
  } catch {
    return false;
  }
}

function lockLandscapeIfMobile(): void {
  if (!isCoarsePointerDevice()) return;
  const orientation =
    typeof screen !== "undefined"
      ? (screen.orientation as OrientationWithLock | undefined)
      : undefined;
  void orientation?.lock?.("landscape")?.catch(() => {});
}

function unlockOrientation(): void {
  const orientation =
    typeof screen !== "undefined"
      ? (screen.orientation as OrientationWithLock | undefined)
      : undefined;
  try {
    orientation?.unlock?.();
  } catch {
    // Orientation unlock is unsupported or not locked.
  }
}

export function useFullscreen(
  stageRef: RefObject<HTMLElement | null>,
  revealHud: () => void,
  enterNativeFullscreen?: () => boolean,
) {
  const [fullscreen, setFullscreen] = useState(false);

  useEffect(() => {
    const onFs = () => {
      const isFs = Boolean(document.fullscreenElement);
      setFullscreen(isFs);
      if (isFs) {
        lockLandscapeIfMobile();
      } else {
        unlockOrientation();
        if (typeof window !== "undefined" && typeof window.scrollTo === "function") {
          window.scrollTo(0, 0);
        }
      }
    };
    document.addEventListener("fullscreenchange", onFs);
    return () => {
      document.removeEventListener("fullscreenchange", onFs);
      unlockOrientation();
    };
  }, []);

  const toggleFullscreen = useCallback(() => {
    const el = stageRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      unlockOrientation();
      if (typeof window !== "undefined" && typeof window.scrollTo === "function") {
        window.scrollTo(0, 0);
      }
      void document.exitFullscreen?.().catch(() => {});
    } else if (typeof el.requestFullscreen === "function") {
      void el
        .requestFullscreen()
        .then(() => lockLandscapeIfMobile())
        .catch(() => {
          enterNativeFullscreen?.();
        });
    } else {
      enterNativeFullscreen?.();
    }
    revealHud();
  }, [stageRef, revealHud, enterNativeFullscreen]);

  return { fullscreen, toggleFullscreen };
}
