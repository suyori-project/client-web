import { useState, type FormEvent } from "react";
import type {
  MediaDomain,
  PlaybackPreferences,
  Profile,
  UpdateProfileRequest,
} from "../api/types.ts";

export type ProfileChanges = UpdateProfileRequest & {
  playbackPreferences: PlaybackPreferences;
};

interface EditorProps {
  profile: Profile;
  busy: boolean;
  editing: boolean;
  onSubmit: (changes: ProfileChanges) => void;
  onCancel: () => void;
}

function languages(value: FormDataEntryValue | null) {
  return String(value ?? "")
    .split(",")
    .map((code) => code.trim())
    .filter(Boolean);
}

export function ProfileEditor({
  profile,
  busy,
  editing,
  onSubmit,
  onCancel,
}: EditorProps) {
  // ProtoJSON can omit empty lists and false flags. An absent preferences
  // message is a new profile, while an empty message clears every preference.
  const prefs = profile.playbackPreferences ?? {
    preferredAudioLanguages: ["ja", "en"],
    preferredSubtitleLanguages: ["en"],
    preferOriginalAudio: true,
    autoSkipIntro: false,
    autoSkipOutro: false,
  };
  const [name, setName] = useState(profile.name);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || (editing && !name.trim())) return;
    const fields = new FormData(event.currentTarget);
    const changes: ProfileChanges = {
      profileId: profile.profileId,
      playbackPreferences: {
        preferredAudioLanguages: languages(fields.get("audio")),
        preferredSubtitleLanguages: languages(fields.get("subtitles")),
        autoSkipIntro: fields.has("intro"),
        autoSkipOutro: fields.has("outro"),
        preferOriginalAudio: fields.has("original"),
      },
    };
    if (editing) {
      changes.name = name.trim();
      changes.defaultDomain = fields.get("domain") as MediaDomain;
      changes.makeDefault = fields.has("makeDefault");
    }
    onSubmit(changes);
  }

  return (
    <section className="panel">
      <h2>{editing ? "Edit profile" : "Playback Preferences"}</h2>
      <p className="muted">
        {editing
          ? "Update the defaults for "
          : "Personal audio, subtitle, and skip defaults for "}
        <strong>{profile.name}</strong>.
      </p>
      <form className="settings-form" onSubmit={submit}>
        {editing && (
          <>
            <label className="field">
              <span>Profile name</span>
              <input
                type="text"
                required
                autoFocus
                data-testid="profile-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label className="field">
              <span>Start browsing in</span>
              <select
                name="domain"
                data-testid="profile-domain"
                defaultValue={
                  profile.defaultDomain ?? "MEDIA_DOMAIN_UNSPECIFIED"
                }
              >
                <option value="MEDIA_DOMAIN_UNSPECIFIED">Home</option>
                <option value="MEDIA_DOMAIN_ANIME">Anime</option>
                <option value="MEDIA_DOMAIN_SHOW">Shows</option>
                <option value="MEDIA_DOMAIN_MOVIE">Movies</option>
              </select>
            </label>
            <label className="checkbox-row">
              <input
                type="checkbox"
                name="makeDefault"
                data-testid="profile-default"
                defaultChecked={profile.isDefault}
                disabled={profile.isDefault}
              />
              <span>
                {profile.isDefault
                  ? "Default profile"
                  : "Make this my default profile"}
              </span>
            </label>
          </>
        )}
        <label className="field">
          <span>Preferred audio languages (comma-separated codes)</span>
          <input
            name="audio"
            type="text"
            data-testid="profile-audio-languages"
            defaultValue={prefs.preferredAudioLanguages?.join(", ") ?? ""}
            placeholder="ja, en"
          />
        </label>
        <label className="field">
          <span>Preferred subtitle languages (comma-separated codes)</span>
          <input
            name="subtitles"
            type="text"
            data-testid="profile-subtitle-languages"
            defaultValue={prefs.preferredSubtitleLanguages?.join(", ") ?? ""}
            placeholder="en"
          />
        </label>
        <label className="checkbox-row">
          <input
            type="checkbox"
            name="original"
            defaultChecked={prefs.preferOriginalAudio}
          />
          <span>Prefer original release audio track</span>
        </label>
        <label className="checkbox-row">
          <input
            type="checkbox"
            name="intro"
            defaultChecked={prefs.autoSkipIntro}
          />
          <span>Automatically skip intro segments</span>
        </label>
        <label className="checkbox-row">
          <input
            type="checkbox"
            name="outro"
            defaultChecked={prefs.autoSkipOutro}
          />
          <span>Automatically skip outro segments</span>
        </label>
        <div className="button-row">
          <button
            type="submit"
            className="btn btn-primary"
            data-testid="profile-save"
            disabled={busy || (editing && !name.trim())}
          >
            {editing ? "Save profile" : "Save Preferences"}
          </button>
          {editing && (
            <button
              type="button"
              className="btn btn-ghost"
              disabled={busy}
              onClick={onCancel}
            >
              Cancel
            </button>
          )}
        </div>
      </form>
    </section>
  );
}
