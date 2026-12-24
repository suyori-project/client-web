import { useEffect, useRef } from "react";
import type { MediaSegment, PlaybackPreferences } from "../api/types.ts";
import type { PlaybackEngine } from "../player/engine/types.ts";

const LABELS = {
  MEDIA_SEGMENT_KIND_INTRO: "Skip Intro",
  MEDIA_SEGMENT_KIND_OUTRO: "Skip Outro",
  MEDIA_SEGMENT_KIND_RECAP: "Skip Recap",
  MEDIA_SEGMENT_KIND_CREDITS: "Skip Credits",
  MEDIA_SEGMENT_KIND_PREVIEW: "Skip Preview",
  MEDIA_SEGMENT_KIND_UNSPECIFIED: "Skip Segment",
};

export function findActiveSegment(
  segments: MediaSegment[] | undefined,
  currentTime: number,
): MediaSegment | undefined {
  if (!segments?.length) return undefined;
  // ProtoJSON omits a zero start time.
  return segments.find((s) => {
    const start = s.startSeconds ?? 0;
    return (
      Number.isFinite(start) &&
      Number.isFinite(s.endSeconds) &&
      start >= 0 &&
      currentTime >= start &&
      currentTime < s.endSeconds
    );
  });
}

export function seekPastSegment(
  engine: PlaybackEngine,
  target: MediaSegment,
): void {
  const dur = engine.duration;
  engine.seek(
    Number.isFinite(dur) && dur > 0
      ? Math.min(target.endSeconds, dur)
      : target.endSeconds,
  );
}

interface SkipSegmentProps {
  engine: PlaybackEngine;
  segments: MediaSegment[];
  preferences?: PlaybackPreferences;
  currentTime: number;
  autoSkipIntroOverride?: boolean;
  autoSkipOutroOverride?: boolean;
  hudVisible?: boolean;
  showKeycap?: boolean;
  hidden?: boolean;
}

export function SkipSegment({
  engine,
  segments,
  preferences,
  currentTime,
  autoSkipIntroOverride,
  autoSkipOutroOverride,
  hudVisible = false,
  showKeycap = false,
  hidden = false,
}: SkipSegmentProps) {
  const skipped = useRef(new Set<MediaSegment>());
  const segment = findActiveSegment(segments, currentTime);

  const autoSkipIntro = autoSkipIntroOverride ?? preferences?.autoSkipIntro;
  const autoSkipOutro = autoSkipOutroOverride ?? preferences?.autoSkipOutro;

  useEffect(() => {
    if (!segment || skipped.current.has(segment)) return;
    const automatic =
      (segment.kind === "MEDIA_SEGMENT_KIND_INTRO" && autoSkipIntro) ||
      (segment.kind === "MEDIA_SEGMENT_KIND_OUTRO" && autoSkipOutro);
    if (!automatic) return;
    // A deliberate rewind into this segment should let the viewer watch it.
    function skipOnce() {
      if (
        !segment ||
        engine.paused ||
        engine.currentTime < (segment.startSeconds ?? 0) ||
        engine.currentTime >= segment.endSeconds ||
        skipped.current.has(segment)
      ) {
        return;
      }
      skipped.current.add(segment);
      seekPastSegment(engine, segment);
    }
    skipOnce();
    return engine.on("statechange", skipOnce);
  }, [autoSkipIntro, autoSkipOutro, segment, engine]);

  if (!segment || hidden) return null;
  return (
    <button
      type="button"
      data-testid="skip-segment"
      className={`skip-segment-pill${hudVisible ? " hud-up" : ""}`}
      onClick={(e) => {
        e.stopPropagation();
        seekPastSegment(engine, segment);
      }}
    >
      <span>{LABELS[segment.kind] ?? "Skip Segment"}</span>
      {showKeycap && (
        <kbd className="skip-segment-keycap" aria-hidden="true">
          S
        </kbd>
      )}
    </button>
  );
}
