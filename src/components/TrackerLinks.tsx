import { useEffect, useRef, useState } from "react";
import type { SuyoriConnectClient } from "../api/connectClient.ts";
import { authorizeTracker, trackerRedirectUri } from "../api/trackerOAuth.ts";
import type { Profile, TrackerProvider } from "../api/types.ts";
import { formatDomain } from "./MediaCard.tsx";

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
        setMessage(`Unlinked tracker ${pluginId}.`);
      }
    } catch {
      if (!signal.aborted) {
        setError(
          action === "link"
            ? "Could not start tracker authorization. Please try again."
            : "Could not unlink this tracker. Please try again.",
        );
      }
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  return (
    <section className="panel" aria-label="Linked library trackers">
      <h2>Linked Library Trackers</h2>
      <p className="muted">
        Manage tracker accounts for <strong>{profile.name}</strong>.
      </p>
      {links.length ? (
        <ul className="tracker-list">
          {links.map((link) => {
            const name = providers.find(
              (p) => p.pluginId === link.pluginId,
            )?.displayName;
            return (
              <li
                className="tracker-item"
                key={link.pluginId}
                data-testid="tracker-link"
                data-plugin-id={link.pluginId}
              >
                <div>
                  <strong>{name || link.pluginId}</strong>
                  <div className="muted">
                    {link.accountHandle || "Linked"}
                    {name && name !== link.pluginId && ` · ${link.pluginId}`}
                  </div>
                  <div className="muted">
                    {link.domains?.map(formatDomain).join(", ")}
                    {link.syncRole &&
                      link.syncRole !== "SYNC_ROLE_UNSPECIFIED" &&
                      ` · ${link.syncRole.replace("SYNC_ROLE_", "").replaceAll("_", " ").toLowerCase()}`}
                  </div>
                </div>
                {link.declarativelyManaged ? (
                  <span className="pill pill-neutral">Server managed</span>
                ) : (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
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
        <p className="muted">No trackers linked to this profile yet.</p>
      )}

      {selected ? (
        <div className="oauth-connect-row">
          <select
            data-testid="tracker-plugin-input"
            aria-label="Tracker"
            disabled={busy}
            value={selected.pluginId}
            onChange={(event) => choose(event.target.value)}
          >
            {remaining.map((provider) => (
              <option key={provider.pluginId} value={provider.pluginId}>
                {provider.displayName || provider.pluginId}
                {provider.domains?.length
                  ? ` · ${provider.domains.map(formatDomain).join(", ")}`
                  : ""}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn btn-secondary"
            data-testid="link-tracker-button"
            disabled={busy}
            onClick={() => void change(selected.pluginId, "link")}
          >
            Link Tracker via OAuth
          </button>
        </div>
      ) : (
        <p className="muted">
          {providers.length
            ? "All available trackers are linked."
            : "No trackers are available for linking."}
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
