import { useEffect, useState } from "react";
import type { MediaDomain } from "../api/types.ts";
import { FilmIcon, SparklesIcon, TvIcon } from "./Icons.tsx";

export function ArtworkFallback({
  domain,
  size = 24,
}: {
  domain?: MediaDomain;
  size?: number;
}) {
  return (
    <div className="artwork-fallback" aria-hidden="true">
      {domain === "MEDIA_DOMAIN_MOVIE" ? (
        <FilmIcon size={size} />
      ) : domain === "MEDIA_DOMAIN_SHOW" ? (
        <TvIcon size={size} />
      ) : (
        <SparklesIcon size={size} />
      )}
    </div>
  );
}

export function SmartImage({
  src,
  alt = "",
  className,
  domain,
  fallbackSize = 24,
  loading = "lazy",
}: {
  src?: string;
  alt?: string;
  className?: string;
  domain?: MediaDomain;
  fallbackSize?: number;
  loading?: "lazy" | "eager";
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (!src || failed) {
    return <ArtworkFallback domain={domain} size={fallbackSize} />;
  }

  return (
    <img
      src={src}
      alt={alt}
      className={className}
      loading={loading}
      decoding="async"
      onError={() => setFailed(true)}
      onLoad={(e) => {
        if (e.currentTarget.naturalWidth === 0) setFailed(true);
      }}
    />
  );
}
