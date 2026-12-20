import type { CanonicalMedia, MediaDomain } from "../api/types.ts";
import type { useLibraryAdd } from "../hooks/useLibraryAdd.ts";

export function primaryTitle(media: CanonicalMedia): string {
  const titles = media.metadata?.titles ?? [];
  const english = titles.find((t) =>
    t.language?.toLowerCase().startsWith("en"),
  );
  return (
    english?.value || titles[0]?.value || media.ref?.canonicalId || "Untitled"
  );
}

export function posterUrl(media: CanonicalMedia): string | undefined {
  const artwork = media.metadata?.artwork ?? [];
  const poster = artwork.find((a) => a.kind === "poster") ?? artwork[0];
  return poster?.url;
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
      return "Media";
  }
}

export function MediaCard({
  media: summary,
  library,
  onSelect,
}: {
  media: CanonicalMedia;
  library: ReturnType<typeof useLibraryAdd>;
  onSelect: (media: CanonicalMedia) => void;
}) {
  const id = summary.ref?.canonicalId;
  if (!id) return null;
  const addition = library.items.get(id);
  const media =
    addition?.entry && !summary.profileEntry
      ? { ...summary, profileEntry: addition.entry }
      : summary;
  const title = primaryTitle(media);
  const img = posterUrl(media);
  const domain = formatDomain(media.ref?.domain ?? media.metadata?.domain);
  const progress = media.profileEntry?.progressCount ?? 0;
  const total = media.metadata?.totalEpisodes;
  const score =
    media.profileEntry?.scoreNormalized ?? media.metadata?.communityScore;

  return (
    <article className="media-tile" data-domain={domain} aria-label={title}>
      <button
        type="button"
        className="media-card"
        data-testid="media-card"
        data-media-id={id}
        disabled={addition?.pending}
        onClick={() => onSelect(media)}
      >
        <div className="media-poster">
          {img ? (
            <img src={img} alt="" loading="lazy" />
          ) : (
            <div className="poster-placeholder" aria-hidden="true">
              {title.slice(0, 2).toUpperCase()}
            </div>
          )}
          <span className="badge domain-badge">{domain}</span>
          {typeof score === "number" && (
            <span className="badge score-badge">{Math.round(score)}</span>
          )}
        </div>
        <div className="media-meta">
          <div className="media-title" title={title}>
            {title}
          </div>
          <div className="media-sub muted">
            {media.metadata?.releaseYear ? `${media.metadata.releaseYear}` : ""}
            {total
              ? ` • ${progress}/${total} ep`
              : progress > 0
                ? ` • ${progress} ep`
                : ""}
          </div>
        </div>
      </button>
      <button
        type="button"
        className="library-add"
        data-testid="add-to-library"
        data-media-id={id}
        disabled={Boolean(media.profileEntry || addition?.pending)}
        onClick={() => void library.add(media)}
      >
        {media.profileEntry
          ? "In library"
          : addition?.pending
            ? "Adding…"
            : "Add to library"}
      </button>
      {addition?.failed && !media.profileEntry && (
        <span className="add-error" role="alert">
          Could not add this title. Try again.
        </span>
      )}
    </article>
  );
}
