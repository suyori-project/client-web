import { useCallback, useEffect, useRef, useState } from "react";
import type {
  CanonicalMedia,
  EpisodeMetadata,
  RankedStreamOption,
  ReportPlaybackProgressRequest,
} from "../api/types.ts";
import type { AppRoute } from "./useAppRoutes.ts";
import type { useMediaDetail } from "./useMediaDetail.ts";
import { viewCache } from "../state/viewCache.ts";
import { resolveResumeState } from "../ui/mediaHelpers.ts";

function resumeKey(mediaId?: string, episodeId?: string) {
  return mediaId ? `${mediaId}:${episodeId ?? ""}` : "";
}

function storageKey(profileId?: string) {
  return profileId ? `suyori.resume.v1:${profileId}` : "";
}

function readStoredPositions(profileId?: string): Record<string, number> {
  const key = storageKey(profileId);
  if (!key) return {};
  try {
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "number" && Number.isFinite(v) && v > 0) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function writeStoredPositions(
  profileId: string | undefined,
  positions: Record<string, number>,
) {
  const key = storageKey(profileId);
  if (!key) return;
  try {
    window.sessionStorage.setItem(key, JSON.stringify(positions));
  } catch {
    // Ignore storage quota / disabled storage errors.
  }
}

export function usePlaybackLaunch({
  profileId,
  alwaysChoose,
  detail,
  setRoute,
  onEnqueueProgress,
}: {
  profileId?: string;
  alwaysChoose: boolean;
  detail: ReturnType<typeof useMediaDetail>;
  setRoute: (route: AppRoute) => void;
  onEnqueueProgress: (event: ReportPlaybackProgressRequest) => void;
}) {
  const [selectedOptionId, setSelectedOptionId] = useState<string | undefined>();
  const [acquireUncached, setAcquireUncached] = useState(false);
  const [startFromBeginning, setStartFromBeginning] = useState(false);
  const [launchId, setLaunchId] = useState(0);
  const [versionsTarget, setVersionsTarget] = useState<{
    media: CanonicalMedia;
    episode?: EpisodeMetadata;
  } | null>(null);
  const [positions, setPositions] = useState<Record<string, number>>(() =>
    readStoredPositions(profileId),
  );
  const launchSeq = useRef(0);

  useEffect(() => {
    setPositions(readStoredPositions(profileId));
  }, [profileId]);

  const recordProgress = useCallback(
    (event: ReportPlaybackProgressRequest) => {
      onEnqueueProgress(event);
      const key = resumeKey(event.canonicalMediaId, event.canonicalEpisodeId);
      if (!key) return;
      const completed =
        event.durationSeconds > 0 &&
        event.positionSeconds >= event.durationSeconds * 0.95;
      if (profileId && event.canonicalMediaId) {
        viewCache.patchMediaResume(
          profileId,
          event.canonicalMediaId,
          event.canonicalEpisodeId,
          event.positionSeconds,
          event.durationSeconds,
          completed,
        );
      }
      setPositions((prev) => {
        const next = { ...prev };
        if (completed || event.positionSeconds <= 10) delete next[key];
        else next[key] = Math.floor(event.positionSeconds);
        writeStoredPositions(profileId, next);
        return next;
      });
    },
    [onEnqueueProgress, profileId],
  );

  const getResumePosition = useCallback(
    (media?: CanonicalMedia | null, episode?: EpisodeMetadata) => {
      const mediaId = media?.ref?.canonicalId;
      const episodeId = episode?.episodeRef?.canonicalEpisodeId;
      const key = resumeKey(mediaId, episodeId);
      if (!key) return undefined;
      const pos = positions[key];
      if (pos && pos > 10) return pos;
      const detailProgress =
        mediaId && detail.media?.ref?.canonicalId === mediaId
          ? detail.episodeProgress
          : undefined;
      const remote = resolveResumeState(media, episodeId, detailProgress);
      if (!remote) return undefined;
      const completed =
        remote.durationSeconds > 0 &&
        remote.positionSeconds >= remote.durationSeconds * 0.95;
      if (completed || remote.positionSeconds <= 10) return undefined;
      return Math.floor(remote.positionSeconds);
    },
    [positions, detail.media, detail.episodeProgress],
  );

  const resolveEpisodeTarget = useCallback(
    async (media: CanonicalMedia, episode: EpisodeMetadata | undefined, seq: number) => {
      const domain = media.ref?.domain ?? media.metadata?.domain;
      let resolvedMedia = media;
      let resolvedEpisode = episode;
      if (!resolvedEpisode && domain !== "MEDIA_DOMAIN_MOVIE") {
        if (
          detail.media &&
          detail.media.ref?.canonicalId === media.ref?.canonicalId &&
          detail.status === "ready" &&
          detail.episode
        ) {
          resolvedMedia = detail.media;
          resolvedEpisode = detail.episode;
        } else {
          const loaded = await detail.load(media);
          if (seq !== launchSeq.current) return null;
          if (loaded) {
            resolvedMedia = loaded.media;
            resolvedEpisode = loaded.episode;
          }
        }
      }
      return { media: resolvedMedia, episode: resolvedEpisode };
    },
    [detail],
  );

  const openVersions = useCallback(
    (media: CanonicalMedia, episode?: EpisodeMetadata) => {
      const domain = media.ref?.domain ?? media.metadata?.domain;
      if (episode || domain === "MEDIA_DOMAIN_MOVIE") {
        setVersionsTarget({ media, episode });
        return;
      }
      const seq = ++launchSeq.current;
      void resolveEpisodeTarget(media, episode, seq).then((target) => {
        if (target) setVersionsTarget(target);
      });
    },
    [resolveEpisodeTarget],
  );

  const startPlayback = useCallback(
    async (
      media: CanonicalMedia,
      episode?: EpisodeMetadata,
      optionId?: string,
      restartFromZero = false,
      acquire = false,
    ) => {
      const seq = ++launchSeq.current;
      if (!optionId && alwaysChoose) {
        const target = await resolveEpisodeTarget(media, episode, seq);
        if (!target) return;
        setVersionsTarget(target);
        return;
      }

      if (media.ref?.canonicalId !== detail.media?.ref?.canonicalId) {
        void detail.load(media);
      }
      if (episode) detail.selectEpisode(episode);
      setSelectedOptionId(optionId);
      setAcquireUncached(acquire);
      setStartFromBeginning(restartFromZero);
      setLaunchId((n) => n + 1);
      setRoute("player");
    },
    [alwaysChoose, detail, resolveEpisodeTarget, setRoute],
  );

  const handleSelectStreamOption = useCallback(
    (option: RankedStreamOption, restartFromZero: boolean) => {
      if (!versionsTarget) return;
      const { media, episode } = versionsTarget;
      const acquire =
        option.availability === "AVAILABILITY_STATE_UNCACHED_DOWNLOAD_REQUIRED" &&
        option.acquisitionAllowed === true;
      setVersionsTarget(null);
      void startPlayback(media, episode, option.optionId, restartFromZero, acquire);
    },
    [versionsTarget, startPlayback],
  );

  return {
    selectedOptionId,
    acquireUncached,
    launchId,
    clearSelectedOptionId: () => {
      setSelectedOptionId(undefined);
      setAcquireUncached(false);
    },
    startFromBeginning,
    versionsTarget,
    openVersions,
    closeVersions: () => setVersionsTarget(null),
    startPlayback,
    handleSelectStreamOption,
    recordProgress,
    getResumePosition,
  };
}
