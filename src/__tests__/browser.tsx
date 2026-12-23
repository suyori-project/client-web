import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, vi } from "vitest";
import { App } from "../App.tsx";
import type { Profile, TrackerProvider } from "../api/types.ts";
import { viewCache } from "../state/viewCache.ts";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

export const first: Profile = {
  userId: "viewer",
  profileId: "day",
  name: "Day",
  isDefault: true,
};
export const second: Profile = {
  userId: "viewer",
  profileId: "night",
  name: "Night",
};

type Rpc = (method: string, body: Record<string, unknown>) => unknown;

export function deferred() {
  let resolve!: (value: unknown) => void;
  const promise = new Promise<unknown>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

// Exercise session restoration, viewer changes and real Connect request encoding.
export function browser() {
  let host: HTMLDivElement;
  let root: Root;
  const rpc = vi.fn<Rpc>();
  const account = {
    userId: first.userId,
    profiles: [first, second],
    availableTrackers: [] as TrackerProvider[],
  };
  beforeEach(() => {
    window.history.replaceState(null, "", "/");
    localStorage.clear();
    sessionStorage.clear();
    viewCache.clearAll();
    account.userId = first.userId;
    account.profiles = [first, second];
    account.availableTrackers = [];
    rpc.mockReset();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (init.credentials !== "include")
        throw new Error("Missing credentials");
      const method = url.split("/").at(-1)!;
      const result = await rpc(method, JSON.parse(String(init.body)));
      if (result instanceof Response) return result;
      if (result !== undefined) return Response.json(result);
      if (method === "GetCurrentUser") {
        return Response.json({
          user: { userId: account.userId, displayName: "Viewer" },
        });
      }
      if (method === "ListProfiles") {
        const { profiles, availableTrackers } = account;
        return Response.json({ profiles, availableTrackers });
      }
      return Response.json({});
    });
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    viewCache.clearAll();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    sessionStorage.clear();
    window.history.replaceState(null, "", "/");
  });

  const find = (selector: string) =>
    host.querySelector<HTMLButtonElement>(selector);
  const field = (id: string) => find(`[data-testid="${id}"]`)!;
  const click = (element: string | HTMLElement) =>
    act(async () =>
      (typeof element === "string" ? field(element) : element).click(),
    );

  async function fill(selector: string, value: string) {
    const element = host.querySelector<HTMLInputElement | HTMLSelectElement>(
      selector,
    )!;
    await act(async () => {
      if (element instanceof HTMLSelectElement) {
        element.value = value;
        element.dispatchEvent(new Event("change", { bubbles: true }));
      } else {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )!.set!.call(element, value);
        element.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
  }

  const open = async () => {
    await act(async () =>
      root.render(
        <StrictMode>
          <App />
        </StrictMode>,
      ),
    );
  };
  const calls = (method: string) =>
    rpc.mock.calls.filter(([name]) => name === method).map(([, body]) => body);
  const select = (id: string, value: string) =>
    fill(`[data-testid="${id}"]`, value);
  const all = (selector: string) =>
    Array.from(host.querySelectorAll<HTMLElement>(selector));
  const openSettingsTab = async (label: "Playback" | "Profiles" | "Trackers & Sync") => {
    if (!find('[role="dialog"][aria-label="Settings"]')) {
      await click("nav-settings");
    }
    const tab = all('[role="dialog"][aria-label="Settings"] [role="tab"]').find(
      (el) => el.textContent === label,
    );
    if (tab) await click(tab);
  };
  const switchProfile = async (profileId: string) => {
    const inline = find('[data-testid="profile-selector"]');
    if (inline) {
      await select("profile-selector", profileId);
      return;
    }
    const profile = account.profiles.find((p) => p.profileId === profileId);
    await click("rail-avatar");
    const item = all('[role="menuitem"]').find(
      (el) => el.textContent === profile?.name,
    );
    if (item) await click(item);
  };
  return {
    open,
    field,
    find,
    click,
    fill,
    select,
    openSettingsTab,
    switchProfile,
    account,
    rpc,
    calls,
    all,
    text: () => host.textContent,
  };
}
