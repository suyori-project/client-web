/** Resolve a signed asset without ever forwarding a Connect bearer token. */
export async function fetchMediaAsset(
  url: string,
  signal: AbortSignal,
  range?: string,
  retries = 0,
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
    signal,
    headers: range ? { Range: range } : undefined,
    credentials: "same-origin",
    referrerPolicy: "no-referrer",
  });
  if (res.status === 503 && retries > 0) {
    await res.body?.cancel();
    const delay = Math.min(
      30,
      Math.max(1, Number(res.headers.get("retry-after")) || 2),
    );
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(resolve, delay * 1000);
      signal.addEventListener(
        "abort",
        () => {
          window.clearTimeout(timer);
          reject(signal.reason);
        },
        { once: true },
      );
    });
    return fetchMediaAsset(url, signal, range, retries - 1);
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
