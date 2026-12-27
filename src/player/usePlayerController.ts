import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SuyoriConnectClient } from "../api/connectClient.ts";
import type {
  CanonicalMedia,
  ChapterMark,
  EpisodeMetadata,
  PlaybackPreferences,
  RankedStreamOption,
  ReportPlaybackProgressRequest,
  ResolvePlaybackResponse,
  SubtitleTrack,
} from "../api/types.ts";
import {
  buildProfileAudioPreference,
  type PlaybackSnapshot,
} from "./engine/types.ts";
import { UnifiedPlaybackEngine } from "./engine/UnifiedPlaybackEngine.ts";
import { useEngineState } from "./engine/useEngineState.ts";
import {
  readSavedHdrOutput,
  readSavedShaderPreset,
  writeSavedHdrOutput,
  writeSavedShaderPreset,
} from "./playerStorage.ts";
import { mapMediaErrorToReason } from "./sessionHelpers.ts";
import { usePlaybackSession } from "./usePlaybackSession.ts";
import { usePlayerProgress } from "./usePlayerProgress.ts";
import { useSubtitleTrack } from "./useSubtitleTrack.ts";
import type { ShaderPresetId } from "./webgpu/types.ts";

export interface UsePlayerControllerOptions {
  client: SuyoriConnectClient;
  profileId: string;
  media: CanonicalMedia;
  episode?: EpisodeMetadata;
  initialOptionId?: string;
  initialAcquireUncached?: boolean;
  launchId?: number;
  startFromBeginning?: boolean;
  resumePositionSeconds?: number;
  mediaReady: boolean;
  preferences?: PlaybackPreferences;
  showStats: boolean;
  onProgress?: (event: ReportPlaybackProgressRequest) => void;
  onToast?: (text: string) => void;
}

/**
 * Coordinates UnifiedPlaybackEngine, session negotiation, subtitle rendering,
 * progress reporting, and user playback preferences for PlayerView.
 */
export function usePlayerController({
  client,
  profileId,
  media,
  episode,
  initialOptionId,
  initialAcquireUncached = false,
  launchId = 0,
  startFromBeginning = false,
  resumePositionSeconds,
  mediaReady,
  preferences,
  showStats,
  onProgress,
  onToast,
}: UsePlayerControllerOptions) {
  const lastSubtitleRef = useRef("");
  const subtitleExplicitlyOffRef = useRef(false);
  const activeSubtitleTrackRef = useRef<SubtitleTrack | null>(null);
  const fallbackHandlerRef = useRef<
    (reason: string, snapshot: PlaybackSnapshot) => void
  >(() => {});
  const extrasHandlerRef = useRef<
    (extras: { subtitles: SubtitleTrack[]; chapters: ChapterMark[] }) => void
  >(() => {});
  const beforeSuspendRef = useRef<() => void>(() => {});

  const [shaderLoading, setShaderLoading] = useState(false);
  const [localToast, setLocalToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | undefined>(undefined);
  const [assStyling, setAssStyling] = useState(true);
  const [subtitleDelay, setSubtitleDelay] = useState(0);
  const [autoNext, setAutoNext] = useState(true);
  const [autoSkipIntro, setAutoSkipIntro] = useState(
    Boolean(preferences?.autoSkipIntro),
  );
  const [autoSkipOutro, setAutoSkipOutro] = useState(
    Boolean(preferences?.autoSkipOutro),
  );
  const [shaderPreset, setShaderPreset] = useState<ShaderPresetId>(
    readSavedShaderPreset,
  );
  const [hdrOutput, setHdrOutput] = useState<boolean>(readSavedHdrOutput);
  const [upNextDismissed, setUpNextDismissed] = useState(false);
  const [webgpuExtras, setWebgpuExtras] = useState<{
    subtitles: SubtitleTrack[];
    chapters: ChapterMark[];
  }>({ subtitles: [], chapters: [] });
  const [videoError, setVideoError] = useState<string | null>(null);

  const engine = useMemo(
    () =>
      new UnifiedPlaybackEngine({
        onWebGpuFallback: (reason, snapshot) =>
          fallbackHandlerRef.current(reason, snapshot),
        onWebGpuExtrasLoaded: (extras) => extrasHandlerRef.current(extras),
        onShaderLoadingChange: setShaderLoading,
      }),
    [],
  );

  useEffect(() => {
    engine.connect();
    return () => {
      window.clearTimeout(toastTimerRef.current);
      engine.destroy();
    };
  }, [engine]);

  const showTransientToast = useCallback(
    (msg: string) => {
      if (onToast) {
        onToast(msg);
        return;
      }
      setLocalToast(msg);
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = window.setTimeout(
        () => setLocalToast((p) => (p === msg ? null : p)),
        3000,
      );
    },
    [onToast],
  );

  const canonicalMediaId = media.ref?.canonicalId ?? "";
  const canonicalEpisodeId = episode?.episodeRef?.canonicalEpisodeId;
  const session = usePlaybackSession(client, {
    profileId,
    canonicalMediaId,
    canonicalEpisodeId,
    initialOptionId,
    initialAcquireUncached,
    launchId,
    startFromBeginning,
    resumePositionSeconds,
    mediaReady,
    engine,
    activeSubtitleTrackRef,
    onFailover: showTransientToast,
    onBeforeSuspend: () => beforeSuspendRef.current(),
  });

  const {
    source,
    playback,
    engineMode,
    selectedSubtitleId,
    setSelectedSubtitleId,
    restart,
  } = session;

  fallbackHandlerRef.current = session.fallbackFromWebGpu;
  extrasHandlerRef.current = (extras) => {
    setWebgpuExtras(extras);
    if (extras.subtitles.length === 0 || subtitleExplicitlyOffRef.current) {
      return;
    }
    setSelectedSubtitleId((prev) => {
      if (prev) return prev;
      const preferred = activeSubtitleTrackRef.current;
      if (preferred) {
        const match =
          extras.subtitles.find(
            (t) =>
              t.language === preferred.language &&
              t.format === preferred.format,
          ) ?? extras.subtitles.find((t) => t.language === preferred.language);
        if (match) return match.trackId;
      }
      return extras.subtitles[0]!.trackId;
    });
  };

  const ui = useEngineState(engine);
  const activeSessionId = playback?.primaryStream?.sessionId ?? "";
  const streamUrl = playback?.primaryStream?.streamUrl;
  const streamContainer = playback?.primaryStream?.container;

  const effectivePlayback = useMemo<ResolvePlaybackResponse | null>(() => {
    if (!playback) return null;
    if (
      webgpuExtras.subtitles.length === 0 &&
      webgpuExtras.chapters.length === 0
    ) {
      return playback;
    }
    return {
      ...playback,
      subtitles: [...webgpuExtras.subtitles, ...(playback.subtitles ?? [])],
      chapters: webgpuExtras.chapters.length
        ? webgpuExtras.chapters
        : playback.chapters,
    };
  }, [playback, webgpuExtras]);

  const selectedTrack = useMemo(
    () =>
      (effectivePlayback?.subtitles ?? []).find(
        (t) => t.trackId === selectedSubtitleId,
      ),
    [effectivePlayback, selectedSubtitleId],
  );

  useEffect(() => {
    if (selectedTrack) {
      activeSubtitleTrackRef.current = selectedTrack;
      lastSubtitleRef.current = selectedTrack.trackId;
      subtitleExplicitlyOffRef.current = false;
    }
  }, [selectedTrack]);

  const mediaDomain = media.ref?.domain ?? media.metadata?.domain;
  const profileAudioPreference = useMemo(
    () => buildProfileAudioPreference(preferences, mediaDomain),
    [preferences, mediaDomain],
  );

  // Load each committed stream into UnifiedPlaybackEngine with preserved state.
  useEffect(() => {
    if (restart !== "Retry") setVideoError(null);
    ui.resetTiming();
    setUpNextDismissed(false);
    setWebgpuExtras({ subtitles: [], chapters: [] });
    if (!source || restart || !source.playback.primaryStream?.streamUrl) {
      engine.clear();
      return;
    }
    const stream = source.playback.primaryStream;
    const sizeBytes = stream.sizeBytes ? Number(stream.sizeBytes) : undefined;
    engine.load(source.engineMode, {
      streamUrl: stream.streamUrl,
      container: stream.container,
      sizeBytes,
      videoWidth: stream.width,
      videoHeight: stream.height,
      startSeconds: source.initialState.time,
      paused: source.initialState.paused,
      playbackRate: source.initialState.rate,
      volume: source.initialState.volume,
      muted: source.initialState.muted,
      preferredAudioTrack:
        source.initialState.audioTrack ?? profileAudioPreference,
      shaderPreset,
      hdrOutput,
      hdrDisplaySupported: session.hdrDisplaySupported,
    });
    // Only re-load when the committed source or restart state changes;
    // live shader/HDR/volume toggles update the running engine directly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, restart, engine, ui.resetTiming]);

  useEffect(() => {
    engine.setShaderPreset(shaderPreset);
  }, [engine, shaderPreset]);

  useEffect(() => {
    engine.setHdrOutput(hdrOutput);
  }, [engine, hdrOutput]);

  useEffect(() => {
    engine.setStatsVisible(showStats);
  }, [engine, showStats]);

  const { reportProgress, reportKeepaliveProgress } = usePlayerProgress({
    client,
    engine,
    profileId,
    canonicalMediaId,
    canonicalEpisodeId,
    activeSessionId,
    isCurrentSession: session.isCurrent,
    onProgress,
  });
  beforeSuspendRef.current = reportKeepaliveProgress;

  useEffect(() => {
    const unsubEnded = engine.on("ended", () => {
      if (session.isCurrent(activeSessionId)) {
        reportProgress(true);
        session.finish("Replay");
      }
    });
    const unsubError = engine.on("error", (err) => {
      if (
        !streamUrl ||
        !session.isCurrent(activeSessionId) ||
        session.recoverVideoError()
      ) {
        return;
      }
      void session
        .failoverStream(mapMediaErrorToReason(err.mediaError))
        .then((switched) => {
          if (!switched) {
            setVideoError(err.message);
            session.finish("Retry");
          }
        });
    });
    return () => {
      unsubEnded();
      unsubError();
    };
  }, [engine, activeSessionId, streamUrl, session, reportProgress]);

  const subtitles = useSubtitleTrack(
    client,
    profileId,
    selectedTrack,
    engine,
    ui.currentTime,
    effectivePlayback?.fontUrls,
    {
      preferPlainText: !assStyling,
      delaySeconds: subtitleDelay,
      sessionId: activeSessionId,
      isSwitching: session.isSwitching,
    },
  );

  const isCaching =
    session.cacheProgress?.state === "CACHE_STATE_QUEUED" ||
    session.cacheProgress?.state === "CACHE_STATE_CACHING";
  const hasBlockingState = Boolean(session.error || videoError || restart);
  const awaitingStream =
    !mediaReady ||
    (session.loading && !isCaching) ||
    (!source && !isCaching && !hasBlockingState);
  const engineOpening =
    Boolean(source && !restart) &&
    !ui.ready &&
    !ui.paused &&
    !ui.needsUserGesture &&
    !source!.initialState.paused &&
    !hasBlockingState;
  const isReopening = ui.diagnostics.recoveryStatus === "reopening";
  const isInitialLoad =
    (awaitingStream || engineOpening) &&
    !hasBlockingState &&
    ui.duration <= 0 &&
    !isReopening;
  const showSpinner =
    (awaitingStream ||
      ((engineOpening || ui.buffering) && !ui.needsUserGesture)) &&
    !isCaching &&
    !hasBlockingState;

  const isPlayableNow = useCallback(() => {
    if (!effectivePlayback || isCaching || restart) return false;
    if (isReopening) return true;
    if (!session.loading && (ui.needsUserGesture || engine.needsUserGesture)) {
      return true;
    }
    return engine.kind === "webgpu"
      ? engine.ready && ui.ready
      : engine.ready || engine.duration > 0;
  }, [
    effectivePlayback,
    isCaching,
    restart,
    isReopening,
    session.loading,
    engine,
    ui.needsUserGesture,
    ui.ready,
    ui.duration,
  ]);

  const isSeekableNow = useCallback(() => {
    if (!effectivePlayback || isCaching || restart) return false;
    const dur = Math.max(ui.duration, engine.duration);
    if (!(dur > 0)) return false;
    return engine.kind !== "webgpu" || (engine.ready && ui.ready);
  }, [effectivePlayback, isCaching, restart, engine, ui.duration, ui.ready]);

  const canTogglePlay = isPlayableNow();
  const canSeek = isSeekableNow();
  const playDisabled = !canTogglePlay;

  const hasCommittedOnceRef = useRef(false);
  useEffect(() => {
    hasCommittedOnceRef.current = false;
  }, [canonicalMediaId, canonicalEpisodeId, launchId, startFromBeginning]);
  if (source) hasCommittedOnceRef.current = true;

  const initialResumeSeconds =
    !startFromBeginning && (resumePositionSeconds ?? 0) > 10
      ? resumePositionSeconds!
      : 0;
  const seededTime = source
    ? source.initialState.time
    : hasCommittedOnceRef.current
      ? 0
      : initialResumeSeconds;
  const displayedTime =
    seededTime > 0 &&
    !restart &&
    (!source || (!ui.ready && ui.currentTime === 0 && ui.duration <= 0))
      ? seededTime
      : ui.currentTime;

  const handleSelectSubtitle = useCallback(
    (trackId: string) => {
      subtitleExplicitlyOffRef.current = trackId === "";
      if (trackId === "") activeSubtitleTrackRef.current = null;
      setSelectedSubtitleId(trackId);
    },
    [setSelectedSubtitleId],
  );

  const toggleSubtitlesShortcut = useCallback(() => {
    if (selectedSubtitleId) {
      lastSubtitleRef.current = selectedSubtitleId;
      handleSelectSubtitle("");
      showTransientToast("Subtitles off");
    } else {
      const next =
        lastSubtitleRef.current ||
        effectivePlayback?.subtitles?.[0]?.trackId ||
        "";
      if (next) {
        handleSelectSubtitle(next);
        showTransientToast("Subtitles on");
      }
    }
  }, [
    selectedSubtitleId,
    effectivePlayback,
    handleSelectSubtitle,
    showTransientToast,
  ]);

  const selectOption = useCallback(
    (option: RankedStreamOption, restartZero: boolean) => {
      const isUncached =
        option.availability ===
          "AVAILABILITY_STATE_UNCACHED_DOWNLOAD_REQUIRED" &&
        option.acquisitionAllowed === true;
      session.selectVersion(option.optionId, isUncached, restartZero);
    },
    [session],
  );

  const changeShaderPreset = useCallback((preset: ShaderPresetId) => {
    setShaderPreset(preset);
    writeSavedShaderPreset(preset);
  }, []);

  const toggleHdrOutput = useCallback((enabled: boolean) => {
    setHdrOutput(enabled);
    writeSavedHdrOutput(enabled);
  }, []);

  return {
    engine,
    ui,
    session: { ...session, setSelectedSubtitleId: handleSelectSubtitle },
    effectivePlayback,
    selectedTrack,
    subtitles,
    canonicalMediaId,
    canonicalEpisodeId,
    activeSessionId,
    streamUrl,
    streamContainer,
    engineMode,
    restart,
    isCaching,
    isInitialLoad,
    showSpinner,
    canTogglePlay,
    canSeek,
    isPlayableNow,
    isSeekableNow,
    playDisabled,
    displayedTime,
    videoError,
    localToast,
    shaderPreset,
    shaderLoading,
    hdrOutput,
    assStyling,
    subtitleDelay,
    autoNext,
    autoSkipIntro,
    autoSkipOutro,
    upNextDismissed,
    setAssStyling,
    setSubtitleDelay,
    setAutoNext,
    setAutoSkipIntro,
    setAutoSkipOutro,
    setUpNextDismissed,
    changeShaderPreset,
    toggleHdrOutput,
    toggleSubtitlesShortcut,
    selectOption,
    showTransientToast,
  };
}
