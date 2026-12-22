import { useEffect, useState } from "react";
import type { SuyoriConnectClient } from "../../api/connectClient.ts";
import type { Profile, TrackerProvider } from "../../api/types.ts";
import { LogOutIcon } from "../../ui/Icons.tsx";
import { Modal } from "../../ui/Modal.tsx";
import { ProfileSettings } from "../ProfileSettings.tsx";

export type SettingsTab = "playback" | "profiles" | "trackers";

export interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  initialTab?: SettingsTab;
  client: SuyoriConnectClient;
  profile: Profile;
  profiles: Profile[];
  availableTrackers: TrackerProvider[];
  serverBaseUrl: string;
  resetTracker: () => void;
  canCreate: boolean;
  onProfileCreated: (profile: Profile) => void;
  onProfileUpdated: (profile: Profile) => void;
  onProfileDeleted: (profileId: string) => void;
  onSelectProfile: (profileId: string) => void;
  onRefreshProfiles: () => void;
  onSignOut: () => void;
  signingOut: boolean;
}

export function SettingsModal({
  open,
  onClose,
  initialTab = "playback",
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
  onSelectProfile,
  onRefreshProfiles,
  onSignOut,
  signingOut,
}: SettingsModalProps) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);

  useEffect(() => {
    if (open) setTab(initialTab);
  }, [open, initialTab]);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Settings"
      ariaLabel="Settings"
      size="wide"
      footer={
        <>
          <span className="muted" style={{ fontSize: 13 }}>
            {profile.name}
          </span>
          <button
            type="button"
            data-testid="logout-button"
            className="action-pill action-pill-ghost action-pill-sm"
            disabled={signingOut}
            onClick={onSignOut}
          >
            <LogOutIcon size={15} />
            <span>{signingOut ? "Signing out…" : "Sign out"}</span>
          </button>
        </>
      }
    >
      <div className="settings-tabs" role="tablist" aria-label="Settings tabs">
        {(
          [
            { id: "playback", label: "Playback" },
            { id: "profiles", label: "Profiles" },
            { id: "trackers", label: "Trackers & Sync" },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            className={`settings-tab${tab === item.id ? " active" : ""}`}
            onClick={() => setTab(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      <ProfileSettings
        client={client}
        profile={profile}
        profiles={profiles}
        availableTrackers={availableTrackers}
        serverBaseUrl={serverBaseUrl}
        resetTracker={resetTracker}
        canCreate={canCreate}
        activeSection={tab}
        onSelectProfile={onSelectProfile}
        onProfileCreated={onProfileCreated}
        onProfileUpdated={onProfileUpdated}
        onProfileDeleted={onProfileDeleted}
        onRefreshProfiles={onRefreshProfiles}
      />
    </Modal>
  );
}
