import type { StartProfileTrackerOAuthResponse } from "./types.ts";

const CALLBACK_PATH = "/auth/tracker/callback";
const STORAGE_KEY = "suyori_tracker_oauth";
const MAX_AGE = 15 * 60 * 1000;

export const trackerRedirectUri = () =>
  new URL(CALLBACK_PATH, window.location.origin).href;

export interface TrackerScope {
  userId: string;
  profileId: string;
  pluginId: string;
  serverBaseUrl: string;
}

interface PendingLink extends TrackerScope {
  redirectUri: string;
  state: string;
  expiresAt: number;
}

export type TrackerReturn =
  | { message: string; pending?: PendingLink }
  | { pending: PendingLink; code: string };

function pendingLinks(): PendingLink[] {
  const raw = sessionStorage.getItem(STORAGE_KEY);
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(
    (link) =>
      link &&
      typeof link.state === "string" &&
      link.state &&
      Number.isFinite(link.expiresAt) &&
      link.expiresAt > Date.now(),
  );
}

function savePending(links: PendingLink[]) {
  if (links.length) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(links));
  else sessionStorage.removeItem(STORAGE_KEY);
}

export function clearPendingTrackerLinks() {
  try {
    savePending([]);
  } catch {
    // A storage policy must not prevent sign-out.
  }
}

export function authorizeTracker(
  scope: TrackerScope,
  { authorizationUrl, state }: StartProfileTrackerOAuthResponse,
) {
  const url = new URL(authorizationUrl);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  const params = url.searchParams;
  const redirectUri = trackerRedirectUri();
  if (
    (url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
    url.username ||
    url.password ||
    url.hash ||
    !state?.trim() ||
    params.getAll("state").length !== 1 ||
    params.get("state") !== state ||
    params.getAll("redirect_uri").length > 1 ||
    (params.has("redirect_uri") && params.get("redirect_uri") !== redirectUri)
  )
    throw new Error("Invalid tracker authorization response");

  // Several providers may return in a different order than they were opened.
  const previous = pendingLinks()
    .filter((p) => p.state !== state)
    .slice(-15);
  savePending([
    ...previous,
    { ...scope, state, redirectUri, expiresAt: Date.now() + MAX_AGE },
  ]);
  try {
    window.location.assign(url.href);
  } catch {
    savePending(previous);
    throw new Error("Unable to open tracker authorization");
  }
}

export function takeTrackerReturn(): TrackerReturn | undefined {
  if (window.location.pathname !== CALLBACK_PATH) return;
  const params = new URLSearchParams(window.location.search);
  window.history.replaceState(null, "", "/");

  const invalid = {
    message: "This tracker link is invalid or expired. Start linking again.",
  };
  try {
    const state = params.get("state");
    if (!state || params.getAll("state").length !== 1) return invalid;
    const links = pendingLinks();
    const pending = links.find((link) => link.state === state);
    // Consume a matched state even on cancellation, before any asynchronous work.
    savePending(links.filter((link) => link.state !== state));
    if (!pending || pending.redirectUri !== trackerRedirectUri())
      return invalid;
    if (params.has("error")) {
      return {
        pending,
        message: "Tracker authorization was declined or cancelled.",
      };
    }
    const code = params.get("code");
    if (!code?.trim() || params.getAll("code").length !== 1) return invalid;
    return { pending, code };
  } catch {
    return invalid;
  }
}
