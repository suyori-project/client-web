import type {
  ReportPlaybackFailureRequest,
  ReportPlaybackFailureResponse,
  ResolvePlaybackRequest,
  ResolvePlaybackResponse,
  StopPlaybackSessionRequest,
  StopPlaybackSessionResponse,
} from "./types.ts";

export const RELEASE_TIMEOUT_MS = 2500;

export function playbackSessions(
  resolve: (
    req: ResolvePlaybackRequest,
    signal: AbortSignal,
  ) => Promise<ResolvePlaybackResponse>,
  stop: (
    req: StopPlaybackSessionRequest,
    signal?: AbortSignal,
  ) => Promise<StopPlaybackSessionResponse>,
  reportFailure?: (
    req: ReportPlaybackFailureRequest,
    signal: AbortSignal,
  ) => Promise<ReportPlaybackFailureResponse>,
) {
  const pending = new Set<Promise<unknown>>();
  let transport = new AbortController();

  function track<T>(request: Promise<T>) {
    pending.add(request);
    const finished = () => pending.delete(request);
    void request.then(finished, finished);
    return request;
  }

  function resolvePlayback(
    request: ResolvePlaybackRequest,
    signal?: AbortSignal,
  ) {
    return new Promise<ResolvePlaybackResponse>((accept, reject) => {
      signal?.throwIfAborted();
      // Cancelling the player must not discard the only copy of a session ID
      // that Core may already have allocated. Keep reading the response.
      const cancel = () => reject(signal?.reason);
      signal?.addEventListener("abort", cancel, { once: true });
      const { profileId } = request;
      const connection = transport.signal;
      const result = resolve(request, connection).then(async (response) => {
        if (!signal?.aborted) return accept(response);
        const playbackSessionId = response.primaryStream?.sessionId;
        if (playbackSessionId && !connection.aborted) {
          await stop({ profileId, playbackSessionId });
        }
      }, reject);
      track(result.finally(() => signal?.removeEventListener("abort", cancel)));
    });
  }

  function reportPlaybackFailure(
    request: ReportPlaybackFailureRequest,
    signal?: AbortSignal,
  ) {
    if (!reportFailure) {
      return Promise.reject(
        new Error("Playback failure reporting is unavailable."),
      );
    }
    return new Promise<ReportPlaybackFailureResponse>((accept, reject) => {
      signal?.throwIfAborted();
      // Failover can allocate a replacement session after the caller unmounts.
      // Keep reading the response so any orphaned replacement session is stopped.
      const cancel = () => reject(signal?.reason);
      signal?.addEventListener("abort", cancel, { once: true });
      const { profileId } = request;
      const connection = transport.signal;
      const result = reportFailure(request, connection).then(
        async (response) => {
          if (!signal?.aborted) return accept(response);
          const playbackSessionId = response.playback?.primaryStream?.sessionId;
          if (playbackSessionId && !connection.aborted) {
            await stop({ profileId, playbackSessionId });
          }
        },
        reject,
      );
      track(result.finally(() => signal?.removeEventListener("abort", cancel)));
    });
  }

  async function beforeLogout() {
    if (!pending.size) return;
    // A previous player may already have unmounted. Give its cleanup the
    // same time budget as a normal stop while the original cookie is valid.
    const deadline = AbortSignal.timeout(RELEASE_TIMEOUT_MS);
    await Promise.race([
      Promise.allSettled(pending),
      new Promise((done) =>
        deadline.addEventListener("abort", done, { once: true }),
      ),
    ]);
    if (deadline.aborted) {
      transport.abort();
      transport = new AbortController();
    }
  }

  return {
    resolvePlayback,
    reportPlaybackFailure,
    stopPlaybackSession: (
      req: StopPlaybackSessionRequest,
      signal?: AbortSignal,
    ) => track(stop(req, signal)),
    beforeLogout,
  };
}
