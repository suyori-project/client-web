import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { BrowserAudioTrack } from "../components/player/TrackPickerPopover.tsx";

const HUD_AUTO_HIDE_MS = 2_800;

export type AudioTrackListLike = {
  length: number;
  [index: number]: {
    id: string;
    label: string;
    language: string;
    enabled: boolean;
  };
};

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

export function usePlayerMediaControls({
  stageRef,
  videoRef,
  duration,
  restart,
  setCurrentTime,
  revealHud,
}: {
  stageRef: RefObject<HTMLElement | null>;
  videoRef: RefObject<HTMLVideoElement | null>;
  duration: number;
  restart: string | null;
  setCurrentTime: (time: number) => void;
  revealHud: () => void;
}) {
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [fullscreen, setFullscreen] = useState(false);
  const [audioTracks, setAudioTracks] = useState<BrowserAudioTrack[]>([]);

  useEffect(() => {
    const onFs = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, []);

  const readAudioTracks = useCallback(() => {
    const el = videoRef.current as
      | (HTMLVideoElement & { audioTracks?: AudioTrackListLike })
      | null;
    const list = el?.audioTracks;
    if (!list || list.length === 0) {
      setAudioTracks([]);
      return;
    }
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
    setAudioTracks(tracks);
  }, [videoRef]);

  const selectAudioTrack = useCallback(
    (id: string) => {
      const el = videoRef.current as
        | (HTMLVideoElement & { audioTracks?: AudioTrackListLike })
        | null;
      const list = el?.audioTracks;
      if (!list) return;
      for (let i = 0; i < list.length; i += 1) {
        const t = list[i];
        if (t) t.enabled = (t.id || String(i)) === id;
      }
      readAudioTracks();
    },
    [videoRef, readAudioTracks],
  );

  const togglePlay = useCallback(() => {
    const el = videoRef.current;
    if (!el || restart) return;
    if (el.paused) void el.play().catch(() => {});
    else el.pause();
    revealHud();
  }, [videoRef, restart, revealHud]);

  const seekTo = useCallback(
    (time: number) => {
      const el = videoRef.current;
      if (!el) return;
      const max =
        Number.isFinite(el.duration) && el.duration > 0
          ? el.duration
          : duration;
      el.currentTime = Math.max(0, max > 0 ? Math.min(max, time) : time);
      setCurrentTime(el.currentTime);
      revealHud();
    },
    [videoRef, duration, setCurrentTime, revealHud],
  );

  const skipBy = useCallback(
    (delta: number) => {
      const el = videoRef.current;
      if (!el) return;
      seekTo(el.currentTime + delta);
    },
    [videoRef, seekTo],
  );

  const changeVolume = useCallback(
    (next: number) => {
      const clamped = Math.min(1, Math.max(0, next));
      setVolume(clamped);
      setMuted(clamped === 0);
      if (videoRef.current) {
        videoRef.current.volume = clamped;
        videoRef.current.muted = clamped === 0;
      }
      revealHud();
    },
    [videoRef, revealHud],
  );

  const toggleMute = useCallback(() => {
    const nextMuted = !muted;
    setMuted(nextMuted);
    if (videoRef.current) videoRef.current.muted = nextMuted;
    revealHud();
  }, [videoRef, muted, revealHud]);

  const changePlaybackRate = useCallback(
    (rate: number) => {
      setPlaybackRate(rate);
      if (videoRef.current) videoRef.current.playbackRate = rate;
    },
    [videoRef],
  );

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

  const togglePip = useCallback(() => {
    const el = videoRef.current as
      | (HTMLVideoElement & {
          requestPictureInPicture?: () => Promise<void>;
        })
      | null;
    if (!el?.requestPictureInPicture) return;
    if (document.pictureInPictureElement) {
      void document.exitPictureInPicture?.().catch(() => {});
    } else {
      void el.requestPictureInPicture().catch(() => {});
    }
  }, [videoRef]);

  return {
    volume,
    muted,
    playbackRate,
    fullscreen,
    audioTracks,
    readAudioTracks,
    selectAudioTrack,
    togglePlay,
    seekTo,
    skipBy,
    changeVolume,
    toggleMute,
    changePlaybackRate,
    toggleFullscreen,
    togglePip,
  };
}
