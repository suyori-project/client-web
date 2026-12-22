// @vitest-environment happy-dom
import { act } from "react";
import { describe, expect, it } from "vitest";
import type {
  CanonicalMedia,
  CanonicalMediaRelation,
  RelationType,
} from "../api/types.ts";
import { browser, deferred, first, second } from "./browser.tsx";

const anime = (id: string): CanonicalMedia => ({
  ref: { canonicalId: id, domain: "MEDIA_DOMAIN_ANIME" },
  metadata: { titles: [{ language: "en", value: id }] },
});
const original = anime("Before");
const sequel = anime("After");
const layout = { shelves: [{ shelfId: "catalog", items: [original] }] };
const relation = (
  item: CanonicalMedia,
  relationType: RelationType,
): CanonicalMediaRelation => ({
  relationType,
  target: item.ref,
  titles: item.metadata?.titles,
});
const edge = relation(sequel, "RELATION_TYPE_SEQUEL");
const get = "GetMedia";

describe("Canonical media relations", () => {
  const ui = browser();
  const details = async () => {
    await ui.open();
    await ui.click("media-card");
  };

  it("renders only distinct same-domain targets and navigates between canonical entries", async () => {
    ui.rpc.mockImplementation((method, request) => {
      if (method === "GetLayout") return layout;
      if (method !== get) return;
      if (request.canonicalMediaId === "After") {
        return {
          media: sequel,
          relations: [relation(original, "RELATION_TYPE_PREQUEL")],
        };
      }
      return {
        media: original,
        relations: [
          edge,
          edge,
          relation(original, "RELATION_TYPE_PARENT"),
          {},
          {
            ...edge,
            target: { canonicalId: "Ignored", domain: "MEDIA_DOMAIN_MOVIE" },
          },
          relation(anime("Extra"), "RELATION_TYPE_SIDE_STORY"),
          relation(anime("New"), "RELATION_TYPE_SPIN_OFF"),
        ],
      };
    });
    await details();
    const labels = () =>
      ui
        .all('[data-testid="media-relation"]')
        .map((el) => el.getAttribute("aria-label"));
    expect(labels()).toEqual([
      "Sequel: After",
      "Side Story: Extra",
      "Spin-off: New",
    ]);
    await ui.click("media-relation");
    expect(labels()).toEqual(["Prequel: Before"]);
    expect(ui.find(".detail-title")?.textContent).toBe("After");
    await ui.click("media-relation");
    expect(ui.find(".detail-title")?.textContent).toBe("Before");
    expect(ui.calls(get)).toEqual(
      ["Before", "After", "Before"].map((canonicalMediaId) => ({
        profileId: first.profileId,
        canonicalMediaId,
      })),
    );
  });

  it("does not play or edit a mismatched target and offers a retry", async () => {
    let recovering = false;
    ui.rpc.mockImplementation((method, request) => {
      if (method === "GetLayout") return layout;
      if (method !== get) return;
      if (request.canonicalMediaId === "Before")
        return { media: original, relations: [edge] };
      return { media: recovering ? sequel : original };
    });
    await details();
    await ui.click("media-relation");
    expect(ui.text()).toContain("Couldn't load this title");
    expect(ui.field("detail-edit-button")).toBeNull();
    expect(
      ui
        .calls("ResolvePlayback")
        .some((req) => req.canonicalMediaId === "After"),
    ).toBe(false);
    recovering = true;
    await ui.click(ui.find('[role="alert"] button')!);
    expect(ui.field("detail-edit-button")).toBeTruthy();
    expect(ui.find(".detail-title")?.textContent).toBe("After");
  });

  it("discards a late relation response after changing profiles", async () => {
    const gate = deferred();
    ui.rpc.mockImplementation((method, request) => {
      if (method === "GetLayout" && request.profileId === first.profileId)
        return layout;
      if (method !== get) return;
      if (request.canonicalMediaId === "Before")
        return { media: original, relations: [edge] };
      return gate.promise;
    });
    await details();
    await ui.click("media-relation");
    await ui.switchProfile(second.profileId);
    await act(async () => gate.resolve({ media: sequel }));
    expect(ui.text()).not.toContain("After");
    expect(ui.field("media-relation")).toBeNull();
    expect(ui.field("library-save-button")).toBeNull();
  });

  it("updates and removes the current entry after resolving its own field conflicts", async () => {
    const conflict = {
      media: original.ref,
      profileId: first.profileId,
      fieldName: "progressCount",
      localValue: "1",
      remoteValue: "3",
    };
    const entry = {
      profileId: first.profileId,
      media: original.ref,
      progressCount: 1,
    };
    ui.rpc.mockImplementation((method, body) => {
      if (method === "GetLayout") return layout;
      if (method === get)
        return { media: { ...original, profileEntry: entry } };
      if (method === "ListSyncConflicts")
        return {
          conflicts: [
            { ...conflict, conflictId: "wrong", media: sequel.ref },
            { ...conflict, conflictId: "review" },
            { ...conflict, conflictId: "remove", fieldName: "deleted" },
          ],
        };
      if (method === "ResolveSyncConflict" && body.conflictId === "review") {
        return { entry: { ...entry, progressCount: 3 } };
      }
    });
    await details();
    await ui.click("media-conflict-banner");
    const remote = () =>
      ui
        .all('[role="dialog"][aria-label="Sync conflicts"] button')
        .find((button) => button.textContent === "Use Tracker")!;
    await ui.click(remote());
    await ui.click(ui.find('[aria-label="Close conflicts drawer"]')!);
    await ui.click("detail-edit-button");
    expect(ui.field("library-progress-input").value).toBe("3");
    await ui.click(ui.find('[aria-label="Close"]')!);
    await ui.click("media-conflict-banner");
    await ui.click(remote());
    await ui.click(ui.find('[aria-label="Close conflicts drawer"]')!);
    await ui.click("detail-edit-button");
    expect(ui.field("library-delete-button")).toBeNull();
    expect(ui.all('[data-testid="media-conflict-banner"]')).toHaveLength(0);
  });
});
