import { memo, useEffect, useRef, useState } from "react";
import type { MediaDomain } from "../api/types.ts";
import { FilmIcon, SparklesIcon, TvIcon } from "./Icons.tsx";

const loadedSrcCache = new Set<string>();
const MAX_LOADED_CACHE = 512;

function rememberLoadedSrc(src: string): void {
  if (loadedSrcCache.has(src)) return;
  if (loadedSrcCache.size >= MAX_LOADED_CACHE) {
    const oldest = loadedSrcCache.values().next().value;
    if (oldest !== undefined) loadedSrcCache.delete(oldest);
  }
  loadedSrcCache.add(src);
}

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

export const SmartImage = memo(function SmartImage({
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
  const alreadyLoaded = Boolean(src) && loadedSrcCache.has(src!);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const prevSrcRef = useRef(src);
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(() => !shouldFade || alreadyLoaded);

  useEffect(() => {
    const srcChanged = prevSrcRef.current !== src;
    prevSrcRef.current = src;
    if (srcChanged) setFailed(false);
    if (!shouldFade || (src && loadedSrcCache.has(src))) {
      if (!loaded) setLoaded(true);
      return;
    }
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth > 0) {
      if (src) rememberLoadedSrc(src);
      setLoaded(true);
    } else if (srcChanged) {
      setLoaded(false);
    }
  }, [src, shouldFade, loaded]);

  if (!src || failed) {
    return <ArtworkFallback domain={domain} size={fallbackSize} />;
  }

  const imgClass = [
    className,
    shouldFade && !alreadyLoaded ? "smart-img" : "",
    shouldFade && !alreadyLoaded && loaded ? "is-loaded" : "",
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
          rememberLoadedSrc(src);
          setLoaded(true);
        }
      }}
    />
  );
});
