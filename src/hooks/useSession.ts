import { useCallback, useEffect, useMemo, useState } from "react";
import { SuyoriConnectClient } from "../api/connectClient.ts";
import type { Profile, SessionTokens, UserAccount } from "../api/types.ts";
import { TRACKER_OAUTH_STORAGE_KEY } from "../components/ProfileSettings.tsx";

// Prevent React <StrictMode> double-invocation from exchanging the same
// single-use tracker OAuth code twice.
const consumedTrackerCallbacks = new Set<string>();

export function useSession(onTrackerLinked?: () => void) {
  const [serverBaseUrl, setServerBaseUrl] = useState(
    () => localStorage.getItem("suyori_public_api_url") ?? "",
  );
  const [tokens, setTokens] = useState<SessionTokens | null>(null);
  const [user, setUser] = useState<UserAccount | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [initialCheckDone, setInitialCheckDone] = useState(false);

  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [activeProfileId, setActiveProfileId] = useState<string>("");
  const [profileError, setProfileError] = useState<string | null>(null);
  const [trackerStatus, setTrackerStatus] = useState<string | null>(null);

  const authenticated = user !== null;

  const client = useMemo(
    () =>
      new SuyoriConnectClient({
        baseUrl: serverBaseUrl,
        accessToken: tokens?.accessToken,
      }),
    [serverBaseUrl, tokens?.accessToken],
  );

  const handleServerUrlChange = useCallback((url: string) => {
    setServerBaseUrl(url);
    localStorage.setItem("suyori_public_api_url", url);
  }, []);

  const handleAuthenticated = useCallback(
    (nextUser: UserAccount, nextTokens?: SessionTokens) => {
      setUser(nextUser);
      setTokens(nextTokens ?? null);
      setCheckingSession(false);
      setInitialCheckDone(true);
    },
    [],
  );

  // Restore cookie-backed session on mount and whenever serverBaseUrl changes
  useEffect(() => {
    const controller = new AbortController();
    const sessionClient = new SuyoriConnectClient({ baseUrl: serverBaseUrl });
    setCheckingSession(true);

    sessionClient.auth
      .getCurrentUser(controller.signal)
      .then((res) => {
        if (!controller.signal.aborted && res.user) {
          setUser(res.user);
        }
      })
      .catch(() => {
        // Unauthenticated or server unreachable; LoginView handles sign-in.
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setCheckingSession(false);
          setInitialCheckDone(true);
        }
      });

    return () => controller.abort();
  }, [serverBaseUrl]);

  const refreshProfiles = useCallback(
    async (signal?: AbortSignal) => {
      if (!authenticated) return;
      setProfileError(null);
      try {
        const res = await client.profile.listProfiles(signal);
        if (signal?.aborted) return;
        const list = res.profiles ?? [];
        setProfiles(list);
        setActiveProfileId((prev) => {
          if (prev && list.some((p) => p.profileId === prev)) {
            return prev;
          }
          const def = list.find((p) => p.isDefault) ?? list[0];
          return def?.profileId ?? "";
        });
      } catch (err) {
        if (!signal?.aborted) {
          setProfileError(
            err instanceof Error ? err.message : "Failed to load profiles.",
          );
        }
      }
    },
    [authenticated, client],
  );

  // Load profiles once authenticated (cookie or token)
  useEffect(() => {
    if (!authenticated) return;
    const controller = new AbortController();
    void refreshProfiles(controller.signal);
    return () => controller.abort();
  }, [authenticated, refreshProfiles]);

  // The network can disappear after restoring the viewer but before loading
  // profiles. Reconnect only restores a missing profile, never switches one.
  useEffect(() => {
    if (!authenticated || profiles.length) return;
    const controller = new AbortController();
    const reconnect = () => void refreshProfiles(controller.signal);
    window.addEventListener("online", reconnect);
    return () => {
      window.removeEventListener("online", reconnect);
      controller.abort();
    };
  }, [authenticated, profiles.length, refreshProfiles]);

  // Complete tracker OAuth callback once session is restored after redirect
  useEffect(() => {
    if (!authenticated) return;
    const params = new URLSearchParams(window.location.search);
    const code = params.get("code");
    const state = params.get("state");
    const raw = sessionStorage.getItem(TRACKER_OAUTH_STORAGE_KEY);
    if (!code || !state || !raw) return;

    const callbackKey = `${code}:${state}`;
    if (consumedTrackerCallbacks.has(callbackKey)) return;

    let pending: {
      profileId: string;
      pluginId: string;
      state: string;
      redirectUri: string;
    };
    try {
      pending = JSON.parse(raw);
    } catch {
      sessionStorage.removeItem(TRACKER_OAUTH_STORAGE_KEY);
      return;
    }

    if (pending.state !== state) {
      sessionStorage.removeItem(TRACKER_OAUTH_STORAGE_KEY);
      setProfileError(
        "Tracker OAuth state mismatch. Please try linking again.",
      );
      return;
    }

    consumedTrackerCallbacks.add(callbackKey);
    sessionStorage.removeItem(TRACKER_OAUTH_STORAGE_KEY);
    window.history.replaceState({}, document.title, window.location.pathname);

    setTrackerStatus(`Completing tracker OAuth for ${pending.pluginId}...`);
    void client.profile
      .completeProfileTrackerOAuth({
        profileId: pending.profileId,
        pluginId: pending.pluginId,
        code,
        state,
        redirectUri: pending.redirectUri,
      })
      .then(async (res) => {
        await refreshProfiles();
        const handle = res.link?.accountHandle || pending.pluginId;
        setTrackerStatus(
          `Linked tracker ${pending.pluginId} (${handle}). Triggering initial sync...`,
        );
        try {
          const sync = await client.library.triggerLibrarySync({
            profileId: pending.profileId,
            pluginId: pending.pluginId,
            pullRemote: true,
            pushLocal: true,
          });
          setTrackerStatus(
            `Linked tracker ${pending.pluginId} (${handle}) — synced ${sync.importedEntries ?? 0} imported, ${sync.updatedEntries ?? 0} updated.`,
          );
        } catch {
          setTrackerStatus(`Linked tracker ${pending.pluginId} (${handle}).`);
        }
        onTrackerLinked?.();
      })
      .catch((err) => {
        setTrackerStatus(null);
        setProfileError(
          err instanceof Error
            ? err.message
            : "Failed to complete tracker OAuth linking.",
        );
      });
  }, [authenticated, client, onTrackerLinked, refreshProfiles]);

  const handleProfileUpdated = useCallback((updated: Profile) => {
    setProfiles((prev) =>
      prev.map((p) => (p.profileId === updated.profileId ? updated : p)),
    );
  }, []);

  const signOut = useCallback(async () => {
    try {
      await client.auth.logout();
    } catch {
      // Still clear local state if server session was already revoked.
    }
    setTokens(null);
    setUser(null);
    setProfiles([]);
    setActiveProfileId("");
    setTrackerStatus(null);
  }, [client]);

  const activeProfile =
    profiles.find((p) => p.profileId === activeProfileId) ??
    profiles[0] ??
    null;

  return {
    client,
    serverBaseUrl,
    handleServerUrlChange,
    user,
    authenticated,
    checkingSession,
    initialCheckDone,
    handleAuthenticated,
    profiles,
    activeProfile,
    setActiveProfileId,
    handleProfileUpdated,
    refreshProfiles,
    profileError,
    trackerStatus,
    signOut,
  };
}
