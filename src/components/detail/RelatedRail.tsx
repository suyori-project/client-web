import type {
  CanonicalMedia,
  CanonicalMediaRelation,
  RelationType,
} from "../../api/types.ts";
import { SmartImage } from "../../ui/ArtworkFallback.tsx";
import { posterUrl, primaryTitle } from "../../ui/mediaHelpers.ts";

const LABELS: Record<RelationType, string> = {
  RELATION_TYPE_UNSPECIFIED: "Related",
  RELATION_TYPE_PREQUEL: "Prequel",
  RELATION_TYPE_SEQUEL: "Sequel",
  RELATION_TYPE_SIDE_STORY: "Side Story",
  RELATION_TYPE_SPIN_OFF: "Spin-off",
  RELATION_TYPE_ADAPTATION: "Adaptation",
  RELATION_TYPE_PARENT: "Parent",
  RELATION_TYPE_SUMMARY: "Summary",
  RELATION_TYPE_ALTERNATIVE: "Alternative",
  RELATION_TYPE_COLLECTION: "Collection",
};

export interface RelatedRailProps {
  media: CanonicalMedia;
  relations: CanonicalMediaRelation[];
  onSelect: (media: CanonicalMedia) => void;
}

export function RelatedRail({ media, relations, onSelect }: RelatedRailProps) {
  const domain = media.ref?.domain ?? media.metadata?.domain;
  if (!domain || domain === "MEDIA_DOMAIN_UNSPECIFIED") return null;

  const seen = new Set<string>();
  const cards = relations.flatMap(({ target, titles, relationType }) => {
    const id = target?.canonicalId;
    if (!id || id === media.ref?.canonicalId || target.domain !== domain) {
      return [];
    }
    const key = `${relationType}-${id}`;
    if (seen.has(key)) return [];
    seen.add(key);

    const summary: CanonicalMedia = { ref: target, metadata: { titles, domain } };
    const name = primaryTitle(summary);
    const label = LABELS[relationType ?? "RELATION_TYPE_UNSPECIFIED"] ?? "Related";
    const img = posterUrl(summary);

    return [
      <li key={key}>
        <button
          type="button"
          className="relation-card"
          data-testid="media-relation"
          data-media-id={id}
          data-relation={relationType}
          aria-label={`${label}: ${name}`}
          onClick={() => onSelect(summary)}
        >
          <div className="relation-thumb">
            <SmartImage src={img} domain={domain} fallbackSize={20} />
          </div>
          <div className="relation-meta">
            <span className="relation-kind">{label}</span>
            <span className="relation-name">{name}</span>
          </div>
        </button>
      </li>,
    ];
  });

  if (cards.length === 0) return null;

  return (
    <section className="related-section" aria-label="Related">
      <h2>Related</h2>
      <ul className="related-rail">{cards}</ul>
    </section>
  );
}
