// @vitest-environment happy-dom
import { act } from "react";
import { describe, expect, it } from "vitest";
import type { SyncConflict } from "../api/types.ts";
import { browser, deferred, first, second } from "./browser.tsx";

const list = "ListSyncConflicts";
const resolve = "ResolveSyncConflict";
const sync = "TriggerLibrarySync";
const media = {
  canonicalId: "episode-group",
  domain: "MEDIA_DOMAIN_ANIME",
} as const;
const conflict: SyncConflict = {
  conflictId: "one",
  media,
  profileId: first.profileId,
  pluginId: "library_custom",
  pluginDisplayName: "Remote Tracker",
  fieldName: "notes",
  localValue: "Under review",
  remoteValue: "Ready",
};
const entry = { media, profileId: first.profileId };

describe("Library sync conflict review", () => {
  const ui = browser();
  const row = '[data-testid="sync-conflict-item"]';
  const action = (label: string) =>
    ui.all(`${row} button`).find((item) => item.textContent === label)!;
  const review = async () => {
    await ui.open();
    await ui.openSettingsTab("Trackers & Sync");
  };

  it.each([
    ["Keep mine", "CONFLICT_POLICY_PREFER_LOCAL"],
    ["Use Remote Tracker", "CONFLICT_POLICY_PREFER_REMOTE"],
    ["Merge", "CONFLICT_POLICY_NON_REGRESSIVE_MERGE"],
  ])(
    "applies %s with the selected policy to this profile and conflict only",
    async (name, policy) => {
      ui.rpc.mockImplementation((method, body) => {
        if (method === resolve) return { entry };
        if (method !== list) return;
        const page = body.page as { pageToken?: string };
        if (page.pageToken)
          return { conflicts: [{ ...conflict, conflictId: "two" }] };
        return {
          conflicts: [
            { ...conflict, profileId: second.profileId, conflictId: "foreign" },
            conflict,
          ],
          page: { nextPageToken: "next" },
        };
      });
      await review();
      expect(ui.all(row)).toHaveLength(2);
      expect(ui.text()).toContain(conflict.localValue);
      expect(ui.text()).toContain(conflict.remoteValue);
      expect(ui.calls(list)).toContainEqual({
        profileId: first.profileId,
        page: { pageSize: 50, pageToken: "next" },
      });
      await ui.click(action(name));
      expect(ui.calls(resolve)).toEqual([
        { profileId: first.profileId, conflictId: "one", resolution: policy },
      ]);
      expect(ui.all(row)).toHaveLength(1);
      expect(ui.field("sync-conflict-item").dataset.conflictId).toBe("two");
    },
  );

  it("reloads conflicts after sync, retains failed decisions and accepts a deletion", async () => {
    let synced = false;
    let failed = false;
    ui.rpc.mockImplementation((method) => {
      if (method === sync) {
        synced = true;
        return { openConflicts: 1 };
      }
      if (method === list) return { conflicts: synced ? [conflict] : [] };
      if (method === resolve && !failed) {
        failed = true;
        throw new Error("unexpected detail");
      }
    });
    await review();
    expect(ui.field("no-conflicts-message")).toBeTruthy();
    await ui.click("sync-now-button");
    expect(ui.calls(sync)).toEqual([
      { profileId: first.profileId, pullRemote: true, pushLocal: true },
    ]);
    await ui.click(action("Use Remote Tracker"));
    expect(ui.text()).toContain("Could not resolve");
    expect(ui.text()).not.toContain("unexpected detail");
    await ui.click(action("Use Remote Tracker"));
    expect(ui.field("no-conflicts-message")).toBeTruthy();
  });

  it("never treats a failed read as an empty conflict list", async () => {
    let offline = true;
    ui.rpc.mockImplementation((method) => {
      if (method === list && offline) throw new Error("interrupted");
    });
    await review();
    expect(ui.field("no-conflicts-message")).toBeNull();
    expect(ui.text()).toContain("Could not load");
    offline = false;
    await ui.click(ui.find('[role="alert"] button')!);
    expect(ui.field("no-conflicts-message")).toBeTruthy();
  });

  it("disables duplicate decisions and discards an old profile's in-flight response", async () => {
    const gate = deferred();
    ui.rpc.mockImplementation((method, body) => {
      if (method === list && body.profileId === first.profileId)
        return { conflicts: [conflict] };
      if (method === resolve) return gate.promise;
    });
    await review();
    await ui.click(action("Keep mine"));
    expect(action("Merge").hasAttribute("disabled")).toBe(true);
    await ui.switchProfile(second.profileId);
    await act(async () => gate.resolve({ entry }));
    expect(ui.text()).not.toContain("Resolved");
    expect(ui.text()).not.toContain(conflict.localValue);
    expect(ui.calls(resolve)).toHaveLength(1);
  });

  it("rejects an entry belonging to a different profile", async () => {
    ui.rpc.mockImplementation((method) => {
      if (method === list) return { conflicts: [conflict] };
      if (method === resolve)
        return { entry: { ...entry, profileId: second.profileId } };
    });
    await review();
    await ui.click(action("Keep mine"));
    expect(ui.text()).toContain("Could not resolve");
    expect(ui.all(row)).toHaveLength(1);
  });
});
