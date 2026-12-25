import { useState } from "react";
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
  const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const seekable = !disabled && safeDuration > 0;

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

  const hoveredChapter =
    hover !== null ? marks.filter((m) => hover >= m.start).at(-1) : undefined;

  const pct = (value: number) =>
    safeDuration > 0
      ? `${Math.min(100, Math.max(0, (value / safeDuration) * 100))}%`
      : "0%";

  return (
    <div className={`timeline${seekable ? "" : " timeline-disabled"}`}>
      <div className="timeline-rail">
        <div className="timeline-track-visual" aria-hidden="true">
          <div
            className="timeline-buffer-fill"
            style={{ width: pct(bufferedEnd) }}
          />
          <div
            className="timeline-played-fill"
            style={{ width: pct(currentTime) }}
          />
          {skipRanges.map((seg) => (
            <div
              key={seg.key}
              className={`timeline-skip-segment${currentTime >= seg.end ? " passed" : ""}`}
              data-testid="skip-segment-marker"
              style={{
                left: pct(seg.start),
                width: `${Math.min(100, ((seg.end - seg.start) / safeDuration) * 100)}%`,
              }}
            />
          ))}
          <div
            className="timeline-thumb"
            style={{ left: pct(currentTime) }}
          />
        </div>

        <input
          type="range"
          className="timeline-range-input"
          data-testid="player-timeline"
          aria-label="Seek"
          aria-disabled={!seekable || undefined}
          aria-valuetext={formatTimestamp(currentTime)}
          disabled={!seekable}
          min="0"
          max={safeDuration || 1}
          step="0.1"
          value={seekable ? Math.min(currentTime, safeDuration) : 0}
          onChange={(e) => {
            if (!seekable) return;
            onSeek(e.currentTarget.valueAsNumber);
          }}
          onPointerDown={() => {
            if (!seekable) return;
            onScrubStateChange?.(true);
          }}
          onPointerUp={() => {
            if (!seekable) return;
            onScrubStateChange?.(false);
          }}
          onPointerCancel={() => onScrubStateChange?.(false)}
          onPointerMove={(e) => {
            if (!seekable) return;
            const box = e.currentTarget.getBoundingClientRect();
            if (box.width) {
              setHover(
                Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)) *
                  safeDuration,
              );
              onHoverStateChange?.(true);
            }
          }}
          onPointerLeave={() => {
            setHover(null);
            onHoverStateChange?.(false);
            onScrubStateChange?.(false);
          }}
          onKeyUp={(e) => {
            if (seekable) {
              setHover(e.currentTarget.valueAsNumber);
              onHoverStateChange?.(true);
            }
          }}
          onBlur={() => {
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

        {hover !== null && safeDuration > 0 && (
          <output
            className="timeline-preview"
            data-testid="timeline-preview"
            style={{ left: `clamp(96px, ${pct(hover)}, calc(100% - 96px))` }}
          >
            {trickplay && (
              <TrickplayPreview
                sheet={trickplay}
                time={Math.min(hover, Math.max(0, safeDuration - 0.001))}
              />
            )}
            <span className="timeline-preview-meta">
              {hoveredChapter && (
                <span className="timeline-preview-chapter">
                  {hoveredChapter.name}
                </span>
              )}
              <span className="tabular">{formatTimestamp(hover)}</span>
            </span>
          </output>
        )}
      </div>
    </div>
  );
}
