import { useCallback, useState } from "react";
import type { NavDestination } from "../components/shell/NavigationRail.tsx";

export type AppRoute = NavDestination | "detail" | "player";

export function defaultRouteForDomain(domain?: string): NavDestination {
  switch (domain) {
    case "MEDIA_DOMAIN_ANIME":
      return "anime";
    case "MEDIA_DOMAIN_SHOW":
      return "shows";
    case "MEDIA_DOMAIN_MOVIE":
      return "movies";
    default:
      return "home";
  }
}

export function useAppRoute(defaultDomain?: string) {
  const initial = defaultRouteForDomain(defaultDomain);
  const [route, setRoute] = useState<AppRoute>(initial);
  const [lastNav, setLastNav] = useState<NavDestination>(initial);

  const navigate = useCallback((dest: NavDestination, restore = false) => {
    setLastNav(dest);
    setRoute(dest);
    if (!restore) {
      window.scrollTo({ top: 0 });
    }
  }, []);

  return { route, setRoute, lastNav, setLastNav, navigate };
}
