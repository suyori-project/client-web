// @vitest-environment happy-dom
import { act } from "react";
import { describe, expect, it } from "vitest";
import type { CanonicalMedia, MediaDomain } from "../api/types.ts";
import { browser, deferred, first, second } from "./browser.tsx";

const get = "GetLayout";
const search = "SearchMedia";
const add = "UpdateLibraryEntry";
const show = "MEDIA_DOMAIN_SHOW";
const movie = "MEDIA_DOMAIN_MOVIE";

function title(id: string, domain: MediaDomain): CanonicalMedia {
  return {
    ref: { canonicalId: id, domain },
    metadata: { titles: [{ language: "en", value: id }] },
  };
}
const film = title("Moonrise", movie);
const series = title("Midnight", show);
const anime = title("Sunrise", "MEDIA_DOMAIN_ANIME");
const library = {
  profileId: first.profileId,
  media: film.ref,
  status: "WATCH_STATUS_WATCHING",
} as const;

describe("Live browsing", () => {
  const ui = browser();
  const tab = (id: string) => ui.click(ui.find(`#tab-${id}`)!);
  const cards = () =>
    ui.all('[data-testid="media-card"]').map((el) => el.dataset.mediaId);
  const submit = () => ui.click(ui.find('[type="submit"]')!);
  const layout = (items: CanonicalMedia[]) => ({
    shelves: [{ shelfId: "list", title: "New", items }],
  });

  it("keeps server shelf order, degradation and domain boundaries across placements", async () => {
    ui.rpc.mockImplementation((method) => {
      if (method === get)
        return {
          shelves: [
            {
              shelfId: "catalog",
              title: "New releases",
              items: [series, film, anime],
              degraded: true,
              degradationReason: "Cached",
            },
            {
              shelfId: "recommendations",
              title: "Recommended",
              items: [film, anime],
            },
          ],
        };
    });
    await ui.open();
    await tab("discover");
    expect(ui.all("h2").map((el) => el.textContent)).toEqual([
      "New releases",
      "Recommended",
    ]);
    expect(ui.text()).toContain("Stale: Cached");
    expect(cards()).toEqual([
      "Midnight",
      "Moonrise",
      "Sunrise",
      "Moonrise",
      "Sunrise",
    ]);
    await tab("shows_home");
    expect(cards()).toEqual(["Midnight"]);
    await tab("movies_home");
    expect(cards()).toEqual(["Moonrise", "Moonrise"]);
    await tab("anime_home");
    expect(cards()).toEqual(["Sunrise", "Sunrise"]);
    expect([...new Set(ui.calls(get).map((req) => req.placement))]).toEqual([
      "home",
      "discover",
      "shows_home",
      "movies_home",
      "anime_home",
    ]);
    expect(ui.calls(search)).toHaveLength(0);
  });

  it("uses domain catalog fallback only when the named layout has no shelves", async () => {
    ui.rpc.mockImplementation((method) =>
      method === search ? { items: [film, series] } : undefined,
    );
    await ui.open();
    expect(ui.calls(search)).toHaveLength(0);
    await tab("movies_home");
    expect(ui.calls(search)).toEqual([
      {
        profileId: first.profileId,
        domain: movie,
        query: "",
        page: { pageSize: 24 },
      },
    ]);
    expect(cards()).toEqual(["Moonrise"]);
    expect(ui.find('[aria-label="Filter domain"]')!.disabled).toBe(true);
    await ui.fill('[type="search"]', " moon ");
    await submit();
    expect(ui.calls(search).at(-1)).toMatchObject({
      query: "moon",
      domain: movie,
    });
    ui.rpc.mockImplementation((method) =>
      method === get ? layout([]) : undefined,
    );
    await tab("shows_home");
    expect(ui.calls(search)).toHaveLength(2);
    expect(ui.text()).toContain("No items currently match");
  });

  it("pages a scoped search and ignores duplicates and unrelated or unowned entries", async () => {
    const extra = title("Eclipse", movie);
    ui.rpc.mockImplementation((method, body) => {
      if (method !== search) return;
      if ((body.page as { pageToken?: string }).pageToken)
        return { items: [film, extra] };
      const other = {
        ...extra,
        profileEntry: { ...library, profileId: second.profileId },
      };
      return {
        items: [series, film, other, {}],
        page: { nextPageToken: "more" },
      };
    });
    await ui.open();
    await tab("discover");
    await ui.fill('[aria-label="Filter domain"]', movie);
    await ui.fill('[type="search"]', "  sky  ");
    await submit();
    expect(cards()).toEqual(["Moonrise"]);
    await ui.click(
      ui.all("button").find((button) => button.textContent === "Load more")!,
    );
    expect(cards()).toEqual(["Moonrise", "Eclipse"]);
    expect(ui.calls(search).at(-1)).toEqual({
      domain: movie,
      query: "sky",
      profileId: first.profileId,
      page: { pageSize: 24, pageToken: "more" },
    });
    await ui.click(
      ui.all("button").find((button) => button.textContent === "Clear")!,
    );
    expect(cards()).toHaveLength(0);
  });

  it("cancels stale searches and switches tabs with the keyboard", async () => {
    const gate = deferred();
    ui.rpc.mockImplementation((method) => {
      if (method === search) return gate.promise;
      if (method === get) return layout([anime]);
    });
    await ui.open();
    await ui.fill('[type="search"]', "sky");
    await submit();
    await act(async () => {
      ui.find("#tab-home")!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      );
    });
    expect(document.activeElement).toBe(ui.find("#tab-anime_home"));
    await act(async () => gate.resolve({ items: [film] }));
    expect(cards()).toEqual(["Sunrise"]);
    expect(ui.find('[type="search"]')!.value).toBe("");
  });

  it("adds once across duplicate shelves and leaves existing watch states alone", async () => {
    const gate = deferred();
    ui.rpc.mockImplementation((method) => {
      if (method === get)
        return {
          shelves: [
            { shelfId: "new", title: "New", items: [film] },
            { shelfId: "popular", title: "Popular", items: [film] },
          ],
        };
      if (method === add) return gate.promise;
    });
    await ui.open();
    const buttons = ui.all('[data-testid="add-to-library"]');
    await ui.click(buttons[0]!);
    expect(buttons.every((btn) => btn.hasAttribute("disabled"))).toBe(true);
    await ui.click(buttons[1]!);
    expect(ui.calls(add)).toEqual([
      {
        profileId: first.profileId,
        canonicalMediaId: film.ref?.canonicalId,
        idempotencyKey: expect.stringMatching(/^add-/),
      },
    ]);
    await act(async () => gate.resolve({ entry: library }));
    expect(buttons.every((btn) => btn.textContent === "In library")).toBe(true);
    expect(ui.calls("GetMedia")).toHaveLength(0);
  });

  it("persists the idempotency key across a failed add and retries only with the same profile", async () => {
    let attempts = 0;
    ui.rpc.mockImplementation((method) => {
      if (method === get)
        return layout([
          film,
          { ...series, profileEntry: { ...library, media: series.ref } },
        ]);
      if (method === add && ++attempts === 1) throw new Error("interrupted");
      if (method === add) return { entry: library };
    });
    await ui.open();
    expect(
      ui.find('[data-testid="add-to-library"][data-media-id="Midnight"]')!
        .disabled,
    ).toBe(true);
    await ui.click("add-to-library");
    expect(ui.text()).toContain("Could not add");
    await ui.click("add-to-library");
    expect(ui.calls(add)[0]).toEqual(ui.calls(add)[1]);
    expect(ui.text()).not.toContain("Could not add");
    await ui.select("profile-selector", second.profileId);
    expect(ui.field("add-to-library").disabled).toBe(false);
  });

  it("offers a retry on layout failure and never fabricates a catalog", async () => {
    let offline = true;
    ui.rpc.mockImplementation((method, body) => {
      if (method === get && body.placement === "movies_home") {
        if (!offline) return layout([film]);
        throw new Error("temporary");
      }
    });
    await ui.open();
    await tab("movies_home");
    expect(ui.calls(search)).toHaveLength(0);
    offline = false;
    await ui.click(ui.find('[role="alert"] button')!);
    expect(cards()).toEqual(["Moonrise"]);
  });
});
