import {
  ConnectRpcError,
  type SuyoriConnectClient,
} from "../api/connectClient.ts";
import type { ReportPlaybackProgressRequest as Progress } from "../api/types.ts";

interface ProgressScope {
  serverBaseUrl: string;
  userId: string;
  profileId: string;
  client: SuyoriConnectClient;
  onChange: (status: ProgressStatus) => void;
  onWatched: (mediaId: string) => void;
}

export interface ProgressStatus {
  count: number;
  warning?: string;
}

const identifier = (value: unknown) =>
  typeof value === "string" && /^[a-zA-Z0-9_-]{1,160}$/.test(value);
const seconds = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

// Storage is untrusted. Only copy fields belonging to the progress RPC, with
// the original key, timestamp and session ID. Never persist a stream or client.
function parseEvent(input: Progress, owner: string): Progress | undefined {
  if (
    !input ||
    input.profileId !== owner ||
    !identifier(input.canonicalMediaId) ||
    (input.canonicalEpisodeId !== undefined &&
      !identifier(input.canonicalEpisodeId)) ||
    !seconds(input.positionSeconds) ||
    !seconds(input.durationSeconds) ||
    typeof input.paused !== "boolean" ||
    !identifier(input.playbackSessionId) ||
    !identifier(input.idempotencyKey) ||
    typeof input.recordedAt !== "string" ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(input.recordedAt) ||
    !Number.isFinite(Date.parse(input.recordedAt))
  )
    return;
  return {
    profileId: owner,
    canonicalMediaId: input.canonicalMediaId,
    canonicalEpisodeId: input.canonicalEpisodeId,
    positionSeconds: input.positionSeconds,
    durationSeconds: input.durationSeconds,
    paused: input.paused,
    playbackSessionId: input.playbackSessionId,
    idempotencyKey: input.idempotencyKey,
    recordedAt: input.recordedAt,
  };
}

type ProgressOwner = Pick<
  ProgressScope,
  "userId" | "profileId" | "serverBaseUrl"
>;

function progressPrefix({ userId, profileId, serverBaseUrl }: ProgressOwner) {
  if (!identifier(userId) || !identifier(profileId))
    throw new Error("Invalid progress scope.");
  const server = new URL(serverBaseUrl || "/", location.origin);
  const service = encodeURIComponent(
    server.origin + server.pathname.replace(/\/+$/, ""),
  );
  return `suyori.progress.v1:${service}:${userId}:${profileId}:`;
}

// Only discard records after the owner has confirmed deletion and the
// profile RPC has succeeded. Switching profiles still retains queued events.
export function discardProgress(scope: ProgressOwner): boolean {
  try {
    const prefix = progressPrefix(scope);
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key?.startsWith(prefix)) localStorage.removeItem(key);
    }
    return true;
  } catch {
    return false;
  }
}

/** One storage entry per event avoids losing another tab's writes. The server
 * handles duplicate deliveries by idempotency key, including after a crash
 * between an accepted RPC and removal of its local entry. */
export function createProgressQueue(scope: ProgressScope) {
  const { client, profileId, onChange, onWatched } = scope;
  const prefix = progressPrefix(scope);
  const pending = new Map<string, Progress>();
  let warning: string | undefined;
  let disposed = false;
  let sending = false;
  let reconnected = false;
  let retry: number | undefined;
  let delay = 1000;
  let request: AbortController | undefined;

  function notify() {
    if (!disposed) onChange({ count: pending.size, warning });
  }

  function restore() {
    const events: Progress[] = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key?.startsWith(prefix)) continue;
        try {
          const event = parseEvent(
            JSON.parse(localStorage.getItem(key) ?? "null"),
            profileId,
          );
          if (event && key === prefix + event.idempotencyKey)
            events.push(event);
        } catch {
          // A damaged entry must not block recovery of the remaining events.
        }
      }
    } catch {
      warning = "Saved progress is unavailable on this device.";
    }
    events.sort((a, b) => a.recordedAt!.localeCompare(b.recordedAt!));
    for (const event of events) pending.set(event.idempotencyKey, event);
  }

  function acknowledge(id: string) {
    pending.delete(id);
    try {
      localStorage.removeItem(prefix + id);
    } catch {
      warning = "Unable to update saved progress on this device.";
    }
    notify();
  }

  async function flush() {
    if (disposed || sending || retry !== undefined || !pending.size) return;
    if (!navigator.onLine) return notify();
    sending = true;
    try {
      while (!disposed && navigator.onLine && pending.size) {
        const [key, event] = pending.entries().next().value!;
        const controller = new AbortController();
        reconnected = false;
        request = controller;
        const timeout = window.setTimeout(() => controller.abort(), 20_000);
        try {
          const result = await client.playback.reportPlaybackProgress(
            event,
            controller.signal,
          );
          if (disposed) return;
          acknowledge(key);
          delay = 1000;
          if (result.autoMarkedWatched) onWatched(event.canonicalMediaId);
        } catch (error) {
          if (disposed) return;
          const status =
            error instanceof ConnectRpcError ? error.httpStatus : 0;
          if ([400, 404, 409, 422].includes(status)) {
            warning = "The server rejected a saved progress update.";
            acknowledge(key);
            continue;
          }
          notify();
          // Keep authentication failures for the next authenticated session.
          if (status !== 401 && status !== 403) {
            if (reconnected && navigator.onLine) continue;
            retry = window.setTimeout(reconnect, delay);
            delay = Math.min(delay * 2, 30_000);
          }
          return;
        } finally {
          window.clearTimeout(timeout);
          request = undefined;
        }
      }
      notify();
    } finally {
      sending = false;
    }
  }

  function reconnect() {
    reconnected = true;
    window.clearTimeout(retry);
    retry = undefined;
    void flush();
  }

  function enqueue(input: Progress) {
    if (disposed) return;
    const event = parseEvent(input, profileId);
    if (!event) {
      warning = "Unable to save this progress update.";
      return notify();
    }
    const id = event.idempotencyKey;
    pending.set(id, event);
    try {
      localStorage.setItem(prefix + id, JSON.stringify(event));
    } catch {
      warning = "Pending progress is only available in this tab.";
    }
    if (retry !== undefined || warning) notify();
    void flush();
  }

  function onStorage(event: StorageEvent) {
    if (event.key?.startsWith(prefix) && event.newValue === null) {
      pending.delete(event.key.slice(prefix.length));
      notify();
    }
  }

  restore();
  notify();
  window.addEventListener("storage", onStorage);
  window.addEventListener("online", reconnect);
  void flush();
  return {
    enqueue,
    flush,
    dispose() {
      disposed = true;
      window.clearTimeout(retry);
      window.removeEventListener("online", reconnect);
      window.removeEventListener("storage", onStorage);
      request?.abort();
    },
  };
}
