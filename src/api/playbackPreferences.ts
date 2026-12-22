import type { SuyoriConnectClient } from "./connectClient.ts";
import type { PlaybackPreferences, Profile } from "./types.ts";

export function presenceDestinations(profile: Profile): string[] {
  const ids = profile.availablePresencePluginIds;
  if (!Array.isArray(ids)) return [];
  return [
    ...new Set(
      ids.filter(
        (id) => typeof id === "string" && /^[a-z][a-z0-9_-]{1,62}$/.test(id),
      ),
    ),
  ];
}

// A missing preferences message indicates a new profile. ProtoJSON can
// omit empty lists and false flags within an existing preferences message.
export function playbackPreferences(profile: Profile): PlaybackPreferences {
  const prefs = profile.playbackPreferences;
  return {
    preferredAudioLanguages: prefs
      ? (prefs.preferredAudioLanguages ?? [])
      : ["ja", "en"],
    preferredSubtitleLanguages: prefs
      ? (prefs.preferredSubtitleLanguages ?? [])
      : ["en"],
    preferOriginalAudio: prefs ? Boolean(prefs.preferOriginalAudio) : true,
    autoSkipIntro: Boolean(prefs?.autoSkipIntro),
    autoSkipOutro: Boolean(prefs?.autoSkipOutro),
    ...(prefs?.presencePluginId
      ? { presencePluginId: prefs.presencePluginId }
      : {}),
    ...(prefs?.streamSelectionMode &&
    prefs.streamSelectionMode !== "STREAM_SELECTION_MODE_UNSPECIFIED"
      ? { streamSelectionMode: prefs.streamSelectionMode }
      : {}),
  };
}

export class PreferenceRefreshError extends Error {}

// Both update RPCs replace the entire preferences message. Fetch the current
// owner-scoped settings before changing just playback or just consent.
export async function readOwnedProfile(
  client: SuyoriConnectClient,
  expected: Profile,
  signal: AbortSignal,
) {
  try {
    const { profiles } = await client.profile.listProfiles(signal);
    signal.throwIfAborted();
    const owned = profiles?.filter(
      (profile) =>
        profile.userId === expected.userId &&
        profile.profileId === expected.profileId,
    );
    if (owned?.length === 1 && owned[0]) return owned[0];
  } catch {
    signal.throwIfAborted();
  }
  throw new PreferenceRefreshError();
}
