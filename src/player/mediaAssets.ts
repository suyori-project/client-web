const DEFAULT_MEDIA_ASSET_RETRIES = 5;

/** Resolve a signed asset without ever forwarding a Connect bearer token.
 * Retries transient 503 responses honoring Retry-After (bounded & abort-safe). */
export async function fetchMediaAsset(
  url: string,
  signal: AbortSignal,
  range?: string,
  retries = DEFAULT_MEDIA_ASSET_RETRIES,
  method: "GET" | "HEAD" = "GET",
): Promise<Response> {
  const asset = new URL(url, document.baseURI);
  if (
    !["https:", "http:"].includes(asset.protocol) ||
    asset.username ||
    asset.password
  ) {
    throw new Error("Unsupported media asset.");
  }
  const res = await fetch(asset, {
    method,
    signal,
    headers: range ? { Range: range } : undefined,
    credentials: "same-origin",
    referrerPolicy: "no-referrer",
  });
  if (res.status === 503 && retries > 0) {
    await res.body?.cancel();
    const rawRetryAfter = res.headers.get("retry-after");
    const parsedSeconds = rawRetryAfter ? Number(rawRetryAfter) : NaN;
    const delaySeconds = Number.isFinite(parsedSeconds)
      ? Math.min(30, Math.max(0.2, parsedSeconds))
      : 1;
    await new Promise<void>((resolve, reject) => {
      if (signal.aborted) {
        reject(signal.reason);
        return;
      }
      const timer = window.setTimeout(resolve, Math.round(delaySeconds * 1000));
      signal.addEventListener(
        "abort",
        () => {
          window.clearTimeout(timer);
          reject(signal.reason);
        },
        { once: true },
      );
    });
    return fetchMediaAsset(url, signal, range, retries - 1, method);
  }
  if (!res.ok) throw new Error("Media asset unavailable.");
  return res;
}

export async function readAssetBytes(response: Response, limit: number) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Empty media asset.");
  const parts: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      length += chunk.value.byteLength;
      if (length > limit) {
        await reader.cancel();
        throw new Error("Media asset too large.");
      }
      parts.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  const result = new Uint8Array(length);
  let offset = 0;
  for (const bytes of parts) {
    result.set(bytes, offset);
    offset += bytes.byteLength;
  }
  return result;
}
