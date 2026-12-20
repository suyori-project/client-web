import { useState } from "react";
import {
  ConnectRpcError,
  type SuyoriConnectClient,
} from "../api/connectClient.ts";
import type { Profile, TrackerProvider } from "../api/types.ts";
import { ManageProfiles } from "./ManageProfiles.tsx";
import { ProfileEditor, type ProfileChanges } from "./ProfileEditor.tsx";
import { LibrarySyncPanel } from "./LibrarySyncPanel.tsx";
import { TrackerLinks } from "./TrackerLinks.tsx";

export interface ProfileSettingsProps {
  client: SuyoriConnectClient;
  profile: Profile;
  profiles: Profile[];
  availableTrackers: TrackerProvider[];
  serverBaseUrl: string;
  resetTracker: () => void;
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
  availableTrackers,
  serverBaseUrl,
  resetTracker,
  canCreate,
  onProfileCreated,
  onProfileUpdated,
  onProfileDeleted,
  onRefreshProfiles,
}: ProfileSettingsProps) {
  const [editingId, setEditingId] = useState("");
  const editing = profiles.find((p) => p.profileId === editingId);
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
        <TrackerLinks
          client={client}
          profile={profile}
          providers={availableTrackers}
          serverBaseUrl={serverBaseUrl}
          busy={saving}
          setBusy={setSaving}
          resetTracker={resetTracker}
          onChange={onProfileUpdated}
        />
      </div>

      <LibrarySyncPanel
        key={JSON.stringify(profile.trackerLinks?.map((link) => link.pluginId))}
        client={client}
        profileId={profile.profileId}
        onSyncCompleted={onRefreshProfiles}
      />
    </div>
  );
}
