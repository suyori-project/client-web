import { useState } from "react";
import type { ChapterMark, TrickplaySheet } from "../api/types.ts";
import { sanitizeMediaErrorMessage as safe } from "../player/videoError.ts";
import { TrickplayPreview } from "./TrickplayPreview.tsx";

interface TimelineProps {
  duration: number;
  currentTime: number;
  chapters?: ChapterMark[];
  trickplay?: TrickplaySheet;
  onSeek: (time: number) => void;
}

function timestamp(time: number) {
  const secs = Math.floor(time);
  const hh = Math.floor(secs / 3600);
  const mm = Math.floor(secs / 60) % 60;
  const ss = String(secs % 60).padStart(2, "0");
  return hh ? `${hh}:${String(mm).padStart(2, "0")}:${ss}` : `${mm}:${ss}`;
}

export function PlayerTimeline({
  duration,
  currentTime,
  chapters,
  trickplay,
  onSeek,
}: TimelineProps) {
  const [hover, setHover] = useState<number | null>(null);
  const marks = (chapters ?? [])
    .map((chapter, i) => ({
      start: chapter.startSeconds ?? 0,
      name: safe(chapter.title) || `Chapter ${i + 1}`,
    }))
    .filter((chapter) => chapter.start >= 0 && chapter.start < duration)
    .sort((a, b) => a.start - b.start);
  const active = marks.filter((mark) => currentTime >= mark.start).at(-1);
  const percent = (value: number) => `${(value / duration) * 100}%`;

  return (
    <div className="timeline">
      <div className="timeline-rail">
        <input
          type="range"
          data-testid="player-timeline"
          aria-label="Seek"
          aria-valuetext={timestamp(currentTime)}
          min="0"
          max={duration}
          step="0.1"
          value={currentTime}
          onChange={(e) => onSeek(e.currentTarget.valueAsNumber)}
          onPointerMove={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            if (box.width)
              setHover(
                Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)) *
                  duration,
              );
          }}
          onPointerLeave={() => setHover(null)}
          onKeyUp={(e) => setHover(e.currentTarget.valueAsNumber)}
          onBlur={() => setHover(null)}
        />
        {marks.map(({ start, name }, i) => (
          <button
            key={i}
            type="button"
            className="chapter-marker"
            data-testid="chapter-marker"
            style={{ left: percent(start) }}
            title={name}
            aria-label={`Seek to ${name}`}
            onClick={() => onSeek(start)}
          />
        ))}
        {hover !== null && (
          <output
            className="timeline-preview"
            style={{ left: `clamp(5rem, ${percent(hover)}, 100% - 5rem)` }}
          >
            {trickplay && (
              <TrickplayPreview
                sheet={trickplay}
                time={Math.min(hover, duration - 0.001)}
              />
            )}
            {timestamp(hover)}
          </output>
        )}
      </div>
      <div className="player-controls-row">
        <span className="timeline-time">
          {timestamp(currentTime)} / {timestamp(duration)}
        </span>
        {marks.length > 0 && (
          <label className="field inline-field">
            <span>Chapter</span>
            <select
              data-testid="chapter-select"
              value={active?.start ?? ""}
              onChange={(e) => onSeek(Number(e.target.value))}
            >
              {!active && (
                <option value="" disabled>
                  Choose chapter
                </option>
              )}
              {marks.map(({ start, name }, i) => (
                <option key={i} value={start}>
                  {timestamp(start)} · {name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
    </div>
  );
}
