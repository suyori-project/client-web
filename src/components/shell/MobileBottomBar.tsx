import { memo } from "react";
import {
  BookmarkIcon,
  CalendarIcon,
  HomeIcon,
  SearchIcon,
  UserIcon,
} from "../../ui/Icons.tsx";
import type { NavDestination } from "./NavigationRail.tsx";

export interface MobileBottomBarProps {
  active: NavDestination;
  onNavigate: (dest: NavDestination) => void;
  onOpenSettings: () => void;
  conflictCount: number;
}

export const MobileBottomBar = memo(function MobileBottomBar({
  active,
  onNavigate,
  onOpenSettings,
  conflictCount,
}: MobileBottomBarProps) {
  const isHomeFamily =
    active === "home" ||
    active === "anime" ||
    active === "shows" ||
    active === "movies";

  return (
    <nav className="mobile-bottom-bar" aria-label="Mobile navigation">
      <button
        type="button"
        className={`mobile-nav-btn ${isHomeFamily ? "active" : ""}`}
        aria-current={isHomeFamily ? "page" : undefined}
        onClick={() => onNavigate("home")}
      >
        <HomeIcon size={20} />
        <span>Home</span>
      </button>

      <button
        type="button"
        className={`mobile-nav-btn ${active === "discover" ? "active" : ""}`}
        aria-current={active === "discover" ? "page" : undefined}
        onClick={() => onNavigate("discover")}
      >
        <SearchIcon size={20} />
        <span>Discover</span>
      </button>

      <button
        type="button"
        className={`mobile-nav-btn ${active === "calendar" ? "active" : ""}`}
        aria-current={active === "calendar" ? "page" : undefined}
        onClick={() => onNavigate("calendar")}
      >
        <CalendarIcon size={20} />
        <span>Calendar</span>
      </button>

      <button
        type="button"
        className={`mobile-nav-btn ${active === "library" ? "active" : ""}`}
        aria-current={active === "library" ? "page" : undefined}
        onClick={() => onNavigate("library")}
      >
        <BookmarkIcon size={20} />
        {conflictCount > 0 && <span className="mobile-nav-dot" />}
        <span>Library</span>
      </button>

      <button
        type="button"
        className="mobile-nav-btn"
        onClick={onOpenSettings}
      >
        <UserIcon size={20} />
        <span>Profile</span>
      </button>
    </nav>
  );
});
