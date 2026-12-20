import { useEffect, useRef, useState } from "react";
import {
  makeIdempotencyKey,
  type SuyoriConnectClient,
} from "../api/connectClient.ts";
import type { CanonicalMedia, LibraryEntry } from "../api/types.ts";

interface Addition {
  entry?: LibraryEntry;
  pending?: boolean;
  failed?: boolean;
}

export function useLibraryAdd(client: SuyoriConnectClient, profileId: string) {
  const [items, setItems] = useState<Map<string, Addition>>(new Map());
  const requests = useRef(new Map<string, AbortController>());
  const keys = useRef(new Map<string, string>());

  useEffect(() => {
    const pending = requests.current;
    return () => {
      for (const controller of pending.values()) controller.abort();
      pending.clear();
    };
  }, [profileId, client]);

  async function add(media: CanonicalMedia) {
    const id = media.ref?.canonicalId;
    if (
      !id ||
      media.profileEntry ||
      requests.current.has(id) ||
      items.get(id)?.entry
    )
      return;
    const controller = new AbortController();
    const { signal } = controller;
    requests.current.set(id, controller);
    const idempotencyKey = keys.current.get(id) ?? makeIdempotencyKey("add");
    keys.current.set(id, idempotencyKey);
    setItems((prev) => new Map(prev).set(id, { pending: true }));
    try {
      // A new entry defaults to Plan to Watch. Leave every field absent so a
      // concurrent save by another client keeps its status and progress.
      const { entry } = await client.library.updateLibraryEntry(
        { profileId, canonicalMediaId: id, idempotencyKey },
        signal,
      );
      if (signal.aborted) return;
      if (entry?.profileId !== profileId || entry.media?.canonicalId !== id) {
        throw new Error("Unexpected library entry");
      }
      keys.current.delete(id);
      setItems((prev) => new Map(prev).set(id, { entry }));
    } catch {
      if (!signal.aborted)
        setItems((prev) => new Map(prev).set(id, { failed: true }));
    } finally {
      if (!signal.aborted) requests.current.delete(id);
    }
  }

  return { items, add };
}
