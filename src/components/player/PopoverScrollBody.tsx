import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ChevronDownIcon } from "../../ui/Icons.tsx";

export interface PopoverScrollBodyProps {
  children: ReactNode;
  contentKey?: string | number | boolean;
}

interface ScrollMetrics {
  hasOverflow: boolean;
  canScrollDown: boolean;
  thumbTopPct: number;
  thumbHeightPct: number;
}

const INITIAL_METRICS: ScrollMetrics = {
  hasOverflow: false,
  canScrollDown: false,
  thumbTopPct: 0,
  thumbHeightPct: 100,
};

/**
 * Scrollable popover body with conditional overflow indicators (a subtle
 * persistent scroll-track thumb and a bottom downward-chevron cue) rendered
 * only when content actually overflows the popover viewport.
 */
export function PopoverScrollBody({
  children,
  contentKey,
}: PopoverScrollBodyProps) {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [metrics, setMetrics] = useState<ScrollMetrics>(INITIAL_METRICS);

  const measure = useCallback(() => {
    const el = bodyRef.current;
    if (!el) return;
    const { scrollTop, scrollHeight, clientHeight } = el;
    const hasOverflow = scrollHeight > clientHeight + 2;
    const canScrollDown = hasOverflow && scrollTop + clientHeight < scrollHeight - 3;
    const thumbHeightPct = hasOverflow
      ? Math.max(18, Math.min(100, (clientHeight / scrollHeight) * 100))
      : 100;
    const maxScroll = Math.max(0, scrollHeight - clientHeight);
    const thumbTopPct =
      hasOverflow && maxScroll > 0
        ? (scrollTop / maxScroll) * (100 - thumbHeightPct)
        : 0;

    setMetrics((prev) =>
      prev.hasOverflow === hasOverflow &&
      prev.canScrollDown === canScrollDown &&
      Math.abs(prev.thumbTopPct - thumbTopPct) < 0.5 &&
      Math.abs(prev.thumbHeightPct - thumbHeightPct) < 0.5
        ? prev
        : { hasOverflow, canScrollDown, thumbTopPct, thumbHeightPct },
    );
  }, []);

  useEffect(() => {
    measure();
    const el = bodyRef.current;
    if (!el) return;
    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => measure())
        : null;
    ro?.observe(el);
    window.addEventListener("resize", measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [measure, contentKey]);

  const scrollDownStep = () => {
    const el = bodyRef.current;
    if (!el) return;
    const delta = Math.max(80, Math.round(el.clientHeight * 0.65));
    if (typeof el.scrollBy === "function") {
      el.scrollBy({ top: delta, behavior: "smooth" });
    } else {
      el.scrollTop += delta;
    }
  };

  return (
    <div className="player-popover-scroll-shell">
      <div
        ref={bodyRef}
        className={`player-popover-body${metrics.hasOverflow ? " has-overflow" : ""}`}
        onScroll={measure}
      >
        {children}
      </div>

      {metrics.hasOverflow && (
        <div
          className="popover-scroll-track"
          data-testid="popover-scroll-track"
          aria-hidden="true"
        >
          <div
            className="popover-scroll-thumb"
            style={{
              top: `${metrics.thumbTopPct}%`,
              height: `${metrics.thumbHeightPct}%`,
            }}
          />
        </div>
      )}

      {metrics.canScrollDown && (
        <button
          type="button"
          className="popover-scroll-cue"
          data-testid="popover-scroll-cue"
          aria-label="Scroll down for more options"
          onClick={(e) => {
            e.stopPropagation();
            scrollDownStep();
          }}
        >
          <ChevronDownIcon size={14} />
        </button>
      )}
    </div>
  );
}
