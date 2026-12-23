import { useEffect, useRef, useState } from "react";
import type { SuyoriConnectClient } from "../api/connectClient.ts";
import { authorizeTracker, trackerRedirectUri } from "../api/trackerOAuth.ts";
import type { Profile, TrackerProvider } from "../api/types.ts";
import { formatDomain, humanizePluginId } from "../ui/mediaHelpers.ts";

interface Props {
  client: SuyoriConnectClient;
  profile: Profile;
  providers: TrackerProvider[];
  serverBaseUrl: string;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onChange: (profile: Profile) => void;
  resetTracker: () => void;
}

export function TrackerLinks({
  client,
  profile,
  providers,
  serverBaseUrl,
  busy,
  setBusy,
  onChange,
  resetTracker,
}: Props) {
  const { userId, profileId, trackerLinks: links = [] } = profile;
  const [choice, choose] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), [client, profileId]);

  const remaining = providers.filter(
    (p) => !links.some((l) => l.pluginId === p.pluginId),
  );
  const selected = remaining.find((p) => p.pluginId === choice) ?? remaining[0];

  async function change(pluginId: string, action: "link" | "unlink") {
    if (busy || !pluginId) return;
    setBusy(true);
    setError("");
    setMessage("");
    resetTracker();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    try {
      if (action === "link") {
        const response = await client.profile.startProfileTrackerOAuth(
          { profileId, pluginId, redirectUri: trackerRedirectUri() },
          signal,
        );
        if (signal.aborted) return;
        authorizeTracker(
          { userId, profileId, pluginId, serverBaseUrl },
          response,
        );
      } else {
        await client.profile.unlinkProfileTracker(
          { profileId, pluginId },
          signal,
        );
        if (signal.aborted) return;
        onChange({
          ...profile,
          trackerLinks: links.filter((l) => l.pluginId !== pluginId),
        });
        setMessage("Tracker disconnected.");
      }
    } catch {
      if (!signal.aborted) {
        setError(
          action === "link"
            ? "Could not start tracker sign-in. Please try again."
            : "Could not disconnect this tracker. Please try again.",
        );
      }
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  return (
    <section className="settings-section" aria-label="Linked trackers">
      <div>
        <h2>Linked Trackers</h2>
        <p className="muted">
          Keep your watch history in sync for <strong>{profile.name}</strong>.
        </p>
      </div>
      {links.length ? (
        <ul className="list-clean">
          {links.map((link) => {
            const name =
              link.pluginDisplayName ||
              providers.find((p) => p.pluginId === link.pluginId)?.displayName;
            return (
              <li
                className="list-row"
                key={link.pluginId}
                data-testid="tracker-link"
                data-plugin-id={link.pluginId}
              >
                <div>
                  <strong>{name || humanizePluginId(link.pluginId)}</strong>
                  <div className="muted" style={{ fontSize: 12 }}>
                    {link.accountHandle || "Connected"}
                    {link.domains?.length
                      ? ` · ${link.domains.map(formatDomain).join(", ")}`
                      : ""}
                  </div>
                </div>
                {link.declarativelyManaged ? (
                  <span className="badge-pill">Managed</span>
                ) : (
                  <button
                    type="button"
                    className="action-pill action-pill-ghost action-pill-sm"
                    disabled={busy}
                    onClick={() => void change(link.pluginId, "unlink")}
                  >
                    Unlink
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="muted">No trackers linked yet.</p>
      )}

      {selected ? (
        <div className="inline-add-row">
          <select
            data-testid="tracker-plugin-input"
            aria-label="Tracker"
            disabled={busy}
            value={selected.pluginId}
            onChange={(event) => choose(event.target.value)}
          >
            {remaining.map((provider) => (
              <option key={provider.pluginId} value={provider.pluginId}>
                {provider.displayName || humanizePluginId(provider.pluginId)}
                {provider.domains?.length
                  ? ` · ${provider.domains.map(formatDomain).join(", ")}`
                  : ""}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="action-pill action-pill-secondary action-pill-sm"
            data-testid="link-tracker-button"
            disabled={busy}
            onClick={() => void change(selected.pluginId, "link")}
          >
            Connect tracker
          </button>
        </div>
      ) : (
        <p className="muted">
          {providers.length
            ? "All available trackers are connected."
            : "No trackers are available to connect."}
        </p>
      )}
      {message && (
        <div role="status" className="banner banner-info">
          {message}
        </div>
      )}
      {error && (
        <div role="alert" className="banner banner-error">
          {error}
        </div>
      )}
    </section>
  );
}
