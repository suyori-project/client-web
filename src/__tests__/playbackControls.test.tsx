// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SuyoriConnectClient } from "../api/connectClient.ts";
import { InlineLibraryBar } from "../components/detail/InlineLibraryBar.tsx";
import { SkipSegment } from "../components/SkipSegment.tsx";
import { Html5PlaybackEngine } from "../player/engine/Html5PlaybackEngine.ts";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

describe("profile playback and library controls", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  });

  it("clears an existing note and score explicitly, with absent masked fields on the wire", async () => {
    const fetchImpl = vi.fn(
      async (_url: RequestInfo | URL, _options?: RequestInit) =>
        new Response("{}"),
    );
    const client = new SuyoriConnectClient({ fetchImpl });
    const update = vi.spyOn(client.library, "updateLibraryEntry");
    await act(async () =>
      root.render(
        <InlineLibraryBar
          client={client}
          profileId="profile"
          canonicalMediaId="media"
          entry={{
            profileId: "profile",
            scoreNormalized: 0,
            notes: "Old note",
          }}
          onEntryUpdated={vi.fn()}
          onToast={vi.fn()}
        />,
      ),
    );
    await act(async () => {
      host
        .querySelector<HTMLButtonElement>('[data-testid="detail-edit-button"]')!
        .click();
    });
    for (const id of ["library-notes-input", "library-score-input"]) {
      const input = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(
        `[data-testid="${id}"]`,
      )!;
      const proto =
        input instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")!.set!;
      await act(async () => {
        setter.call(input, "");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    await act(async () => {
      host
        .querySelector("form")!
        .dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        );
    });
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ clearNotes: true, clearScore: true }),
    );
    const wire = JSON.parse(String(fetchImpl.mock.calls.at(-1)![1]?.body));
    expect(wire.updateMask.split(",").sort()).toEqual([
      "notes",
      "progressCount",
      "scoreNormalized",
    ]);
    for (const field of [
      "clearScore",
      "clearNotes",
      "notes",
      "scoreNormalized",
    ]) {
      expect(wire).not.toHaveProperty(field);
    }
  });

  it("skips only enabled segments during play and allows a deliberate rewind", async () => {
    const video = document.createElement("video");
    const engine = new Html5PlaybackEngine();
    engine.bindVideoElement(video);
    const segments = [
      {
        kind: "MEDIA_SEGMENT_KIND_INTRO" as const,
        startSeconds: 0,
        endSeconds: 5,
      },
      {
        kind: "MEDIA_SEGMENT_KIND_OUTRO" as const,
        startSeconds: 50,
        endSeconds: 59,
      },
    ];
    const preferences = {
      preferredAudioLanguages: [],
      preferredSubtitleLanguages: [],
      preferOriginalAudio: true,
      autoSkipIntro: true,
      autoSkipOutro: false,
    };
    const render = (seconds: number) =>
      act(async () => {
        video.currentTime = seconds;
        root.render(
          <SkipSegment
            currentTime={seconds}
            engine={engine}
            segments={segments}
            preferences={preferences}
          />,
        );
      });
    await render(0);
    expect(host.textContent).toBe("Skip Intro");
    expect(video.currentTime).toBe(0);
    Object.defineProperty(video, "paused", { value: false });
    video.dispatchEvent(new Event("playing"));
    expect(video.currentTime).toBe(5);
    await render(5);
    expect(host.textContent).toBe("");
    await render(3);
    expect(video.currentTime).toBe(3);
    await render(50);
    expect(video.currentTime).toBe(50);
    expect(host.textContent).toBe("Skip Outro");
    host.querySelector("button")!.click();
    expect(video.currentTime).toBe(59);
    await render(59);
    expect(host.querySelector("button")).toBeNull();
  });
});
