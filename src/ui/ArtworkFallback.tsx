import { useEffect, useRef, useState } from "react";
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
  fadeIn,
}: {
  src?: string;
  alt?: string;
  className?: string;
  domain?: MediaDomain;
  fallbackSize?: number;
  loading?: "lazy" | "eager";
  fadeIn?: boolean;
}) {
  const shouldFade = fadeIn ?? loading !== "eager";
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(!shouldFade);

  useEffect(() => {
    setFailed(false);
    if (!shouldFade) {
      setLoaded(true);
      return;
    }
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth > 0) {
      setLoaded(true);
    } else {
      setLoaded(false);
    }
  }, [src, shouldFade]);

  if (!src || failed) {
    return <ArtworkFallback domain={domain} size={fallbackSize} />;
  }

  const imgClass = [
    className,
    shouldFade ? "smart-img" : "",
    shouldFade && loaded ? "is-loaded" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <img
      ref={imgRef}
      src={src}
      alt={alt}
      className={imgClass || undefined}
      loading={loading}
      decoding="async"
      onError={() => setFailed(true)}
      onLoad={(e) => {
        if (e.currentTarget.naturalWidth === 0) {
          setFailed(true);
        } else {
          setLoaded(true);
        }
      }}
    />
  );
}
