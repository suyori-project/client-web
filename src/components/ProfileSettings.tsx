import { useState } from "react";
import {
  ConnectRpcError,
  type SuyoriConnectClient,
} from "../api/connectClient.ts";
import type { Profile } from "../api/types.ts";
import { ManageProfiles } from "./ManageProfiles.tsx";
import { ProfileEditor, type ProfileChanges } from "./ProfileEditor.tsx";
import { LibrarySyncPanel } from "./LibrarySyncPanel.tsx";

export const TRACKER_OAUTH_STORAGE_KEY = "suyori_tracker_oauth";

export interface ProfileSettingsProps {
  client: SuyoriConnectClient;
  profile: Profile;
  profiles: Profile[];
  canCreate: boolean;
  onProfileCreated: (profile: Profile) => void;
  onProfileDeleted: (profileId: string) => void;
  onProfileUpdated: (profile: Profile) => void;
  onRefreshProfiles?: () => void;
}

export function ProfileSettings({
  client,
  profile,
  profiles,
  canCreate,
  onProfileCreated,
  onProfileUpdated,
  onProfileDeleted,
  onRefreshProfiles,
}: ProfileSettingsProps) {
  const [editingId, setEditingId] = useState("");
  const editing = profiles.find((p) => p.profileId === editingId);
  const [trackerPluginId, setTrackerPluginId] = useState("library_anilist");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function change(run: () => Promise<void>, success: string) {
    if (saving) return false;
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      await run();
      setEditingId("");
      setMessage(success);
      return true;
    } catch (err) {
      const code = err instanceof ConnectRpcError && err.code;
      if (code === "failed_precondition") {
        setError(
          "Choose a different default profile before deleting this one.",
        );
      } else if (code === "permission_denied") {
        setError("Your account cannot make this profile change.");
      } else {
        setError("Could not save the profile change. Please try again.");
      }
      return false;
    } finally {
      setSaving(false);
    }
  }

  function accept(saved?: Profile, expectedId?: string) {
    if (
      !saved?.profileId ||
      saved.userId !== profile.userId ||
      (expectedId && expectedId !== saved.profileId)
    ) {
      throw new Error("Unexpected profile response");
    }
    if (expectedId) onProfileUpdated(saved);
    else onProfileCreated(saved);
  }

  function save(request: ProfileChanges) {
    void change(
      async () => {
        const result = editing
          ? await client.profile.updateProfile(request)
          : await client.profile.updatePlaybackPreferences({
              profileId: request.profileId,
              preferences: request.playbackPreferences,
            });
        accept(result.profile, request.profileId);
      },
      editing ? "Profile updated." : "Playback preferences updated.",
    );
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
      <ManageProfiles
        profiles={profiles}
        activeId={profile.profileId}
        canCreate={canCreate}
        busy={saving}
        onEdit={(id) => {
          setEditingId(id);
          setError(null);
          setMessage(null);
        }}
        onCreate={(name) =>
          change(async () => {
            const result = await client.profile.createProfile({ name });
            accept(result.profile);
          }, "Profile created.")
        }
        onDelete={(profileId) =>
          change(async () => {
            await client.profile.deleteProfile({ profileId });
            onProfileDeleted(profileId);
          }, "Profile deleted.")
        }
      />
      {message && (
        <div role="status" className="banner banner-info">
          {message}
        </div>
      )}
      {error && (
        <div className="banner banner-error" role="alert">
          {error}
        </div>
      )}
      <div className="settings-grid">
        <ProfileEditor
          key={editing?.profileId ?? "preferences"}
          profile={editing ?? profile}
          editing={Boolean(editing)}
          busy={saving}
          onSubmit={save}
          onCancel={() => {
            setEditingId("");
            setError(null);
          }}
        />
        <section className="panel">
          <h2>Linked Library Trackers</h2>
          <p className="muted">
            Connect external tracker accounts for{" "}
            <strong>{profile.name}</strong> via OAuth. Declaratively managed
            bindings are controlled by your server configuration.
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
