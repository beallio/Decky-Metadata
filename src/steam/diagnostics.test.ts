import { afterEach, expect, it, vi } from "vitest";

const frontendLog = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => true));
vi.mock("@decky/ui", () => ({ Navigation: {} }));
vi.mock("../backend", () => ({ frontendLog }));
vi.mock("./core", () => ({ steamAppIdForApp: () => 570 }));

import { installNavigationTrace } from "./diagnostics";

const unpatchers: Array<() => void> = [];
afterEach(() => {
  unpatchers.splice(0).forEach((unpatch) => unpatch());
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("limits per-game calls to one line a second for each method, but logs every navigation call", () => {
  vi.useFakeTimers();
  const Apps = { GetPlaytime: vi.fn(), RequestIconDataForApp: vi.fn(), ShowStore: vi.fn() };
  vi.stubGlobal("window", { SteamClient: { Apps } });
  installNavigationTrace(unpatchers);
  const lines = (method: string) =>
    frontendLog.mock.calls.filter(([, message]) => message === `SteamClient.Apps.${method}`).length;

  for (let appId = 1; appId <= 2600; appId += 1) {
    Apps.GetPlaytime(appId);
    Apps.RequestIconDataForApp(appId);
  }
  Apps.ShowStore(1);
  Apps.ShowStore(2);
  expect([lines("GetPlaytime"), lines("RequestIconDataForApp"), lines("ShowStore")]).toEqual([1, 1, 2]);

  vi.advanceTimersByTime(1000);
  Apps.GetPlaytime(1);
  expect(lines("GetPlaytime")).toBe(2);
});
