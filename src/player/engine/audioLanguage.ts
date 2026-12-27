import type { MediaDomain, PlaybackPreferences } from "../../api/types.ts";
import type { BrowserAudioTrack } from "../../components/player/TrackPickerPopover.tsx";
import type { AudioTrackPreference } from "./types.ts";

export interface NormalizedLanguageTag {
  /** Normalized BCP-47 tag with canonical ISO-639-1 primary subtag (e.g. "pt_BR" -> "pt-br"). */
  tag: string;
  /** Canonical primary/base language code (e.g. "pt-br" -> "pt", "jpn" -> "ja"). */
  base: string;
}

const ISO_639_2_TO_1: Readonly<Record<string, string>> = {
  jpn: "ja",
  eng: "en",
  ger: "de",
  deu: "de",
  fre: "fr",
  fra: "fr",
  spa: "es",
  por: "pt",
  kor: "ko",
  chi: "zh",
  zho: "zh",
  ita: "it",
  rus: "ru",
  tur: "tr",
  ara: "ar",
  hin: "hi",
  pol: "pl",
  dut: "nl",
  nld: "nl",
  swe: "sv",
  nor: "no",
  nob: "no",
  nno: "no",
  dan: "da",
  fin: "fi",
  cze: "cs",
  ces: "cs",
  hun: "hu",
  rum: "ro",
  ron: "ro",
  gre: "el",
  ell: "el",
  heb: "he",
  tha: "th",
  vie: "vi",
  ind: "id",
  ukr: "uk",
  may: "ms",
  msa: "ms",
};

const LANGUAGE_DISPLAY_NAME_TO_ISO_639_1: Readonly<Record<string, string>> = {
  japanese: "ja",
  english: "en",
  german: "de",
  french: "fr",
  spanish: "es",
  portuguese: "pt",
  korean: "ko",
  chinese: "zh",
  italian: "it",
  russian: "ru",
  turkish: "tr",
  arabic: "ar",
  hindi: "hi",
  polish: "pl",
  dutch: "nl",
  swedish: "sv",
  norwegian: "no",
  danish: "da",
  finnish: "fi",
  czech: "cs",
  hungarian: "hu",
  romanian: "ro",
  greek: "el",
  hebrew: "he",
  thai: "th",
  vietnamese: "vi",
  indonesian: "id",
  ukrainian: "uk",
  malay: "ms",
};

const UNSPECIFIED_LANGUAGE_CODES = new Set(["", "und", "unknown", "mul", "zxx"]);
const COMMENTARY_PATTERN = /\bcommentar(?:y|ies)\b/i;

function normText(value?: string): string {
  return (value ?? "").trim().toLowerCase();
}

export function canonicalizeLanguageCode(code?: string): string {
  const cleaned = normText(code);
  if (!cleaned) return "";
  return (
    ISO_639_2_TO_1[cleaned] ??
    LANGUAGE_DISPLAY_NAME_TO_ISO_639_1[cleaned] ??
    cleaned
  );
}

export function normalizeLanguageTag(raw?: string): NormalizedLanguageTag {
  const cleaned = normText(raw).replace(/_/g, "-");
  if (!cleaned) return { tag: "", base: "" };
  const parts = cleaned.split("-").filter(Boolean);
  if (parts.length === 0) return { tag: "", base: "" };
  const base = canonicalizeLanguageCode(parts[0]);
  const tag = parts.length === 1 ? base : [base, ...parts.slice(1)].join("-");
  return { tag, base };
}

export function inferLanguageFromLabel(label?: string): string {
  const cleaned = normText(label);
  if (!cleaned) return "";
  const tokens = cleaned.split(/[^a-z]+/).filter(Boolean);
  for (const token of tokens) {
    const mapped = LANGUAGE_DISPLAY_NAME_TO_ISO_639_1[token];
    if (mapped) return mapped;
  }
  return "";
}

export function isCommentaryTrack(
  track: Pick<BrowserAudioTrack, "label">,
): boolean {
  return COMMENTARY_PATTERN.test(track.label ?? "");
}

function isTrackLanguageEmpty(language?: string): boolean {
  return UNSPECIFIED_LANGUAGE_CODES.has(normText(language));
}

function findPreferNonCommentary(
  tracks: readonly BrowserAudioTrack[],
  predicate: (track: BrowserAudioTrack) => boolean,
): BrowserAudioTrack | undefined {
  let commentaryFallback: BrowserAudioTrack | undefined;
  for (const track of tracks) {
    if (!predicate(track)) continue;
    if (!isCommentaryTrack(track)) return track;
    commentaryFallback ??= track;
  }
  return commentaryFallback;
}

function matchTrackByLanguage(
  tracks: readonly BrowserAudioTrack[],
  rawLanguage: string,
  allowLabelFallback: boolean,
): BrowserAudioTrack | undefined {
  const target = normalizeLanguageTag(rawLanguage);
  if (!target.tag) return undefined;

  // 1. Exact normalized BCP-47 match (non-commentary first, then commentary).
  const exactTag = findPreferNonCommentary(
    tracks,
    (track) => normalizeLanguageTag(track.language).tag === target.tag,
  );
  if (exactTag) return exactTag;

  // 2. Canonical base-language match (e.g. "ja" matches "jpn" / "ja-JP", non-commentary first).
  const baseMatch = findPreferNonCommentary(
    tracks,
    (track) => normalizeLanguageTag(track.language).base === target.base,
  );
  if (baseMatch) return baseMatch;

  // 3. Label display-name fallback when track.language is empty/unspecified (non-commentary first).
  if (allowLabelFallback) {
    const labelMatch = findPreferNonCommentary(
      tracks,
      (track) =>
        isTrackLanguageEmpty(track.language) &&
        inferLanguageFromLabel(track.label) === target.base,
    );
    if (labelMatch) return labelMatch;
  }

  return undefined;
}

/**
 * Picks the best matching audio track across initial profile selection, version
 * switches, or engine fallbacks:
 * - Explicit selection: canonical language + exact label > canonical language
 *   (exact BCP-47 > base > label fallback, non-commentary first) > exact label > exact id.
 * - Ordered profile preferences: iterates preferredLanguages in priority order.
 */
export function matchAudioTrack(
  tracks: readonly BrowserAudioTrack[],
  preferred?: AudioTrackPreference,
): BrowserAudioTrack | undefined {
  if (!preferred || tracks.length === 0) return undefined;

  const prefLang = normalizeLanguageTag(preferred.language);
  const label = normText(preferred.label);
  const id = preferred.id;

  if (prefLang.tag && label) {
    const exactLangAndLabel =
      tracks.find(
        (track) =>
          normalizeLanguageTag(track.language).tag === prefLang.tag &&
          normText(track.label) === label,
      ) ??
      tracks.find(
        (track) =>
          normalizeLanguageTag(track.language).base === prefLang.base &&
          normText(track.label) === label,
      );
    if (exactLangAndLabel) return exactLangAndLabel;
  }

  if (prefLang.tag) {
    const byLang = matchTrackByLanguage(tracks, preferred.language!, true);
    if (byLang) return byLang;
  }

  if (label) {
    const byLabel = tracks.find((track) => normText(track.label) === label);
    if (byLabel) return byLabel;
  }

  if (id) {
    const byId = tracks.find((track) => track.id === id);
    if (byId) return byId;
  }

  if (preferred.preferredLanguages && preferred.preferredLanguages.length > 0) {
    for (const rawLang of preferred.preferredLanguages) {
      const matched = matchTrackByLanguage(tracks, rawLang, true);
      if (matched) return matched;
    }
  }

  return undefined;
}

/**
 * Builds the default AudioTrackPreference from the active profile's playback
 * preferences and media domain. Falls back to ["ja"] for anime when
 * preferredAudioLanguages is empty and preferOriginalAudio is enabled.
 */
export function buildProfileAudioPreference(
  preferences?: Pick<
    PlaybackPreferences,
    "preferredAudioLanguages" | "preferOriginalAudio"
  >,
  mediaDomain?: MediaDomain,
): AudioTrackPreference | undefined {
  const preferredLanguages: string[] = [];
  const seen = new Set<string>();
  for (const entry of preferences?.preferredAudioLanguages ?? []) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const key = normalizeLanguageTag(trimmed).tag || trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    preferredLanguages.push(trimmed);
  }

  if (
    preferredLanguages.length === 0 &&
    preferences?.preferOriginalAudio &&
    mediaDomain === "MEDIA_DOMAIN_ANIME"
  ) {
    preferredLanguages.push("ja");
  }

  return preferredLanguages.length > 0 ? { preferredLanguages } : undefined;
}
