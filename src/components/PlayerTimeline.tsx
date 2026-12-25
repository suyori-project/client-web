import { useRef, useState, type PointerEvent } from "react";
import type {
  ChapterMark,
  MediaSegment,
  TrickplaySheet,
} from "../api/types.ts";
import { sanitizeMediaErrorMessage as safe } from "../player/videoError.ts";
import { formatTimestamp } from "../ui/mediaHelpers.ts";
import { TrickplayPreview } from "./TrickplayPreview.tsx";

export interface TimelineProps {
  duration: number;
  currentTime: number;
  bufferedEnd?: number;
  disabled?: boolean;
  chapters?: ChapterMark[];
  segments?: MediaSegment[];
  trickplay?: TrickplaySheet;
  onSeek: (time: number) => void;
  onScrubStateChange?: (scrubbing: boolean) => void;
  onHoverStateChange?: (hovering: boolean) => void;
}

export function PlayerTimeline({
  duration,
  currentTime,
  bufferedEnd = 0,
  disabled = false,
  chapters,
  segments,
  trickplay,
  onSeek,
  onScrubStateChange,
  onHoverStateChange,
}: TimelineProps) {
  const [hover, setHover] = useState<number | null>(null);
  const [scrubTime, setScrubTime] = useState<number | null>(null);
  const activePointerRef = useRef<{ id: number; type: string } | null>(null);
  const scrubTimeRef = useRef<number | null>(null);

  const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const seekable = !disabled && safeDuration > 0;
  const isScrubbing = scrubTime !== null;
  const displayedTime = isScrubbing ? scrubTime : currentTime;

  const marks = (chapters ?? [])
    .map((chapter, i) => ({
      start: chapter.startSeconds ?? 0,
      name: safe(chapter.title) || `Chapter ${i + 1}`,
    }))
    .filter((chapter) => chapter.start >= 0 && chapter.start < safeDuration)
    .sort((a, b) => a.start - b.start);

  const skipRanges = (segments ?? [])
    .map((seg, i) => ({
      key: `${seg.kind}-${i}`,
      start: Math.max(0, seg.startSeconds ?? 0),
      end: Math.min(safeDuration, seg.endSeconds),
      kind: seg.kind,
    }))
    .filter((s) => safeDuration > 0 && s.end > s.start);

  const previewTime = isScrubbing ? scrubTime : hover;
  const hoveredChapter =
    previewTime !== null
      ? marks.filter((m) => previewTime >= m.start).at(-1)
      : undefined;

  const pct = (value: number) =>
    safeDuration > 0
      ? `${Math.min(100, Math.max(0, (value / safeDuration) * 100))}%`
      : "0%";

  const computeTimeFromPointer = (
    el: HTMLElement,
    clientX: number,
  ): number | null => {
    const box = el.getBoundingClientRect();
    if (!box.width || safeDuration <= 0) return null;
    const ratio = Math.min(1, Math.max(0, (clientX - box.left) / box.width));
    return ratio * safeDuration;
  };

  const handlePointerDown = (e: PointerEvent<HTMLInputElement>) => {
    e.stopPropagation();
    if (!seekable) return;
    const target = computeTimeFromPointer(e.currentTarget, e.clientX);
    if (target === null) return;
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // Synthetic pointer events without active pointer id.
    }
    activePointerRef.current = {
      id: e.pointerId,
      type: e.pointerType || "mouse",
    };
    scrubTimeRef.current = target;
    setScrubTime(target);
    setHover(target);
    onScrubStateChange?.(true);
    onHoverStateChange?.(true);
  };

  const handlePointerMove = (e: PointerEvent<HTMLInputElement>) => {
    if (!seekable) return;
    const active = activePointerRef.current;
    const target = computeTimeFromPointer(e.currentTarget, e.clientX);
    if (target === null) return;

    if (active && active.id === e.pointerId) {
      e.stopPropagation();
      scrubTimeRef.current = target;
      setScrubTime(target);
      setHover(target);
      return;
    }

    if (e.pointerType !== "touch") {
      setHover(target);
      onHoverStateChange?.(true);
    }
  };

  const finishScrub = (e: PointerEvent<HTMLInputElement>, commit: boolean) => {
    e.stopPropagation();
    const active = activePointerRef.current;
    if (!active || active.id !== e.pointerId) return;

    const computed = computeTimeFromPointer(e.currentTarget, e.clientX);
    const finalTarget = computed ?? scrubTimeRef.current;
    try {
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore release errors when pointer capture was not active.
    }
    activePointerRef.current = null;
    scrubTimeRef.current = null;
    setScrubTime(null);
    onScrubStateChange?.(false);

    const pointerType = e.pointerType || active.type;
    if (pointerType === "touch" || pointerType === "pen") {
      setHover(null);
      onHoverStateChange?.(false);
    }

    if (commit && finalTarget !== null && seekable) {
      onSeek(finalTarget);
    }
  };

  return (
    <div
      className={`timeline${seekable ? "" : " timeline-disabled"}${isScrubbing ? " scrubbing" : ""}`}
    >
      <div className="timeline-rail">
        <div className="timeline-track-visual" aria-hidden="true">
          <div
            className="timeline-buffer-fill"
            style={{ width: pct(bufferedEnd) }}
          />
          <div
            className="timeline-played-fill"
            style={{ width: pct(displayedTime) }}
          />
          {skipRanges.map((seg) => (
            <div
              key={seg.key}
              className={`timeline-skip-segment${displayedTime >= seg.end ? " passed" : ""}`}
              data-testid="skip-segment-marker"
              style={{
                left: pct(seg.start),
                width: `${Math.min(100, ((seg.end - seg.start) / safeDuration) * 100)}%`,
              }}
            />
          ))}
          <div
            className="timeline-thumb"
            style={{ left: pct(displayedTime) }}
          />
        </div>

        <input
          type="range"
          className="timeline-range-input"
          data-testid="player-timeline"
          aria-label="Seek"
          aria-disabled={!seekable || undefined}
          aria-valuetext={formatTimestamp(displayedTime)}
          disabled={!seekable}
          min="0"
          max={safeDuration || 1}
          step="0.1"
          value={seekable ? Math.min(displayedTime, safeDuration) : 0}
          onChange={(e) => {
            if (!seekable || activePointerRef.current !== null) return;
            onSeek(e.currentTarget.valueAsNumber);
          }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={(e) => finishScrub(e, true)}
          onPointerCancel={(e) => finishScrub(e, false)}
          onPointerLeave={() => {
            if (activePointerRef.current !== null) return;
            setHover(null);
            onHoverStateChange?.(false);
          }}
          onKeyUp={(e) => {
            if (seekable) {
              setHover(e.currentTarget.valueAsNumber);
              onHoverStateChange?.(true);
            }
          }}
          onBlur={() => {
            if (activePointerRef.current !== null) return;
            setHover(null);
            onHoverStateChange?.(false);
          }}
        />

        {marks.map(({ start, name }, i) => (
          <button
            key={i}
            type="button"
            className="chapter-marker"
            data-testid="chapter-marker"
            style={{ left: pct(start) }}
            title={name}
            aria-label={`Seek to ${name}`}
            disabled={!seekable}
            onClick={(e) => {
              e.stopPropagation();
              if (!seekable) return;
              onSeek(start);
            }}
          />
        ))}

        {previewTime !== null && seekable && (
          <output
            className="timeline-preview"
            data-testid="timeline-preview"
            style={{
              left: `clamp(96px, ${pct(previewTime)}, calc(100% - 96px))`,
            }}
          >
            {trickplay && (
              <TrickplayPreview
                sheet={trickplay}
                time={Math.min(previewTime, Math.max(0, safeDuration - 0.001))}
              />
            )}
            <span className="timeline-preview-meta">
              {hoveredChapter && (
                <span className="timeline-preview-chapter">
                  {hoveredChapter.name}
                </span>
              )}
              <span className="tabular">{formatTimestamp(previewTime)}</span>
            </span>
          </output>
        )}
      </div>
    </div>
  );
}
