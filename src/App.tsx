import { useCallback, useEffect, useRef, useState } from "react";
import type { CanonicalMedia } from "./api/types.ts";
import { RelatedMedia } from "./components/RelatedMedia.tsx";
import { useMediaDetail } from "./hooks/useMediaDetail.ts";
import { EpisodeList } from "./components/EpisodeList.tsx";
import { HomeView } from "./components/HomeView.tsx";
import { LibraryControls } from "./components/LibraryControls.tsx";
import { LoginView } from "./components/LoginView.tsx";
import { PlayerView, type PlayerHandle } from "./components/PlayerView.tsx";
import { ProfileSettings } from "./components/ProfileSettings.tsx";
import { useSession } from "./hooks/useSession.ts";
import { useProgressQueue } from "./hooks/useProgressQueue.ts";

type ActiveTab = "home" | "detail" | "settings";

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
        {session.trackerStatus && (
          <div role="alert" className="banner banner-error">
            {session.trackerStatus}
          </div>
        )}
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
  const { activeProfile, user, refreshProfiles } = session;
  const [signingOut, setSigningOut] = useState(false);
  const detail = useMediaDetail(session.client, activeProfile?.profileId);
  const { media: selectedMedia, episodes, episode: selectedEpisode } = detail;
  const player = useRef<PlayerHandle>(null);
  const detailPanel = useRef<HTMLDivElement>(null);
  const progress = useProgressQueue(session, detail.refresh);

  useEffect(() => {
    if (requestedTab === "detail") detailPanel.current?.focus();
  }, [requestedTab, selectedMedia?.ref?.canonicalId]);

  // A prior write may have reached the server while the viewer switched
  // profiles. Refresh eligibility and current consent whenever settings open.
  useEffect(() => {
    if (requestedTab !== "settings") return;
    const controller = new AbortController();
    void refreshProfiles(controller.signal);
    return () => controller.abort();
  }, [requestedTab, refreshProfiles]);

  function handleSelectMedia(media: CanonicalMedia) {
    setTab("detail");
    void detail.load(media);
  }

  async function handleSignOut() {
    if (signingOut) return;
    setSigningOut(true);
    // Release playback while the session cookie is still valid.
    await player.current?.stop();
    await session.signOut();
    setTab("home");
  }

  if (!user) return null;
  const tab =
    requestedTab === "detail" && !selectedMedia ? "home" : requestedTab;

  return (
    <div className="app-frame" inert={signingOut}>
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
            {signingOut ? "Signing out…" : "Sign out"}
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
            onSelectMedia={handleSelectMedia}
          />
        )}

        {tab === "detail" && activeProfile && selectedMedia && (
          <div className="detail-layout" ref={detailPanel} tabIndex={-1}>
            {detail.status === "failed" && (
              <div role="alert" className="banner banner-error">
                Could not load this title.{" "}
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => handleSelectMedia(selectedMedia)}
                >
                  Retry
                </button>
              </div>
            )}
            <PlayerView
              ref={player}
              client={session.client}
              profileId={activeProfile.profileId}
              preferences={activeProfile.playbackPreferences}
              media={selectedMedia}
              episode={selectedEpisode}
              mediaReady={detail.status === "ready"}
              onProgress={progress.enqueue}
            />
            <EpisodeList
              episodes={episodes}
              selectedEpisodeId={
                selectedEpisode?.episodeRef?.canonicalEpisodeId
              }
              watchedEpisodeIds={selectedMedia.profileEntry?.watchedEpisodeIds}
              onSelectEpisode={detail.selectEpisode}
            />
            <RelatedMedia
              media={selectedMedia}
              relations={detail.relations}
              onSelect={handleSelectMedia}
            />
            {detail.status === "ready" && selectedMedia.ref?.canonicalId && (
              <LibraryControls
                key={selectedMedia.ref.canonicalId}
                client={session.client}
                profileId={activeProfile.profileId}
                canonicalMediaId={selectedMedia.ref.canonicalId}
                totalEpisodes={selectedMedia.metadata?.totalEpisodes}
                entry={selectedMedia.profileEntry}
                episodes={episodes}
                onEntryUpdated={detail.updateEntry}
                onEntryDeleted={() => detail.updateEntry()}
              />
            )}
          </div>
        )}

        {tab === "settings" && activeProfile && (
          <ProfileSettings
            client={session.client}
            profile={activeProfile}
            profiles={session.profiles}
            availableTrackers={session.availableTrackers}
            serverBaseUrl={session.serverBaseUrl}
            resetTracker={session.resetTracker}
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
