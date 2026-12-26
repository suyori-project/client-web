import { useEffect } from "react";
import type { SuyoriConnectClient } from "../api/connectClient.ts";
import { probeBrowserCapabilities } from "../player/capabilities.ts";

export const DISCOVERY_PREWARM_DEBOUNCE_MS = 300;
export const DISCOVERY_PREWARM_TTL_MS = 120_000;
const MAX_PREWARM_ENTRIES = 120;

const prewarmCache = new Map<string, number>();

function prunePrewarmCache(now: number): void {
  for (const [key, ts] of prewarmCache.entries()) {
    if (now - ts >= DISCOVERY_PREWARM_TTL_MS) {
      prewarmCache.delete(key);
    }
  }
  while (prewarmCache.size > MAX_PREWARM_ENTRIES) {
    const oldest = prewarmCache.keys().next().value;
    if (oldest === undefined) break;
    prewarmCache.delete(oldest);
  }
}

/** Clears the in-memory discovery prewarm deduplication cache (used by unit tests). */
export function resetDiscoveryPrewarmCache(): void {
  prewarmCache.clear();
}

export interface UseDiscoveryPrewarmOptions {
  client: SuyoriConnectClient;
  profileId: string;
  canonicalMediaId: string;
  canonicalEpisodeId?: string;
  enabled: boolean;
}

/**
 * Silently prewarms read-only `ListPlaybackOptions` after a brief debounce when
 * Title Details settles on a resolved media/episode so clicking Play hits
 * Core's discovery cache. All errors are swallowed and never affect UI state.
 */
export function useDiscoveryPrewarm({
  client,
  profileId,
  canonicalMediaId,
  canonicalEpisodeId,
  enabled,
}: UseDiscoveryPrewarmOptions): void {
  useEffect(() => {
    if (!enabled || !profileId || !canonicalMediaId) return;
    const key = `${profileId}:${canonicalMediaId}:${canonicalEpisodeId ?? ""}`;
    const lastTs = prewarmCache.get(key);
    if (lastTs !== undefined && Date.now() - lastTs < DISCOVERY_PREWARM_TTL_MS) {
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      if (controller.signal.aborted) return;
      const now = Date.now();
      const recent = prewarmCache.get(key);
      if (recent !== undefined && now - recent < DISCOVERY_PREWARM_TTL_MS) {
        return;
      }
      prewarmCache.delete(key);
      prewarmCache.set(key, now);
      prunePrewarmCache(now);

      void probeBrowserCapabilities()
        .then(({ capabilities }) => {
          if (controller.signal.aborted) {
            prewarmCache.delete(key);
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
          if (controller.signal.aborted) {
            prewarmCache.delete(key);
          }
        });
    }, DISCOVERY_PREWARM_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [client, profileId, canonicalMediaId, canonicalEpisodeId, enabled]);
}
