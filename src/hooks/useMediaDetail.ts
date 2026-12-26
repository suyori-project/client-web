import { useEffect, useRef, useState } from "react";
import type { SuyoriConnectClient } from "../api/connectClient.ts";
import type {
  CanonicalMedia,
  CanonicalMediaRelation,
  EpisodeMetadata,
  LibraryEntry,
  PlaybackResumeState,
} from "../api/types.ts";
import { viewCache } from "../state/viewCache.ts";
import { isEpisodeWatched, isRegularEpisode } from "../ui/mediaHelpers.ts";

export function pickInitialEpisode(
  episodes: EpisodeMetadata[],
  entry?: LibraryEntry,
): EpisodeMetadata | undefined {
  if (episodes.length === 0) return undefined;
  const firstUnwatchedRegular = episodes.find(
    (ep, idx) => isRegularEpisode(ep) && !isEpisodeWatched(ep, entry, idx),
  );
  if (firstUnwatchedRegular) return firstUnwatchedRegular;
  const firstUnwatched = episodes.find(
    (ep, idx) => !isEpisodeWatched(ep, entry, idx),
  );
  return firstUnwatched ?? episodes[0];
}

export function useMediaDetail(
  client: SuyoriConnectClient,
  profileId?: string,
) {
  const [media, setMedia] = useState<CanonicalMedia | null>(null);
  const [relations, setRelations] = useState<CanonicalMediaRelation[]>([]);
  const [episodes, setEpisodes] = useState<EpisodeMetadata[]>([]);
  const [episodeProgress, setEpisodeProgress] = useState<PlaybackResumeState[]>(
    [],
  );
  const [episode, selectEpisode] = useState<EpisodeMetadata>();
  const [status, setStatus] = useState<"loading" | "ready" | "failed">(
    "loading",
  );
  const request = useRef<AbortController | null>(null);
  const bgRefreshRequests = useRef<Set<AbortController>>(new Set());
  const mediaRef = useRef(media);
  mediaRef.current = media;
  const statusRef = useRef(status);
  statusRef.current = status;

  useEffect(
    () => () => {
      request.current?.abort();
      for (const ac of bgRefreshRequests.current) ac.abort();
      bgRefreshRequests.current.clear();
    },
    [client, profileId],
  );

  async function load(summary: CanonicalMedia, refresh = false) {
    const canonicalMediaId = summary.ref?.canonicalId;
    const domain = summary.ref?.domain ?? summary.metadata?.domain;
    if (!profileId || !canonicalMediaId) return undefined;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;

    const cached = !refresh
      ? viewCache.getMediaDetail(profileId, canonicalMediaId)
      : undefined;

    if (!refresh) {
      if (cached) {
        setMedia(cached.media);
        setEpisodes(cached.episodes);
        setEpisodeProgress(cached.episodeProgress);
        setRelations(cached.relations);
        selectEpisode(pickInitialEpisode(cached.episodes, cached.media.profileEntry));
        setStatus("ready");
      } else {
        setMedia(summary);
        setStatus("loading");
        selectEpisode(undefined);
        setEpisodes([]);
        setEpisodeProgress([]);
        setRelations([]);
      }
    }
    try {
      const detail = await client.media.getMedia(
        { profileId, canonicalMediaId },
        signal,
      );
      if (signal.aborted) return undefined;
      const next = detail.media;
      if (
        next?.ref?.canonicalId !== canonicalMediaId ||
        (domain && (next.ref.domain ?? next.metadata?.domain) !== domain) ||
        (next.profileEntry && next.profileEntry.profileId !== profileId)
      )
        throw new Error("Unexpected media detail");
      const list = detail.episodes ?? [];
      const progress = detail.episodeProgress ?? [];
      const rels = detail.relations ?? [];
      viewCache.setMediaDetail(profileId, canonicalMediaId, {
        media: next,
        episodes: list,
        episodeProgress: progress,
        relations: rels,
        updatedAt: Date.now(),
      });
      viewCache.patchMediaEntry(
        profileId,
        canonicalMediaId,
        (item) => ({ ...item, profileEntry: next.profileEntry }),
        next,
      );
      setMedia(next);
      setEpisodes(list);
      setEpisodeProgress(progress);
      setRelations(rels);
      const picked = pickInitialEpisode(list, next.profileEntry);
      if (!refresh && !cached) selectEpisode(picked);
      setStatus("ready");
      return {
        media: next,
        episodes: list,
        episodeProgress: progress,
        episode: picked,
      };
    } catch {
      // A failed background/cached refresh leaves known state in place. A cold
      // selection must resolve successfully before playback or library changes.
      if (!refresh && !cached && !signal.aborted) setStatus("failed");
      return cached
        ? {
            media: cached.media,
            episodes: cached.episodes,
            episodeProgress: cached.episodeProgress,
            episode: pickInitialEpisode(cached.episodes, cached.media.profileEntry),
          }
        : undefined;
    }
  }

  function refresh(mediaId: string) {
    const current = mediaRef.current;
    if (statusRef.current === "ready" && current?.ref?.canonicalId === mediaId) {
      void load(current, true);
      return;
    }
    if (!profileId || !mediaId) return;
    const controller = new AbortController();
    bgRefreshRequests.current.add(controller);
    void client.media
      .getMedia({ profileId, canonicalMediaId: mediaId }, controller.signal)
      .then((detail) => {
        if (controller.signal.aborted) return;
        const next = detail.media;
        if (
          next?.ref?.canonicalId !== mediaId ||
          (next.profileEntry && next.profileEntry.profileId !== profileId)
        ) {
          return;
        }
        viewCache.setMediaDetail(profileId, mediaId, {
          media: next,
          episodes: detail.episodes ?? [],
          episodeProgress: detail.episodeProgress ?? [],
          relations: detail.relations ?? [],
          updatedAt: Date.now(),
        });
        viewCache.patchMediaEntry(
          profileId,
          mediaId,
          (item) => ({ ...item, profileEntry: next.profileEntry }),
          next,
        );
      })
      .catch(() => {})
      .finally(() => {
        bgRefreshRequests.current.delete(controller);
      });
  }

  function updateEntry(entry?: LibraryEntry) {
    const id = media?.ref?.canonicalId;
    if (
      !id ||
      (entry &&
        (entry.profileId !== profileId || entry.media?.canonicalId !== id))
    )
      return;
    const nextMedia =
      media && media.ref?.canonicalId === id
        ? { ...media, profileEntry: entry }
        : undefined;
    setMedia((current) =>
      current && current.ref?.canonicalId === id
        ? { ...current, profileEntry: entry }
        : current,
    );
    if (profileId) {
      viewCache.patchMediaEntry(
        profileId,
        id,
        (item) => ({
          ...item,
          profileEntry: entry,
        }),
        nextMedia,
      );
    }
  }

  return {
    media,
    relations,
    episodes,
    episodeProgress,
    episode,
    selectEpisode,
    status,
    load,
    refresh,
    updateEntry,
  };
}
