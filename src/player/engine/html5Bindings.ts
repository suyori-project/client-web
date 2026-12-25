import type { BrowserAudioTrack } from "../../components/player/TrackPickerPopover.tsx";
import { computeBufferedEnd } from "../sessionHelpers.ts";
import { formatVideoPlaybackError } from "../videoError.ts";
import type { PresentationProgress } from "./types.ts";

export function readHtml5Presentation(
  video: HTMLVideoElement | null,
  hasPresentedFlag: boolean,
  syntheticFrames: number,
  currentTime: number,
): PresentationProgress {
  const quality = (
    video as
      | (HTMLVideoElement & {
          getVideoPlaybackQuality?: () => { totalVideoFrames?: number };
        })
      | null
  )?.getVideoPlaybackQuality?.();
  const nativeFrames =
    typeof quality?.totalVideoFrames === "number" ? quality.totalVideoFrames : 0;
  const framesPresented = Math.max(syntheticFrames, nativeFrames);
  const hasPresented = hasPresentedFlag || nativeFrames > 0;
  return {
    hasPresented,
    framesPresented,
    presentedTimeSeconds: hasPresented ? currentTime : null,
    requiresFrameAdvance: false,
  };
}

export type AudioTrackListLike = {
  length: number;
  [index: number]: {
    id: string;
    label: string;
    language: string;
    enabled: boolean;
  };
};

export interface Html5EventCallbacks {
  isActive: () => boolean;
  onTimeUpdate: (currentTime: number, bufferedEnd: number) => void;
  onLoadedMetadata: (el: HTMLVideoElement, duration: number) => void;
  onDurationChange: (duration: number) => void;
  onWaiting: () => void;
  onCanPlay: () => void;
  onPlay: (playing: boolean) => void;
  onPlaying: () => void;
  onPause: () => void;
  onRateChange: (rate: number) => void;
  onSeeking: (time: number) => void;
  onSeeked: (time: number, paused: boolean, ended: boolean) => void;
  onEnded: () => void;
  onSuspend?: () => void;
  onError: (mediaError: MediaError | null, message: string) => void;
}

export function attachHtml5VideoListeners(
  el: HTMLVideoElement,
  cb: Html5EventCallbacks,
): () => void {
  const ac = new AbortController();
  const opts = { signal: ac.signal };

  el.addEventListener(
    "timeupdate",
    () => {
      if (cb.isActive()) cb.onTimeUpdate(el.currentTime, computeBufferedEnd(el));
    },
    opts,
  );
  el.addEventListener(
    "progress",
    () => {
      if (cb.isActive()) cb.onTimeUpdate(el.currentTime, computeBufferedEnd(el));
    },
    opts,
  );
  el.addEventListener(
    "loadedmetadata",
    () => {
      if (cb.isActive()) {
        cb.onLoadedMetadata(el, Number.isFinite(el.duration) ? el.duration : 0);
      }
    },
    opts,
  );
  el.addEventListener(
    "durationchange",
    () => {
      if (cb.isActive() && Number.isFinite(el.duration)) {
        cb.onDurationChange(el.duration);
      }
    },
    opts,
  );
  el.addEventListener("waiting", () => { if (cb.isActive()) cb.onWaiting(); }, opts);
  el.addEventListener("canplay", () => { if (cb.isActive()) cb.onCanPlay(); }, opts);
  el.addEventListener(
    "play",
    () => {
      if (cb.isActive()) cb.onPlay(!el.paused && !el.ended);
    },
    opts,
  );
  el.addEventListener("playing", () => { if (cb.isActive()) cb.onPlaying(); }, opts);
  el.addEventListener("pause", () => { if (cb.isActive()) cb.onPause(); }, opts);
  el.addEventListener(
    "ratechange",
    () => {
      if (cb.isActive()) cb.onRateChange(el.playbackRate);
    },
    opts,
  );
  el.addEventListener(
    "seeking",
    () => {
      if (cb.isActive()) cb.onSeeking(el.currentTime);
    },
    opts,
  );
  el.addEventListener(
    "seeked",
    () => {
      if (cb.isActive()) cb.onSeeked(el.currentTime, el.paused, el.ended);
    },
    opts,
  );
  el.addEventListener("ended", () => { if (cb.isActive()) cb.onEnded(); }, opts);
  el.addEventListener("suspend", () => { if (cb.isActive()) cb.onSuspend?.(); }, opts);
  el.addEventListener(
    "error",
    () => {
      if (cb.isActive()) {
        cb.onError(el.error, formatVideoPlaybackError(el.error));
      }
    },
    opts,
  );

  return () => ac.abort();
}

export function readHtml5AudioTracks(
  video: HTMLVideoElement | null,
): BrowserAudioTrack[] {
  const el = video as
    | (HTMLVideoElement & { audioTracks?: AudioTrackListLike })
    | null;
  const list = el?.audioTracks;
  if (!list || list.length === 0) return [];
  const tracks: BrowserAudioTrack[] = [];
  for (let i = 0; i < list.length; i += 1) {
    const t = list[i];
    if (t) {
      tracks.push({
        id: t.id || String(i),
        label: t.label,
        language: t.language,
        enabled: t.enabled,
      });
    }
  }
  return tracks;
}

export function selectHtml5AudioTrack(
  video: HTMLVideoElement | null,
  id: string,
): BrowserAudioTrack[] | null {
  const el = video as
    | (HTMLVideoElement & { audioTracks?: AudioTrackListLike })
    | null;
  const list = el?.audioTracks;
  if (!list) return null;
  for (let i = 0; i < list.length; i += 1) {
    const t = list[i];
    if (t) t.enabled = (t.id || String(i)) === id;
  }
  return readHtml5AudioTracks(video);
}

export function subscribeHtml5TextCues(
  el: HTMLVideoElement,
  listener: (cueText: string) => void,
): () => void {
  const handleCueChange = (ev: Event) => {
    const textTrack = ev.target as TextTrack | null;
    const cues = textTrack?.activeCues;
    if (!cues || cues.length === 0) {
      listener("");
      return;
    }
    const lines: string[] = [];
    for (let i = 0; i < cues.length; i += 1) {
      const cue = cues[i] as VTTCue | undefined;
      if (cue?.text) lines.push(cue.text);
    }
    listener(lines.join("\n"));
  };

  const tracks = el.textTracks;
  const attached = new Set<TextTrack>();
  const activateTracks = () => {
    for (let i = 0; i < tracks.length; i += 1) {
      const track = tracks[i];
      if (!track) continue;
      if (i === 0) {
        track.mode = "hidden";
        if (!attached.has(track)) {
          track.addEventListener("cuechange", handleCueChange);
          attached.add(track);
        }
      } else {
        track.mode = "disabled";
      }
    }
  };

  activateTracks();
  tracks.addEventListener("addtrack", activateTracks);
  return () => {
    tracks.removeEventListener("addtrack", activateTracks);
    for (const track of attached) {
      track.removeEventListener("cuechange", handleCueChange);
      track.mode = "disabled";
    }
  };
}

export const HTML5_HAVE_METADATA = 1;
export const HTML5_NETWORK_IDLE = 1;
export const HTML5_NETWORK_LOADING = 2;

function resolveMediaUrl(url: string): string {
  if (!url) return "";
  try {
    const base = typeof document !== "undefined" ? document.baseURI : undefined;
    return base ? new URL(url, base).href : url;
  } catch {
    return url;
  }
}

export function videoMatchesStreamUrl(
  el: HTMLVideoElement,
  streamUrl: string,
): boolean {
  if (!streamUrl) return false;
  const curSrc = el.currentSrc || "";
  if (!curSrc) return false;
  if (curSrc === streamUrl) return true;
  const resolvedTarget = resolveMediaUrl(streamUrl);
  return Boolean(resolvedTarget && resolveMediaUrl(curSrc) === resolvedTarget);
}

export function isAbortPlayError(err: unknown): boolean {
  return (err as { name?: string } | null)?.name === "AbortError";
}
