import { useMemo, useState } from "react";
import type {
  CanonicalMedia,
  EpisodeMetadata,
  LibraryEntry,
} from "../../api/types.ts";
import { BadgePill } from "../../ui/ActionPill.tsx";
import { SmartImage } from "../../ui/ArtworkFallback.tsx";
import {
  CheckIcon,
  LayersIcon,
  MoreVerticalIcon,
} from "../../ui/Icons.tsx";
import {
  episodeSynopsis,
  episodeStillUrl,
  episodeTitle,
  formatAirDate,
  formatDurationMinutes,
  isEpisodeWatched,
} from "../../ui/mediaHelpers.ts";

export interface EpisodeGridProps {
  media: CanonicalMedia;
  episodes: EpisodeMetadata[];
  entry?: LibraryEntry;
  onPlayEpisode: (episode: EpisodeMetadata) => void;
  onOpenVersions: (episode: EpisodeMetadata) => void;
  onToggleWatched: (episode: EpisodeMetadata, watched: boolean) => void;
}

export function EpisodeGrid({
  media,
  episodes,
  entry,
  onPlayEpisode,
  onOpenVersions,
  onToggleWatched,
}: EpisodeGridProps) {
  const seasons = useMemo(() => {
    const nums = new Set<number>();
    for (const ep of episodes) {
      if (ep.episodeRef?.seasonNumber !== undefined) {
        nums.add(ep.episodeRef.seasonNumber);
      }
    }
    return [...nums].sort((a, b) => a - b);
  }, [episodes]);

  const [selectedSeason, setSelectedSeason] = useState<number | "all">(
    seasons[0] ?? "all",
  );
  const [sortDesc, setSortDesc] = useState(false);
  const [unwatchedOnly, setUnwatchedOnly] = useState(false);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);

  const seasonEpisodes = useMemo(() => {
    if (seasons.length <= 1 || selectedSeason === "all") return episodes;
    return episodes.filter(
      (ep) => ep.episodeRef?.seasonNumber === selectedSeason,
    );
  }, [episodes, seasons.length, selectedSeason]);

  const nextUnwatchedId = useMemo(() => {
    const ep = seasonEpisodes.find((e, idx) => !isEpisodeWatched(e, entry, idx));
    return ep?.episodeRef?.canonicalEpisodeId;
  }, [seasonEpisodes, entry]);

  const visibleEpisodes = useMemo(() => {
    const filtered = unwatchedOnly
      ? seasonEpisodes.filter((ep, idx) => !isEpisodeWatched(ep, entry, idx))
      : seasonEpisodes;
    return sortDesc ? [...filtered].reverse() : filtered;
  }, [seasonEpisodes, unwatchedOnly, sortDesc, entry]);

  if (episodes.length === 0) return null;

  const domain = media.ref?.domain ?? media.metadata?.domain;
  const now = Date.now();

  return (
    <section className="episodes-section" aria-label="Episodes">
      {seasons.length > 1 && (
        <div className="season-strip" role="tablist" aria-label="Seasons">
          {seasons.map((num) => (
            <button
              key={num}
              type="button"
              role="tab"
              aria-selected={selectedSeason === num}
              className={`filter-chip tabular ${selectedSeason === num ? "active" : ""}`}
              onClick={() => setSelectedSeason(num)}
            >
              {num === 0 ? "Specials" : `Season ${num}`}
            </button>
          ))}
        </div>
      )}

      <div className="episodes-header">
        <h2>
          Episodes{" "}
          <span className="muted tabular" style={{ fontSize: 14, fontWeight: 500 }}>
            {seasonEpisodes.length}
          </span>
        </h2>

        <div className="filter-strip">
          {seasonEpisodes.length > 12 && (
            <div className="segmented-control">
              <button
                type="button"
                className={!unwatchedOnly ? "active" : ""}
                aria-pressed={!unwatchedOnly}
                onClick={() => setUnwatchedOnly(false)}
              >
                All
              </button>
              <button
                type="button"
                className={unwatchedOnly ? "active" : ""}
                aria-pressed={unwatchedOnly}
                onClick={() => setUnwatchedOnly(true)}
              >
                Unwatched
              </button>
            </div>
          )}

          <button
            type="button"
            className="filter-chip tabular"
            onClick={() => setSortDesc((prev) => !prev)}
          >
            {sortDesc ? "Newest first" : "1 → " + seasonEpisodes.length}
          </button>
        </div>
      </div>

      <div className="episode-grid" role="list">
        {visibleEpisodes.map((ep, idx) => {
          const epId = ep.episodeRef?.canonicalEpisodeId ?? String(idx);
          const watched = isEpisodeWatched(ep, entry, idx);
          const isNext = epId === nextUnwatchedId && !watched;
          const airMs = ep.airedAt ? Date.parse(ep.airedAt) : NaN;
          const unaired = Number.isFinite(airMs) && airMs > now;
          const num = ep.episodeRef?.episodeNumber ?? idx + 1;
          const title = episodeTitle(ep);
          const duration = formatDurationMinutes(ep.runtimeSeconds);
          const airLabel = formatAirDate(ep.airedAt);
          const synopsis = episodeSynopsis(ep);
          const still = episodeStillUrl(ep, media);

          return (
            <div
              key={epId}
              role="listitem"
              data-testid="episode-button"
              data-episode-id={epId}
              data-episode-number={num}
              className={`episode-card${watched ? " watched" : ""}${isNext ? " next-up" : ""}${unaired ? " unaired" : ""}`}
            >
              <button
                type="button"
                className="episode-main-btn"
                onClick={() => onPlayEpisode(ep)}
              >
                <div className="episode-still">
                  <SmartImage src={still} domain={domain} fallbackSize={22} />
                  {duration && (
                    <span className="episode-duration-pill tabular">
                      {duration}
                    </span>
                  )}
                  {watched && (
                    <span
                      className="episode-watched-badge"
                      aria-label="Watched"
                    >
                      <CheckIcon size={13} />
                    </span>
                  )}
                </div>

                <div className="episode-info">
                  <div className="episode-card-title tabular">
                    {num}. {title || `Episode ${num}`}
                  </div>
                  <div className="episode-card-meta tabular">
                    {unaired && airLabel ? (
                      <span>Airs {airLabel}</span>
                    ) : (
                      <>
                        {airLabel && <span>{airLabel}</span>}
                        {duration && <span>· {duration}</span>}
                      </>
                    )}
                    {ep.isFiller && <BadgePill tone="filler">Filler</BadgePill>}
                    {ep.isRecap && <BadgePill tone="neutral">Recap</BadgePill>}
                  </div>
                  {synopsis && (
                    <p className="episode-card-synopsis">{synopsis}</p>
                  )}
                </div>
              </button>

              <div className="episode-actions">
                <button
                  type="button"
                  className="icon-btn"
                  style={{ width: 32, height: 32, background: "transparent" }}
                  aria-label={`Choose version for episode ${num}`}
                  title="Versions"
                  data-testid="episode-versions-button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenVersions(ep);
                  }}
                >
                  <LayersIcon size={16} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  style={{ width: 32, height: 32, background: "transparent" }}
                  aria-label={`More actions for episode ${num}`}
                  aria-expanded={openMenuId === epId}
                  onClick={(e) => {
                    e.stopPropagation();
                    setOpenMenuId((prev) => (prev === epId ? null : epId));
                  }}
                >
                  <MoreVerticalIcon size={16} />
                </button>

                {openMenuId === epId && (
                  <div className="episode-menu" role="menu">
                    <button
                      type="button"
                      role="menuitem"
                      className="inline-status-menu-item"
                      onClick={() => {
                        setOpenMenuId(null);
                        onOpenVersions(ep);
                      }}
                    >
                      Choose version
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="inline-status-menu-item"
                      onClick={() => {
                        setOpenMenuId(null);
                        onToggleWatched(ep, !watched);
                      }}
                    >
                      {watched ? "Mark as unwatched" : "Mark as watched"}
                    </button>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
