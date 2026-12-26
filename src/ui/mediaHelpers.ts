import type {
  CanonicalMedia,
  EpisodeMetadata,
  LibraryEntry,
  MediaDomain,
  PlaybackResumeState,
  ReleaseStatus,
  WatchStatus,
} from "../api/types.ts";

export function primaryTitle(media: CanonicalMedia): string {
  const titles = media.metadata?.titles ?? [];
  const english = titles.find((t) =>
    t.language?.toLowerCase().startsWith("en"),
  );
  return english?.value || titles[0]?.value || "Untitled";
}

export function secondaryTitle(media: CanonicalMedia): string | undefined {
  const primary = primaryTitle(media);
  const titles = media.metadata?.titles ?? [];
  const alt = titles.find(
    (t) =>
      t.value &&
      t.value !== primary &&
      !t.language?.toLowerCase().startsWith("en"),
  );
  return alt?.value;
}

export function primarySynopsis(media: CanonicalMedia): string | undefined {
  const list = media.metadata?.synopses ?? [];
  const english = list.find((s) => s.language?.toLowerCase().startsWith("en"));
  return english?.value || list[0]?.value || undefined;
}

export function episodeTitle(episode: EpisodeMetadata): string {
  const titles = episode.titles ?? [];
  const english = titles.find((t) =>
    t.language?.toLowerCase().startsWith("en"),
  );
  return english?.value || titles[0]?.value || "";
}

export function episodeSynopsis(episode: EpisodeMetadata): string | undefined {
  const list = episode.synopses ?? [];
  const english = list.find((s) => s.language?.toLowerCase().startsWith("en"));
  return english?.value || list[0]?.value || undefined;
}

export function posterUrl(media: CanonicalMedia): string | undefined {
  const artwork = media.metadata?.artwork ?? [];
  const poster =
    artwork.find((a) => a.kind === "poster") ??
    artwork.find((a) => a.kind !== "backdrop" && a.kind !== "banner");
  return poster?.url || artwork[0]?.url;
}

export function backdropUrl(media: CanonicalMedia): string | undefined {
  if (media.metadata?.backdropUrl) return media.metadata.backdropUrl;
  const artwork = media.metadata?.artwork ?? [];
  const wide = artwork.find(
    (a) =>
      a.kind === "backdrop" ||
      a.kind === "banner" ||
      a.kind === "background",
  );
  return wide?.url;
}

export function episodeStillUrl(
  episode: EpisodeMetadata,
  media?: CanonicalMedia,
): string | undefined {
  if (episode.stillUrl) return episode.stillUrl;
  const still = (episode.artwork ?? []).find(
    (a) => a.kind === "still" || a.kind === "thumbnail",
  );
  if (still?.url) return still.url;
  if (episode.artwork?.[0]?.url) return episode.artwork[0].url;
  return media ? backdropUrl(media) : undefined;
}

export function formatDomain(domain?: MediaDomain): string {
  switch (domain) {
    case "MEDIA_DOMAIN_ANIME":
      return "Anime";
    case "MEDIA_DOMAIN_SHOW":
      return "Show";
    case "MEDIA_DOMAIN_MOVIE":
      return "Movie";
    default:
      return "Title";
  }
}

export function formatReleaseStatus(status?: ReleaseStatus): string {
  switch (status) {
    case "RELEASE_STATUS_RELEASING":
      return "Airing";
    case "RELEASE_STATUS_FINISHED":
      return "Finished";
    case "RELEASE_STATUS_NOT_YET_RELEASED":
      return "Upcoming";
    case "RELEASE_STATUS_CANCELLED":
      return "Cancelled";
    case "RELEASE_STATUS_HIATUS":
      return "Hiatus";
    default:
      return "";
  }
}

export function formatEpisodeCode(episode: EpisodeMetadata): string {
  const ref = episode.episodeRef;
  if (!ref) return "Episode";
  if (ref.seasonNumber !== undefined && ref.episodeNumber !== undefined) {
    const s = String(ref.seasonNumber).padStart(2, "0");
    const e = String(ref.episodeNumber).padStart(2, "0");
    return `S${s}E${e}`;
  }
  if (ref.episodeNumber !== undefined) {
    return `Ep ${ref.episodeNumber}`;
  }
  if (ref.seasonNumber !== undefined) {
    return `S${String(ref.seasonNumber).padStart(2, "0")}`;
  }
  return "Episode";
}

export function formatDurationMinutes(seconds?: number): string {
  if (!seconds || seconds <= 0) return "";
  const mins = Math.round(seconds / 60);
  if (mins >= 60) {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  }
  return `${mins}m`;
}

export function formatTimestamp(seconds: number): string {
  const clamped = Math.max(0, Math.floor(seconds));
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = clamped % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function formatAirTime(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function formatAirDate(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString([], {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export function formatFileSize(bytes?: string | number): string {
  const n = typeof bytes === "string" ? Number(bytes) : bytes;
  if (!n || !Number.isFinite(n) || n <= 0) return "";
  const gb = n / 1_073_741_824;
  if (gb >= 1) return `${gb.toFixed(gb >= 10 ? 1 : 2)} GB`;
  return `${Math.round(n / 1_048_576)} MB`;
}

export function formatBitrate(kbps?: number): string {
  if (!kbps || kbps <= 0) return "";
  if (kbps >= 1000) return `${(kbps / 1000).toFixed(1)} Mbps`;
  return `${kbps} kbps`;
}

export function watchStatusColor(status?: WatchStatus): string {
  switch (status) {
    case "WATCH_STATUS_WATCHING":
    case "WATCH_STATUS_REWATCHING":
      return "var(--suyori-status-watching)";
    case "WATCH_STATUS_COMPLETED":
      return "var(--suyori-status-completed)";
    case "WATCH_STATUS_PAUSED":
      return "var(--suyori-status-on-hold)";
    case "WATCH_STATUS_DROPPED":
      return "var(--suyori-status-dropped)";
    case "WATCH_STATUS_PLAN_TO_WATCH":
    default:
      return "var(--suyori-status-plan-to-watch)";
  }
}

export function watchStatusLabel(status?: WatchStatus): string {
  switch (status) {
    case "WATCH_STATUS_WATCHING":
      return "Watching";
    case "WATCH_STATUS_REWATCHING":
      return "Rewatching";
    case "WATCH_STATUS_PAUSED":
      return "On Hold";
    case "WATCH_STATUS_COMPLETED":
      return "Completed";
    case "WATCH_STATUS_PLAN_TO_WATCH":
      return "Plan to Watch";
    case "WATCH_STATUS_DROPPED":
      return "Dropped";
    default:
      return "In Library";
  }
}

export function humanizeConflictField(field: string): string {
  switch (field) {
    case "status":
      return "Watch status";
    case "progressCount":
    case "progress_count":
      return "Episodes watched";
    case "scoreNormalized":
    case "score_normalized":
      return "Score";
    case "notes":
      return "Notes";
    case "rewatchCount":
    case "rewatch_count":
      return "Rewatch count";
    case "deleted":
      return "Removed from library";
    default:
      return field.replaceAll("_", " ");
  }
}

export function humanizePluginId(
  pluginId?: string,
  displayName?: string,
): string {
  const explicit = displayName?.trim();
  if (explicit) return explicit;
  if (!pluginId) return "Tracker";
  return pluginId
    .trim()
    .split(/[_-]+/)
    .filter(Boolean)
    .map((part) => part[0]!.toUpperCase() + part.slice(1).toLowerCase())
    .join(" ");
}

export function isRegularEpisode(ep: EpisodeMetadata): boolean {
  const kind = ep.episodeRef?.kind;
  if (
    kind &&
    kind !== "EPISODE_KIND_UNSPECIFIED" &&
    kind !== "EPISODE_KIND_REGULAR"
  ) {
    return false;
  }
  if (ep.episodeRef?.seasonNumber === 0) return false;
  if (ep.episodeRef?.episodeNumber === 0) return false;
  return true;
}

export function isEpisodeWatched(
  ep: EpisodeMetadata,
  entry?: LibraryEntry,
  canonicalIndex?: number,
): boolean {
  const id = ep.episodeRef?.canonicalEpisodeId;
  if (id && entry?.watchedEpisodeIds?.includes(id)) return true;
  if (
    typeof entry?.progressCount === "number" &&
    entry.progressCount > 0 &&
    isRegularEpisode(ep)
  ) {
    const epNum = ep.episodeRef?.episodeNumber;
    if (typeof epNum === "number") {
      return epNum > 0 && epNum <= entry.progressCount;
    }
    if (canonicalIndex !== undefined) {
      return canonicalIndex < entry.progressCount;
    }
  }
  return false;
}

export function formatScore(score?: number): string {
  if (typeof score !== "number" || !Number.isFinite(score) || score <= 0) {
    return "";
  }
  return score <= 10 ? `${score.toFixed(1)}` : `${Math.round(score)}%`;
}

export function formatDateRange(start: Date, end: Date): string {
  const opts: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" };
  const s = start.toLocaleDateString([], opts);
  const e = end.toLocaleDateString([], { ...opts, year: "numeric" });
  return `${s} – ${e}`;
}

function isValidResumeState(
  state?: PlaybackResumeState,
): state is PlaybackResumeState {
  return (
    state !== undefined &&
    Number.isFinite(state.positionSeconds) &&
    state.positionSeconds > 0 &&
    Number.isFinite(state.durationSeconds) &&
    state.durationSeconds >= 0
  );
}

function parseResumeTimestamp(iso?: string): number {
  if (!iso) return Number.NEGATIVE_INFINITY;
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
}

export function resolveResumeState(
  media?: CanonicalMedia | null,
  episodeId?: string,
  episodeProgress?: PlaybackResumeState[],
): PlaybackResumeState | undefined {
  const target = episodeId?.trim() ? episodeId.trim() : undefined;
  const matchesTarget = (state: PlaybackResumeState) =>
    target === undefined
      ? !state.canonicalEpisodeId
      : state.canonicalEpisodeId === target;

  let best: PlaybackResumeState | undefined;
  let bestTs = Number.NEGATIVE_INFINITY;

  for (const state of episodeProgress ?? []) {
    if (!isValidResumeState(state) || !matchesTarget(state)) continue;
    const ts = parseResumeTimestamp(state.updatedAt);
    if (!best || ts >= bestTs) {
      best = state;
      bestTs = ts;
    }
  }

  const fallback = media?.profileEntry?.resume;
  if (isValidResumeState(fallback) && matchesTarget(fallback)) {
    const ts = parseResumeTimestamp(fallback.updatedAt);
    if (!best || ts > bestTs) {
      best = fallback;
    }
  }

  return best;
}

export function resumeProgressPercent(
  resume?: PlaybackResumeState,
): number | undefined {
  if (!isValidResumeState(resume) || resume.durationSeconds <= 0) {
    return undefined;
  }
  return Math.min(
    100,
    Math.max(0, Math.round((resume.positionSeconds / resume.durationSeconds) * 100)),
  );
}
