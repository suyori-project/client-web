const DEFAULT_MEDIA_ASSET_RETRIES = 20;

export class MediaAssetHttpError extends Error {
  readonly status: number;

  constructor(status: number, message = "Media asset unavailable.") {
    super(message);
    this.name = "MediaAssetHttpError";
    this.status = status;
  }
}

export function parseRetryAfterSeconds(raw: string | null | undefined): number {
  if (!raw) return 1;
  const trimmed = raw.trim();
  const parsedSeconds = Number(trimmed);
  if (Number.isFinite(parsedSeconds)) {
    return Math.min(30, Math.max(0.2, parsedSeconds));
  }
  const parsedDate = Date.parse(trimmed);
  if (Number.isFinite(parsedDate)) {
    return Math.min(30, Math.max(0.2, (parsedDate - Date.now()) / 1000));
  }
  return 1;
}

export function waitAbortable(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = window.setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        window.clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

function hasIfNoneMatchHeader(headers?: Record<string, string>): boolean {
  if (!headers) return false;
  return Object.entries(headers).some(
    ([key, value]) =>
      key.toLowerCase() === "if-none-match" && value.trim().length > 0,
  );
}

/** Resolve a signed asset without ever forwarding a Connect bearer token.
 * Retries transient 503 responses honoring Retry-After (bounded & abort-safe). */
export async function fetchMediaAsset(
  url: string,
  signal: AbortSignal,
  range?: string,
  retries = DEFAULT_MEDIA_ASSET_RETRIES,
  method: "GET" | "HEAD" = "GET",
  extraHeaders?: Record<string, string>,
  allowNotModified = false,
): Promise<Response> {
  const asset = new URL(url, document.baseURI);
  if (
    !["https:", "http:"].includes(asset.protocol) ||
    asset.username ||
    asset.password
  ) {
    throw new Error("Unsupported media asset.");
  }
  let headers: Record<string, string> | undefined;
  if (extraHeaders || range) {
    headers = { ...extraHeaders };
    if (range) headers.Range = range;
  }
  const res = await fetch(asset, {
    method,
    signal,
    headers,
    credentials: "same-origin",
    referrerPolicy: "no-referrer",
  });
  if (res.status === 503 && retries > 0) {
    await res.body?.cancel();
    const delaySeconds = parseRetryAfterSeconds(res.headers.get("retry-after"));
    await waitAbortable(Math.round(delaySeconds * 1000), signal);
    return fetchMediaAsset(
      url,
      signal,
      range,
      retries - 1,
      method,
      extraHeaders,
      allowNotModified,
    );
  }
  if (
    res.status === 304 &&
    (allowNotModified || hasIfNoneMatchHeader(extraHeaders))
  ) {
    return res;
  }
  if (!res.ok) throw new MediaAssetHttpError(res.status);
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
