import { useCallback, useEffect, useRef, useState } from "react";
import type { ReportPlaybackProgressRequest } from "../api/types.ts";
import {
  createProgressQueue,
  type ProgressStatus,
} from "../player/progressQueue.ts";
import type { useSession } from "./useSession.ts";

export function useProgressQueue(
  session: ReturnType<typeof useSession>,
  onWatched: (mediaId: string) => void,
) {
  const { client, user, activeProfile, serverBaseUrl } = session;
  const userId = user?.userId;
  const profileId = activeProfile?.profileId;
  const queue = useRef<ReturnType<typeof createProgressQueue> | null>(null);
  const watched = useRef(onWatched);
  watched.current = onWatched;
  const [status, setStatus] = useState<ProgressStatus>({ count: 0 });

  useEffect(() => {
    if (!userId || !profileId) {
      setStatus({ count: 0 });
      return;
    }
    try {
      queue.current = createProgressQueue({
        client,
        userId,
        profileId,
        serverBaseUrl,
        onChange: setStatus,
        onWatched: (id) => watched.current(id),
      });
    } catch {
      setStatus({
        count: 0,
        warning: "Progress sync is unavailable for this profile.",
      });
      return;
    }
    return () => {
      queue.current?.dispose();
      queue.current = null;
    };
  }, [client, userId, profileId, serverBaseUrl]);

  const enqueue = useCallback((event: ReportPlaybackProgressRequest) => {
    queue.current?.enqueue(event);
  }, []);
  const flush = useCallback(() => {
    void queue.current?.flush();
  }, []);
  return { ...status, enqueue, flush };
}
