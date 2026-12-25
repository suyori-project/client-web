import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { CanonicalMedia } from "./api/types.ts";
import { useMediaDetail } from "./hooks/useMediaDetail.ts";
import { usePlaybackLaunch } from "./hooks/usePlaybackLaunch.ts";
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
import { SuyoriLogo } from "./ui/Icons.tsx";
import { ToastHost } from "./ui/Toast.tsx";
import { useToasts } from "./hooks/useToasts.ts";
import { StatusBanners } from "./components/shell/StatusBanners.tsx";
import { useAppRoute, type AppRoute } from "./hooks/useAppRoutes.ts";
import { probeBrowserCapabilities } from "./player/capabilities.ts";
import { warmUpWebGpuEngine } from "./player/webgpu/loader.ts";
import { viewCache } from "./state/viewCache.ts";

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

  const detail = useMediaDetail(session.client, activeProfile?.profileId);
  const { media: selectedMedia, episodes, episode: selectedEpisode } = detail;
  const player = useRef<PlayerHandle>(null);
  const progress = useProgressQueue(session, detail.refresh);
  const alwaysChoose =
    activeProfile?.playbackPreferences?.streamSelectionMode ===
    "STREAM_SELECTION_MODE_ALWAYS_CHOOSE";
  const playback = usePlaybackLaunch({
    profileId: activeProfile?.profileId,
    alwaysChoose,
    detail,
    setRoute,
    onEnqueueProgress: progress.enqueue,
  });

  const routeRef = useRef(route);
  routeRef.current = route;

  useEffect(() => {
    let cancelled = false;
    let idleId: number | undefined;
    let warmupTimer: number | undefined;
    const w = window as Window & {
      requestIdleCallback?: (
        cb: () => void,
        opts?: { timeout?: number },
      ) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    const scheduleIdle = (task: () => void, timeout: number) => {
      if (typeof w.requestIdleCallback === "function") {
        idleId = w.requestIdleCallback(task, { timeout });
      } else {
        task();
      }
    };
    // Defer GPU adapter probing and WebGPU WASM pre-warming past initial paint
    // so cold Home loads and early navigation never compete with Hero LCP.
    const probeTimer = window.setTimeout(() => {
      if (cancelled) return;
      scheduleIdle(() => {
        if (cancelled) return;
        void probeBrowserCapabilities()
          .then(({ rendererMode }) => {
            if (cancelled || rendererMode !== "webgpu") return;
            warmupTimer = window.setTimeout(() => {
              if (cancelled) return;
              scheduleIdle(() => {
                if (cancelled) return;
                void warmUpWebGpuEngine(() => routeRef.current === "player");
              }, 3_000);
            }, 2_000);
          })
          .catch(() => {});
      }, 2_000);
    }, 2_500);
    return () => {
      cancelled = true;
      window.clearTimeout(probeTimer);
      if (warmupTimer !== undefined) window.clearTimeout(warmupTimer);
      if (idleId !== undefined) w.cancelIdleCallback?.(idleId);
    };
  }, []);

  useEffect(() => {
    if (!settingsOpen) return;
    const controller = new AbortController();
    void refreshProfiles(controller.signal);
    return () => controller.abort();
  }, [settingsOpen, refreshProfiles]);

  const pendingScrollRestore = useRef<number | null>(null);
  const [restoringFromDetail, setRestoringFromDetail] = useState(false);
  const profileId = activeProfile?.profileId;

  const returnFromDetail = useCallback(() => {
    if (profileId) {
      pendingScrollRestore.current = viewCache.getScroll(profileId, lastNav);
    }
    flushSync(() => {
      setRestoringFromDetail(true);
      navigate(lastNav, true);
    });
  }, [lastNav, navigate, profileId]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const isInput =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      if (isInput || settingsOpen || playback.versionsTarget || route === "player") return;

      if (event.key === "Escape") {
        if (document.querySelector('[role="dialog"], [role="menu"]')) return;
        if (route === "detail") returnFromDetail();
      } else if (
        event.key === "/" ||
        ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k")
      ) {
        event.preventDefault();
        if (profileId && route !== "detail") {
          viewCache.setScroll(profileId, route, window.scrollY);
        }
        setRoute("discover");
        setLastNav("discover");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [settingsOpen, playback.versionsTarget, route, selectedMedia, lastNav, profileId, returnFromDetail, setRoute, setLastNav]);

  // Poster / card click ALWAYS opens Title Details (never auto-plays).
  const openTitleDetails = useCallback(
    (media: CanonicalMedia) => {
      if (profileId && route !== "detail" && route !== "player") {
        viewCache.setScroll(profileId, route, window.scrollY);
      }
      setRestoringFromDetail(false);
      playback.clearSelectedOptionId();
      setRoute("detail");
      void detail.load(media);
      window.scrollTo({ top: 0 });
    },
    [profileId, route, playback, setRoute, detail],
  );

  useLayoutEffect(() => {
    if (route === "detail" || route === "player") return;
    if (pendingScrollRestore.current === null) return;
    const targetY = pendingScrollRestore.current;
    pendingScrollRestore.current = null;
    window.scrollTo({ top: targetY });
  }, [route]);

  const openPlaybackSettings = useCallback(
    () => openSettings("playback"),
    [openSettings],
  );
  const openTrackerSettings = useCallback(
    () => openSettings("trackers"),
    [openSettings],
  );
  const openDiscover = useCallback(() => navigate("discover"), [navigate]);
  const handleFlushOffline = useCallback(() => {
    progress.flush();
    pushToast("Syncing pending updates…");
  }, [progress.flush, pushToast]);
  const handleRetryProfiles = useCallback(() => {
    void refreshProfiles();
  }, [refreshProfiles]);
  const handleSignOut = useCallback(async () => {
    if (signingOut) return;
    setSigningOut(true);
    await player.current?.stop();
    await session.signOut();
    closeSettings();
    setRoute("home");
  }, [signingOut, session.signOut, closeSettings, setRoute]);
  const triggerSignOut = useCallback(() => {
    void handleSignOut();
  }, [handleSignOut]);
  const handlePlayMedia = useCallback(
    (media: CanonicalMedia) => {
      void playback.startPlayback(media);
    },
    [playback.startPlayback],
  );
  const handleOpenMediaVersions = useCallback(
    (media: CanonicalMedia) => {
      playback.openVersions(media);
    },
    [playback.openVersions],
  );
  const handleDetailRetry = useCallback(() => {
    if (selectedMedia) void detail.load(selectedMedia);
  }, [detail.load, selectedMedia]);
  const handleDetailPlay = useCallback(
    (ep?: (typeof episodes)[number]) => {
      if (selectedMedia) void playback.startPlayback(selectedMedia, ep);
    },
    [playback.startPlayback, selectedMedia],
  );
  const handleDetailOpenVersions = useCallback(
    (ep?: (typeof episodes)[number]) => {
      if (selectedMedia) playback.openVersions(selectedMedia, ep);
    },
    [playback.openVersions, selectedMedia],
  );
  const handleDetailEntryUpdated = useCallback(
    (entry?: Parameters<typeof detail.updateEntry>[0]) => {
      detail.updateEntry(entry);
    },
    [detail.updateEntry],
  );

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
            onOpenSettings={openPlaybackSettings}
            profiles={session.profiles}
            activeProfile={activeProfile}
            onSelectProfile={session.setActiveProfileId}
            onSignOut={triggerSignOut}
            conflictCount={conflictCount}
            offlineCount={progress.count}
            onFlushOffline={handleFlushOffline}
          />
          <MobileBottomBar
            active={
              activeRoute === "detail" ? lastNav : activeRoute
            }
            onNavigate={navigate}
            onOpenSettings={openPlaybackSettings}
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
            onRetryProfiles={handleRetryProfiles}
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
              alwaysChoose={alwaysChoose}
              deferRefresh={restoringFromDetail}
              onSelectMedia={openTitleDetails}
              onPlayMedia={handlePlayMedia}
              onOpenVersions={handleOpenMediaVersions}
              onOpenSearch={openDiscover}
              onOpenSettings={openTrackerSettings}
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
            alwaysChoose={alwaysChoose}
            onBack={returnFromDetail}
            onRetry={handleDetailRetry}
            onSelectRelation={openTitleDetails}
            onPlay={handleDetailPlay}
            onOpenVersions={handleDetailOpenVersions}
            onEntryUpdated={handleDetailEntryUpdated}
            onToast={pushToast}
          />
        )}

        {activeProfile && isPlayer && selectedMedia && (
          <PlayerView
            ref={player}
            client={session.client}
            profileId={activeProfile.profileId}
            preferences={activeProfile.playbackPreferences}
            media={selectedMedia}
            episode={selectedEpisode}
            nextEpisode={(() => {
              if (!selectedEpisode || episodes.length === 0) return undefined;
              const idx = episodes.findIndex(
                (ep) =>
                  ep.episodeRef?.canonicalEpisodeId ===
                  selectedEpisode.episodeRef?.canonicalEpisodeId,
              );
              return idx >= 0 && idx + 1 < episodes.length
                ? episodes[idx + 1]
                : undefined;
            })()}
            initialOptionId={playback.selectedOptionId}
            initialAcquireUncached={playback.acquireUncached}
            launchId={playback.launchId}
            externalModalOpen={Boolean(playback.versionsTarget) || settingsOpen}
            startFromBeginning={playback.startFromBeginning}
            resumePositionSeconds={playback.getResumePosition(
              selectedMedia,
              selectedEpisode,
            )}
            mediaReady={detail.status === "ready"}
            onProgress={playback.recordProgress}
            onSelectEpisode={(ep) => void playback.startPlayback(selectedMedia, ep)}
            onBack={() => setRoute("detail")}
          />
        )}

        {!activeProfile && !session.profileError && (
          <div className="empty-state">
            <p>Loading profile…</p>
          </div>
        )}
      </main>

      {activeProfile && playback.versionsTarget && (
        <StreamSelectorModal
          open={Boolean(playback.versionsTarget)}
          client={session.client}
          profileId={activeProfile.profileId}
          media={playback.versionsTarget.media}
          episode={playback.versionsTarget.episode}
          selectedOptionId={playback.selectedOptionId}
          resumePositionSeconds={playback.getResumePosition(
            playback.versionsTarget.media,
            playback.versionsTarget.episode,
          )}
          onClose={playback.closeVersions}
          onSelectOption={playback.handleSelectStreamOption}
        />
      )}

      {activeProfile && settingsOpen && (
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

      {!isPlayer && <ToastHost toasts={toasts} />}
    </div>
  );
}
