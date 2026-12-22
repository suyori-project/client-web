import type { AiringScheduleEntry, CanonicalMedia } from "../../api/types.ts";
import { StatusDot } from "../../ui/ActionPill.tsx";
import { SmartImage } from "../../ui/ArtworkFallback.tsx";
import {
  formatAirTime,
  formatEpisodeCode,
  posterUrl,
  primaryTitle,
} from "../../ui/mediaHelpers.ts";

export function calendarDayKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function CalendarMobileAgenda({
  days,
  selectedDayKey,
  todayKey,
  entries,
  onSelectDay,
  onSelectMedia,
}: {
  days: Date[];
  selectedDayKey: string;
  todayKey: string;
  entries: AiringScheduleEntry[];
  onSelectDay: (key: string) => void;
  onSelectMedia: (media: CanonicalMedia) => void;
}) {
  return (
    <>
      <div className="calendar-mobile-strip" role="tablist" aria-label="Days">
        {days.map((date) => {
          const key = calendarDayKey(date);
          const selected = key === selectedDayKey;
          const isToday = key === todayKey;
          return (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={selected}
              className={`calendar-day-pill${selected ? " selected" : ""}${isToday ? " today" : ""}`}
              onClick={() => onSelectDay(key)}
            >
              <span style={{ fontSize: 10, textTransform: "uppercase" }}>
                {date.toLocaleDateString([], { weekday: "narrow" })}
              </span>
              <span className="calendar-pill-num tabular">
                {date.getDate()}
              </span>
            </button>
          );
        })}
      </div>

      <div className="calendar-mobile-agenda">
        {entries.length === 0 ? (
          <p className="muted" style={{ textAlign: "center", padding: 24 }}>
            Nothing airing on this day.
          </p>
        ) : (
          entries.map((item, i) => {
            const media = item.media;
            const ep = item.episode;
            if (!media?.ref?.canonicalId) return null;
            const status = media.profileEntry?.status;
            return (
              <button
                key={`${media.ref.canonicalId}-${ep?.episodeRef?.canonicalEpisodeId ?? i}`}
                type="button"
                className="calendar-agenda-row"
                onClick={() => onSelectMedia(media)}
              >
                <div className="calendar-agenda-poster">
                  <SmartImage
                    src={posterUrl(media)}
                    domain={media.ref.domain ?? media.metadata?.domain}
                    fallbackSize={18}
                  />
                </div>
                <div className="calendar-agenda-info">
                  <span className="calendar-agenda-title">
                    {primaryTitle(media)}
                  </span>
                  <span className="calendar-agenda-sub tabular">
                    {status && <StatusDot status={status} />}
                    <span>{ep ? formatEpisodeCode(ep) : "Episode"}</span>
                  </span>
                </div>
                <span className="calendar-agenda-time tabular">
                  {formatAirTime(ep?.airedAt)}
                </span>
              </button>
            );
          })
        )}
      </div>
    </>
  );
}
