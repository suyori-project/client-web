import { useEffect, useState } from "react";
import type { SuyoriConnectClient } from "../api/connectClient.ts";
import type { ResolvePlaybackResponse } from "../api/types.ts";
import { probeBrowserCapabilities } from "./capabilities.ts";
import { sanitizeMediaErrorMessage } from "./videoError.ts";

interface PlaybackTarget {
  profileId: string;
  canonicalMediaId: string;
  canonicalEpisodeId?: string;
  mediaReady: boolean;
}

/** A playback session and its subtitle handles belong to one profile and episode. */
export function usePlaybackSession(
  client: SuyoriConnectClient,
  {
    profileId,
    canonicalMediaId,
    canonicalEpisodeId,
    mediaReady,
  }: PlaybackTarget,
) {
  const [playback, setPlayback] = useState<ResolvePlaybackResponse | null>(
    null,
  );
  const [selectedSubtitleId, setSelectedSubtitleId] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setError(null);
    setPlayback(null);
    setSelectedSubtitleId("");
    if (!mediaReady || !profileId || !canonicalMediaId) {
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    const { signal } = controller;
    let sessionId: string | undefined;
    function release() {
      if (!sessionId) return;
      void client.playback
        .stopPlaybackSession({
          profileId,
          playbackSessionId: sessionId,
        })
        .catch(() => {});
      sessionId = undefined;
    }

    async function resolve() {
      setLoading(true);
      try {
        const { capabilities } = await probeBrowserCapabilities();
        if (signal.aborted) return;
        const result = await client.playback.resolvePlayback(
          {
            profileId,
            canonicalMediaId,
            canonicalEpisodeId,
            client: capabilities,
          },
          signal,
        );
        sessionId = result.primaryStream?.sessionId;
        if (signal.aborted) return release();
        if (!result.primaryStream?.streamUrl) {
          release();
          throw new Error("No compatible stream is available.");
        }
        setPlayback(result);
        setSelectedSubtitleId(result.subtitles?.[0]?.trackId ?? "");
      } catch (err) {
        if (!signal.aborted) {
          const detail =
            err instanceof Error && sanitizeMediaErrorMessage(err.message);
          setError(detail || "Unable to resolve playback stream.");
        }
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    }

    void resolve();
    return () => {
      controller.abort();
      release();
    };
  }, [client, profileId, canonicalMediaId, canonicalEpisodeId, mediaReady]);

  return {
    playback,
    selectedSubtitleId,
    setSelectedSubtitleId,
    loading,
    error,
  };
}
