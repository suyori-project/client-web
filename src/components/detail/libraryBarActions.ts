import { makeIdempotencyKey, type SuyoriConnectClient } from "../../api/connectClient.ts";
import type { LibraryEntry, WatchStatus } from "../../api/types.ts";

export async function updateLibraryStatus(
  client: SuyoriConnectClient,
  profileId: string,
  canonicalMediaId: string,
  status: WatchStatus,
): Promise<LibraryEntry | undefined> {
  const res = await client.library.updateLibraryEntry({
    profileId,
    canonicalMediaId,
    status,
    updateMask: "status",
    idempotencyKey: makeIdempotencyKey("status"),
  });
  return res.entry;
}

export async function updateLibraryScore(
  client: SuyoriConnectClient,
  profileId: string,
  canonicalMediaId: string,
  score: number | undefined,
  hadExistingScore: boolean,
): Promise<LibraryEntry | undefined> {
  const res = await client.library.updateLibraryEntry({
    profileId,
    canonicalMediaId,
    scoreNormalized: score,
    clearScore: hadExistingScore && score === undefined ? true : undefined,
    updateMask: "scoreNormalized",
    idempotencyKey: makeIdempotencyKey("score"),
  });
  return res.entry;
}
