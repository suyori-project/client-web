import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SuyoriConnectClient } from "../api/connectClient.ts";
import type { Profile, SessionTokens, UserAccount } from "../api/types.ts";
import { discardProgress } from "../player/progressQueue.ts";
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
  const userId = user?.userId;
  // Ignore replies started before a mutation or a change of account.
  const listRequest = useRef(0);
  const scope = useMemo(() => ({ userId }), [userId, serverBaseUrl]);
  const currentScope = useRef(scope);
  useEffect(() => {
    currentScope.current = scope;
  }, [scope]);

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
      if (!userId || scope !== currentScope.current) return;
      const request = ++listRequest.current;
      setProfileError(null);
      try {
        const res = await client.profile.listProfiles(signal);
        if (
          signal?.aborted ||
          request !== listRequest.current ||
          scope !== currentScope.current
        )
          return;
        const list = (res.profiles ?? []).filter(
          (p) => p.userId === userId && p.profileId,
        );
        if (!list.length)
          setProfileError("No profiles are available for this account.");
        setProfiles(list);
        setActiveProfileId((prev) => {
          if (prev && list.some((p) => p.profileId === prev)) {
            return prev;
          }
          const def = list.find((p) => p.isDefault) ?? list[0];
          return def?.profileId ?? "";
        });
      } catch (err) {
        if (
          !signal?.aborted &&
          request === listRequest.current &&
          scope === currentScope.current
        ) {
          setProfileError(
            err instanceof Error ? err.message : "Failed to load profiles.",
          );
        }
      }
    },
    [client, scope, userId],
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
        if (scope !== currentScope.current) return;
        setActiveProfileId(pending.profileId);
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
          if (scope !== currentScope.current) return;
          setTrackerStatus(
            `Linked tracker ${pending.pluginId} (${handle}) — synced ${sync.importedEntries ?? 0} imported, ${sync.updatedEntries ?? 0} updated.`,
          );
        } catch {
          if (scope !== currentScope.current) return;
          setTrackerStatus(`Linked tracker ${pending.pluginId} (${handle}).`);
        }
        onTrackerLinked?.();
      })
      .catch((err) => {
        if (scope !== currentScope.current) return;
        setTrackerStatus(null);
        setProfileError(
          err instanceof Error
            ? err.message
            : "Failed to complete tracker OAuth linking.",
        );
      });
  }, [authenticated, client, onTrackerLinked, refreshProfiles, scope]);

  const handleProfileCreated = useCallback(
    (created: Profile) => {
      if (
        !userId ||
        scope !== currentScope.current ||
        created.userId !== userId
      )
        return;
      listRequest.current++;
      setProfiles((prev) =>
        prev.some((p) => p.profileId === created.profileId)
          ? prev
          : [...prev, created],
      );
    },
    [scope, userId],
  );

  const handleProfileUpdated = useCallback(
    (updated: Profile) => {
      if (
        !userId ||
        scope !== currentScope.current ||
        updated.userId !== userId
      )
        return;
      listRequest.current++;
      setProfiles((prev) => {
        if (!prev.some((p) => p.profileId === updated.profileId)) return prev;
        return prev.map((profile) => {
          if (profile.profileId === updated.profileId) return updated;
          return updated.isDefault ? { ...profile, isDefault: false } : profile;
        });
      });
    },
    [scope, userId],
  );

  const handleProfileDeleted = useCallback(
    (profileId: string) => {
      if (!userId || scope !== currentScope.current) return;
      listRequest.current++;
      if (!discardProgress({ serverBaseUrl, userId, profileId })) {
        setProfileError(
          "Profile deleted. Browser storage prevented removal of offline progress.",
        );
      }
      setActiveProfileId((id) => (id === profileId ? "" : id));
      setProfiles((prev) => prev.filter((p) => p.profileId !== profileId));
    },
    [scope, userId, serverBaseUrl],
  );

  const signOut = useCallback(async () => {
    try {
      await client.auth.logout();
    } catch {
      // Still clear local state if server session was already revoked.
    }
    setTokens(null);
    listRequest.current++;
    setUser(null);
    setProfileError(null);
    setProfiles([]);
    setActiveProfileId("");
    setTrackerStatus(null);
  }, [client]);

  const activeProfile =
    profiles.find((p) => p.profileId === activeProfileId) ??
    profiles.find((p) => p.isDefault) ??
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
    handleProfileCreated,
    handleProfileUpdated,
    handleProfileDeleted,
    refreshProfiles,
    profileError,
    trackerStatus,
    signOut,
  };
}
