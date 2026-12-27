import { useEffect, useMemo, useRef, useState } from "react";
import {
  ConnectRpcError,
  type SuyoriConnectClient,
} from "../api/connectClient.ts";
import type { FetchSubtitleResponse, SubtitleTrack } from "../api/types.ts";
import { mountAss, type AssMountHandle, type AssRenderTarget } from "./assRenderer.ts";
import type { PlaybackEngine } from "./engine/types.ts";
import { EmbeddedTrack } from "./matroska/embedded.ts";
import { EmbeddedPgsTrack, EmbeddedTextTrack } from "./matroska/extras.ts";
import {
  fetchMediaAsset,
  MediaAssetHttpError,
  parseRetryAfterSeconds,
  readAssetBytes,
  waitAbortable,
} from "./mediaAssets.ts";
import { renderPgsDisplaySet } from "./pgsRenderer.ts";
import {
  decodeSubtitlePayload,
  findActiveCueText,
  normalizeToWebVtt,
  parseWebVttCues,
  type SubtitleCue,
} from "./subtitles.ts";

const SUBTITLE_RPC_MAX_RETRIES = 5;
const SUBTITLE_ERROR_DISMISS_MS = 4_500;
const PROGRESSIVE_SUBTITLE_HEADERS = { "X-Suyori-Subtitle-Progressive": "1" };
const PROGRESSIVE_POLL_INITIAL_INTERVAL_MS = 1_000;
const PROGRESSIVE_POLL_INITIAL_COUNT = 5;
const PROGRESSIVE_POLL_STEADY_INTERVAL_MS = 2_500;
const PROGRESSIVE_POLL_MAX_ATTEMPTS = 60;
const PROGRESSIVE_POLL_MAX_CONSECUTIVE_ERRORS = 5;

export function isSuppressedSubtitleError(
  err: unknown,
  signal: AbortSignal,
): boolean {
  if (signal.aborted) return true;
  if (err instanceof MediaAssetHttpError && err.status === 410) return true;
  if (err instanceof ConnectRpcError && err.httpStatus === 410) return true;
  if (err instanceof Error && err.name === "AbortError") return true;
  if (
    typeof DOMException !== "undefined" &&
    err instanceof DOMException &&
    err.name === "AbortError"
  ) {
    return true;
  }
  return false;
}

async function fetchSubtitleRpcWithRetry(
  client: SuyoriConnectClient,
  profileId: string,
  track: SubtitleTrack,
  signal: AbortSignal,
  retries = SUBTITLE_RPC_MAX_RETRIES,
): Promise<FetchSubtitleResponse> {
  try {
    return await client.playback.fetchSubtitle(
      {
        profileId,
        sourcePluginId: track.sourcePluginId ?? "",
        trackId: track.trackId,
      },
      signal,
    );
  } catch (err) {
    if (
      !signal.aborted &&
      retries > 0 &&
      err instanceof ConnectRpcError &&
      err.httpStatus === 503
    ) {
      const delaySec = parseRetryAfterSeconds(err.retryAfter);
      await waitAbortable(Math.round(delaySec * 1000), signal);
      return fetchSubtitleRpcWithRetry(
        client,
        profileId,
        track,
        signal,
        retries - 1,
      );
    }
    throw err;
  }
}

export interface UseSubtitleTrackResult {
  subtitleBlobUrl: string | null;
  displayedCue: string;
  subtitleError: string | null;
  assActive: boolean;
  pgsActive: boolean;
}

/** Styled tracks use libass (JASSUB), bitmap tracks use the PGS canvas renderer,
 * and WebVTT/SRT tracks render via normalized cues with plain-text fallback. */
export function useSubtitleTrack(
  client: SuyoriConnectClient,
  profileId: string,
  selectedTrack: SubtitleTrack | undefined,
  engine: PlaybackEngine,
  currentTime: number,
  sharedFontUrls?: string[],
  options?: {
    preferPlainText?: boolean;
    delaySeconds?: number;
    sessionId?: string;
    isSwitching?: () => boolean;
  },
): UseSubtitleTrackResult {
  const preferPlainText = options?.preferPlainText ?? false;
  const delaySeconds = options?.delaySeconds ?? 0;
  const sessionId = options?.sessionId;
  const isSwitchingRef = useRef(options?.isSwitching);
  isSwitchingRef.current = options?.isSwitching;
  const delaySecondsRef = useRef(delaySeconds);
  delaySecondsRef.current = delaySeconds;
  const assHandleRef = useRef<AssMountHandle | null>(null);
  const pgsDrawRef = useRef<((timeSec: number) => void) | null>(null);
  const generationRef = useRef(0);
  const [subtitleBlobUrl, setSubtitleBlobUrl] = useState<string | null>(null);
  const [subtitleCues, setSubtitleCues] = useState<SubtitleCue[]>([]);
  const [nativeActiveCue, setNativeActiveCue] = useState<string>("");
  const [subtitleError, setSubtitleError] = useState<string | null>(null);
  const [assActive, setAssActive] = useState(false);
  const [pgsActive, setPgsActive] = useState(false);

  useEffect(() => {
    if (!subtitleError) return;
    const timer = window.setTimeout(
      () => setSubtitleError(null),
      SUBTITLE_ERROR_DISMISS_MS,
    );
    return () => window.clearTimeout(timer);
  }, [subtitleError]);

  // Render embedded PGS bitmap subtitles directly to a transparent canvas overlay.
  useEffect(() => {
    setPgsActive(false);
    if (!(selectedTrack instanceof EmbeddedPgsTrack)) return;

    const canvas = document.createElement("canvas");
    canvas.dataset.testid = "pgs-overlay";
    canvas.className = "ass-overlay";
    canvas.setAttribute("aria-hidden", "true");
    const unmountCanvas = engine.mountOverlayCanvas(canvas);
    setPgsActive(true);

    const draw = (timeSec: number) => {
      const displaySet = selectedTrack.getDisplaySetAt(
        Math.max(0, timeSec - delaySecondsRef.current),
      );
      renderPgsDisplaySet(canvas, displaySet);
    };
    pgsDrawRef.current = draw;

    draw(engine.currentTime);
    const unsubTrack = selectedTrack.subscribe(() => draw(engine.currentTime));
    const unsubTime = engine.on("timeupdate", ({ currentTime: sec }) =>
      draw(sec),
    );
    const unsubSeek = engine.on("seeked", ({ currentTime: sec }) => draw(sec));

    return () => {
      pgsDrawRef.current = null;
      unsubTrack();
      unsubTime();
      unsubSeek();
      unmountCanvas();
      setPgsActive(false);
    };
  }, [selectedTrack, engine]);

  // Update JASSUB renderer.timeOffset and PGS display in-place on delay change
  // without tearing down the worker or re-fetching fonts.
  useEffect(() => {
    assHandleRef.current?.setDelaySeconds(delaySeconds);
    pgsDrawRef.current?.(engine.currentTime);
  }, [delaySeconds, engine]);

  useEffect(() => {
    setNativeActiveCue("");
    setSubtitleError(null);
    setSubtitleBlobUrl(null);
    setSubtitleCues([]);
    setAssActive(false);
    if (
      !selectedTrack ||
      selectedTrack instanceof EmbeddedPgsTrack ||
      !profileId
    ) {
      return;
    }

    const controller = new AbortController();
    const { signal } = controller;
    const generation = ++generationRef.current;
    const isStale = () => signal.aborted || generation !== generationRef.current;
    let createdBlobUrl: string | null = null;
    let unsubscribe: (() => void) | undefined;
    let refreshTimer: number | undefined;

    const assTarget: AssRenderTarget = {
      mountOverlayCanvas: (canvas) => engine.mountOverlayCanvas(canvas),
      getTimeSeconds: () => engine.currentTime,
      getPresentedTimeSeconds: () => engine.getPresentedTimeSeconds?.() ?? null,
      getVideoSize: () => engine.videoSize,
      subscribeTime: (cb) => engine.on("timeupdate", () => cb()),
      subscribeSeeked: (cb) => engine.on("seeked", () => cb()),
      getNativeVideoElement: () => engine.getNativeVideoElement?.() ?? null,
    };

    const load = async (track: SubtitleTrack) => {
      if (track instanceof EmbeddedTextTrack) {
        const syncText = () => {
          if (isStale()) return;
          if (createdBlobUrl) URL.revokeObjectURL(createdBlobUrl);
          const vtt = track.toWebVtt();
          const blob = new Blob([vtt], { type: "text/vtt;charset=utf-8" });
          createdBlobUrl = URL.createObjectURL(blob);
          setSubtitleCues(parseWebVttCues(vtt));
          setSubtitleBlobUrl(createdBlobUrl);
        };
        syncText();
        unsubscribe = track.subscribe(() => {
          window.clearTimeout(refreshTimer);
          refreshTimer = window.setTimeout(syncText, 80);
        });
        return;
      }

      const embedded = track instanceof EmbeddedTrack ? track : undefined;
      let progressiveIncomplete = false;
      let lastEtag: string | null = null;
      let res: { payload?: string; format?: string; contentType?: string };
      if (embedded) {
        res = { payload: embedded.header, format: embedded.format };
      } else if (track.url) {
        const assetRes = await fetchMediaAsset(
          track.url,
          signal,
          undefined,
          undefined,
          "GET",
          PROGRESSIVE_SUBTITLE_HEADERS,
        );
        progressiveIncomplete =
          assetRes.headers
            .get("x-suyori-subtitle-complete")
            ?.trim()
            .toLowerCase() === "false";
        lastEtag = assetRes.headers.get("etag")?.trim() || null;
        res = {
          payload: new TextDecoder().decode(
            await readAssetBytes(assetRes, 16 * 1024 * 1024),
          ),
          format: track.format,
        };
      } else {
        res = await fetchSubtitleRpcWithRetry(client, profileId, track, signal);
      }
      if (isStale()) return;
      let currentRawText = decodeSubtitlePayload(res.payload ?? "");
      const format = (res.format || track.format || "").toLowerCase();
      let nativeActive = false;
      const native = (overrideText?: string) => {
        if (isStale()) return;
        nativeActive = true;
        if (createdBlobUrl) URL.revokeObjectURL(createdBlobUrl);
        const vtt = normalizeToWebVtt(
          embedded?.toScript() ?? overrideText ?? currentRawText,
          format,
          res.contentType,
        );
        const blob = new Blob([vtt], { type: "text/vtt;charset=utf-8" });
        createdBlobUrl = URL.createObjectURL(blob);
        setSubtitleCues(parseWebVttCues(vtt));
        setSubtitleBlobUrl(createdBlobUrl);
      };
      if (
        !preferPlainText &&
        (format === "ass" ||
          format === "ssa" ||
          /^\[Script Info\]/im.test(currentRawText))
      ) {
        const fallback = () => {
          if (isStale() || createdBlobUrl || isSwitchingRef.current?.()) return;
          assHandleRef.current = null;
          setAssActive(false);
          setSubtitleError("Styled subtitles unavailable. Showing plain text.");
          native();
          unsubscribe = embedded?.subscribe(() => {
            window.clearTimeout(refreshTimer);
            refreshTimer = window.setTimeout(native, 100);
          }, false);
        };
        const fonts = [...(track.fontUrls ?? []), ...(sharedFontUrls ?? [])];
        setAssActive(true);
        const handle = await mountAss(
          assTarget,
          currentRawText,
          fonts,
          signal,
          fallback,
          embedded,
          { delaySeconds: delaySecondsRef.current, sessionId },
        ).catch((err) => {
          if (
            isStale() ||
            isSuppressedSubtitleError(err, signal) ||
            isSwitchingRef.current?.()
          ) {
            if (!isStale()) setAssActive(false);
            return null;
          }
          fallback();
          return null;
        });
        if (!isStale() && handle) {
          assHandleRef.current = handle;
          handle.setDelaySeconds(delaySecondsRef.current);
        }
      } else {
        native();
        if (embedded) {
          unsubscribe = embedded.subscribe(() => {
            window.clearTimeout(refreshTimer);
            refreshTimer = window.setTimeout(native, 100);
          }, false);
        }
      }

      if (progressiveIncomplete && track.url && !isStale()) {
        let consecutiveErrors = 0;
        for (
          let attempt = 0;
          attempt < PROGRESSIVE_POLL_MAX_ATTEMPTS;
          attempt += 1
        ) {
          const intervalMs =
            attempt < PROGRESSIVE_POLL_INITIAL_COUNT
              ? PROGRESSIVE_POLL_INITIAL_INTERVAL_MS
              : PROGRESSIVE_POLL_STEADY_INTERVAL_MS;
          try {
            await waitAbortable(intervalMs, signal);
          } catch {
            break;
          }
          if (isStale()) break;
          try {
            const pollHeaders = lastEtag
              ? { ...PROGRESSIVE_SUBTITLE_HEADERS, "If-None-Match": lastEtag }
              : PROGRESSIVE_SUBTITLE_HEADERS;
            const pollRes = await fetchMediaAsset(
              track.url,
              signal,
              undefined,
              2,
              "GET",
              pollHeaders,
              Boolean(lastEtag),
            );
            if (isStale()) break;
            const completeHeader = pollRes.headers
              .get("x-suyori-subtitle-complete")
              ?.trim()
              .toLowerCase();
            if (pollRes.status === 304) {
              consecutiveErrors = 0;
              const nextEtag = pollRes.headers.get("etag")?.trim();
              if (nextEtag) lastEtag = nextEtag;
              if (completeHeader !== "false") {
                break;
              }
              continue;
            }
            const nextEtag = pollRes.headers.get("etag")?.trim();
            if (nextEtag) lastEtag = nextEtag;
            const nextBytes = await readAssetBytes(pollRes, 16 * 1024 * 1024);
            if (isStale()) break;
            consecutiveErrors = 0;
            const nextText = decodeSubtitlePayload(
              new TextDecoder().decode(nextBytes),
            );
            if (nextText && nextText !== currentRawText) {
              currentRawText = nextText;
              if (assHandleRef.current) {
                await assHandleRef.current.updateTrackContent(nextText);
              } else if (nativeActive) {
                native(nextText);
              }
            }
            if (completeHeader !== "false") {
              break;
            }
          } catch (err) {
            if (isStale() || isSuppressedSubtitleError(err, signal)) break;
            consecutiveErrors += 1;
            if (consecutiveErrors >= PROGRESSIVE_POLL_MAX_CONSECUTIVE_ERRORS) {
              break;
            }
          }
        }
      }
    };

    void load(selectedTrack).catch((err) => {
      if (
        isStale() ||
        isSuppressedSubtitleError(err, signal) ||
        isSwitchingRef.current?.()
      ) {
        return;
      }
      setSubtitleError("Unable to load the selected subtitle track.");
    });
    return () => {
      assHandleRef.current = null;
      generationRef.current += 1;
      controller.abort();
      unsubscribe?.();
      window.clearTimeout(refreshTimer);
      if (createdBlobUrl) URL.revokeObjectURL(createdBlobUrl);
    };
  }, [
    client,
    profileId,
    selectedTrack,
    sharedFontUrls,
    engine,
    preferPlainText,
    sessionId,
  ]);

  useEffect(() => {
    if (!subtitleBlobUrl || engine.kind !== "html5") return;
    return engine.subscribeNativeTextCues(setNativeActiveCue);
  }, [subtitleBlobUrl, engine]);

  const displayedCue = useMemo(() => {
    if (!selectedTrack || pgsActive) return "";
    if (engine.kind === "html5" && delaySeconds === 0 && nativeActiveCue) {
      return nativeActiveCue;
    }
    return findActiveCueText(
      subtitleCues,
      Math.max(0, currentTime - delaySeconds),
    );
  }, [
    selectedTrack,
    pgsActive,
    engine.kind,
    nativeActiveCue,
    subtitleCues,
    currentTime,
    delaySeconds,
  ]);

  return { subtitleBlobUrl, displayedCue, subtitleError, assActive, pgsActive };
}
