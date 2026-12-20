import {
  useState,
  type ChangeEvent,
  type FormEvent,
  type ReactNode,
} from "react";
import { playbackPreferences } from "../api/playbackPreferences.ts";
import { PlaybackSharing } from "./PlaybackSharing.tsx";
import type {
  MediaDomain,
  PlaybackPreferences,
  Profile,
  UpdateProfileRequest,
} from "../api/types.ts";

type Toggles = Pick<
  PlaybackPreferences,
  "preferOriginalAudio" | "autoSkipIntro" | "autoSkipOutro"
>;

export type ProfileChanges = Omit<
  UpdateProfileRequest,
  "playbackPreferences"
> & {
  playbackPreferences: Partial<Omit<PlaybackPreferences, "presencePluginId">>;
};

interface EditorProps {
  profile: Profile;
  busy: boolean;
  editing: boolean;
  onSubmit: (changes: ProfileChanges) => Promise<boolean>;
  onCancel: () => void;
  sharingFeedback?: ReactNode;
  onShare?: (id: string) => Promise<boolean>;
}

function languages(value: string) {
  return value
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
  onShare,
  sharingFeedback,
}: EditorProps) {
  const prefs = playbackPreferences(profile);
  const [name, setName] = useState(profile.name);

  // Keep edits local. A separate sharing save can refresh any untouched field.
  const [audio, setAudio] = useState<string>();
  const [subtitles, setSubtitles] = useState<string>();
  const [flags, setFlags] = useState<Partial<Toggles>>({});

  function toggle(key: keyof Toggles) {
    return {
      checked: flags[key] ?? prefs[key],
      disabled: busy,
      onChange: (event: ChangeEvent<HTMLInputElement>) => {
        setFlags({ ...flags, [key]: event.target.checked });
      },
    };
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || (editing && !name.trim())) return;
    const fields = new FormData(event.currentTarget);
    const changes: ProfileChanges = {
      profileId: profile.profileId,
      playbackPreferences: {
        ...flags,
        ...(audio === undefined
          ? {}
          : { preferredAudioLanguages: languages(audio) }),
        ...(subtitles === undefined
          ? {}
          : { preferredSubtitleLanguages: languages(subtitles) }),
      },
    };
    if (editing) {
      changes.name = name.trim();
      changes.defaultDomain = fields.get("domain") as MediaDomain;
      changes.makeDefault = fields.has("makeDefault");
    }
    if (await onSubmit(changes)) {
      setAudio(undefined);
      setSubtitles(undefined);
      setFlags({});
    }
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
            disabled={busy}
            value={audio ?? prefs.preferredAudioLanguages.join(", ")}
            onChange={(e) => setAudio(e.target.value)}
            placeholder="ja, en"
          />
        </label>
        <label className="field">
          <span>Preferred subtitle languages (comma-separated codes)</span>
          <input
            name="subtitles"
            type="text"
            data-testid="profile-subtitle-languages"
            disabled={busy}
            value={subtitles ?? prefs.preferredSubtitleLanguages.join(", ")}
            onChange={(e) => setSubtitles(e.target.value)}
            placeholder="en"
          />
        </label>
        <label className="checkbox-row">
          <input
            type="checkbox"
            name="original"
            {...toggle("preferOriginalAudio")}
          />
          <span>Prefer original release audio track</span>
        </label>
        <label className="checkbox-row">
          <input type="checkbox" name="intro" {...toggle("autoSkipIntro")} />
          <span>Automatically skip intro segments</span>
        </label>
        <label className="checkbox-row">
          <input type="checkbox" name="outro" {...toggle("autoSkipOutro")} />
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
      {!editing && onShare && (
        <PlaybackSharing
          key={JSON.stringify([
            profile.profileId,
            prefs.presencePluginId,
            profile.availablePresencePluginIds,
          ])}
          profile={profile}
          busy={busy}
          onSave={onShare}
        />
      )}
      {sharingFeedback}
    </section>
  );
}
