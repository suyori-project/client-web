import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SuyoriConnectClient } from "../../api/connectClient.ts";
import type {
  AiringScheduleEntry,
  CanonicalMedia,
  MediaDomain,
} from "../../api/types.ts";
import { useDelayedBusy } from "../../hooks/useDelayedBusy.ts";
import { viewCache } from "../../state/viewCache.ts";
import { StatusDot } from "../../ui/ActionPill.tsx";
import { SmartImage } from "../../ui/ArtworkFallback.tsx";
import { ChevronLeftIcon, ChevronRightIcon } from "../../ui/Icons.tsx";
import {
  formatAirTime,
  formatDateRange,
  formatEpisodeCode,
  posterUrl,
  primaryTitle,
} from "../../ui/mediaHelpers.ts";

export interface AiringCalendarViewProps {
  client: SuyoriConnectClient;
  profileId: string;
  onSelectMedia: (media: CanonicalMedia) => void;
}

function startOfWeek(date: Date): Date {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const day = (d.getDay() + 6) % 7; // Monday start
  d.setDate(d.getDate() - day);
  return d;
}

import {
  CalendarMobileAgenda,
  calendarDayKey as dayKey,
} from "./CalendarAgenda.tsx";

export function AiringCalendarView({
  client,
  profileId,
  onSelectMedia,
}: AiringCalendarViewProps) {
  const today = useMemo(() => new Date(), []);
  const todayKey = dayKey(today);
  const [anchor, setAnchor] = useState<Date>(() => startOfWeek(new Date()));
  const [viewMode, setViewMode] = useState<"week" | "month">("week");
  const [domain, setDomain] = useState<MediaDomain | "">("");
  const [libraryOnly, setLibraryOnly] = useState(false);
  const [selectedDayKey, setSelectedDayKey] = useState(todayKey);

  const [entries, setEntries] = useState<AiringScheduleEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const reqRef = useRef<AbortController | null>(null);
  const showSkeleton = useDelayedBusy(loading && entries.length === 0);

  const { rangeStart, rangeEnd, days } = useMemo(() => {
    if (viewMode === "month") {
      const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
      const gridStart = startOfWeek(first);
      const list = Array.from({ length: 35 }, (_, i) => {
        const d = new Date(gridStart);
        d.setDate(gridStart.getDate() + i);
        return d;
      });
      const end = new Date(gridStart);
      end.setDate(gridStart.getDate() + 35);
      return { rangeStart: gridStart, rangeEnd: end, days: list };
    }
    const weekStart = startOfWeek(anchor);
    const list = Array.from({ length: 7 }, (_, i) => {
      const d = new Date(weekStart);
      d.setDate(weekStart.getDate() + i);
      return d;
    });
    const end = new Date(weekStart);
    end.setDate(weekStart.getDate() + 7);
    return { rangeStart: weekStart, rangeEnd: end, days: list };
  }, [anchor, viewMode]);

  const load = useCallback(async () => {
    reqRef.current?.abort();
    const controller = new AbortController();
    reqRef.current = controller;
    const startIso = rangeStart.toISOString();
    const endIso = rangeEnd.toISOString();
    const cached = viewCache.getCalendar(profileId, startIso, endIso, domain);
    if (cached) {
      setEntries(cached);
      setLoading(false);
    } else {
      setLoading(true);
    }
    setError(null);
    try {
      const collected: AiringScheduleEntry[] = [];
      let pageToken: string | undefined;
      let guard = 0;
      do {
        const res = await client.media.getAiringSchedule(
          {
            startAt: startIso,
            endAt: endIso,
            domain: domain || undefined,
            profileId,
            page: { pageSize: 100, pageToken },
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        collected.push(...(res.entries ?? []));
        pageToken = res.page?.nextPageToken || undefined;
        guard += 1;
      } while (pageToken && guard < 10);
      viewCache.setCalendar(profileId, startIso, endIso, domain, collected);
      setEntries(collected);
    } catch {
      if (!controller.signal.aborted && !cached) {
        setError("Couldn't load the airing schedule.");
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [client, profileId, rangeStart, rangeEnd, domain]);

  useEffect(() => {
    void load();
    return () => reqRef.current?.abort();
  }, [load]);

  const filtered = useMemo(
    () =>
      libraryOnly
        ? entries.filter((item) => Boolean(item.media?.profileEntry))
        : entries,
    [entries, libraryOnly],
  );

  const grouped = useMemo(() => {
    const map = new Map<string, AiringScheduleEntry[]>();
    for (const item of filtered) {
      const aired = item.episode?.airedAt;
      if (!aired) continue;
      const d = new Date(aired);
      if (Number.isNaN(d.getTime())) continue;
      const key = dayKey(d);
      const list = map.get(key) ?? [];
      list.push(item);
      map.set(key, list);
    }
    return map;
  }, [filtered]);

  const step = (dir: number) => {
    const nextAnchor = new Date(anchor);
    if (viewMode === "month") nextAnchor.setMonth(anchor.getMonth() + dir);
    else nextAnchor.setDate(anchor.getDate() + dir * 7);
    setAnchor(nextAnchor);
    if (viewMode === "week") {
      const start = startOfWeek(nextAnchor);
      const weekKeys = Array.from({ length: 7 }, (_, i) => {
        const d = new Date(start);
        d.setDate(start.getDate() + i);
        return dayKey(d);
      });
      setSelectedDayKey(
        weekKeys.includes(todayKey) ? todayKey : weekKeys[0]!,
      );
    }
  };

  const rangeLabel =
    viewMode === "month"
      ? anchor.toLocaleDateString([], { month: "long", year: "numeric" })
      : formatDateRange(
          days[0]!,
          new Date(days[6]!.getFullYear(), days[6]!.getMonth(), days[6]!.getDate()),
        );

  const mobileDays = days.slice(0, 7);
  const mobileEntries = grouped.get(selectedDayKey) ?? [];

  return (
    <div className="calendar-shell">
      <div className="page-header-row">
        <div>
          <h1 className="page-title">Airing Schedule</h1>
          <p className="muted tabular" style={{ margin: "2px 0 0" }}>
            {rangeLabel}
          </p>
        </div>

        <div className="calendar-controls">
          <div className="calendar-date-nav">
            <button
              type="button"
              className="icon-btn calendar-nav-btn"
              aria-label="Previous"
              onClick={() => step(-1)}
            >
              <ChevronLeftIcon size={16} />
            </button>
            <button
              type="button"
              className="filter-chip"
              onClick={() => {
                const now = new Date();
                setAnchor(startOfWeek(now));
                setSelectedDayKey(dayKey(now));
              }}
            >
              Today
            </button>
            <button
              type="button"
              className="icon-btn calendar-nav-btn"
              aria-label="Next"
              onClick={() => step(1)}
            >
              <ChevronRightIcon size={16} />
            </button>
          </div>

          <div className="filter-strip">
            {(["", "MEDIA_DOMAIN_ANIME", "MEDIA_DOMAIN_SHOW"] as const).map(
              (val) => (
                <button
                  key={val || "all"}
                  type="button"
                  className={`filter-chip ${domain === val ? "active" : ""}`}
                  aria-pressed={domain === val}
                  onClick={() => setDomain(val)}
                >
                  {val === ""
                    ? "All"
                    : val === "MEDIA_DOMAIN_ANIME"
                      ? "Anime"
                      : "Shows"}
                </button>
              ),
            )}

            <button
              type="button"
              className={`filter-chip ${libraryOnly ? "active" : ""}`}
              aria-pressed={libraryOnly}
              onClick={() => setLibraryOnly((prev) => !prev)}
            >
              My Library
            </button>

            <div className="segmented-control calendar-view-toggle">
              <button
                type="button"
                className={viewMode === "week" ? "active" : ""}
                aria-pressed={viewMode === "week"}
                onClick={() => setViewMode("week")}
              >
                Week
              </button>
              <button
                type="button"
                className={viewMode === "month" ? "active" : ""}
                aria-pressed={viewMode === "month"}
                onClick={() => setViewMode("month")}
              >
                Month
              </button>
            </div>
          </div>
        </div>
      </div>

      {error && (
        <div className="banner banner-error" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="action-pill action-pill-secondary action-pill-sm"
            onClick={() => void load()}
          >
            Retry
          </button>
        </div>
      )}

      {!loading && !error && libraryOnly && filtered.length === 0 && (
        <div className="empty-state">
          <p>None of your library titles air this week.</p>
          <button
            type="button"
            className="action-pill action-pill-secondary"
            onClick={() => setLibraryOnly(false)}
          >
            Show all airing
          </button>
        </div>
      )}

      {/* Desktop / Ultrawide 7-Column Grid */}
      <div className="calendar-grid">
        {days.map((date) => {
          const key = dayKey(date);
          const isToday = key === todayKey;
          const isPast = key < todayKey;
          const otherMonth =
            viewMode === "month" && date.getMonth() !== anchor.getMonth();
          const dayItems = grouped.get(key) ?? [];

          return (
            <div
              key={key}
              className={`calendar-col${isPast ? " past" : ""}${viewMode === "month" ? " calendar-month-cell" : ""}${otherMonth ? " other-month" : ""}`}
            >
              <div className="calendar-col-header">
                <span className="calendar-day-name">
                  {date.toLocaleDateString([], { weekday: "short" })}
                </span>
                <span
                  className={`calendar-day-num tabular${isToday ? " today" : ""}`}
                >
                  {date.getDate()}
                </span>
              </div>

              {loading && entries.length === 0 ? (
                showSkeleton ? (
                  <div className="skeleton" style={{ height: 48 }} />
                ) : null
              ) : dayItems.length === 0 ? (
                viewMode === "week" ? (
                  <span className="calendar-empty-day">Nothing airing</span>
                ) : null
              ) : (
                dayItems.map((item, i) => {
                  const media = item.media;
                  const ep = item.episode;
                  if (!media?.ref?.canonicalId) return null;
                  const title = primaryTitle(media);
                  const epCode = ep ? formatEpisodeCode(ep) : "";
                  const time = formatAirTime(ep?.airedAt);
                  const status = media.profileEntry?.status;
                  return (
                    <button
                      key={`${media.ref.canonicalId}-${ep?.episodeRef?.canonicalEpisodeId ?? i}`}
                      type="button"
                      className={`calendar-entry${viewMode === "month" ? " calendar-entry-compact" : ""}`}
                      onClick={() => onSelectMedia(media)}
                    >
                      {viewMode === "week" && (
                        <div className="calendar-thumb">
                          <SmartImage
                            src={posterUrl(media)}
                            domain={media.ref.domain ?? media.metadata?.domain}
                            fallbackSize={14}
                          />
                        </div>
                      )}
                      <div className="calendar-entry-body">
                        <div className="calendar-entry-title">
                          {status && <StatusDot status={status} />}
                          <span>{title}</span>
                        </div>
                        <div className="calendar-entry-meta tabular">
                          <span>{epCode}</span>
                          <span>{time}</span>
                        </div>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          );
        })}
      </div>

      <CalendarMobileAgenda
        days={mobileDays}
        selectedDayKey={selectedDayKey}
        todayKey={todayKey}
        entries={mobileEntries}
        onSelectDay={setSelectedDayKey}
        onSelectMedia={onSelectMedia}
      />
    </div>
  );
}
