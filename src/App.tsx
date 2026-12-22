import { useCallback, useEffect, useRef, useState } from "react";
import type {
  CanonicalMedia,
  EpisodeMetadata,
  RankedStreamOption,
} from "./api/types.ts";
import { useMediaDetail } from "./hooks/useMediaDetail.ts";
import { useProgressQueue } from "./hooks/useProgressQueue.ts";
import { useSession } from "./hooks/useSession.ts";
import { AiringCalendarView } from "./components/browse/AiringCalendarView.tsx";
import { DiscoverView } from "./components/browse/DiscoverView.tsx";
import {
  domainPlacement,
  HomeView,
} from "./components/browse/HomeView.tsx";
import { LibraryView } from "./components/browse/LibraryView.tsx";
import { TitleDetailsView } from "./components/detail/TitleDetailsView.tsx";
import { LoginView } from "./components/LoginView.tsx";
import { PlayerView, type PlayerHandle } from "./components/PlayerView.tsx";
import { StreamSelectorModal } from "./components/player/StreamSelectorModal.tsx";
import {
  SettingsModal,
  type SettingsTab,
} from "./components/settings/SettingsModal.tsx";
import { MobileBottomBar } from "./components/shell/MobileBottomBar.tsx";
import { NavigationRail } from "./components/shell/NavigationRail.tsx";
import { ArrowLeftIcon, SuyoriLogo } from "./ui/Icons.tsx";
import { ToastHost } from "./ui/Toast.tsx";
import { useToasts } from "./hooks/useToasts.ts";
import { StatusBanners } from "./components/shell/StatusBanners.tsx";
import { useAppRoute, type AppRoute } from "./hooks/useAppRoutes.ts";

export function App() {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("playback");
  const openSettings = useCallback((tab: SettingsTab = "playback") => {
    setSettingsTab(tab);
    setSettingsOpen(true);
  }, []);
  const session = useSession(() => openSettings("trackers"));

  if (!session.initialCheckDone && session.checkingSession) {
    return (
      <main className="auth-gate" aria-label="Restoring session">
        <div className="auth-column">
          <div className="auth-brand">
            <SuyoriLogo size={36} />
            <h1 className="auth-brand-title">Suyori</h1>
          </div>
          <p className="muted">Signing you in…</p>
        </div>
      </main>
    );
  }

  if (!session.authenticated || !session.user) {
    return (
      <main>
        {session.trackerStatus && (
          <div role="alert" className="banner banner-error" style={{ margin: 16 }}>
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
      session={session}
      settingsOpen={settingsOpen}
      settingsTab={settingsTab}
      openSettings={openSettings}
      closeSettings={() => setSettingsOpen(false)}
    />
  );
}

function Viewer({
  session,
  settingsOpen,
  settingsTab,
  openSettings,
  closeSettings,
}: {
  session: ReturnType<typeof useSession>;
  settingsOpen: boolean;
  settingsTab: SettingsTab;
  openSettings: (tab?: SettingsTab) => void;
  closeSettings: () => void;
}) {
  const { activeProfile, user, refreshProfiles } = session;
  const { route, setRoute, lastNav, setLastNav, navigate } = useAppRoute(
    activeProfile?.defaultDomain,
  );
  const [signingOut, setSigningOut] = useState(false);
  const [conflictCount, setConflictCount] = useState(0);
  const { toasts, pushToast } = useToasts();
  const [selectedOptionId, setSelectedOptionId] = useState<string | undefined>();
  const [startFromBeginning, setStartFromBeginning] = useState(false);
  const [versionsTarget, setVersionsTarget] = useState<{
    media: CanonicalMedia;
    episode?: EpisodeMetadata;
  } | null>(null);

  const detail = useMediaDetail(session.client, activeProfile?.profileId);
  const { media: selectedMedia, episodes, episode: selectedEpisode } = detail;
  const player = useRef<PlayerHandle>(null);
  const progress = useProgressQueue(session, detail.refresh);

  useEffect(() => {
    if (!settingsOpen) return;
    const controller = new AbortController();
    void refreshProfiles(controller.signal);
    return () => controller.abort();
  }, [settingsOpen, refreshProfiles]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const isInput =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      if (isInput || settingsOpen || versionsTarget) return;

      if (event.key === "Escape") {
        if (document.querySelector('[role="dialog"], [role="menu"]')) return;
        if (route === "player") setRoute(selectedMedia ? "detail" : lastNav);
        else if (route === "detail") setRoute(lastNav);
      } else if (
        event.key === "/" ||
        ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k")
      ) {
        event.preventDefault();
        setRoute("discover");
        setLastNav("discover");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [settingsOpen, versionsTarget, route, selectedMedia, lastNav]);

  // Poster / card click ALWAYS opens Title Details (never auto-plays).
  const openTitleDetails = (media: CanonicalMedia) => {
    setSelectedOptionId(undefined);
    setRoute("detail");
    void detail.load(media);
    window.scrollTo({ top: 0 });
  };

  const alwaysChoose =
    activeProfile?.playbackPreferences?.streamSelectionMode ===
    "STREAM_SELECTION_MODE_ALWAYS_CHOOSE";

  const startPlayback = (
    media: CanonicalMedia,
    episode?: EpisodeMetadata,
    optionId?: string,
    restartFromZero = false,
  ) => {
    if (!optionId && alwaysChoose) {
      setVersionsTarget({ media, episode });
      return;
    }
    if (media.ref?.canonicalId !== selectedMedia?.ref?.canonicalId) {
      void detail.load(media);
    }
    if (episode) detail.selectEpisode(episode);
    setSelectedOptionId(optionId);
    setStartFromBeginning(restartFromZero);
    setRoute("player");
  };

  const handleSelectStreamOption = (
    option: RankedStreamOption,
    restartFromZero: boolean,
  ) => {
    if (!versionsTarget) return;
    const { media, episode } = versionsTarget;
    setVersionsTarget(null);
    startPlayback(media, episode, option.optionId, restartFromZero);
  };

  async function handleSignOut() {
    if (signingOut) return;
    setSigningOut(true);
    await player.current?.stop();
    await session.signOut();
    closeSettings();
    setRoute("home");
  }

  if (!user) return null;
  const activeRoute: AppRoute =
    (route === "detail" || route === "player") && !selectedMedia
      ? lastNav
      : route;
  const isPlayer = activeRoute === "player";

  return (
    <div className="app-shell" inert={signingOut}>
      {!isPlayer && (
        <>
          <NavigationRail
            active={
              activeRoute === "detail" ? lastNav : activeRoute
            }
            onNavigate={navigate}
            onOpenSettings={() => openSettings("playback")}
            profiles={session.profiles}
            activeProfile={activeProfile}
            onSelectProfile={session.setActiveProfileId}
            onSignOut={() => void handleSignOut()}
            conflictCount={conflictCount}
            offlineCount={progress.count}
            onFlushOffline={() => {
              progress.flush();
              pushToast("Syncing pending updates…");
            }}
          />
          <MobileBottomBar
            active={
              activeRoute === "detail" ? lastNav : activeRoute
            }
            onNavigate={navigate}
            onOpenSettings={() => openSettings("playback")}
            conflictCount={conflictCount}
          />
        </>
      )}

      <main
        className={`app-canvas${isPlayer ? " app-canvas-immersive" : ""}`}
      >
        {!isPlayer && (
          <StatusBanners
            progressWarning={progress.warning}
            trackerStatus={session.trackerStatus}
            profileError={session.profileError}
            hasActiveProfile={Boolean(activeProfile)}
            onRetryProfiles={() => void session.refreshProfiles()}
          />
        )}

        {activeProfile &&
          (activeRoute === "home" ||
            activeRoute === "anime" ||
            activeRoute === "shows" ||
            activeRoute === "movies") && (
            <HomeView
              key={activeRoute}
              client={session.client}
              profileId={activeProfile.profileId}
              placement={domainPlacement(activeRoute)}
              onSelectMedia={openTitleDetails}
              onPlayMedia={(media) => startPlayback(media)}
              onOpenSearch={() => navigate("discover")}
              onOpenSettings={() => openSettings("trackers")}
            />
          )}

        {activeProfile && activeRoute === "discover" && (
          <DiscoverView
            client={session.client}
            profileId={activeProfile.profileId}
            onSelectMedia={openTitleDetails}
          />
        )}

        {activeProfile && activeRoute === "calendar" && (
          <AiringCalendarView
            client={session.client}
            profileId={activeProfile.profileId}
            onSelectMedia={openTitleDetails}
          />
        )}

        {activeProfile && activeRoute === "library" && (
          <LibraryView
            client={session.client}
            profileId={activeProfile.profileId}
            onSelectMedia={openTitleDetails}
            onOpenDiscover={() => navigate("discover")}
            onOpenSettings={() => openSettings("trackers")}
            onToast={pushToast}
            onConflictCountChange={setConflictCount}
          />
        )}

        {activeProfile && activeRoute === "detail" && selectedMedia && (
          <TitleDetailsView
            client={session.client}
            profileId={activeProfile.profileId}
            media={selectedMedia}
            episodes={episodes}
            selectedEpisode={selectedEpisode}
            relations={detail.relations}
            status={detail.status}
            onBack={() => navigate(lastNav)}
            onRetry={() => void detail.load(selectedMedia)}
            onSelectRelation={openTitleDetails}
            onPlay={(ep) => startPlayback(selectedMedia, ep)}
            onOpenVersions={(ep) =>
              setVersionsTarget({ media: selectedMedia, episode: ep })
            }
            onEntryUpdated={(entry) => detail.updateEntry(entry)}
            onToast={pushToast}
          />
        )}

        {activeProfile && isPlayer && selectedMedia && (
          <div className="player-shell">
            <div className="player-shell-top">
              <button
                type="button"
                className="action-pill action-pill-secondary action-pill-sm"
                data-testid="player-back-button"
                onClick={() => setRoute("detail")}
              >
                <ArrowLeftIcon size={16} />
                <span>Back to details</span>
              </button>
            </div>
            <PlayerView
              ref={player}
              client={session.client}
              profileId={activeProfile.profileId}
              preferences={activeProfile.playbackPreferences}
              media={selectedMedia}
              episode={selectedEpisode}
              initialOptionId={selectedOptionId}
              startFromBeginning={startFromBeginning}
              mediaReady={detail.status === "ready"}
              onProgress={progress.enqueue}
            />
          </div>
        )}

        {!activeProfile && !session.profileError && (
          <div className="empty-state">
            <p>Loading profile…</p>
          </div>
        )}
      </main>

      {activeProfile && versionsTarget && (
        <StreamSelectorModal
          open={Boolean(versionsTarget)}
          client={session.client}
          profileId={activeProfile.profileId}
          media={versionsTarget.media}
          episode={versionsTarget.episode}
          selectedOptionId={selectedOptionId}
          onClose={() => setVersionsTarget(null)}
          onSelectOption={handleSelectStreamOption}
        />
      )}

      {activeProfile && (
        <SettingsModal
          open={settingsOpen}
          onClose={closeSettings}
          initialTab={settingsTab}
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
          onSelectProfile={session.setActiveProfileId}
          onRefreshProfiles={() => void session.refreshProfiles()}
          onSignOut={() => void handleSignOut()}
          signingOut={signingOut}
        />
      )}

      <ToastHost toasts={toasts} />
    </div>
  );
}
