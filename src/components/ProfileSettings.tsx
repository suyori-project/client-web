import { useEffect, useState } from "react";
import type { SuyoriConnectClient } from "../api/connectClient.ts";
import type { PlaybackPreferences, Profile } from "../api/types.ts";
import { LibrarySyncPanel } from "./LibrarySyncPanel.tsx";

export const TRACKER_OAUTH_STORAGE_KEY = "suyori_tracker_oauth";

export interface ProfileSettingsProps {
  client: SuyoriConnectClient;
  profile: Profile;
  onProfileUpdated: (profile: Profile) => void;
  onRefreshProfiles?: () => void;
}

function parseLangList(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

const DEFAULT_PREFS: PlaybackPreferences = {
  preferredAudioLanguages: ["ja", "en"],
  preferredSubtitleLanguages: ["en"],
  autoSkipIntro: false,
  autoSkipOutro: false,
  preferOriginalAudio: true,
};

/**
 * Personal profile settings — STRICTLY limited to playback preferences,
 * self-service tracker OAuth linking, and personal library sync/conflict resolution.
 * Zero operational or server configuration UI.
 */
export function ProfileSettings({
  client,
  profile,
  onProfileUpdated,
  onRefreshProfiles,
}: ProfileSettingsProps) {
  const prefs = profile.playbackPreferences ?? DEFAULT_PREFS;

  const [audioLangs, setAudioLangs] = useState(
    prefs.preferredAudioLanguages.join(", "),
  );
  const [subLangs, setSubLangs] = useState(
    prefs.preferredSubtitleLanguages.join(", "),
  );
  const [preferOriginalAudio, setPreferOriginalAudio] = useState(
    prefs.preferOriginalAudio,
  );
  const [autoSkipIntro, setAutoSkipIntro] = useState(prefs.autoSkipIntro);
  const [autoSkipOutro, setAutoSkipOutro] = useState(prefs.autoSkipOutro);

  const [trackerPluginId, setTrackerPluginId] = useState("library_anilist");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Keep preference fields synced if user switches active profile
  useEffect(() => {
    const next = profile.playbackPreferences ?? DEFAULT_PREFS;
    setAudioLangs(next.preferredAudioLanguages.join(", "));
    setSubLangs(next.preferredSubtitleLanguages.join(", "));
    setPreferOriginalAudio(next.preferOriginalAudio);
    setAutoSkipIntro(next.autoSkipIntro);
    setAutoSkipOutro(next.autoSkipOutro);
  }, [profile.profileId, profile.playbackPreferences]);

  async function handleSavePreferences(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const res = await client.profile.updatePlaybackPreferences({
        profileId: profile.profileId,
        preferences: {
          preferredAudioLanguages: parseLangList(audioLangs),
          preferredSubtitleLanguages: parseLangList(subLangs),
          autoSkipIntro,
          autoSkipOutro,
          preferOriginalAudio,
        },
      });
      if (res.profile) {
        onProfileUpdated(res.profile);
        setMessage("Playback preferences updated.");
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Failed to save playback preferences.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleStartTrackerOAuth() {
    const pluginId = trackerPluginId.trim();
    if (!pluginId) return;
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const redirectUri = `${window.location.origin}${window.location.pathname}`;
      const res = await client.profile.startProfileTrackerOAuth({
        profileId: profile.profileId,
        pluginId,
        redirectUri,
      });
      sessionStorage.setItem(
        TRACKER_OAUTH_STORAGE_KEY,
        JSON.stringify({
          profileId: profile.profileId,
          pluginId,
          state: res.state,
          redirectUri,
        }),
      );
      window.location.assign(res.authorizationUrl);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Self-service tracker OAuth could not be started.",
      );
      setSaving(false);
    }
  }

  async function handleUnlinkTracker(pluginId: string) {
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      await client.profile.unlinkProfileTracker({
        profileId: profile.profileId,
        pluginId,
      });
      const updatedLinks = (profile.trackerLinks ?? []).filter(
        (link) => link.pluginId !== pluginId,
      );
      onProfileUpdated({ ...profile, trackerLinks: updatedLinks });
      setMessage(`Unlinked tracker ${pluginId}.`);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to unlink tracker.",
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="settings-stack">
      <div className="settings-grid">
        <section className="panel">
          <h2>Playback Preferences</h2>
          <p className="muted">
            Personal audio, subtitle, and skip defaults for profile{" "}
            <strong>{profile.name}</strong>.
          </p>

          <form className="settings-form" onSubmit={handleSavePreferences}>
            <label className="field">
              <span>Preferred Audio Languages (comma-separated ISO codes)</span>
              <input
                type="text"
                value={audioLangs}
                onChange={(e) => setAudioLangs(e.target.value)}
                placeholder="ja, en"
              />
            </label>

            <label className="field">
              <span>Preferred Subtitle Languages</span>
              <input
                type="text"
                value={subLangs}
                onChange={(e) => setSubLangs(e.target.value)}
                placeholder="en"
              />
            </label>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={preferOriginalAudio}
                onChange={(e) => setPreferOriginalAudio(e.target.checked)}
              />
              <span>Prefer original release audio track</span>
            </label>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={autoSkipIntro}
                onChange={(e) => setAutoSkipIntro(e.target.checked)}
              />
              <span>Automatically skip intro segments</span>
            </label>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={autoSkipOutro}
                onChange={(e) => setAutoSkipOutro(e.target.checked)}
              />
              <span>Automatically skip outro segments</span>
            </label>

            <button
              type="submit"
              className="btn btn-primary"
              disabled={saving}
            >
              {saving ? "Saving..." : "Save Preferences"}
            </button>
          </form>
        </section>

        <section className="panel">
          <h2>Linked Library Trackers</h2>
          <p className="muted">
            Connect your personal external tracker accounts via OAuth.
            Declaratively managed bindings are controlled by your server
            configuration.
          </p>

          {(profile.trackerLinks ?? []).length === 0 ? (
            <p className="muted">No trackers linked to this profile yet.</p>
          ) : (
            <ul className="tracker-list">
              {(profile.trackerLinks ?? []).map((link) => (
                <li key={link.pluginId} className="tracker-item">
                  <div>
                    <strong>{link.pluginId}</strong>
                    <div className="muted">
                      Account: {link.accountHandle || "linked"} ·{" "}
                      {(link.syncRole ?? "SYNC_ROLE_UNSPECIFIED").replace(
                        "SYNC_ROLE_",
                        "",
                      )}
                    </div>
                  </div>
                  {link.declarativelyManaged ? (
                    <span className="pill pill-neutral">Declarative</span>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={saving}
                      onClick={() => void handleUnlinkTracker(link.pluginId)}
                    >
                      Unlink
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}

          <div className="oauth-connect-row">
            <input
              type="text"
              data-testid="tracker-plugin-input"
              value={trackerPluginId}
              onChange={(e) => setTrackerPluginId(e.target.value)}
              placeholder="Tracker plugin ID (e.g. library_anilist)"
            />
            <button
              type="button"
              data-testid="link-tracker-button"
              className="btn btn-secondary"
              disabled={saving}
              onClick={() => void handleStartTrackerOAuth()}
            >
              Link Tracker via OAuth
            </button>
          </div>

          {message && <div className="banner banner-info">{message}</div>}
          {error && (
            <div className="banner banner-error" role="alert">
              {error}
            </div>
          )}
        </section>
      </div>

      <LibrarySyncPanel
        client={client}
        profileId={profile.profileId}
        onSyncCompleted={onRefreshProfiles}
      />
    </div>
  );
}
