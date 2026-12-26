import { useEffect } from "react";
import type { SuyoriConnectClient } from "../api/connectClient.ts";
import type { CanonicalMedia } from "../api/types.ts";
import { probeBrowserCapabilities } from "../player/capabilities.ts";
import { viewCache } from "../state/viewCache.ts";
import { pickInitialEpisode } from "./useMediaDetail.ts";

export const DISCOVERY_PREWARM_DEBOUNCE_MS = 300;
export const HOME_DISCOVERY_PREWARM_DELAY_MS = 800;
export const DISCOVERY_PREWARM_TTL_MS = 120_000;
export const DISCOVERY_PREWARM_TIMEOUT_MS = 30_000;
const MAX_PREWARM_ENTRIES = 120;

const prewarmCache = new Map<string, number>();
const detailPrewarmCache = new Map<string, number>();

function pruneCache(cache: Map<string, number>, now: number): void {
  for (const [key, ts] of cache.entries()) {
    if (now - ts >= DISCOVERY_PREWARM_TTL_MS) {
      cache.delete(key);
    }
  }
  while (cache.size > MAX_PREWARM_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/** Clears the in-memory discovery prewarm deduplication caches (used by unit tests). */
export function resetDiscoveryPrewarmCache(): void {
  prewarmCache.clear();
  detailPrewarmCache.clear();
}

export interface DiscoveryPrewarmTarget {
  profileId: string;
  canonicalMediaId: string;
  canonicalEpisodeId?: string;
}

/**
 * Imperatively dispatches a read-only `ListPlaybackOptions` prewarm using the
 * shared TTL + bounded LRU deduplication map. Once dispatched, the RPC uses a
 * standalone timeout (never aborted on caller unmount) so in-flight discovery
 * completes on Core and coalesces with a subsequent `ResolvePlayback`.
 */
export function prewarmPlaybackOptions(
  client: SuyoriConnectClient,
  {
    profileId,
    canonicalMediaId,
    canonicalEpisodeId,
  }: DiscoveryPrewarmTarget,
): boolean {
  if (!profileId || !canonicalMediaId) return false;
  const key = `${profileId}:${canonicalMediaId}:${canonicalEpisodeId ?? ""}`;
  const now = Date.now();
  const recent = prewarmCache.get(key);
  if (recent !== undefined && now - recent < DISCOVERY_PREWARM_TTL_MS) {
    return false;
  }
  prewarmCache.delete(key);
  prewarmCache.set(key, now);
  pruneCache(prewarmCache, now);

  const controller = new AbortController();
  const timeoutId = globalThis.setTimeout(
    () => controller.abort(),
    DISCOVERY_PREWARM_TIMEOUT_MS,
  );

  void probeBrowserCapabilities()
    .then(({ capabilities }) => {
      if (controller.signal.aborted) {
        if (prewarmCache.get(key) === now) {
          prewarmCache.delete(key);
        }
        return;
      }
      return client.playback.listPlaybackOptions(
        {
          profileId,
          canonicalMediaId,
          canonicalEpisodeId,
          client: capabilities,
        },
        controller.signal,
      );
    })
    .catch(() => {
      if (controller.signal.aborted && prewarmCache.get(key) === now) {
        prewarmCache.delete(key);
      }
    })
    .finally(() => {
      globalThis.clearTimeout(timeoutId);
    });

  return true;
}

/**
 * Prewarms playback discovery for a `CanonicalMedia` entry from Home or
 * hover/focus triggers. Movies prewarm directly; series/anime resolve the
 * exact next `canonicalEpisodeId` from `viewCache` (or a single deduped silent
 * `GetMedia` call) so we never send a mismatched `canonicalEpisodeId: undefined`.
 */
export function prewarmMediaPlaybackOptions(
  client: SuyoriConnectClient,
  profileId: string,
  media: CanonicalMedia | undefined,
): boolean {
  const canonicalMediaId = media?.ref?.canonicalId;
  if (!profileId || !canonicalMediaId) return false;

  const domain = media.ref?.domain ?? media.metadata?.domain;
  if (domain === "MEDIA_DOMAIN_MOVIE") {
    return prewarmPlaybackOptions(client, { profileId, canonicalMediaId });
  }

  const cached = viewCache.getMediaDetail(profileId, canonicalMediaId);
  if (cached && cached.episodes.length > 0) {
    const picked = pickInitialEpisode(
      cached.episodes,
      media.profileEntry ?? cached.media.profileEntry,
    );
    const episodeId = picked?.episodeRef?.canonicalEpisodeId;
    if (!episodeId) return false;
    return prewarmPlaybackOptions(client, {
      profileId,
      canonicalMediaId,
      canonicalEpisodeId: episodeId,
    });
  }

  const detailKey = `${profileId}:${canonicalMediaId}`;
  const now = Date.now();
  const recentDetail = detailPrewarmCache.get(detailKey);
  if (
    recentDetail !== undefined &&
    now - recentDetail < DISCOVERY_PREWARM_TTL_MS
  ) {
    return false;
  }
  detailPrewarmCache.delete(detailKey);
  detailPrewarmCache.set(detailKey, now);
  pruneCache(detailPrewarmCache, now);

  const controller = new AbortController();
  const timeoutId = globalThis.setTimeout(
    () => controller.abort(),
    DISCOVERY_PREWARM_TIMEOUT_MS,
  );

  void client.media
    .getMedia({ profileId, canonicalMediaId }, controller.signal)
    .then((detail) => {
      const next = detail.media;
      if (
        !next ||
        next.ref?.canonicalId !== canonicalMediaId ||
        (domain && (next.ref.domain ?? next.metadata?.domain) !== domain) ||
        (next.profileEntry && next.profileEntry.profileId !== profileId)
      ) {
        return;
      }
      const list = detail.episodes ?? [];
      viewCache.setMediaDetail(profileId, canonicalMediaId, {
        media: next,
        episodes: list,
        episodeProgress: detail.episodeProgress ?? [],
        relations: detail.relations ?? [],
        updatedAt: Date.now(),
      });
      const resolvedDomain = next.ref?.domain ?? next.metadata?.domain ?? domain;
      if (resolvedDomain === "MEDIA_DOMAIN_MOVIE") {
        prewarmPlaybackOptions(client, { profileId, canonicalMediaId });
        return;
      }
      const picked = pickInitialEpisode(
        list,
        next.profileEntry ?? media.profileEntry,
      );
      const episodeId = picked?.episodeRef?.canonicalEpisodeId;
      if (!episodeId) return;
      prewarmPlaybackOptions(client, {
        profileId,
        canonicalMediaId,
        canonicalEpisodeId: episodeId,
      });
    })
    .catch(() => {
      if (
        controller.signal.aborted &&
        detailPrewarmCache.get(detailKey) === now
      ) {
        detailPrewarmCache.delete(detailKey);
      }
    })
    .finally(() => {
      globalThis.clearTimeout(timeoutId);
    });

  return true;
}

export interface UseDiscoveryPrewarmOptions {
  client: SuyoriConnectClient;
  profileId: string;
  canonicalMediaId: string;
  canonicalEpisodeId?: string;
  enabled: boolean;
  debounceMs?: number;
}

/**
 * Silently prewarms read-only `ListPlaybackOptions` after a brief debounce when
 * Title Details settles on a resolved media/episode so clicking Play hits
 * Core's discovery cache. Pending timers cancel on unmount, while already
 * dispatched RPCs continue to completion so Core can coalesce with playback.
 */
export function useDiscoveryPrewarm({
  client,
  profileId,
  canonicalMediaId,
  canonicalEpisodeId,
  enabled,
  debounceMs = DISCOVERY_PREWARM_DEBOUNCE_MS,
}: UseDiscoveryPrewarmOptions): void {
  useEffect(() => {
    if (!enabled || !profileId || !canonicalMediaId) return;
    const key = `${profileId}:${canonicalMediaId}:${canonicalEpisodeId ?? ""}`;
    const lastTs = prewarmCache.get(key);
    if (lastTs !== undefined && Date.now() - lastTs < DISCOVERY_PREWARM_TTL_MS) {
      return;
    }

    let pending = true;
    const timer = window.setTimeout(() => {
      if (!pending) return;
      pending = false;
      prewarmPlaybackOptions(client, {
        profileId,
        canonicalMediaId,
        canonicalEpisodeId,
      });
    }, debounceMs);

    return () => {
      pending = false;
      window.clearTimeout(timer);
    };
  }, [client, profileId, canonicalMediaId, canonicalEpisodeId, enabled, debounceMs]);
}
