import { useEffect, useRef, useState } from "react";
import {
  ConnectRpcError,
  type SuyoriConnectClient,
} from "../api/connectClient.ts";
import type { Profile, TrackerProvider } from "../api/types.ts";
import {
  playbackPreferences,
  PreferenceRefreshError,
  presenceDestinations,
  readOwnedProfile,
} from "../api/playbackPreferences.ts";
import { ManageProfiles } from "./ManageProfiles.tsx";
import { ProfileEditor, type ProfileChanges } from "./ProfileEditor.tsx";
import { LibrarySyncPanel } from "./LibrarySyncPanel.tsx";
import { TrackerLinks } from "./TrackerLinks.tsx";
import type { SettingsTab } from "./settings/SettingsModal.tsx";

class SharingChanged extends Error {}

export interface ProfileSettingsProps {
  client: SuyoriConnectClient;
  profile: Profile;
  profiles: Profile[];
  availableTrackers: TrackerProvider[];
  serverBaseUrl: string;
  resetTracker: () => void;
  canCreate: boolean;
  activeSection?: SettingsTab;
  onSelectProfile?: (profileId: string) => void;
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
  activeSection,
  onSelectProfile,
  onProfileCreated,
  onProfileUpdated,
  onProfileDeleted,
  onRefreshProfiles,
}: ProfileSettingsProps) {
  const [editingId, setEditingId] = useState("");
  const editing = profiles.find((p) => p.profileId === editingId);
  const [saving, setSaving] = useState(false);
  const [sharingFeedback, setSharingFeedback] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), [client, profile.profileId]);

  async function change(
    run: (signal: AbortSignal) => Promise<void>,
    success: string,
    action?: "delete" | "sharing",
  ) {
    if (saving || pending.current) return false;
    const operation = new AbortController();
    const { signal } = operation;
    pending.current = operation;
    setSaving(true);
    setSharingFeedback(action === "sharing");
    setError(null);
    setMessage(null);
    try {
      await run(signal);
      signal.throwIfAborted();
      setEditingId("");
      setMessage(success);
      return true;
    } catch (err) {
      if (signal.aborted) return false;
      const code = err instanceof ConnectRpcError && err.code;
      if (err instanceof PreferenceRefreshError) {
        setError(
          "Could not refresh this profile. No changes were sent. Please try again.",
        );
      } else if (err instanceof SharingChanged) {
        setError(
          "Your sharing options changed. Review the current settings and try again.",
        );
      } else if (action === "sharing") {
        setError(
          "Could not confirm your playback sharing choice. Please try again.",
        );
      } else if (action === "delete" && code === "failed_precondition") {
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
      pending.current = null;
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
    return change(
      async (signal) => {
        const latest = await readOwnedProfile(
          client,
          editing ?? profile,
          signal,
        );
        signal.throwIfAborted();
        const preferences = {
          ...playbackPreferences(latest),
          ...request.playbackPreferences,
        };
        const result = editing
          ? await client.profile.updateProfile(
              { ...request, playbackPreferences: preferences },
              signal,
            )
          : await client.profile.updatePlaybackPreferences(
              {
                profileId: request.profileId,
                preferences,
              },
              signal,
            );
        signal.throwIfAborted();
        accept(result.profile, request.profileId);
      },
      editing ? "Profile updated." : "Playback preferences updated.",
    );
  }

  function share(destination: string) {
    return change(
      async (signal) => {
        const latest = await readOwnedProfile(client, profile, signal);
        signal.throwIfAborted();
        const preferences = playbackPreferences(latest);
        if (
          (preferences.presencePluginId ?? "") !==
            (profile.playbackPreferences?.presencePluginId ?? "") ||
          (destination && !presenceDestinations(latest).includes(destination))
        ) {
          onProfileUpdated(latest);
          throw new SharingChanged();
        }
        const result = await client.profile.updatePlaybackPreferences(
          {
            profileId: profile.profileId,
            preferences: { ...preferences, presencePluginId: destination },
          },
          signal,
        );
        signal.throwIfAborted();
        if (
          (result.profile?.playbackPreferences?.presencePluginId ?? "") !==
          destination
        ) {
          throw new Error("Unexpected sharing response");
        }
        accept(result.profile, profile.profileId);
      },
      destination
        ? "Playback sharing updated."
        : "Playback sharing turned off.",
      "sharing",
    );
  }

  const feedback = error ? (
    <div className="banner banner-error" role="alert">
      {error}
    </div>
  ) : message ? (
    <div role="status" className="banner banner-info">
      {message}
    </div>
  ) : null;

  const showAll = !activeSection;
  const showPlayback = showAll || activeSection === "playback";
  const showProfiles = showAll || activeSection === "profiles";
  const showTrackers = showAll || activeSection === "trackers";

  return (
    <div className="settings-stack-grid">
      {showProfiles && (
        <ManageProfiles
          profiles={profiles}
          activeId={profile.profileId}
          canCreate={canCreate}
          busy={saving}
          onSelect={onSelectProfile}
          onEdit={(id) => {
            setEditingId(id);
            setError(null);
            setMessage(null);
          }}
          onCreate={(name) =>
            change(async (signal) => {
              const result = await client.profile.createProfile(
                { name },
                signal,
              );
              signal.throwIfAborted();
              accept(result.profile);
            }, "Profile created.")
          }
          onDelete={(profileId) =>
            change(
              async (signal) => {
                await client.profile.deleteProfile({ profileId }, signal);
                signal.throwIfAborted();
                onProfileDeleted(profileId);
              },
              "Profile deleted.",
              "delete",
            )
          }
        />
      )}

      {!sharingFeedback && feedback}

      {(showPlayback || (showProfiles && editing)) && (
        <ProfileEditor
          key={editing?.profileId ?? "preferences"}
          profile={editing ?? profile}
          editing={Boolean(editing)}
          busy={saving}
          onSubmit={save}
          onShare={showPlayback ? share : undefined}
          sharingFeedback={sharingFeedback && feedback}
          onCancel={() => {
            setEditingId("");
            setError(null);
          }}
        />
      )}

      {showTrackers && (
        <>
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
          <hr className="settings-divider" />
          <LibrarySyncPanel
            key={JSON.stringify(
              profile.trackerLinks?.map((link) => link.pluginId),
            )}
            client={client}
            profileId={profile.profileId}
            onSyncCompleted={onRefreshProfiles}
          />
        </>
      )}
    </div>
  );
}
