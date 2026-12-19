import { useState } from "react";
import type { Profile } from "../api/types.ts";

interface ManageProps {
  profiles: Profile[];
  activeId: string;
  canCreate: boolean;
  busy: boolean;
  onEdit: (id: string) => void;
  onCreate: (name: string) => Promise<boolean>;
  onDelete: (id: string) => Promise<boolean>;
}

export function ManageProfiles({
  profiles,
  activeId,
  canCreate,
  busy,
  onEdit,
  onCreate,
  onDelete,
}: ManageProps) {
  const [newName, setNewName] = useState("");
  const [confirmId, setConfirmId] = useState("");

  return (
    <section
      className="panel"
      data-testid="manage-profiles"
      aria-labelledby="manage-profiles-title"
    >
      <h2 id="manage-profiles-title">Manage Profiles</h2>
      <ul className="tracker-list">
        {profiles.map((profile) => {
          const { profileId, name, isDefault } = profile;
          const canDelete = !isDefault && profiles.length > 1;
          return (
            <li
              className="tracker-item profile-row"
              key={profileId}
              data-testid="profile-row"
            >
              <div className="button-row">
                <strong>{name}</strong>
                {profileId === activeId && (
                  <span className="pill pill-info">Active</span>
                )}
                {isDefault && (
                  <span className="pill pill-neutral">Default</span>
                )}
              </div>
              {canDelete && confirmId === profileId ? (
                <div className="button-row">
                  <span>
                    Delete this profile and its library? This cannot be undone.
                  </span>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={busy}
                    onClick={() => setConfirmId("")}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    data-testid="profile-delete-confirm"
                    disabled={busy}
                    onClick={async () => {
                      if (await onDelete(profileId)) setConfirmId("");
                    }}
                  >
                    Confirm deletion
                  </button>
                </div>
              ) : (
                <div className="button-row">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    data-testid="profile-edit"
                    aria-label={`Edit ${name}`}
                    disabled={busy}
                    onClick={() => {
                      setConfirmId("");
                      onEdit(profileId);
                    }}
                  >
                    Edit
                  </button>
                  {canDelete && (
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      data-testid="profile-delete"
                      aria-label={`Delete ${name}`}
                      disabled={busy}
                      onClick={() => setConfirmId(profileId)}
                    >
                      Delete
                    </button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {canCreate && (
        <form
          className="oauth-connect-row"
          onSubmit={async (event) => {
            event.preventDefault();
            if (newName.trim() && !busy && (await onCreate(newName.trim()))) {
              setConfirmId("");
              setNewName("");
            }
          }}
        >
          <input
            type="text"
            aria-label="New profile name"
            placeholder="New profile name"
            required
            data-testid="profile-new-name"
            disabled={busy}
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
          />
          <button
            type="submit"
            className="btn btn-secondary"
            data-testid="profile-create"
            disabled={busy || !newName.trim()}
          >
            Add profile
          </button>
        </form>
      )}
    </section>
  );
}
