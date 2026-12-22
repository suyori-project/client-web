import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { SuyoriConnectClient } from "../api/connectClient.ts";
import type { Profile, TrackerProvider } from "../api/types.ts";
import { takeTrackerReturn, type TrackerReturn } from "../api/trackerOAuth.ts";
import { humanizePluginId } from "../ui/mediaHelpers.ts";

interface Options {
  client: SuyoriConnectClient;
  serverBaseUrl: string;
  restored: boolean;
  userId?: string;
  profiles: Profile[];
  providers: TrackerProvider[];
  select: (profileId: string) => void;
  refresh: (signal?: AbortSignal) => Promise<void>;
  openSettings?: () => void;
}

export function useTrackerReturn({
  client,
  serverBaseUrl,
  restored,
  userId,
  profiles,
  providers,
  select,
  refresh,
  openSettings,
}: Options) {
  const [status, setStatus] = useState<string | null>(null);
  const returned = useRef<TrackerReturn | undefined>(undefined);
  const request = useRef<AbortController | null>(null);
  const reset = useCallback(() => {
    request.current?.abort();
    returned.current = undefined;
    setStatus(null);
  }, []);

  // Remove callback parameters before rendering login or making any requests.
  // Never process an OIDC return on the sign-in page as a tracker link.
  useLayoutEffect(() => {
    returned.current ??= takeTrackerReturn();
  }, []);

  useLayoutEffect(() => () => request.current?.abort(), [userId, client]);

  useEffect(() => {
    const result = returned.current;
    if (!restored || !result) return;
    if (userId && !profiles.length) return;
    returned.current = undefined;
    if (!userId) {
      setStatus("Your session expired. Sign in and start linking again.");
      return;
    }
    if ("message" in result) {
      const pending = result.pending;
      if (
        pending &&
        pending.userId === userId &&
        pending.serverBaseUrl === serverBaseUrl &&
        profiles.some(
          (profile) =>
            profile.profileId === pending.profileId &&
            profile.userId === userId,
        )
      ) {
        select(pending.profileId);
      }
      setStatus(result.message);
      openSettings?.();
      return;
    }
    const { pending, code } = result;
    const { profileId, pluginId, state, redirectUri } = pending;
    const owner = profiles.find(
      (p) => p.profileId === profileId && p.userId === userId,
    );
    const provider = providers.find((p) => p.pluginId === pluginId);
    if (
      !owner ||
      !provider ||
      pending.userId !== userId ||
      pending.serverBaseUrl !== serverBaseUrl ||
      pending.expiresAt <= Date.now() ||
      owner.trackerLinks?.some(
        (l) => l.pluginId === pluginId && l.declarativelyManaged,
      )
    ) {
      setStatus("This tracker link is unavailable for the current account.");
      openSettings?.();
      return;
    }
    select(profileId);
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    const name = provider.displayName || humanizePluginId(pluginId);
    setStatus(`Linking ${name} to ${owner.name}…`);

    async function complete() {
      try {
        const { link } = await client.profile.completeProfileTrackerOAuth(
          { profileId, pluginId, code, state, redirectUri },
          signal,
        );
        if (signal.aborted) return;
        if (link?.pluginId !== pluginId)
          throw new Error("Unexpected tracker link");
        const linked = `Linked ${name} (${link.accountHandle || name})`;
        setStatus(`${linked}. Starting initial sync…`);
        await refresh(signal);
        if (signal.aborted) return;
        try {
          const sync = await client.library.triggerLibrarySync(
            { profileId, pluginId, pullRemote: true, pushLocal: true },
            signal,
          );
          if (signal.aborted) return;
          setStatus(
            `${linked} — synced ${sync.importedEntries ?? 0} imported, ${sync.updatedEntries ?? 0} updated.`,
          );
        } catch {
          if (signal.aborted) return;
          setStatus(`${linked}. Initial sync failed. Try Sync Now.`);
        }
      } catch {
        if (signal.aborted) return;
        setStatus(`Could not link ${name}. Start linking again.`);
      }
      openSettings?.();
    }
    void complete();
  }, [
    client,
    serverBaseUrl,
    restored,
    userId,
    profiles,
    providers,
    select,
    refresh,
    openSettings,
  ]);

  return { status, reset };
}
