import { useState } from "react";
import type { Profile } from "../api/types.ts";

interface ManageProps {
  profiles: Profile[];
  activeId: string;
  canCreate: boolean;
  busy: boolean;
  onSelect?: (id: string) => void;
  onEdit: (id: string) => void;
  onCreate: (name: string) => Promise<boolean>;
  onDelete: (id: string) => Promise<boolean>;
}

export function ManageProfiles({
  profiles,
  activeId,
  canCreate,
  busy,
  onSelect,
  onEdit,
  onCreate,
  onDelete,
}: ManageProps) {
  const [newName, setNewName] = useState("");
  const [confirmId, setConfirmId] = useState("");

  return (
    <section
      className="settings-section"
      data-testid="manage-profiles"
      aria-labelledby="manage-profiles-title"
    >
      <div className="page-header-row">
        <h2 id="manage-profiles-title">Profiles</h2>
        {profiles.length > 1 && onSelect && (
          <select
            className="profile-select-compact"
            aria-label="Active profile"
            data-testid="profile-selector"
            value={activeId}
            onChange={(e) => onSelect(e.target.value)}
          >
            {profiles.map((p) => (
              <option key={p.profileId} value={p.profileId}>
                {p.name}
              </option>
            ))}
          </select>
        )}
      </div>

      <ul className="list-clean">
        {profiles.map((profile) => {
          const { profileId, name, isDefault } = profile;
          const canDelete = !isDefault && profiles.length > 1;
          return (
            <li
              className="list-row"
              key={profileId}
              data-testid="profile-row"
            >
              <div className="button-row">
                <strong>{name}</strong>
                {profileId === activeId && (
                  <span className="badge-pill badge-pill-accent">Active</span>
                )}
                {isDefault && <span className="badge-pill">Default</span>}
              </div>
              {canDelete && confirmId === profileId ? (
                <div className="button-row">
                  <span className="muted" style={{ fontSize: 12 }}>
                    Delete this profile and its library?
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
                  {onSelect && profileId !== activeId && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={busy}
                      onClick={() => onSelect(profileId)}
                    >
                      Switch
                    </button>
                  )}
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
          className="inline-add-row"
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
            className="action-pill action-pill-secondary action-pill-sm"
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
