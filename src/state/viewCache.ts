import type {
  AiringScheduleEntry,
  CanonicalMedia,
  CanonicalMediaRelation,
  EpisodeMetadata,
  MediaDomain,
  PlaybackResumeState,
  RenderedShelf,
} from "../api/types.ts";

export interface CachedLayout {
  shelves?: RenderedShelf[];
  items?: CanonicalMedia[];
  next?: string;
  updatedAt: number;
}

export interface CachedMediaDetail {
  media: CanonicalMedia;
  episodes: EpisodeMetadata[];
  episodeProgress: PlaybackResumeState[];
  relations: CanonicalMediaRelation[];
  updatedAt: number;
}

export interface CachedDiscoverResults {
  items: CanonicalMedia[];
  nextToken?: string;
  updatedAt: number;
}

export interface DiscoverUiState {
  query: string;
  domain: MediaDomain | "";
  genre: string;
  year: string;
  sort: "default" | "score" | "year" | "title";
}

export interface LibraryUiState {
  activeTab: "watching" | "on_hold" | "plan_to_watch" | "completed" | "dropped";
  domain: MediaDomain | "";
  filterText: string;
  sort: "updated" | "title" | "score" | "progress";
}

const MAX_ENTRIES = 160;

function pruneMap<K, V>(map: Map<K, V>, limit = MAX_ENTRIES) {
  while (map.size > limit) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

class ProfileViewCache {
  private layouts = new Map<string, CachedLayout>();
  private continueWatching = new Map<string, CanonicalMedia[]>();
  private mediaDetails = new Map<string, CachedMediaDetail>();
  private libraries = new Map<string, CanonicalMedia[]>();
  private libraryStates = new Map<string, LibraryUiState>();
  private discoverResults = new Map<string, CachedDiscoverResults>();
  private discoverStates = new Map<string, DiscoverUiState>();
  private calendars = new Map<string, AiringScheduleEntry[]>();
  private scrolls = new Map<string, number>();
  private listeners = new Set<(profileId: string) => void>();

  subscribe(listener: (profileId: string) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emitChange(profileId: string) {
    for (const listener of this.listeners) {
      listener(profileId);
    }
  }

  private layoutKey(profileId: string, placementId: string) {
    return `${profileId}:layout:${placementId}`;
  }
  private cwKey(profileId: string, domain?: MediaDomain) {
    return `${profileId}:cw:${domain ?? "all"}`;
  }
  private detailKey(profileId: string, mediaId: string) {
    return `${profileId}:detail:${mediaId}`;
  }
  private discoverKey(profileId: string, domain: string, query: string) {
    return `${profileId}:discover:${domain}:${query}`;
  }
  private calendarKey(
    profileId: string,
    startIso: string,
    endIso: string,
    domain: string,
  ) {
    return `${profileId}:cal:${startIso}:${endIso}:${domain}`;
  }
  private scrollKey(profileId: string, routeKey: string) {
    return `${profileId}:scroll:${routeKey}`;
  }

  getLayout(profileId: string, placementId: string): CachedLayout | undefined {
    return this.layouts.get(this.layoutKey(profileId, placementId));
  }
  setLayout(profileId: string, placementId: string, value: CachedLayout) {
    const key = this.layoutKey(profileId, placementId);
    this.layouts.delete(key);
    this.layouts.set(key, value);
    pruneMap(this.layouts);
  }

  getContinueWatching(
    profileId: string,
    domain?: MediaDomain,
  ): CanonicalMedia[] | undefined {
    return this.continueWatching.get(this.cwKey(profileId, domain));
  }
  setContinueWatching(
    profileId: string,
    domain: MediaDomain | undefined,
    items: CanonicalMedia[],
  ) {
    const key = this.cwKey(profileId, domain);
    this.continueWatching.delete(key);
    this.continueWatching.set(key, items);
    pruneMap(this.continueWatching);
  }

  getMediaDetail(
    profileId: string,
    mediaId: string,
  ): CachedMediaDetail | undefined {
    return this.mediaDetails.get(this.detailKey(profileId, mediaId));
  }
  setMediaDetail(
    profileId: string,
    mediaId: string,
    value: CachedMediaDetail,
  ) {
    const key = this.detailKey(profileId, mediaId);
    this.mediaDetails.delete(key);
    this.mediaDetails.set(key, value);
    pruneMap(this.mediaDetails);
  }

  patchMediaResume(
    profileId: string,
    mediaId: string,
    episodeId: string | undefined,
    positionSeconds: number,
    durationSeconds: number,
    completed: boolean,
  ) {
    const detail = this.getMediaDetail(profileId, mediaId);
    if (!detail) return;
    const targetEpisodeId = episodeId?.trim() || undefined;
    const matchesTarget = (state: PlaybackResumeState) =>
      targetEpisodeId === undefined
        ? !state.canonicalEpisodeId
        : state.canonicalEpisodeId === targetEpisodeId;
    const nextResume: PlaybackResumeState | undefined =
      completed || positionSeconds <= 10
        ? undefined
        : {
            canonicalEpisodeId: targetEpisodeId,
            positionSeconds: Math.floor(positionSeconds),
            durationSeconds,
            updatedAt: new Date().toISOString(),
          };
    const nextEpisodeProgress = detail.episodeProgress.filter(
      (state) => !matchesTarget(state),
    );
    if (nextResume) nextEpisodeProgress.push(nextResume);

    let nextMedia = detail.media;
    if (nextResume) {
      nextMedia = {
        ...detail.media,
        profileEntry: detail.media.profileEntry
          ? { ...detail.media.profileEntry, resume: nextResume }
          : { profileId, media: detail.media.ref, resume: nextResume },
      };
    } else if (
      detail.media.profileEntry?.resume &&
      matchesTarget(detail.media.profileEntry.resume)
    ) {
      nextMedia = {
        ...detail.media,
        profileEntry: { ...detail.media.profileEntry, resume: undefined },
      };
    }

    this.setMediaDetail(profileId, mediaId, {
      ...detail,
      media: nextMedia,
      episodeProgress: nextEpisodeProgress,
      updatedAt: Date.now(),
    });
  }

  patchMediaEntry(
    profileId: string,
    mediaId: string,
    patchEntry: (media: CanonicalMedia) => CanonicalMedia,
    upsertMedia?: CanonicalMedia,
  ) {
    const detail = this.getMediaDetail(profileId, mediaId);
    if (detail) {
      this.setMediaDetail(profileId, mediaId, {
        ...detail,
        media: patchEntry(detail.media),
        updatedAt: Date.now(),
      });
    }
    const lib = this.libraries.get(profileId);
    if (lib) {
      let found = false;
      const updated = lib
        .map((item) => {
          if (item.ref?.canonicalId !== mediaId) return item;
          found = true;
          return patchEntry(item);
        })
        .filter((item) =>
          item.ref?.canonicalId === mediaId ? Boolean(item.profileEntry) : true,
        );
      if (found) {
        this.libraries.set(profileId, updated);
      } else if (upsertMedia?.profileEntry?.status) {
        this.libraries.set(profileId, [upsertMedia, ...lib]);
      }
    }
    // Patch Continue Watching snapshots for this profile.
    const prefix = `${profileId}:cw:`;
    const upsertDomain =
      upsertMedia?.ref?.domain ?? upsertMedia?.metadata?.domain;
    const upsertStatus = upsertMedia?.profileEntry?.status;
    const upsertWatching =
      upsertStatus === "WATCH_STATUS_WATCHING" ||
      upsertStatus === "WATCH_STATUS_REWATCHING";
    for (const [key, list] of this.continueWatching.entries()) {
      if (!key.startsWith(prefix)) continue;
      let found = false;
      const next = list
        .map((item) => {
          if (item.ref?.canonicalId !== mediaId) return item;
          found = true;
          return patchEntry(item);
        })
        .filter((item) => {
          if (item.ref?.canonicalId !== mediaId) return true;
          const status = item.profileEntry?.status;
          return (
            Boolean(item.profileEntry) &&
            (!status ||
              status === "WATCH_STATUS_WATCHING" ||
              status === "WATCH_STATUS_REWATCHING")
          );
        });
      if (found) {
        this.continueWatching.set(key, next);
      } else if (upsertMedia && upsertWatching) {
        const scope = key.slice(prefix.length);
        if (scope === "all" || (upsertDomain && scope === upsertDomain)) {
          this.continueWatching.set(key, [upsertMedia, ...list]);
        }
      }
    }
    // Patch shelf items for this profile.
    const layoutPrefix = `${profileId}:layout:`;
    for (const [key, layout] of this.layouts.entries()) {
      if (!key.startsWith(layoutPrefix)) continue;
      let changed = false;
      const shelves = layout.shelves?.map((shelf) => {
        let shelfChanged = false;
        const nextItems = shelf.items?.map((item) => {
          if (item.ref?.canonicalId !== mediaId) return item;
          shelfChanged = true;
          changed = true;
          return patchEntry(item);
        });
        return shelfChanged ? { ...shelf, items: nextItems } : shelf;
      });
      const items = layout.items?.map((item) => {
        if (item.ref?.canonicalId !== mediaId) return item;
        changed = true;
        return patchEntry(item);
      });
      if (changed) this.layouts.set(key, { ...layout, shelves, items });
    }
    this.emitChange(profileId);
  }

  getLibrary(profileId: string): CanonicalMedia[] | undefined {
    return this.libraries.get(profileId);
  }
  setLibrary(profileId: string, items: CanonicalMedia[]) {
    this.libraries.set(profileId, items);
  }

  getLibraryState(profileId: string): LibraryUiState | undefined {
    return this.libraryStates.get(profileId);
  }
  setLibraryState(profileId: string, state: LibraryUiState) {
    this.libraryStates.set(profileId, state);
  }

  getDiscoverResults(
    profileId: string,
    domain: string,
    query: string,
  ): CachedDiscoverResults | undefined {
    return this.discoverResults.get(this.discoverKey(profileId, domain, query));
  }
  setDiscoverResults(
    profileId: string,
    domain: string,
    query: string,
    value: CachedDiscoverResults,
  ) {
    const key = this.discoverKey(profileId, domain, query);
    this.discoverResults.delete(key);
    this.discoverResults.set(key, value);
    pruneMap(this.discoverResults);
  }

  getDiscoverState(profileId: string): DiscoverUiState | undefined {
    return this.discoverStates.get(profileId);
  }
  setDiscoverState(profileId: string, state: DiscoverUiState) {
    this.discoverStates.set(profileId, state);
  }

  getCalendar(
    profileId: string,
    startIso: string,
    endIso: string,
    domain: string,
  ): AiringScheduleEntry[] | undefined {
    return this.calendars.get(
      this.calendarKey(profileId, startIso, endIso, domain),
    );
  }
  setCalendar(
    profileId: string,
    startIso: string,
    endIso: string,
    domain: string,
    entries: AiringScheduleEntry[],
  ) {
    const key = this.calendarKey(profileId, startIso, endIso, domain);
    this.calendars.delete(key);
    this.calendars.set(key, entries);
    pruneMap(this.calendars);
  }

  getScroll(profileId: string, routeKey: string): number {
    return this.scrolls.get(this.scrollKey(profileId, routeKey)) ?? 0;
  }
  setScroll(profileId: string, routeKey: string, y: number) {
    this.scrolls.set(this.scrollKey(profileId, routeKey), Math.max(0, y));
  }

  clearProfile(profileId: string) {
    const prefix = `${profileId}:`;
    for (const map of [
      this.layouts,
      this.continueWatching,
      this.mediaDetails,
      this.discoverResults,
      this.calendars,
      this.scrolls,
    ]) {
      for (const key of [...map.keys()]) {
        if (key.startsWith(prefix)) map.delete(key);
      }
    }
    this.libraries.delete(profileId);
    this.libraryStates.delete(profileId);
    this.discoverStates.delete(profileId);
  }

  clearAll() {
    this.layouts.clear();
    this.continueWatching.clear();
    this.mediaDetails.clear();
    this.libraries.clear();
    this.libraryStates.clear();
    this.discoverResults.clear();
    this.discoverStates.clear();
    this.calendars.clear();
    this.scrolls.clear();
  }
}

export const viewCache = new ProfileViewCache();
