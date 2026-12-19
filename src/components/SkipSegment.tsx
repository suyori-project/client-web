import { useEffect, useRef, type RefObject } from "react";
import type { MediaSegment, PlaybackPreferences } from "../api/types.ts";

const LABELS = {
  MEDIA_SEGMENT_KIND_INTRO: "Skip Intro",
  MEDIA_SEGMENT_KIND_OUTRO: "Skip Outro",
  MEDIA_SEGMENT_KIND_RECAP: "Skip Recap",
  MEDIA_SEGMENT_KIND_CREDITS: "Skip Credits",
  MEDIA_SEGMENT_KIND_PREVIEW: "Skip Preview",
  MEDIA_SEGMENT_KIND_UNSPECIFIED: "Skip Segment",
};

interface SkipSegmentProps {
  videoRef: RefObject<HTMLVideoElement | null>;
  segments: MediaSegment[];
  preferences?: PlaybackPreferences;
  currentTime: number;
}

export function SkipSegment({
  videoRef,
  segments,
  preferences,
  currentTime,
}: SkipSegmentProps) {
  const skipped = useRef(new Set<MediaSegment>());
  // ProtoJSON omits a zero start time.
  const segment = segments.find((s) => {
    const start = s.startSeconds ?? 0;
    return (
      Number.isFinite(start) &&
      Number.isFinite(s.endSeconds) &&
      start >= 0 &&
      currentTime >= start &&
      currentTime < s.endSeconds
    );
  });

  function seek(video: HTMLVideoElement, target: MediaSegment) {
    video.currentTime = Number.isFinite(video.duration)
      ? Math.min(target.endSeconds, video.duration)
      : target.endSeconds;
  }

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !segment || skipped.current.has(segment)) return;
    const automatic =
      (segment.kind === "MEDIA_SEGMENT_KIND_INTRO" &&
        preferences?.autoSkipIntro) ||
      (segment.kind === "MEDIA_SEGMENT_KIND_OUTRO" &&
        preferences?.autoSkipOutro);
    if (!automatic) return;
    // A deliberate rewind into this segment should let the viewer watch it.
    function skipOnce() {
      if (
        !video ||
        !segment ||
        video.paused ||
        video.currentTime < (segment.startSeconds ?? 0) ||
        video.currentTime >= segment.endSeconds ||
        skipped.current.has(segment)
      )
        return;
      skipped.current.add(segment);
      seek(video, segment);
    }
    skipOnce();
    video.addEventListener("playing", skipOnce);
    return () => video.removeEventListener("playing", skipOnce);
  }, [preferences, segment, videoRef]);

  if (!segment) return null;
  return (
    <button
      type="button"
      data-testid="skip-segment"
      className="skip-segment-btn"
      onClick={() => {
        if (videoRef.current) seek(videoRef.current, segment);
      }}
    >
      {LABELS[segment.kind] ?? "Skip Segment"}
    </button>
  );
}
