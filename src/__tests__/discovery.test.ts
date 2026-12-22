// @vitest-environment happy-dom
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import type { CanonicalMedia, MediaDomain } from "../api/types.ts";
import { browser, first, second } from "./browser.tsx";

const get = "GetLayout";
const search = "SearchMedia";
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

describe("Live browsing", () => {
  const ui = browser();
  const nav = (id: string) => ui.click(id);
  const cards = () =>
    ui.all('[data-testid="media-card"]').map((el) => el.dataset.mediaId);
  const layout = (items: CanonicalMedia[]) => ({
    shelves: [{ shelfId: "list", title: "New", items }],
  });

  it("keeps server shelf order, neutral degradation notice and domain boundaries across rail destinations", async () => {
    ui.rpc.mockImplementation((method) => {
      if (method === get)
        return {
          shelves: [
            {
              shelfId: "catalog",
              title: "New releases",
              items: [series, film, anime],
              degraded: true,
              degradationReason: "Internal cache miss",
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
    expect(ui.all("h2").map((el) => el.textContent)).toEqual([
      "New releases",
      "Recommended",
    ]);
    expect(ui.text()).toContain("Some sources unavailable");
    expect(ui.text()).not.toContain("Internal cache miss");
    expect(cards()).toEqual([
      "Midnight",
      "Moonrise",
      "Sunrise",
      "Moonrise",
      "Sunrise",
    ]);
    await nav("nav-shows");
    expect(cards()).toEqual(["Midnight"]);
    await nav("nav-movies");
    expect(cards()).toEqual(["Moonrise", "Moonrise"]);
    await nav("nav-anime");
    expect(cards()).toEqual(["Sunrise", "Sunrise"]);
    expect([...new Set(ui.calls(get).map((req) => req.placement))]).toEqual([
      "home",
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
    await nav("nav-movies");
    expect(ui.calls(search)).toEqual([
      {
        profileId: first.profileId,
        domain: movie,
        query: "",
        page: { pageSize: 24 },
      },
    ]);
    expect(cards()).toEqual(["Moonrise"]);
    ui.rpc.mockImplementation((method) =>
      method === get ? layout([]) : undefined,
    );
    await nav("nav-shows");
    expect(ui.calls(search)).toHaveLength(1);
    expect(ui.text()).toContain("Nothing here yet");
  });

  it("searches with domain filter, loads more pages and clears filters in Discover", async () => {
    const extra = title("Eclipse", movie);
    ui.rpc.mockImplementation((method, body) => {
      if (method !== search) return;
      if ((body.page as { pageToken?: string }).pageToken)
        return { items: [film, extra] };
      return {
        items: [film],
        page: { nextPageToken: "more" },
      };
    });
    await ui.open();
    await nav("nav-discover");
    const moviesChip = ui
      .all(".filter-chip")
      .find((el) => el.textContent === "Movies")!;
    await ui.click(moviesChip);
    await ui.fill('[type="search"]', "sky");
    await act(async () => {
      ui.find('form[role="search"]')!.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
    });
    expect(cards()).toEqual(["Moonrise"]);
    await ui.click(
      ui.all("button").find((button) => button.textContent === "Load more")!,
    );
    expect(cards()).toEqual(["Moonrise", "Eclipse"]);
    expect(ui.calls(search).at(-1)).toEqual({
      domain: movie,
      query: "sky",
      profileId: first.profileId,
      page: { pageSize: 30, pageToken: "more" },
    });
  });

  it("never exposes add-to-library clutter buttons under poster tiles and opens Title Details without ResolvePlayback", async () => {
    ui.rpc.mockImplementation((method) => {
      if (method === get) return layout([film]);
      if (method === "GetMedia") return { media: film };
    });
    await ui.open();
    expect(ui.all('[data-testid="add-to-library"]')).toHaveLength(0);
    await ui.click("media-card");
    expect(ui.calls("GetMedia")).toHaveLength(1);
    expect(ui.calls("ResolvePlayback")).toHaveLength(0);
    expect(ui.find(".detail-title")?.textContent).toBe("Moonrise");
  });

  it("opens Discover on slash shortcut", async () => {
    vi.useFakeTimers();
    try {
      await ui.open();
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "/" }));
      });
      expect(ui.find(".page-title")?.textContent).toBe("Discover");
    } finally {
      vi.useRealTimers();
    }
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
    await nav("nav-movies");
    expect(ui.calls(search)).toHaveLength(0);
    offline = false;
    await ui.click(ui.find('[role="alert"] button')!);
    expect(cards()).toEqual(["Moonrise"]);
    await ui.switchProfile(second.profileId);
    expect(ui.calls(get).at(-1)?.profileId).toBe(second.profileId);
  });
});
