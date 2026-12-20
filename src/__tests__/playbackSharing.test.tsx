// @vitest-environment happy-dom
import { act } from "react";
import { beforeEach, describe, expect, it } from "vitest";
import type { PlaybackPreferences, Profile } from "../api/types.ts";
import { browser, deferred, first, second } from "./browser.tsx";

const prefs: PlaybackPreferences = {
  preferredAudioLanguages: ["ja", "de"],
  preferredSubtitleLanguages: ["fr"],
  preferOriginalAudio: true,
  autoSkipIntro: true,
  autoSkipOutro: false,
};

const day: Profile = {
  ...first,
  availablePresencePluginIds: [
    "presence_discord",
    "presence_discord",
    "other",
    "",
    "bad id",
  ],
  playbackPreferences: prefs,
};
const night: Profile = {
  ...second,
  availablePresencePluginIds: ["presence_night"],
  playbackPreferences: { ...prefs, presencePluginId: "presence_night" },
};

describe("Playback sharing consent", () => {
  const ui = browser();
  const destination = () => ui.field("profile-presence");
  const submit = () => ui.click("profile-presence-save");
  const choose = (id: string) => ui.select("profile-presence", id);
  const writes = () => ui.calls("UpdatePlaybackPreferences");
  const open = async () => {
    await ui.open();
    await ui.click("nav-settings");
  };

  beforeEach(() => {
    ui.account.profiles = [day, night];
    ui.rpc.mockImplementation((method, body) => {
      if (method !== "UpdatePlaybackPreferences" && method !== "UpdateProfile")
        return;
      const index = ui.account.profiles.findIndex(
        (p) => p.profileId === body.profileId,
      );
      if (index < 0) throw new Error("Unknown profile");
      const profile = {
        ...ui.account.profiles[index]!,
        playbackPreferences: (body.preferences ??
          body.playbackPreferences) as PlaybackPreferences,
      };
      ui.account.profiles[index] = profile;
      return { profile };
    });
  });

  it("offers only the active profile's choices and requires separate explicit consent", async () => {
    await open();
    expect(destination().value).toBe("");
    expect(ui.field("profile-presence-save").disabled).toBe(true);
    expect(ui.field("profile-presence-status").textContent).toBe("Off");
    expect(
      ui
        .all('[data-testid="profile-presence"] option')
        .map((o) => o.getAttribute("value")),
    ).toEqual(["", "presence_discord", "other"]);
    expect(ui.text()).toContain("People who can see your activity");
    await choose("presence_discord");
    expect(writes()).toHaveLength(0);
    await ui.click("profile-save");
    expect(writes()).toEqual([
      { profileId: day.profileId, preferences: prefs },
    ]);
    expect(ui.field("profile-presence-status").textContent).toBe("Off");
    await choose("presence_discord");
    await submit();
    expect(writes().at(-1)).toEqual({
      profileId: day.profileId,
      preferences: { ...prefs, presencePluginId: "presence_discord" },
    });
    expect(ui.field("profile-presence-status").textContent).toBe("On");
    expect(destination().value).toBe("presence_discord");
    await choose("");
    await submit();
    expect(writes().at(-1)).toEqual({
      profileId: day.profileId,
      preferences: { ...prefs, presencePluginId: "" },
    });
    expect(ui.field("profile-presence-status").textContent).toBe("Off");
    expect(ui.account.profiles[1]).toEqual(night);
  });

  it("lets owners turn off a destination that disappeared without enabling it elsewhere", async () => {
    ui.account.profiles = [day, { ...night, availablePresencePluginIds: [] }];
    await open();
    await ui.select("profile-selector", night.profileId);
    expect(ui.text()).toContain("Your saved destination is unavailable");
    expect(
      ui.find('[data-testid="profile-presence"] option[disabled]'),
    ).toBeTruthy();
    await choose("");
    await submit();
    expect(writes()).toEqual([
      {
        profileId: night.profileId,
        preferences: { ...prefs, presencePluginId: "" },
      },
    ]);
    expect(ui.find('[data-testid="profile-presence"]')).toBeNull();
    await ui.select("profile-selector", day.profileId);
    expect(destination().value).toBe("");
  });

  it("preserves newly saved audio settings while changing consent and retains any unsaved edits", async () => {
    await open();
    await ui.select("profile-audio-languages", "ko, en");
    ui.account.profiles[0] = {
      ...day,
      playbackPreferences: { ...prefs, preferredSubtitleLanguages: ["it"] },
    };
    await choose("other");
    await submit();
    expect(writes()).toEqual([
      {
        profileId: day.profileId,
        preferences: {
          ...prefs,
          preferredSubtitleLanguages: ["it"],
          presencePluginId: "other",
        },
      },
    ]);
    expect(ui.field("profile-audio-languages").value).toBe("ko, en");
    expect(ui.field("profile-subtitle-languages").value).toBe("it");
    await ui.click("profile-save");
    expect(writes().at(-1)).toEqual({
      profileId: day.profileId,
      preferences: {
        ...prefs,
        preferredAudioLanguages: ["ko", "en"],
        preferredSubtitleLanguages: ["it"],
        presencePluginId: "other",
      },
    });
  });

  it("editing another profile cannot copy the active choice or restore a revoked one", async () => {
    await open();
    await choose("other");
    await ui.click(ui.all('[data-testid="profile-edit"]')[1]!);
    expect(ui.find('[data-testid="profile-presence"]')).toBeNull();
    await ui.click("profile-save");
    expect(ui.calls("UpdateProfile")[0]?.playbackPreferences).toEqual(
      night.playbackPreferences,
    );
    await ui.select("profile-selector", night.profileId);
    ui.account.profiles[1] = { ...night, playbackPreferences: prefs };
    await ui.click("profile-save");
    expect(writes().at(-1)).toEqual({
      profileId: night.profileId,
      preferences: prefs,
    });
    expect(destination().value).toBe("");
  });

  it("does not send a changed choice when the destination disappears before saving", async () => {
    await open();
    await choose("other");
    ui.account.profiles[0] = {
      ...day,
      availablePresencePluginIds: ["presence_discord"],
    };
    await submit();
    expect(writes()).toHaveLength(0);
    expect(destination().value).toBe("");
    expect(ui.text()).toContain("Your sharing options changed");
  });

  it("does not send a changed choice when another tab just changed consent", async () => {
    await open();
    await choose("other");
    ui.account.profiles[0] = {
      ...day,
      playbackPreferences: { ...prefs, presencePluginId: "presence_discord" },
    };
    await submit();
    expect(writes()).toHaveLength(0);
    expect(destination().value).toBe("presence_discord");
    expect(ui.text()).toContain("Your sharing options changed");
  });

  it("keeps the saved choice and sends nothing after an unavailable or foreign refresh", async () => {
    await open();
    await ui.select("profile-selector", night.profileId);
    for (const fresh of [
      new Response('{"code":"unavailable","message":"private diagnostic"}', {
        status: 503,
      }),
      { profiles: [{ ...night, userId: "foreign" }] },
      { profiles: [day] },
    ]) {
      ui.rpc.mockImplementationOnce(() => fresh);
      await choose("");
      await submit();
      expect(writes()).toHaveLength(0);
      expect(destination().value).toBe("presence_night");
      expect(ui.text()).toContain("No changes were sent");
      expect(ui.text()).not.toContain("private diagnostic");
    }
  });

  it("rejects foreign replies and mismatched consent without showing upstream diagnostics", async () => {
    await open();
    for (const result of [
      {
        profile: {
          ...day,
          userId: "someone-else",
          playbackPreferences: { ...prefs, presencePluginId: "other" },
        },
      },
      {
        profile: {
          ...day,
          profileId: night.profileId,
          playbackPreferences: { ...prefs, presencePluginId: "other" },
        },
      },
      { profile: day },
      new Response('{"code":"unavailable","message":"private diagnostic"}', {
        status: 503,
      }),
    ]) {
      ui.rpc
        .mockImplementationOnce(() => ({ profiles: [day] }))
        .mockImplementationOnce(() => result);
      await choose("other");
      await submit();
      expect(destination().value).toBe("");
      expect(ui.text()).toContain(
        "Could not confirm your playback sharing choice",
      );
      expect(ui.text()).not.toContain("private diagnostic");
    }
  });

  it("cancels a stale read when the viewer changes before sharing", async () => {
    await open();
    const read = deferred();
    ui.rpc.mockImplementationOnce(() => read.promise);
    await choose("other");
    await submit();
    expect(destination().disabled).toBe(true);
    await ui.select("profile-selector", night.profileId);
    await act(async () => read.resolve({ profiles: [day, night] }));
    expect(writes()).toHaveLength(0);
    expect(destination().value).toBe("presence_night");
  });

  it("refreshes consent when returning after an interrupted save reached the server", async () => {
    await open();
    const reply = deferred();
    ui.rpc
      .mockImplementationOnce(() => ({ profiles: [day] }))
      .mockImplementationOnce(() => reply.promise);
    await choose("other");
    await submit();
    await ui.select("profile-selector", night.profileId);
    ui.account.profiles[0] = {
      ...day,
      playbackPreferences: { ...prefs, presencePluginId: "other" },
    };
    await ui.select("profile-selector", day.profileId);
    expect(destination().value).toBe("other");
    await act(async () => reply.resolve({ profile: day }));
    expect(destination().value).toBe("other");
    expect(ui.text()).not.toContain("Playback sharing updated.");
  });

  it("ignores a late save after switching away and back to the original profile", async () => {
    await open();
    const reply = deferred();
    ui.rpc
      .mockImplementationOnce(() => ({ profiles: [day] }))
      .mockImplementationOnce(() => reply.promise);
    await choose("other");
    await submit();
    expect(writes()).toHaveLength(1);
    await ui.select("profile-selector", night.profileId);
    expect(destination().value).toBe("presence_night");
    await ui.select("profile-selector", day.profileId);
    await act(async () =>
      reply.resolve({
        profile: {
          ...day,
          playbackPreferences: { ...prefs, presencePluginId: "other" },
        },
      }),
    );
    expect(destination().value).toBe("");
    expect(ui.text()).not.toContain("Playback sharing updated.");
  });
});
