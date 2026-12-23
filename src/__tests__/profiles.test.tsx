// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../App.tsx";
import type { Profile, UpdateProfileRequest } from "../api/types.ts";
import { viewCache } from "../state/viewCache.ts";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const primary: Profile = {
  userId: "viewer",
  profileId: "first",
  isDefault: true,
  name: "Original",
};
const other: Profile = {
  userId: "viewer",
  profileId: "second",
  name: "Evening",
  playbackPreferences: {
    preferredAudioLanguages: ["ja"],
    preferredSubtitleLanguages: ["en"],
    autoSkipIntro: true,
    autoSkipOutro: false,
    preferOriginalAudio: true,
  },
};

describe("Personal profiles", () => {
  let host: HTMLDivElement;
  let root: Root;
  const mutations =
    vi.fn<
      (rpc: string, body: UpdateProfileRequest) => Response | Promise<Response>
    >();
  const layouts = vi.fn();

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    viewCache.clearAll();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    mutations.mockReset();
    layouts.mockReset();
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  const control = (id: string, parent: Element = host) =>
    parent.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!;
  const rows = () => host.querySelectorAll('[data-testid="profile-row"]');
  const click = (id: string, parent?: Element) =>
    act(async () => control(id, parent).click());

  async function fill(id: string, value: string) {
    const field = host.querySelector<HTMLInputElement | HTMLSelectElement>(
      `[data-testid="${id}"]`,
    )!;
    await act(async () => {
      if (field instanceof HTMLSelectElement) {
        field.value = value;
        field.dispatchEvent(new Event("change", { bubbles: true }));
      } else {
        const setter = Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )!.set!;
        setter.call(field, value);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
  }

  async function open(profiles = [primary], canCreate = true) {
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (init.credentials !== "include")
        throw new Error("Missing credentials");
      const body = JSON.parse(String(init.body));
      const method = url.split("/").at(-1)!;
      switch (method) {
        case "GetCurrentUser":
          return Response.json({
            user: {
              userId: "viewer",
              displayName: "Viewer",
              roles: ["member"],
              canManageMultipleProfiles: canCreate,
            },
          });
        case "ListProfiles":
          return Response.json({ profiles });
        case "GetLayout":
          return Response.json(layouts(body) ?? {});
        case "SearchMedia":
        case "ListSyncConflicts":
        case "ListLibraryEntries":
          return Response.json({});
        default:
          return mutations(method, body);
      }
    });
    await act(async () => root.render(<App />));
    await click("nav-settings");
    const profilesTab = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
      (el) => el.textContent === "Profiles",
    );
    if (profilesTab) await act(async () => profilesTab.click());
  }

  it("creates an owned profile, updates defaults, and deletes the old profile after confirmation", async () => {
    const owned = [primary];
    await open(owned);
    expect(control("profile-selector")).toBeNull();
    expect(control("manage-profiles")).toBeTruthy();
    expect(control("profile-delete")).toBeNull();
    await fill("profile-new-name", "   ");
    expect(control("profile-create").disabled).toBe(true);
    await fill("profile-new-name", "  Evening  ");
    mutations.mockReturnValueOnce(Response.json({ profile: other }));
    await click("profile-create");
    owned.push(other);
    expect(mutations).toHaveBeenCalledWith("CreateProfile", {
      name: "Evening",
    });
    expect(rows()).toHaveLength(2);
    expect(rows()[0]?.textContent).toContain("Active");
    await click("profile-edit", rows()[1]);
    await fill("profile-name", "  Film nights ");
    await fill("profile-domain", "MEDIA_DOMAIN_MOVIE");
    await fill("profile-audio-languages", "ja, , en ");
    await fill("profile-subtitle-languages", " en, fr");
    await click("profile-default");
    const prefs = {
      ...other.playbackPreferences!,
      preferredAudioLanguages: ["ja", "en"],
      preferredSubtitleLanguages: ["en", "fr"],
    };
    const saved: Profile = {
      ...other,
      name: "Film nights",
      defaultDomain: "MEDIA_DOMAIN_MOVIE",
      isDefault: true,
      playbackPreferences: prefs,
    };
    mutations.mockReturnValueOnce(Response.json({ profile: saved }));
    await click("profile-save");
    expect(mutations).toHaveBeenLastCalledWith("UpdateProfile", {
      profileId: "second",
      name: "Film nights",
      defaultDomain: "MEDIA_DOMAIN_MOVIE",
      makeDefault: true,
      playbackPreferences: prefs,
    });
    expect(rows()[1]?.textContent).toContain("Film nights");
    expect(control("profile-delete", rows()[1])).toBeNull();
    expect(rows()[0]?.textContent).not.toContain("Default");
    await click("profile-delete", rows()[0]);
    expect(mutations).toHaveBeenCalledTimes(2);
    mutations.mockImplementationOnce(() => {
      owned.splice(0, owned.length, saved);
      return Response.json({});
    });
    await click("profile-delete-confirm");
    expect(mutations).toHaveBeenLastCalledWith("DeleteProfile", {
      profileId: "first",
    });
    const reopenProfilesTab = Array.from(
      host.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
    ).find((el) => el.textContent === "Profiles");
    if (reopenProfilesTab) await act(async () => reopenProfilesTab.click());
    expect(rows()).toHaveLength(1);
    expect(control("profile-selector")).toBeNull();
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[aria-label="Close"]')?.click(),
    );
    expect(layouts).toHaveBeenLastCalledWith(
      expect.objectContaining({
        profileId: "second",
        placement: "movies_home",
      }),
    );
  });

  it("rejects a foreign profile in a list or reply and keeps local state after denied deletion", async () => {
    const foreign = {
      ...other,
      userId: "stranger",
      profileId: "third",
      name: "Not mine",
    };
    await open([primary, other, foreign]);
    expect(rows()).toHaveLength(2);
    expect(host.textContent).not.toContain(foreign.name);
    await fill("profile-new-name", "new");
    mutations.mockReturnValueOnce(Response.json({ profile: foreign }));
    await click("profile-create");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "Could not save",
    );
    expect(host.textContent).not.toContain(foreign.name);
    await click("profile-delete", rows()[1]);
    mutations.mockReturnValueOnce(
      Response.json(
        { code: "permission_denied", message: "internal details" },
        { status: 403 },
      ),
    );
    await click("profile-delete-confirm");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "cannot make",
    );
    expect(host.textContent).not.toContain("internal details");
    expect(rows()).toHaveLength(2);
  });

  it("switches profiles without inheriting the previous profile’s media or pending detail response", async () => {
    let complete!: (response: Response) => void;
    const detail = new Promise<Response>((resolve) => {
      complete = resolve;
    });
    mutations.mockImplementationOnce(() => detail);
    layouts.mockReturnValueOnce({
      shelves: [
        {
          shelfId: "start",
          items: [
            {
              ref: { canonicalId: "media", domain: "MEDIA_DOMAIN_ANIME" },
              metadata: {
                titles: [{ language: "en", value: "First viewer's title" }],
              },
            },
          ],
        },
      ],
    });
    await open([primary, { ...other, defaultDomain: "MEDIA_DOMAIN_ANIME" }]);
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[aria-label="Close"]')?.click(),
    );
    await click("nav-browse");
    await click("media-card");
    expect(host.querySelector(".detail-title")?.textContent).toBe(
      "First viewer's title",
    );
    await click("rail-avatar");
    const evening = Array.from(
      host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ).find((el) => el.textContent === "Evening")!;
    await act(async () => evening.click());
    await act(async () =>
      complete(Response.json({ media: { ref: { canonicalId: "media" } } })),
    );
    expect(host.querySelector(".detail-title")).toBeNull();
    expect(host.textContent).not.toContain("First viewer's title");
    expect(layouts).toHaveBeenLastCalledWith(
      expect.objectContaining({ profileId: "second", placement: "anime_home" }),
    );
    expect(mutations).toHaveBeenCalledTimes(1);
  });

  it("keeps single-profile settings usable and clears the domain and omitted ProtoJSON defaults safely", async () => {
    await open(
      [
        {
          ...primary,
          defaultDomain: "MEDIA_DOMAIN_SHOW",
          playbackPreferences: {} as Profile["playbackPreferences"],
        },
      ],
      false,
    );
    expect(control("profile-selector")).toBeNull();
    expect(control("profile-create")).toBeNull();
    await click("profile-edit");
    expect(control("profile-default").disabled).toBe(true);
    await fill("profile-domain", "MEDIA_DOMAIN_UNSPECIFIED");
    mutations.mockReturnValueOnce(Response.json({ profile: primary }));
    await click("profile-save");
    expect(mutations).toHaveBeenCalledWith("UpdateProfile", {
      profileId: "first",
      name: "Original",
      defaultDomain: "MEDIA_DOMAIN_UNSPECIFIED",
      makeDefault: false,
      playbackPreferences: {
        preferredAudioLanguages: [],
        preferredSubtitleLanguages: [],
        autoSkipIntro: false,
        autoSkipOutro: false,
        preferOriginalAudio: false,
      },
    });
  });
});
