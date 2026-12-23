import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SuyoriConnectClient } from "../api/connectClient.ts";
import type {
  Profile,
  SessionTokens,
  TrackerProvider,
  UserAccount,
} from "../api/types.ts";
import { discardProgress } from "../player/progressQueue.ts";
import { clearPendingTrackerLinks } from "../api/trackerOAuth.ts";
import { viewCache } from "../state/viewCache.ts";
import { useTrackerReturn } from "./useTrackerReturn.ts";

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
  const [availableTrackers, setAvailableTrackers] = useState<TrackerProvider[]>(
    [],
  );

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
        setAvailableTrackers(
          (res.availableTrackers ?? []).filter((provider) => provider.pluginId),
        );
        setActiveProfileId((prev) => {
          if (prev && list.some((p) => p.profileId === prev)) {
            return prev;
          }
          const def = list.find((p) => p.isDefault) ?? list[0];
          return def?.profileId ?? "";
        });
      } catch {
        if (
          !signal?.aborted &&
          request === listRequest.current &&
          scope === currentScope.current
        ) {
          setProfileError("Failed to load profiles. Please try again.");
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

  const { status: trackerStatus, reset: resetTracker } = useTrackerReturn({
    client,
    serverBaseUrl,
    userId,
    profiles,
    providers: availableTrackers,
    restored: initialCheckDone && !checkingSession,
    select: setActiveProfileId,
    refresh: refreshProfiles,
    openSettings: onTrackerLinked,
  });

  const handleAuthenticated = useCallback(
    (nextUser: UserAccount, nextTokens?: SessionTokens) => {
      resetTracker();
      setUser(nextUser);
      setTokens(nextTokens ?? null);
      setCheckingSession(false);
      setInitialCheckDone(true);
    },
    [resetTracker],
  );

  const selectProfile = useCallback(
    (id: string) => {
      resetTracker();
      setActiveProfileId(id);
    },
    [resetTracker],
  );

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
      resetTracker();
      viewCache.clearProfile(profileId);
      setActiveProfileId((id) => (id === profileId ? "" : id));
      setProfiles((prev) => prev.filter((p) => p.profileId !== profileId));
    },
    [scope, userId, serverBaseUrl, resetTracker],
  );

  const signOut = useCallback(async () => {
    resetTracker();
    clearPendingTrackerLinks();
    viewCache.clearAll();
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
    setAvailableTrackers([]);
  }, [client, resetTracker]);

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
    setActiveProfileId: selectProfile,
    availableTrackers,
    resetTracker,
    handleProfileCreated,
    handleProfileUpdated,
    handleProfileDeleted,
    refreshProfiles,
    profileError,
    trackerStatus,
    signOut,
  };
}
