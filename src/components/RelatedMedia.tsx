import type {
  CanonicalMedia,
  CanonicalMediaRelation,
  RelationType,
} from "../api/types.ts";
import { primaryTitle } from "./MediaCard.tsx";

const labels: Record<RelationType, string> = {
  RELATION_TYPE_UNSPECIFIED: "Related",
  RELATION_TYPE_PREQUEL: "Prequel",
  RELATION_TYPE_SEQUEL: "Sequel",
  RELATION_TYPE_SIDE_STORY: "Side story",
  RELATION_TYPE_SPIN_OFF: "Spin-off",
  RELATION_TYPE_ADAPTATION: "Adaptation",
  RELATION_TYPE_PARENT: "Parent",
  RELATION_TYPE_SUMMARY: "Summary",
  RELATION_TYPE_ALTERNATIVE: "Alternative",
  RELATION_TYPE_COLLECTION: "Collection",
};

interface Props {
  media: CanonicalMedia;
  relations: CanonicalMediaRelation[];
  onSelect: (media: CanonicalMedia) => void;
}

export function RelatedMedia({ media, relations, onSelect }: Props) {
  const domain = media.ref?.domain ?? media.metadata?.domain;
  if (!domain || domain === "MEDIA_DOMAIN_UNSPECIFIED") return null;
  const seen = new Set<string>();
  const links = relations.flatMap(({ target, titles, relationType }) => {
    const id = target?.canonicalId;
    if (!id || id === media.ref?.canonicalId || target.domain !== domain)
      return [];
    const key = `${relationType}-${id}`;
    if (seen.has(key)) return [];
    seen.add(key);
    const summary = { ref: target, metadata: { titles, domain } };
    const name = primaryTitle(summary);
    const label =
      labels[relationType ?? "RELATION_TYPE_UNSPECIFIED"] ?? "Related";
    return [
      <li key={key}>
        <button
          type="button"
          className="relation-link"
          data-testid="media-relation"
          data-media-id={id}
          data-relation={relationType}
          aria-label={`${label}: ${name}`}
          onClick={() => onSelect(summary)}
        >
          <span>{label}</span>
          <strong>{name}</strong>
        </button>
      </li>,
    ];
  });
  if (!links.length) return null;
  return (
    <section className="panel" aria-label="Related titles">
      <h3>Related titles</h3>
      <ul className="media-relations">{links}</ul>
    </section>
  );
}
