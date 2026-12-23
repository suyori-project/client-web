import type { EpisodeMetadata } from "../api/types.ts";

export interface EpisodeListProps {
  episodes: EpisodeMetadata[];
  selectedEpisodeId?: string;
  watchedEpisodeIds?: string[];
  onSelectEpisode: (episode: EpisodeMetadata) => void;
}

export function formatEpisodeCode(episode: EpisodeMetadata): string {
  const ref = episode.episodeRef;
  if (!ref) return "Episode";
  if (ref.seasonNumber !== undefined && ref.episodeNumber !== undefined) {
    return `S${ref.seasonNumber}E${ref.episodeNumber}`;
  }
  if (ref.episodeNumber !== undefined) {
    return `Ep ${ref.episodeNumber}`;
  }
  if (ref.seasonNumber !== undefined) {
    return `S${ref.seasonNumber}`;
  }
  return "Episode";
}

function episodeTitle(episode: EpisodeMetadata): string {
  const titles = episode.titles ?? [];
  const english = titles.find((t) => t.language.toLowerCase().startsWith("en"));
  return english?.value || titles[0]?.value || "";
}

export function EpisodeList({
  episodes,
  selectedEpisodeId,
  watchedEpisodeIds,
  onSelectEpisode,
}: EpisodeListProps) {
  if (episodes.length === 0) return null;

  const watched = new Set(watchedEpisodeIds ?? []);

  return (
    <section className="panel episode-picker" aria-label="Episodes">
      <div className="section-heading">
        <h3>Episodes ({episodes.length})</h3>
      </div>
      <div className="episode-picker-list" role="list">
        {episodes.map((ep) => {
          const epId = ep.episodeRef?.canonicalEpisodeId;
          if (!epId) return null;
          const isSelected = epId === selectedEpisodeId;
          const isWatched = watched.has(epId);
          const code = formatEpisodeCode(ep);
          const title = episodeTitle(ep);

          return (
            <button
              key={epId}
              type="button"
              role="listitem"
              data-testid="episode-button"
              data-episode-id={epId}
              data-episode-number={ep.episodeRef?.episodeNumber}
              aria-current={isSelected ? "true" : undefined}
              className={`episode-item ${isSelected ? "active" : ""} ${isWatched ? "watched" : ""}`}
              onClick={() => onSelectEpisode(ep)}
            >
              <span className="episode-code">{code}</span>
              <span className="episode-title">{title || code}</span>
              {isSelected && <span className="pill pill-info">Playing</span>}
              {!isSelected && isWatched && (
                <span className="pill pill-neutral">Watched</span>
              )}
            </button>
          );
        })}
      </div>
    </section>
  );
}
