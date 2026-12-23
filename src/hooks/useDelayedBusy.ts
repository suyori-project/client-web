import { useEffect, useState } from "react";

export const SKELETON_DELAY_MS = 150;

/**
 * Suppresses loading indicators / skeletons for fast requests (< 150 ms)
 * so cached or low-latency loads never flash placeholders.
 */
export function useDelayedBusy(busy: boolean, delayMs = SKELETON_DELAY_MS): boolean {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!busy) {
      setVisible(false);
      return;
    }
    const timer = window.setTimeout(() => setVisible(true), delayMs);
    return () => window.clearTimeout(timer);
  }, [busy, delayMs]);

  return busy && visible;
}
