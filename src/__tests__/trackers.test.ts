// @vitest-environment happy-dom
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  authorizeTracker,
  takeTrackerReturn,
  trackerRedirectUri,
} from "../api/trackerOAuth.ts";
import { browser, deferred, first, second } from "./browser.tsx";

const names = ["anilist", "simkl", "trakt", "mal"];
const providers = names.map((name) => ({
  pluginId: `library_${name}`,
  displayName: name,
}));
const scope = { ...second, serverBaseUrl: "", pluginId: "library_mal" };
const callback = "/auth/tracker/callback";
const complete = "CompleteProfileTrackerOAuth";
const start = "StartProfileTrackerOAuth";
const sync = "TriggerLibrarySync";

function consent(state: string) {
  const url = new URL("https://provider.example/authorize");
  url.searchParams.set("state", state);
  url.searchParams.set("redirect_uri", trackerRedirectUri());
  return { state, authorizationUrl: url.href };
}

function returnToApp(state: string, query = "code=test") {
  window.history.replaceState(null, "", `${callback}?state=${state}&${query}`);
}

describe("Profile tracker authorization", () => {
  const ui = browser();
  beforeEach(() => {
    ui.account.availableTrackers = providers;
    vi.spyOn(window.location, "assign").mockImplementation(() => {});
  });

  it.each(names)(
    "offers %s only when advertised and binds the chosen profile to consent",
    async (name) => {
      const pluginId = `library_${name}`;
      ui.rpc.mockImplementation((method) =>
        method === start ? consent(name) : undefined,
      );
      await ui.open();
      await ui.openSettingsTab("Trackers & Sync");
      await ui.switchProfile(second.profileId);
      await ui.openSettingsTab("Trackers & Sync");
      expect(ui.all('[aria-label="Tracker"] option')).toHaveLength(4);
      await ui.select("tracker-plugin-input", pluginId);
      await ui.click("link-tracker-button");
      expect(ui.calls(start)).toEqual([
        {
          pluginId,
          profileId: second.profileId,
          redirectUri: window.location.origin + callback,
        },
      ]);
      expect(window.location.assign).toHaveBeenCalledTimes(1);
      returnToApp(name);
      expect(takeTrackerReturn()).toMatchObject({
        pending: {
          pluginId,
          profileId: second.profileId,
          userId: second.userId,
        },
      });
      returnToApp(name);
      expect(takeTrackerReturn()).toHaveProperty("message");
    },
  );

  it("restores the initiating profile once under StrictMode and syncs only the linked provider", async () => {
    authorizeTracker(
      { ...scope, pluginId: "library_anilist" },
      consent("earlier"),
    );
    authorizeTracker(scope, consent("later"));
    returnToApp("later");
    const link = { pluginId: scope.pluginId, accountHandle: "Example" };
    ui.rpc.mockImplementation((method) => {
      if (method === complete) {
        ui.account.profiles = [first, { ...second, trackerLinks: [link] }];
        return { link };
      }
      if (method === sync) return { importedEntries: 3 };
    });
    await ui.open();
    expect(window.location.pathname + window.location.search).toBe("/");
    expect(ui.calls(complete)).toEqual([
      {
        pluginId: scope.pluginId,
        profileId: second.profileId,
        code: "test",
        state: "later",
        redirectUri: window.location.origin + callback,
      },
    ]);
    expect(ui.calls(sync)).toEqual([
      {
        pluginId: scope.pluginId,
        profileId: second.profileId,
        pullRemote: true,
        pushLocal: true,
      },
    ]);
    expect(ui.field("tracker-link").textContent).toContain("Example");
    expect(ui.field("tracker-oauth-status").textContent).toContain(
      "3 imported",
    );
    await ui.openSettingsTab("Profiles");
    expect(ui.all('[data-testid="profile-row"]')[1]?.textContent).toContain("Active");
    await ui.switchProfile(first.profileId);
    expect(ui.text()).not.toContain("Example");
    returnToApp("earlier");
    expect(takeTrackerReturn()).toMatchObject({
      pending: { pluginId: "library_anilist" },
    });
  });

  it.each(["account", "profile", "provider", "server", "expired"])(
    "rejects a changed %s binding",
    async (change) => {
      authorizeTracker(scope, consent("initial"));
      if (change === "account") {
        ui.account.userId = "another";
        ui.account.profiles = [{ ...second, userId: "another" }];
      }
      if (change === "profile") ui.account.profiles = [first];
      if (change === "provider") ui.account.availableTrackers = [];
      if (change === "server")
        localStorage.setItem("suyori_public_api_url", "https://other.example");
      if (change === "expired")
        vi.spyOn(Date, "now").mockReturnValue(Date.now() + 16 * 60_000);
      returnToApp("initial");
      await ui.open();
      expect(ui.calls(complete)).toHaveLength(0);
      expect(ui.calls(sync)).toHaveLength(0);
      expect(ui.field("tracker-oauth-status")).toBeTruthy();
      expect(window.location.search).toBe("");
    },
  );

  it.each([
    ["mismatch", "code=test"],
    ["expected", "error=denied&error_description=sensitive"],
    ["expected", "code=test&state=duplicate"],
    ["expected", "code=test&code=duplicate"],
    ["expected", "code="],
  ])(
    "rejects invalid or declined returns without disclosing parameters",
    async (state, query) => {
      authorizeTracker(scope, consent("expected"));
      returnToApp(state, query);
      await ui.open();
      expect(ui.calls(complete)).toHaveLength(0);
      expect(ui.field("tracker-oauth-status")).toBeTruthy();
      expect(ui.text()).not.toContain("sensitive");
      if (query.startsWith("error=")) {
        await ui.openSettingsTab("Profiles");
        expect(ui.all('[data-testid="profile-row"]')[1]?.textContent).toContain("Active");
      }
      expect(window.location.search).toBe("");
    },
  );

  it("requires a restored session without forwarding tracker credentials into sign-in", async () => {
    authorizeTracker(scope, consent("pending"));
    returnToApp("pending");
    ui.rpc.mockImplementation((method) =>
      method === "GetCurrentUser" ? {} : undefined,
    );
    await ui.open();
    expect(ui.calls(complete)).toHaveLength(0);
    expect(ui.calls("FinishLogin")).toHaveLength(0);
    expect(window.location.search).toBe("");
    expect(ui.text()).toContain("Your session expired");
  });

  it("ignores late exchanges when the viewer switches profiles before completion", async () => {
    authorizeTracker(scope, consent("pending"));
    returnToApp("pending");
    const gate = deferred();
    ui.rpc.mockImplementation((method) =>
      method === complete ? gate.promise : undefined,
    );
    await ui.open();
    await ui.openSettingsTab("Profiles");
    expect(ui.all('[data-testid="profile-row"]')[1]?.textContent).toContain("Active");
    await ui.switchProfile(first.profileId);
    await act(async () => gate.resolve({ link: { pluginId: scope.pluginId } }));
    expect(ui.calls(sync)).toHaveLength(0);
    await ui.openSettingsTab("Profiles");
    expect(ui.all('[data-testid="profile-row"]')[0]?.textContent).toContain("Active");
    expect(ui.field("tracker-oauth-status")).toBeNull();
  });

  it("does not discard an existing link if unlinking fails", async () => {
    ui.account.profiles = [
      {
        ...first,
        trackerLinks: [{ pluginId: scope.pluginId, accountHandle: "Member" }],
      },
    ];
    ui.rpc.mockImplementation((method) => {
      if (method === "UnlinkProfileTracker") throw new Error("sensitive");
    });
    await ui.open();
    await ui.openSettingsTab("Trackers & Sync");
    expect(ui.all('[aria-label="Tracker"] option')).toHaveLength(3);
    await ui.click(ui.find('[data-testid="tracker-link"] button')!);
    expect(ui.text()).not.toContain("sensitive");
    expect(ui.text()).toContain("Could not disconnect");
    expect(ui.field("tracker-link")).toBeTruthy();
  });

  it("leaves the sign-in callback untouched", async () => {
    authorizeTracker(scope, consent("shared"));
    window.history.replaceState(null, "", "/?state=shared&code=test");
    await ui.open();
    expect(ui.calls(complete)).toHaveLength(0);
    expect(window.location.search).toContain("state=shared");
  });

  it("never navigates on a stale consent response after profile switch", async () => {
    const gate = deferred();
    ui.rpc.mockImplementation((method) =>
      method === start ? gate.promise : undefined,
    );
    await ui.open();
    await ui.openSettingsTab("Trackers & Sync");
    await ui.click("link-tracker-button");
    await ui.switchProfile(second.profileId);
    await act(async () => {
      gate.resolve(consent("late"));
    });
    expect(window.location.assign).not.toHaveBeenCalled();
  });

  it("does not navigate to an invalid authorization response", async () => {
    ui.rpc.mockImplementation((method) =>
      method === start
        ? {
            authorizationUrl: "https://provider.example/?state=mismatch",
            state: "expected",
          }
        : undefined,
    );
    await ui.open();
    await ui.openSettingsTab("Trackers & Sync");
    await ui.click("link-tracker-button");
    expect(window.location.assign).not.toHaveBeenCalled();
    expect(ui.text()).toContain("Could not start");
  });

  it.each([complete, sync])(
    "handles failure in %s without reflecting provider errors",
    async (failure) => {
      authorizeTracker(scope, consent("pending"));
      returnToApp("pending");
      ui.rpc.mockImplementation((method) => {
        if (method === failure) throw new Error("sensitive");
        if (method === complete) return { link: { pluginId: scope.pluginId } };
      });
      await ui.open();
      expect(ui.text()).not.toContain("sensitive");
      expect(ui.text()).toContain(
        failure === sync ? "Initial sync failed" : "Could not link",
      );
      expect(ui.calls(sync)).toHaveLength(failure === sync ? 1 : 0);
    },
  );

  it("leaves managed links alone, unlinks one account and preserves the other", async () => {
    ui.account.availableTrackers = [];
    ui.account.profiles = [
      {
        ...first,
        trackerLinks: [
          {
            pluginId: "library_anilist",
            accountHandle: "Managed",
            declarativelyManaged: true,
          },
          { pluginId: "library_trakt", accountHandle: "Editable" },
        ],
      },
    ];
    await ui.open();
    await ui.openSettingsTab("Trackers & Sync");
    expect(ui.field("tracker-plugin-input")).toBeNull();
    expect(ui.all('[data-testid="tracker-link"] button')).toHaveLength(1);
    await ui.click(ui.find('[data-plugin-id="library_trakt"] button')!);
    expect(ui.calls("UnlinkProfileTracker")).toEqual([
      { profileId: first.profileId, pluginId: "library_trakt" },
    ]);
    expect(ui.text()).toContain("Managed");
    expect(ui.text()).not.toContain("Editable");
  });
});
