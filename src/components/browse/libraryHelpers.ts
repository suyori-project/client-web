import type {
  CanonicalMedia,
  ListLibraryEntriesResponse,
  WatchStatus,
} from "../../api/types.ts";
import { primaryTitle } from "../../ui/mediaHelpers.ts";

export type StatusTabId =
  | "watching"
  | "on_hold"
  | "plan_to_watch"
  | "completed"
  | "dropped";

export const STATUS_TABS: ReadonlyArray<{
  id: StatusTabId;
  label: string;
  statuses: WatchStatus[];
}> = [
  {
    id: "watching",
    label: "Watching",
    statuses: ["WATCH_STATUS_WATCHING", "WATCH_STATUS_REWATCHING"],
  },
  { id: "on_hold", label: "On Hold", statuses: ["WATCH_STATUS_PAUSED"] },
  {
    id: "plan_to_watch",
    label: "Plan to Watch",
    statuses: ["WATCH_STATUS_PLAN_TO_WATCH"],
  },
  {
    id: "completed",
    label: "Completed",
    statuses: ["WATCH_STATUS_COMPLETED"],
  },
  { id: "dropped", label: "Dropped", statuses: ["WATCH_STATUS_DROPPED"] },
];

export function mergeLibraryPage(res: ListLibraryEntriesResponse): CanonicalMedia[] {
  const entries = res.entries ?? [];
  const projected = res.media ?? [];
  if (projected.length === entries.length && projected.length > 0) {
    return projected.map((media, i) => ({
      ...media,
      ref: media.ref ?? entries[i]!.media,
      profileEntry: media.profileEntry ?? entries[i]!,
    }));
  }
  const items: CanonicalMedia[] = [];
  for (const entry of entries) {
    if (!entry.media?.canonicalId) continue;
    items.push({
      ref: entry.media,
      metadata: {
        domain: entry.media.domain,
        titles: [{ language: "en", value: entry.media.canonicalId }],
      },
      profileEntry: entry,
    });
  }
  return items;
}

export function sortLibraryMedia(
  items: CanonicalMedia[],
  sort: "updated" | "title" | "score" | "progress",
): CanonicalMedia[] {
  return [...items].sort((a, b) => {
    if (sort === "title")
      return primaryTitle(a).localeCompare(primaryTitle(b));
    if (sort === "score")
      return (
        (b.profileEntry?.scoreNormalized ?? 0) -
        (a.profileEntry?.scoreNormalized ?? 0)
      );
    if (sort === "progress")
      return (
        (b.profileEntry?.progressCount ?? 0) -
        (a.profileEntry?.progressCount ?? 0)
      );
    return (b.profileEntry?.updatedAt ?? "").localeCompare(
      a.profileEntry?.updatedAt ?? "",
    );
  });
}
