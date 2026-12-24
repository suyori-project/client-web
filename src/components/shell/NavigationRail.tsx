import { memo, useEffect, useRef, useState } from "react";
import type { Profile } from "../../api/types.ts";
import {
  BookmarkIcon,
  CalendarIcon,
  CheckIcon,
  CloudOffIcon,
  FilmIcon,
  HomeIcon,
  LogOutIcon,
  SearchIcon,
  SettingsIcon,
  SparklesIcon,
  SuyoriLogo,
  TvIcon,
} from "../../ui/Icons.tsx";

export type NavDestination =
  | "home"
  | "discover"
  | "anime"
  | "shows"
  | "movies"
  | "calendar"
  | "library";

export interface NavigationRailProps {
  active: NavDestination;
  onNavigate: (dest: NavDestination) => void;
  onOpenSettings: () => void;
  profiles: Profile[];
  activeProfile?: Profile | null;
  onSelectProfile: (profileId: string) => void;
  onSignOut: () => void;
  conflictCount: number;
  offlineCount: number;
  onFlushOffline?: () => void;
}

const RAIL_ITEMS: ReadonlyArray<{
  id: NavDestination;
  label: string;
  testId: string;
  Icon: typeof HomeIcon;
}> = [
  { id: "home", label: "Home", testId: "nav-browse", Icon: HomeIcon },
  {
    id: "discover",
    label: "Search & Discover",
    testId: "nav-discover",
    Icon: SearchIcon,
  },
  { id: "anime", label: "Anime", testId: "nav-anime", Icon: SparklesIcon },
  { id: "shows", label: "Shows", testId: "nav-shows", Icon: TvIcon },
  { id: "movies", label: "Movies", testId: "nav-movies", Icon: FilmIcon },
  {
    id: "calendar",
    label: "Calendar",
    testId: "nav-calendar",
    Icon: CalendarIcon,
  },
  {
    id: "library",
    label: "Library",
    testId: "nav-library",
    Icon: BookmarkIcon,
  },
];

export const NavigationRail = memo(function NavigationRail({
  active,
  onNavigate,
  onOpenSettings,
  profiles,
  activeProfile,
  onSelectProfile,
  onSignOut,
  conflictCount,
  offlineCount,
  onFlushOffline,
}: NavigationRailProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const popoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (event: MouseEvent) => {
      if (!popoverRef.current?.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  const initial = (activeProfile?.name?.trim()[0] ?? "S").toUpperCase();

  return (
    <aside className="nav-rail" aria-label="Primary navigation">
      <div className="nav-rail-top">
        <button
          type="button"
          className="rail-brand"
          aria-label="Suyori Home"
          title="Suyori"
          onClick={() => onNavigate("home")}
        >
          <SuyoriLogo size={28} />
        </button>

        {RAIL_ITEMS.map(({ id, label, testId, Icon }) => (
          <button
            key={id}
            type="button"
            data-testid={testId}
            aria-label={label}
            aria-current={active === id ? "page" : undefined}
            title={id === "discover" ? `${label} (/)` : label}
            className={`rail-btn ${active === id ? "active" : ""}`}
            onClick={() => onNavigate(id)}
          >
            <Icon size={20} />
            {id === "library" && conflictCount > 0 && (
              <span
                className="rail-dot"
                aria-label={`${conflictCount} sync conflicts`}
              />
            )}
          </button>
        ))}
      </div>

      <div className="nav-rail-bottom">
        {offlineCount > 0 && (
          <button
            type="button"
            className="rail-btn"
            aria-label={`${offlineCount} updates waiting to sync`}
            title={`${offlineCount} updates waiting to sync`}
            onClick={onFlushOffline}
          >
            <CloudOffIcon size={20} />
            <span className="rail-dot" />
          </button>
        )}

        <button
          type="button"
          data-testid="nav-settings"
          className="rail-btn"
          aria-label="Settings"
          title="Settings"
          onClick={onOpenSettings}
        >
          <SettingsIcon size={20} />
        </button>

        <div className="rail-popover-anchor" ref={popoverRef}>
          <button
            type="button"
            className="rail-avatar"
            data-testid="rail-avatar"
            aria-label="Profile menu"
            aria-expanded={menuOpen}
            title={activeProfile?.name ?? "Profile"}
            onClick={() => setMenuOpen((prev) => !prev)}
          >
            {initial}
          </button>

          {menuOpen && (
            <div className="profile-popover" role="menu">
              <div className="profile-popover-header">
                <span className="profile-popover-name">
                  {activeProfile?.name ?? "Profile"}
                </span>
              </div>

              {profiles.length > 1 &&
                profiles.map((profile) => (
                  <button
                    key={profile.profileId}
                    type="button"
                    role="menuitem"
                    className={`profile-popover-item ${
                      profile.profileId === activeProfile?.profileId
                        ? "active"
                        : ""
                    }`}
                    onClick={() => {
                      onSelectProfile(profile.profileId);
                      setMenuOpen(false);
                    }}
                  >
                    <span>{profile.name}</span>
                    {profile.profileId === activeProfile?.profileId && (
                      <CheckIcon size={14} />
                    )}
                  </button>
                ))}

              <button
                type="button"
                role="menuitem"
                className="profile-popover-item"
                onClick={() => {
                  setMenuOpen(false);
                  onOpenSettings();
                }}
              >
                <span>Settings</span>
                <SettingsIcon size={14} />
              </button>

              <button
                type="button"
                role="menuitem"
                data-testid="logout-button"
                className="profile-popover-item"
                onClick={() => {
                  setMenuOpen(false);
                  onSignOut();
                }}
              >
                <span>Sign out</span>
                <LogOutIcon size={14} />
              </button>
            </div>
          )}
        </div>
      </div>
    </aside>
  );
});
