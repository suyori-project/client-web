import { useCallback, useEffect, useMemo, useState } from "react";
import { SuyoriConnectClient } from "./api/connectClient.ts";
import type {
  CanonicalMedia,
  EpisodeMetadata,
  LibraryEntry,
  Profile,
  SessionTokens,
  UserAccount,
} from "./api/types.ts";
import { HomeView } from "./components/HomeView.tsx";
import { LibraryControls } from "./components/LibraryControls.tsx";
import { LoginView } from "./components/LoginView.tsx";
import { PlayerView } from "./components/PlayerView.tsx";
import { ProfileSettings } from "./components/ProfileSettings.tsx";

type ActiveTab = "home" | "detail" | "settings";

export function App() {
  const [serverBaseUrl, setServerBaseUrl] = useState(
    () => localStorage.getItem("suyori_public_api_url") ?? "",
  );
  const [tokens, setTokens] = useState<SessionTokens | null>(null);
  const [user, setUser] = useState<UserAccount | null>(null);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [activeProfileId, setActiveProfileId] = useState<string>("");
  const [tab, setTab] = useState<ActiveTab>("home");

  const [selectedMedia, setSelectedMedia] = useState<CanonicalMedia | null>(
    null,
  );
  const [episodes, setEpisodes] = useState<EpisodeMetadata[]>([]);
  const [selectedEpisode, setSelectedEpisode] = useState<
    EpisodeMetadata | undefined
  >(undefined);
  const [profileError, setProfileError] = useState<string | null>(null);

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
    (nextTokens: SessionTokens, nextUser: UserAccount) => {
      setTokens(nextTokens);
      setUser(nextUser);
    },
    [],
  );

  // Load profiles after authentication
  useEffect(() => {
    if (!tokens) return;
    const controller = new AbortController();
    setProfileError(null);

    client.profile
      .listProfiles(controller.signal)
      .then((res) => {
        const list = res.profiles ?? [];
        setProfiles(list);
        const def = list.find((p) => p.isDefault) ?? list[0];
        if (def) {
          setActiveProfileId(def.profileId);
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setProfileError(
            err instanceof Error ? err.message : "Failed to load profiles.",
          );
        }
      });

    return () => controller.abort();
  }, [client, tokens]);

  // Complete tracker OAuth callback if returning from an external tracker
  useEffect(() => {
    if (!tokens) return;
    const params = new URLSearchParams(window.location.search);
    const code = params.get("code");
    const state = params.get("state");
    const raw = sessionStorage.getItem("suyori_tracker_oauth");
    if (!code || !state || !raw) return;

    try {
      const pending = JSON.parse(raw) as {
        profileId: string;
        pluginId: string;
        state: string;
        redirectUri: string;
      };
      if (pending.state !== state) return;
      sessionStorage.removeItem("suyori_tracker_oauth");
      window.history.replaceState({}, document.title, window.location.pathname);

      void client.profile
        .completeProfileTrackerOAuth({
          profileId: pending.profileId,
          pluginId: pending.pluginId,
          code,
          state,
          redirectUri: pending.redirectUri,
        })
        .then(() => client.profile.listProfiles())
        .then((res) => setProfiles(res.profiles ?? []));
    } catch {
      sessionStorage.removeItem("suyori_tracker_oauth");
    }
  }, [client, tokens]);

  const activeProfile =
    profiles.find((p) => p.profileId === activeProfileId) ?? profiles[0] ?? null;

  async function handleSelectMedia(media: CanonicalMedia) {
    setSelectedMedia(media);
    setSelectedEpisode(undefined);
    setEpisodes([]);
    setTab("detail");

    const mediaId = media.ref?.canonicalId;
    if (!activeProfile || !mediaId) return;
    try {
      const detail = await client.media.getMedia({
        profileId: activeProfile.profileId,
        canonicalMediaId: mediaId,
      });
      if (detail.media) {
        setSelectedMedia(detail.media);
      }
      const eps = detail.episodes ?? [];
      setEpisodes(eps);
      setSelectedEpisode(eps[0]);
    } catch {
      // Fall back to summary data already on selectedMedia.
    }
  }

  function handleEntryUpdated(entry: LibraryEntry) {
    setSelectedMedia((prev) =>
      prev ? { ...prev, profileEntry: entry } : prev,
    );
  }

  function handleProfileUpdated(updated: Profile) {
    setProfiles((prev) =>
      prev.map((p) => (p.profileId === updated.profileId ? updated : p)),
    );
  }

  if (!tokens || !user) {
    return (
      <main className="app-frame">
        <LoginView
          client={client}
          serverBaseUrl={serverBaseUrl}
          onServerBaseUrlChange={handleServerUrlChange}
          onAuthenticated={handleAuthenticated}
        />
      </main>
    );
  }

  return (
    <div className="app-frame">
      <header className="top-nav">
        <div className="nav-left">
          <span className="brand-mark">Suyori</span>
          <nav className="nav-links" aria-label="Primary">
            <button
              type="button"
              className={`nav-link ${tab === "home" ? "active" : ""}`}
              onClick={() => setTab("home")}
            >
              Browse
            </button>
            {selectedMedia && (
              <button
                type="button"
                className={`nav-link ${tab === "detail" ? "active" : ""}`}
                onClick={() => setTab("detail")}
              >
                Now Playing
              </button>
            )}
            <button
              type="button"
              className={`nav-link ${tab === "settings" ? "active" : ""}`}
              onClick={() => setTab("settings")}
            >
              Profile Settings
            </button>
          </nav>
        </div>

        <div className="nav-right">
          {profiles.length > 0 && (
            <select
              aria-label="Active profile"
              value={activeProfile?.profileId ?? ""}
              onChange={(e) => setActiveProfileId(e.target.value)}
            >
              {profiles.map((p) => (
                <option key={p.profileId} value={p.profileId}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
          <span className="muted user-chip">
            {user.displayName || user.username}
          </span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => {
              setTokens(null);
              setUser(null);
              setProfiles([]);
              setSelectedMedia(null);
              setTab("home");
            }}
          >
            Sign out
          </button>
        </div>
      </header>

      <main className="main-content">
        {profileError && (
          <div className="banner banner-error" role="alert">
            {profileError}
          </div>
        )}

        {tab === "home" && activeProfile && (
          <HomeView
            client={client}
            profileId={activeProfile.profileId}
            onSelectMedia={(m) => void handleSelectMedia(m)}
          />
        )}

        {tab === "detail" && activeProfile && selectedMedia && (
          <div className="detail-layout">
            <PlayerView
              client={client}
              profileId={activeProfile.profileId}
              media={selectedMedia}
              episode={selectedEpisode}
            />
            {selectedMedia.ref?.canonicalId && (
              <LibraryControls
                client={client}
                profileId={activeProfile.profileId}
                canonicalMediaId={selectedMedia.ref.canonicalId}
                totalEpisodes={selectedMedia.metadata?.totalEpisodes}
                entry={selectedMedia.profileEntry}
                episodes={episodes}
                onEntryUpdated={handleEntryUpdated}
              />
            )}
          </div>
        )}

        {tab === "settings" && activeProfile && (
          <ProfileSettings
            client={client}
            profile={activeProfile}
            onProfileUpdated={handleProfileUpdated}
          />
        )}

        {!activeProfile && !profileError && (
          <div className="panel muted">Loading profile...</div>
        )}
      </main>
    </div>
  );
}
