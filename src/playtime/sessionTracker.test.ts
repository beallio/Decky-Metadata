import { describe, expect, it, vi } from "vitest";
vi.mock("./api", () => ({
  addTime: async () => null,
  setCurrentUser: async () => null,
  clearCurrentUser: async () => null,
  getCurrentUser: async () => null,
}));
vi.mock("../toast", () => ({ toastWarn: () => undefined }));
import { PlaytimeSessionTracker, type SessionRuntime } from "./sessionTracker";
import type { AddTimeRequest } from "./api";

const USER_A = "76561198000000001";
const USER_B = "76561198000000002";

function setup(options: { enabled?: boolean; conflict?: boolean } = {}) {
  let now = 1_000;
  let apps: Array<{ id: string; name: string }> = [];
  let runningListener: ((games: Array<{ id: string; name: string }>) => void) | undefined;
  let loginListener: ((steamId: string | null) => void) | undefined;
  const api = {
    setCurrentUser: vi.fn(async () => null),
    clearCurrentUser: vi.fn(async () => null),
    getCurrentUser: vi.fn(async () => USER_A),
    addTime: vi.fn(async (_payload: AddTimeRequest) => null),
  };
  const runtime: SessionRuntime = {
    getRunningApps: () => apps,
    getCurrentSteamUserId: () => USER_A,
    subscribeRunningApps: (listener) => { runningListener = listener; return () => { runningListener = undefined; }; },
    subscribeLoginState: (listener) => { loginListener = listener; return () => { loginListener = undefined; }; },
    subscribeSuspendResume: () => () => undefined,
  };
  const tracker = new PlaytimeSessionTracker({
    runtime,
    api,
    now: () => now,
    getEnabled: () => options.enabled ?? true,
    hasConflict: () => options.conflict ?? false,
    getReminderInterval: () => -1,
  });
  return {
    tracker,
    api,
    setNow(value: number) { now = value; },
    setApps(next: Array<{ id: string; name: string }>) { apps = next; runningListener?.(next); },
    login(steamId: string | null) { return loginListener?.(steamId); },
  };
}

describe("PlaytimeSessionTracker", () => {
  it.each(["switch", "logout"] as const)("commits an open interval for its original user on %s", async (action) => {
    const harness = setup();
    await harness.tracker.start();
    harness.setApps([{ id: "440", name: "Team Fortress 2" }]);
    harness.setNow(11_000);

    if (action === "switch") await harness.tracker.handleUserChange(USER_B);
    else await harness.tracker.handleUserChange(null);

    expect(harness.api.addTime).toHaveBeenCalledWith(expect.objectContaining({
      steam_user_id: USER_A,
      game_id: "440",
      started_at: 1,
      ended_at: 11,
    }));
    if (action === "switch") expect(harness.api.setCurrentUser).toHaveBeenCalledWith(USER_B);
    else expect(harness.api.clearCurrentUser).toHaveBeenCalledOnce();
    harness.tracker.stop();
  });

  it("includes minutes east of UTC and discards intervals shorter than five seconds", async () => {
    const offset = vi.spyOn(Date.prototype, "getTimezoneOffset").mockReturnValue(420);
    const harness = setup();
    await harness.tracker.start();
    harness.setApps([{ id: "440", name: "Team Fortress 2" }]);
    harness.setNow(5_999);
    await harness.tracker.handleUserChange(USER_B);
    expect(harness.api.addTime).not.toHaveBeenCalled();

    await harness.tracker.handleUserChange(USER_A);
    harness.setApps([{ id: "440", name: "Team Fortress 2" }]);
    harness.setNow(12_000);
    await harness.tracker.handleUserChange(USER_B);
    expect(harness.api.addTime).toHaveBeenCalledWith(expect.objectContaining({
      steam_user_id: USER_A,
      tz_offset_min: -420,
    }));
    offset.mockRestore();
    harness.tracker.stop();
  });

  it.each([{ enabled: false }, { conflict: true }])("records nothing while disabled or conflicted (%o)", async (state) => {
    const harness = setup(state);
    await harness.tracker.start();
    harness.setApps([{ id: "440", name: "Team Fortress 2" }]);
    harness.setNow(10_000);
    await harness.tracker.handleUserChange(USER_B);
    expect(harness.api.addTime).not.toHaveBeenCalled();
    harness.tracker.stop();
  });
});
