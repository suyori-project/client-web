import { useEffect, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { SuyoriConnectClient } from "../api/connectClient.ts";
import type { ResolvePlaybackResponse } from "../api/types.ts";
import { probeBrowserCapabilities } from "./capabilities.ts";
import { prepareMatroska } from "./matroska/pipeline.ts";
import { sanitizeMediaErrorMessage } from "./videoError.ts";

interface PlaybackTarget {
  profileId: string;
  canonicalMediaId: string;
  canonicalEpisodeId?: string;
  mediaReady: boolean;
  videoRef: RefObject<HTMLVideoElement | null>;
}

interface Lease {
  sessionId?: string;
  controller: AbortController;
  playback?: ResolvePlaybackResponse;
  demuxed?: boolean;
}

interface Controls {
  select: (id: string) => void;
  recover: () => boolean;
}

function isMatroska(container?: string) {
  return ["mkv", "matroska", "x-matroska"].includes(
    container?.toLowerCase() ?? "",
  );
}

/** Keep the active source while negotiating a replacement. A request owns its
 * server session and its browser resources until it is superseded or stopped. */
export function usePlaybackSession(
  client: SuyoriConnectClient,
  {
    profileId,
    canonicalMediaId,
    canonicalEpisodeId,
    mediaReady,
    videoRef,
  }: PlaybackTarget,
) {
  const [source, setSource] = useState<{
    playback: ResolvePlaybackResponse;
    demuxed: boolean;
  } | null>(null);
  const [selectedSubtitleId, setSelectedSubtitleId] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const controls = useRef<Controls | null>(null);
  const resume = useRef<{
    time: number;
    playing: boolean;
    rate: number;
  } | null>(null);

  useEffect(() => {
    setError(null);
    setSource(null);
    setSelectedSubtitleId("");
    resume.current = null;
    if (!mediaReady || !profileId || !canonicalMediaId) {
      setLoading(false);
      return;
    }

    let active: Lease | undefined;
    let pending: Lease | undefined;
    let demuxFailed = false;

    function release(lease?: Lease) {
      if (!lease) return;
      lease.controller.abort();
      if (!lease.sessionId) return;
      void client.playback
        .stopPlaybackSession({
          profileId,
          playbackSessionId: lease.sessionId,
        })
        .catch(() => {});
      lease.sessionId = undefined;
    }

    function recover() {
      if (!active?.demuxed) return false;
      if (demuxFailed) return Boolean(pending);
      demuxFailed = true;
      if (!pending) void resolve(active.playback?.selectedOptionId);
      return true;
    }

    async function resolve(preferredOptionId?: string) {
      release(pending);
      const lease: Lease = { controller: new AbortController() };
      pending = lease;
      const { signal } = lease.controller;
      setLoading(true);
      setError(null);
      try {
        const { capabilities, diagnostics } = await probeBrowserCapabilities();
        signal.throwIfAborted();
        if (demuxFailed) {
          capabilities.directContainers = capabilities.directContainers.filter(
            (c) => !isMatroska(c),
          );
        }
        const result = await client.playback.resolvePlayback(
          {
            profileId,
            canonicalMediaId,
            canonicalEpisodeId,
            client: capabilities,
            preferredOptionId,
          },
          signal,
        );
        const stream = result.primaryStream;
        lease.sessionId = stream?.sessionId;
        signal.throwIfAborted();
        if (!stream?.streamUrl)
          throw new Error("No compatible stream is available.");
        const video = videoRef.current;
        if (isMatroska(stream.container)) {
          if (
            !video ||
            demuxFailed ||
            !capabilities.directContainers.includes("mkv")
          ) {
            throw new Error("No compatible stream is available.");
          }
          try {
            if (
              stream.videoCodec &&
              !diagnostics.demux.mseCodecs.includes(
                stream.videoCodec.toLowerCase(),
              )
            )
              throw new Error("Unsupported video codec.");
            const local = await prepareMatroska(stream, video, signal, () => {
              if (active === lease) recover();
            });
            signal.throwIfAborted();
            lease.demuxed = true;
            result.primaryStream = { ...stream, streamUrl: local.url };
            result.subtitles = [
              ...local.subtitles,
              ...(result.subtitles ?? []),
            ];
            if (local.chapters.length) result.chapters = local.chapters;
          } catch {
            if (signal.aborted) return;
            // Withdraw MKV once for this episode. Core re-ranks against the
            // remaining capabilities, including any lossless remux path.
            demuxFailed = true;
            void resolve(preferredOptionId ?? result.selectedOptionId);
            return;
          }
        }

        const previous = active;
        if (previous && video) {
          resume.current ??= {
            time: video.currentTime,
            playing: !video.paused && !video.ended,
            rate: video.playbackRate,
          };
        }
        lease.playback = result;
        active = lease;
        const show = () => {
          setSource({ playback: result, demuxed: Boolean(lease.demuxed) });
          setSelectedSubtitleId((id) => {
            if (previous && !id) return "";
            const old = previous?.playback?.subtitles?.find(
              (t) => t.trackId === id,
            );
            const matching =
              old &&
              result.subtitles?.find(
                (t) => t.language === old.language && t.format === old.format,
              );
            return matching?.trackId ?? result.subtitles?.[0]?.trackId ?? "";
          });
        };
        // Firefox expires an unattached MediaSource URL at the end of
        // the creating task. Commit its video src before React yields.
        if (lease.demuxed) flushSync(show);
        else show();
        release(previous);
      } catch (err) {
        if (!signal.aborted) {
          const detail =
            err instanceof Error && sanitizeMediaErrorMessage(err.message);
          setError(detail || "Unable to resolve playback stream.");
        }
      } finally {
        if (active !== lease) release(lease);
        if (pending === lease) {
          pending = undefined;
          setLoading(false);
        }
      }
    }

    controls.current = { select: (id) => void resolve(id), recover };
    void resolve();
    return () => {
      controls.current = null;
      const requested = pending;
      pending = undefined;
      release(requested);
      release(active);
    };
  }, [
    client,
    profileId,
    canonicalMediaId,
    canonicalEpisodeId,
    mediaReady,
    videoRef,
  ]);

  function resumePlayback(video: HTMLVideoElement) {
    if (!resume.current || !video.duration) return;
    const { time, playing, rate } = resume.current;
    resume.current = null;
    video.currentTime = Math.min(time, video.duration);
    video.playbackRate = rate;
    if (playing) void video.play().catch(() => {});
  }

  return {
    playback: source?.playback ?? null,
    selectedSubtitleId,
    setSelectedSubtitleId,
    loading,
    error,
    demuxed: source?.demuxed ?? false,
    selectVersion: (id: string) => controls.current?.select(id),
    recoverVideoError: () => controls.current?.recover() ?? false,
    resumePlayback,
  };
}
