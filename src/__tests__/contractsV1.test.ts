import { describe, expect, it, vi } from "vitest";
import { SuyoriConnectClient } from "../api/connectClient.ts";
import type {
  CanonicalMedia,
  EpisodeMetadata,
  GetMediaResponse,
  MediaFileInventory,
  PlaybackResumeState,
} from "../api/types.ts";
import { formatEpisodeCode as formatListEpisodeCode } from "../components/EpisodeList.tsx";
import {
  formatEpisodeCode,
  resolveResumeState,
  resumeProgressPercent,
} from "../ui/mediaHelpers.ts";

describe("contracts v1.0.0 Episode 0 and resume/file-inventory types", () => {
  it("preserves Episode 0 distinctly from unset in episode formatting", () => {
    const animeEpZero: EpisodeMetadata = {
      episodeRef: {
        canonicalEpisodeId: "ep-0",
        canonicalMediaId: "m-1",
        episodeNumber: 0,
      },
    };
    const showEpZero: EpisodeMetadata = {
      episodeRef: {
        canonicalEpisodeId: "ep-s0e0",
        canonicalMediaId: "m-2",
        seasonNumber: 0,
        episodeNumber: 0,
      },
    };
    const unsetEpisode: EpisodeMetadata = {
      episodeRef: {
        canonicalEpisodeId: "ep-unset",
        canonicalMediaId: "m-1",
      },
    };
    const seasonOnly: EpisodeMetadata = {
      episodeRef: {
        canonicalEpisodeId: "ep-s1-unset",
        canonicalMediaId: "m-2",
        seasonNumber: 1,
      },
    };

    expect(formatEpisodeCode(animeEpZero)).toBe("Ep 0");
    expect(formatEpisodeCode(showEpZero)).toBe("S00E00");
    expect(formatEpisodeCode(unsetEpisode)).toBe("Episode");
    expect(formatEpisodeCode(seasonOnly)).toBe("S01");

    expect(formatListEpisodeCode(animeEpZero)).toBe("Ep 0");
    expect(formatListEpisodeCode(showEpZero)).toBe("S0E0");
    expect(formatListEpisodeCode(unsetEpisode)).toBe("Episode");
    expect(formatListEpisodeCode(seasonOnly)).toBe("S1");
  });

  it("resolves PlaybackResumeState from GetMediaResponse.episodeProgress and LibraryEntry.resume", () => {
    const media: CanonicalMedia = {
      ref: { canonicalId: "m-1", domain: "MEDIA_DOMAIN_ANIME" },
      profileEntry: {
        profileId: "p-1",
        resume: {
          canonicalEpisodeId: "ep-2",
          positionSeconds: 600,
          durationSeconds: 1200,
          updatedAt: "2026-12-22T12:00:00Z",
        },
      },
    };
    const episodeProgress: PlaybackResumeState[] = [
      {
        canonicalEpisodeId: "ep-1",
        positionSeconds: 120,
        durationSeconds: 1200,
        updatedAt: "2026-12-22T10:00:00Z",
      },
      {
        canonicalEpisodeId: "ep-1",
        positionSeconds: 360,
        durationSeconds: 1200,
        updatedAt: "2026-12-22T11:00:00Z",
      },
      {
        canonicalEpisodeId: "ep-2",
        positionSeconds: 200,
        durationSeconds: 1200,
        updatedAt: "2026-12-22T09:00:00Z",
      },
      {
        positionSeconds: 900,
        durationSeconds: 3600,
        updatedAt: "2026-12-22T12:30:00Z",
      },
    ];

    const ep1 = resolveResumeState(media, "ep-1", episodeProgress);
    expect(ep1?.positionSeconds).toBe(360);
    expect(resumeProgressPercent(ep1)).toBe(30);

    // Newer LibraryEntry.resume wins over older episodeProgress item.
    const ep2 = resolveResumeState(media, "ep-2", episodeProgress);
    expect(ep2?.positionSeconds).toBe(600);
    expect(resumeProgressPercent(ep2)).toBe(50);

    // Title/movie progress matches undefined episodeId.
    const titleResume = resolveResumeState(media, undefined, episodeProgress);
    expect(titleResume?.positionSeconds).toBe(900);
    expect(resumeProgressPercent(titleResume)).toBe(25);

    // Invalid/zero/unknown-duration states are handled safely.
    expect(
      resumeProgressPercent({ positionSeconds: 100, durationSeconds: 0 }),
    ).toBeUndefined();
    expect(
      resumeProgressPercent({ positionSeconds: 0, durationSeconds: 100 }),
    ).toBeUndefined();
    expect(
      resumeProgressPercent({ positionSeconds: 200, durationSeconds: 100 }),
    ).toBe(100);
  });

  it("decodes GetMediaResponse fileInventory and episodeProgress over ConnectRPC JSON", async () => {
    const fileInventory: MediaFileInventory = {
      files: [
        {
          optionId: "opt-1",
          canonicalEpisodeId: "ep-0",
          container: "mkv",
          sizeBytes: "1073741824",
          modifiedAt: "2026-12-22T00:00:00Z",
        },
      ],
    };
    const payload: GetMediaResponse = {
      media: {
        ref: { canonicalId: "m-1", domain: "MEDIA_DOMAIN_ANIME" },
        profileEntry: {
          profileId: "p-1",
          resume: {
            canonicalEpisodeId: "ep-0",
            positionSeconds: 420,
            durationSeconds: 1440,
            updatedAt: "2026-12-22T01:00:00Z",
          },
        },
      },
      episodes: [
        {
          episodeRef: {
            canonicalEpisodeId: "ep-0",
            canonicalMediaId: "m-1",
            episodeNumber: 0,
          },
          titles: [{ language: "en", value: "Prologue" }],
        },
      ],
      fileInventory,
      episodeProgress: [
        {
          canonicalEpisodeId: "ep-0",
          positionSeconds: 420,
          durationSeconds: 1440,
          updatedAt: "2026-12-22T01:00:00Z",
        },
      ],
    };

    const fetchMock = vi.fn(async () => {
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const client = new SuyoriConnectClient({
      baseUrl: "http://127.0.0.1:8080",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const res = await client.media.getMedia({
      profileId: "p-1",
      canonicalMediaId: "m-1",
    });

    expect(res.episodes?.[0]?.episodeRef?.episodeNumber).toBe(0);
    expect(res.fileInventory?.files?.[0]?.optionId).toBe("opt-1");
    expect(res.episodeProgress?.[0]?.positionSeconds).toBe(420);
    expect(res.media?.profileEntry?.resume?.canonicalEpisodeId).toBe("ep-0");
  });
});
