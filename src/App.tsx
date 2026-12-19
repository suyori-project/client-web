import { useCallback, useRef, useState } from "react";
import type {
  CanonicalMedia,
  EpisodeMetadata,
  LibraryEntry,
} from "./api/types.ts";
import { EpisodeList } from "./components/EpisodeList.tsx";
import { HomeView } from "./components/HomeView.tsx";
import { LibraryControls } from "./components/LibraryControls.tsx";
import { LoginView } from "./components/LoginView.tsx";
import { PlayerView } from "./components/PlayerView.tsx";
import { ProfileSettings } from "./components/ProfileSettings.tsx";
import { useSession } from "./hooks/useSession.ts";
import { useProgressQueue } from "./hooks/useProgressQueue.ts";

type ActiveTab = "home" | "detail" | "settings";

function pickInitialEpisode(
  episodes: EpisodeMetadata[],
  entry?: LibraryEntry,
): EpisodeMetadata | undefined {
  if (episodes.length === 0) return undefined;
  const watchedIds = new Set(entry?.watchedEpisodeIds ?? []);
  if (watchedIds.size > 0) {
    const firstUnwatched = episodes.find(
      (ep) =>
        ep.episodeRef?.canonicalEpisodeId &&
        !watchedIds.has(ep.episodeRef.canonicalEpisodeId),
    );
    if (firstUnwatched) return firstUnwatched;
  }
  const progress = entry?.progressCount ?? 0;
  if (progress > 0 && progress < episodes.length) {
    return episodes[progress];
  }
  return episodes[0];
}

export function App() {
  const [tab, setTab] = useState<ActiveTab>("home");
  const openSettings = useCallback(() => setTab("settings"), []);
  const session = useSession(openSettings);
  if (!session.initialCheckDone && session.checkingSession) {
    return (
      <main className="app-frame">
        <section className="auth-shell" aria-label="Session check">
          <div className="panel auth-card">
            <span className="brand-mark">Suyori</span>
            <p className="muted">Restoring session...</p>
          </div>
        </section>
      </main>
    );
  }

  if (!session.authenticated || !session.user) {
    return (
      <main className="app-frame">
        <LoginView
          client={session.client}
          serverBaseUrl={session.serverBaseUrl}
          onServerBaseUrlChange={session.handleServerUrlChange}
          onAuthenticated={session.handleAuthenticated}
        />
      </main>
    );
  }

  return (
    <Viewer
      key={JSON.stringify([
        session.user.userId,
        session.activeProfile?.profileId,
      ])}
      tab={tab}
      setTab={setTab}
      session={session}
    />
  );
}

// A different viewer must never inherit a detail request, library entry,
// search result or playback position from the last profile.
function Viewer({
  tab: requestedTab,
  setTab,
  session,
}: {
  tab: ActiveTab;
  setTab: (value: ActiveTab) => void;
  session: ReturnType<typeof useSession>;
}) {
  const [selectedMedia, setSelectedMedia] = useState<CanonicalMedia | null>(
    null,
  );
  const [episodes, setEpisodes] = useState<EpisodeMetadata[]>([]);
  const [selectedEpisode, setSelectedEpisode] = useState<
    EpisodeMetadata | undefined
  >(undefined);
  const [detailLoading, setDetailLoading] = useState(false);
  const detailRequestIdRef = useRef(0);

  const progress = useProgressQueue(session, (mediaId) => {
    if (selectedMedia?.ref?.canonicalId === mediaId) {
      void refreshSelectedMedia(mediaId);
    }
  });

  async function refreshSelectedMedia(mediaId: string) {
    if (!session.activeProfile || !mediaId) return;
    const requestId = detailRequestIdRef.current;
    try {
      const detail = await session.client.media.getMedia({
        profileId: session.activeProfile.profileId,
        canonicalMediaId: mediaId,
      });
      if (requestId !== detailRequestIdRef.current) return;
      if (detail.media) {
        setSelectedMedia(detail.media);
      }
      if (detail.episodes) {
        setEpisodes(detail.episodes);
      }
    } catch {
      // Preserve currently loaded state on transient refresh errors.
    }
  }

  async function handleSelectMedia(media: CanonicalMedia) {
    const requestId = ++detailRequestIdRef.current;
    setSelectedMedia(media);
    setSelectedEpisode(undefined);
    setEpisodes([]);
    setTab("detail");

    const mediaId = media.ref?.canonicalId;
    if (!session.activeProfile || !mediaId) {
      setDetailLoading(false);
      return;
    }

    setDetailLoading(true);
    try {
      const detail = await session.client.media.getMedia({
        profileId: session.activeProfile.profileId,
        canonicalMediaId: mediaId,
      });
      if (requestId !== detailRequestIdRef.current) return;
      const resolvedMedia = detail.media ?? media;
      if (detail.media) {
        setSelectedMedia(detail.media);
      }
      const eps = detail.episodes ?? [];
      setEpisodes(eps);
      setSelectedEpisode(pickInitialEpisode(eps, resolvedMedia.profileEntry));
    } catch {
      // Fall back to summary data already on selectedMedia.
    } finally {
      if (requestId === detailRequestIdRef.current) {
        setDetailLoading(false);
      }
    }
  }

  function handleEntryUpdated(entry: LibraryEntry) {
    setSelectedMedia((prev) =>
      prev ? { ...prev, profileEntry: entry } : prev,
    );
  }

  function handleEntryDeleted() {
    setSelectedMedia((prev) =>
      prev ? { ...prev, profileEntry: undefined } : prev,
    );
  }

  async function handleSignOut() {
    detailRequestIdRef.current += 1;
    setDetailLoading(false);
    await session.signOut();
    setSelectedMedia(null);
    setEpisodes([]);
    setSelectedEpisode(undefined);
    setTab("home");
  }

  const { activeProfile, user } = session;
  if (!user) return null;
  const tab =
    requestedTab === "detail" && !selectedMedia ? "home" : requestedTab;

  return (
    <div className="app-frame">
      <header className="top-nav">
        <div className="nav-left">
          <span className="brand-mark">Suyori</span>
          <nav className="nav-links" aria-label="Primary">
            <button
              type="button"
              data-testid="nav-browse"
              className={`nav-link ${tab === "home" ? "active" : ""}`}
              onClick={() => setTab("home")}
            >
              Browse
            </button>
            {selectedMedia && (
              <button
                type="button"
                data-testid="nav-now-playing"
                className={`nav-link ${tab === "detail" ? "active" : ""}`}
                onClick={() => setTab("detail")}
              >
                Now Playing
              </button>
            )}
            <button
              type="button"
              data-testid="nav-settings"
              className={`nav-link ${tab === "settings" ? "active" : ""}`}
              onClick={() => setTab("settings")}
            >
              Profile Settings
            </button>
          </nav>
        </div>

        <div className="nav-right">
          {session.profiles.length > 1 && (
            <select
              aria-label="Active profile"
              data-testid="profile-selector"
              value={activeProfile?.profileId ?? ""}
              onChange={(e) => session.setActiveProfileId(e.target.value)}
            >
              {session.profiles.map((p) => (
                <option key={p.profileId} value={p.profileId}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
          <span className="muted user-chip" data-testid="user-display-name">
            {user.displayName || user.username}
          </span>
          <button
            type="button"
            data-testid="logout-button"
            className="btn btn-ghost btn-sm"
            onClick={() => void handleSignOut()}
          >
            Sign out
          </button>
        </div>
      </header>

      <main className="main-content">
        {(progress.count > 0 || progress.warning) && (
          <div
            className="banner banner-warn"
            role="status"
            data-testid="pending-progress"
          >
            {progress.count > 0 &&
              `${progress.count} playback update${progress.count > 1 ? "s" : ""} waiting to sync. `}
            {progress.warning}
          </div>
        )}
        {session.trackerStatus && (
          <div
            className="banner banner-info"
            role="status"
            data-testid="tracker-oauth-status"
          >
            {session.trackerStatus}
          </div>
        )}
        {session.profileError && (
          <div className="banner banner-error" role="alert">
            {session.profileError}{" "}
            {!activeProfile && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void session.refreshProfiles()}
              >
                Retry
              </button>
            )}
          </div>
        )}

        {tab === "home" && activeProfile && (
          <HomeView
            client={session.client}
            profileId={activeProfile.profileId}
            defaultDomain={activeProfile.defaultDomain}
            onSelectMedia={(m) => void handleSelectMedia(m)}
          />
        )}

        {tab === "detail" && activeProfile && selectedMedia && (
          <div className="detail-layout">
            <PlayerView
              client={session.client}
              profileId={activeProfile.profileId}
              preferences={activeProfile.playbackPreferences}
              media={selectedMedia}
              episode={selectedEpisode}
              mediaReady={!detailLoading}
              onProgress={progress.enqueue}
            />
            <EpisodeList
              episodes={episodes}
              selectedEpisodeId={
                selectedEpisode?.episodeRef?.canonicalEpisodeId
              }
              watchedEpisodeIds={selectedMedia.profileEntry?.watchedEpisodeIds}
              onSelectEpisode={setSelectedEpisode}
            />
            {selectedMedia.ref?.canonicalId && (
              <LibraryControls
                client={session.client}
                profileId={activeProfile.profileId}
                canonicalMediaId={selectedMedia.ref.canonicalId}
                totalEpisodes={selectedMedia.metadata?.totalEpisodes}
                entry={selectedMedia.profileEntry}
                episodes={episodes}
                onEntryUpdated={handleEntryUpdated}
                onEntryDeleted={handleEntryDeleted}
              />
            )}
          </div>
        )}

        {tab === "settings" && activeProfile && (
          <ProfileSettings
            client={session.client}
            profile={activeProfile}
            profiles={session.profiles}
            canCreate={Boolean(
              user.canManageMultipleProfiles || !user.roles?.length,
            )}
            onProfileCreated={session.handleProfileCreated}
            onProfileUpdated={session.handleProfileUpdated}
            onProfileDeleted={session.handleProfileDeleted}
            onRefreshProfiles={() => void session.refreshProfiles()}
          />
        )}

        {!activeProfile && !session.profileError && (
          <div className="panel muted">Loading profile...</div>
        )}
      </main>
    </div>
  );
}
