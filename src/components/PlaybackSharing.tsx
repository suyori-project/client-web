import { useId, useState } from "react";
import { presenceDestinations } from "../api/playbackPreferences.ts";
import type { Profile } from "../api/types.ts";
import { humanizePluginId } from "../ui/mediaHelpers.ts";

interface Props {
  profile: Profile;
  busy: boolean;
  onSave: (id: string) => Promise<boolean>;
}

export function PlaybackSharing({ profile, busy, onSave }: Props) {
  const options = presenceDestinations(profile);
  const current = profile.playbackPreferences?.presencePluginId ?? "";
  const unavailable = Boolean(current && !options.includes(current));
  const [choice, setChoice] = useState(current);
  const hint = useId();
  const label = useId();
  if (!options.length && !current) return null;

  return (
    <form
      className="settings-section"
      aria-labelledby={label}
      onSubmit={async (event) => {
        event.preventDefault();
        if (busy || choice === current || (choice && !options.includes(choice)))
          return;
        if (!(await onSave(choice))) setChoice(current);
      }}
    >
      <div className="button-row">
        <h3 id={label}>Playback sharing</h3>
        <span
          className={current ? "badge-pill badge-pill-accent" : "badge-pill"}
          data-testid="profile-presence-status"
        >
          {current ? (unavailable ? "Unavailable" : "On") : "Off"}
        </span>
      </div>
      <p id={hint} className="muted">
        People who can see your activity on the selected service may see the
        title, episode, progress and play or pause status when you watch as{" "}
        <strong>{profile.name}</strong>.
        {unavailable && " Your saved destination is unavailable."}
        {current && " Choose Off to stop sharing."}
      </p>
      <div className="inline-add-row">
        <select
          className="settings-select"
          aria-label="Sharing destination"
          aria-describedby={hint}
          data-testid="profile-presence"
          disabled={busy}
          value={choice}
          onChange={(event) => setChoice(event.target.value)}
        >
          <option value="">Off</option>
          {unavailable && (
            <option value={current} disabled>
              Saved destination unavailable
            </option>
          )}
          {options.map((id) => (
            <option key={id} value={id}>
              {humanizePluginId(id)}
            </option>
          ))}
        </select>
        <button
          className="action-pill action-pill-secondary action-pill-sm"
          data-testid="profile-presence-save"
          type="submit"
          disabled={busy || choice === current}
        >
          {current && !choice
            ? "Turn off sharing"
            : current
              ? "Change destination"
              : "Share playback"}
        </button>
      </div>
    </form>
  );
}
