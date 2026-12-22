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
const deferred = <T,>() => {
  const { promise, resolve } = Promise.withResolvers<T>();
  return { promise, resolve };
};
const flush = async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); };


function setup(options: { enabled?: boolean; conflict?: boolean } = {}) {
  let now = 1_000;
  let apps: Array<{ id: string; name: string }> = [];
  let runningListener: ((games: Array<{ id: string; name: string }>) => void) | undefined;
  let loginListener: ((steamId: string | null) => void) | undefined;
  let suspendResumeListener: { onSuspend: () => void; onResume: () => void } | undefined;
  const api = {
    setCurrentUser: vi.fn(async (_id: string) => null),
    clearCurrentUser: vi.fn(async () => null),
    getCurrentUser: vi.fn(async (): Promise<string | null> => USER_A),
    addTime: vi.fn(async (_payload: AddTimeRequest) => null),
  };
  const onArrived = vi.fn();
  const onLeaving = vi.fn();
  const runtime: SessionRuntime = {
    getRunningApps: () => apps,
    getCurrentSteamUserId: () => USER_A,
    subscribeRunningApps: (listener) => { runningListener = listener; return () => { runningListener = undefined; }; },
    subscribeLoginState: (listener) => { loginListener = listener; return () => { loginListener = undefined; }; },
    subscribeSuspendResume: (listener) => {
      suspendResumeListener = listener;
      return () => { suspendResumeListener = undefined; };
    },
  };
  const tracker = new PlaytimeSessionTracker({
    runtime,
    api,
    now: () => now,
    getEnabled: () => options.enabled ?? true,
    hasConflict: () => options.conflict ?? false,
    getReminderInterval: () => -1,
    onArrived,
    onLeaving,
  });
  return {
    tracker,
    api,
    onArrived,
    onLeaving,
    setNow(value: number) { now = value; },
    setApps(next: Array<{ id: string; name: string }>) { apps = next; runningListener?.(next); },
    suspend() { suspendResumeListener?.onSuspend(); },
    resume() { suspendResumeListener?.onResume(); },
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

  it("reopens the backend user after PlayTime is re-enabled", async () => {
    const harness = setup();
    harness.api.getCurrentUser.mockResolvedValue(null);
    await harness.tracker.start();
    expect(harness.api.setCurrentUser).toHaveBeenCalledOnce();

    harness.tracker.setEligibility(false, false);
    await harness.tracker.setEligibility(true, false);

    expect(harness.api.setCurrentUser).toHaveBeenCalledTimes(2);
    expect(harness.api.setCurrentUser).toHaveBeenNthCalledWith(2, USER_A);

    const reads = harness.api.getCurrentUser.mock.calls.length;
    harness.api.getCurrentUser.mockResolvedValue(USER_A);
    harness.tracker.stop();
    await harness.tracker.start();
    expect(harness.api.getCurrentUser).toHaveBeenCalledTimes(reads + 1);
    expect(harness.api.setCurrentUser).toHaveBeenCalledTimes(2);
    harness.tracker.stop();
  });
  it("does not double-commit an interval while its first save is in flight", async () => {
    const harness = setup();
    const first = deferred<null>();
    harness.api.addTime.mockReturnValueOnce(first.promise);
    await harness.tracker.start();
    harness.setApps([{ id: "440", name: "Team Fortress 2" }]);
    harness.setNow(11_000);

    harness.setApps([]);
    expect(harness.api.addTime).toHaveBeenCalledOnce();
    first.resolve(null);
    await flush();
    await harness.tracker.handleUserChange(USER_B);
    expect(harness.api.addTime).toHaveBeenCalledOnce();
    harness.tracker.stop();
  });

  it("keeps a relaunched game's new interval when the old save settles", async () => {
    const harness = setup();
    const first = deferred<null>();
    harness.api.addTime.mockReturnValueOnce(first.promise);
    await harness.tracker.start();
    harness.setApps([{ id: "440", name: "Team Fortress 2" }]);
    harness.setNow(10_000);
    harness.setApps([]);
    harness.setNow(11_000);
    harness.setApps([{ id: "440", name: "Team Fortress 2" }]);

    first.resolve(null);
    await flush();
    harness.setNow(21_000);
    harness.setApps([]);
    await flush();

    expect(harness.api.addTime).toHaveBeenCalledTimes(2);
    expect(harness.api.addTime.mock.calls[1][0]).toMatchObject({ started_at: 11, ended_at: 21 });
    harness.tracker.stop();
  });

  it("asks for a device sync on start and wake, and publishes after the suspend save", async () => {
    const harness = setup();
    await harness.tracker.start();
    expect(harness.onArrived).toHaveBeenCalledOnce();

    harness.setApps([{ id: "440", name: "Team Fortress 2" }]);
    harness.setNow(11_000);
    const save = deferred<null>();
    harness.api.addTime.mockImplementationOnce(() => save.promise);
    harness.suspend();
    await flush();
    expect(harness.onLeaving).not.toHaveBeenCalled();
    save.resolve(null);
    await flush();
    expect(harness.onLeaving).toHaveBeenCalledOnce();

    harness.resume();
    expect(harness.onArrived).toHaveBeenCalledTimes(2);
    harness.tracker.stop();
  });

  it("does not ask for device syncs while PlayTime is disabled", async () => {
    const harness = setup({ enabled: false });
    await harness.tracker.start();
    harness.suspend();
    await flush();
    harness.resume();
    expect(harness.onArrived).not.toHaveBeenCalled();
    expect(harness.onLeaving).not.toHaveBeenCalled();
    harness.tracker.stop();
  });

  it("does not count sleep time after a suspend save fails", async () => {
    const harness = setup();
    harness.api.addTime.mockRejectedValueOnce(new Error("save failed"));
    await harness.tracker.start();
    harness.setApps([{ id: "440", name: "Team Fortress 2" }]);
    harness.setNow(10_000);
    harness.suspend();
    await flush();

    harness.setNow(100_000);
    harness.resume();
    harness.setNow(110_000);
    harness.setApps([]);
    await flush();

    expect(harness.api.addTime.mock.calls[1][0]).toMatchObject({ started_at: 100, ended_at: 110 });
    harness.tracker.stop();
  });

  it("continues the account switch when committing the old user's session fails", async () => {
    const harness = setup();
    harness.api.addTime.mockRejectedValueOnce(new Error("save failed"));
    await harness.tracker.start();
    harness.setApps([{ id: "440", name: "Team Fortress 2" }]);
    harness.setNow(11_000);

    await harness.tracker.handleUserChange(USER_B);

    expect(harness.api.setCurrentUser).toHaveBeenCalledWith(USER_B);
    expect(harness.tracker.getCurrentUser()).toBe(USER_B);
    harness.tracker.stop();
  });

  it("does not open the database while initializing in a conflict", async () => {
    const harness = setup({ conflict: true });
    await harness.tracker.start();
    expect(harness.api.getCurrentUser).not.toHaveBeenCalled();
    harness.tracker.stop();
  });
  it("does not publish initialization after tracking is disabled during the account read", async () => {
    const harness = setup();
    const reading = deferred<string | null>();
    harness.api.getCurrentUser.mockReturnValueOnce(reading.promise);
    const starting = harness.tracker.start();
    await flush();

    await harness.tracker.setEligibility(false, false);
    reading.resolve(USER_A);
    await starting;

    expect(harness.tracker.getCurrentUser()).toBeNull();
    harness.tracker.stop();
  });

  it("does not publish initialization after a conflicted account open finishes", async () => {
    const harness = setup();
    const opening = deferred<null>();
    harness.api.getCurrentUser.mockResolvedValueOnce(null);
    harness.api.setCurrentUser.mockReturnValueOnce(opening.promise);
    const starting = harness.tracker.start();
    await flush();
    expect(harness.api.setCurrentUser).toHaveBeenCalledWith(USER_A);

    const conflicting = harness.tracker.setEligibility(true, true);
    opening.resolve(null);
    await Promise.all([starting, conflicting]);

    expect(harness.tracker.getCurrentUser()).toBeNull();
    expect(harness.api.clearCurrentUser).toHaveBeenCalledOnce();
    harness.tracker.stop();
  });

  it("closes the backend account when tracking becomes conflicted", async () => {
    const harness = setup();
    await harness.tracker.start();

    await harness.tracker.setEligibility(true, true);

    expect(harness.api.clearCurrentUser).toHaveBeenCalledOnce();
    harness.tracker.stop();
  });


  it("handles login changes locally while conflicted", async () => {
    const harness = setup({ conflict: true });
    await harness.tracker.start();

    await harness.tracker.handleUserChange(USER_B);

    expect(harness.api.getCurrentUser).not.toHaveBeenCalled();
    expect(harness.api.setCurrentUser).not.toHaveBeenCalled();
    expect(harness.api.clearCurrentUser).not.toHaveBeenCalled();
    expect(harness.tracker.getCurrentUser()).toBe(USER_B);
    harness.tracker.stop();
  });

  it("commits every running game when one commit fails", async () => {
    const harness = setup();
    harness.api.addTime.mockRejectedValueOnce(new Error("save failed"));
    await harness.tracker.start();
    harness.setApps([{ id: "440", name: "Team Fortress 2" }, { id: "730", name: "Counter-Strike 2" }]);
    harness.setNow(11_000);

    harness.suspend();
    await flush();

    expect(harness.api.addTime.mock.calls.map(([request]) => request.game_id)).toEqual(["440", "730"]);
    harness.tracker.stop();
  });

  it("starts fresh intervals for every game when resuming during a commit", async () => {
    const harness = setup();
    const first = deferred<null>();
    harness.api.addTime.mockReturnValueOnce(first.promise);
    const games = [{ id: "440", name: "Team Fortress 2" }, { id: "730", name: "Counter-Strike 2" }];
    await harness.tracker.start();
    harness.setApps(games);
    harness.setNow(11_000);

    harness.suspend();
    await flush();
    expect(harness.api.addTime).toHaveBeenCalledTimes(2);
    harness.setNow(100_000);
    harness.resume();
    first.resolve(null);
    await flush();
    harness.setNow(110_000);
    harness.setApps([]);
    await flush();

    expect(harness.api.addTime.mock.calls.slice(2).map(([request]) => request))
      .toEqual(expect.arrayContaining([
        expect.objectContaining({ game_id: "440", started_at: 100, ended_at: 110 }),
        expect.objectContaining({ game_id: "730", started_at: 100, ended_at: 110 }),
      ]));
    harness.tracker.stop();
  });

  it("waits for running-app commits before switching accounts", async () => {
    const harness = setup();
    const saving = deferred<null>();
    harness.api.addTime.mockReturnValueOnce(saving.promise);
    await harness.tracker.start();
    harness.setApps([{ id: "440", name: "Team Fortress 2" }]);
    harness.setNow(11_000);
    harness.setApps([]);

    const switching = harness.tracker.handleUserChange(USER_B);
    await flush();
    expect(harness.api.setCurrentUser).not.toHaveBeenCalledWith(USER_B);

    saving.resolve(null);
    await switching;
    expect(harness.api.setCurrentUser).toHaveBeenCalledWith(USER_B);
    harness.tracker.stop();
  });
  it("waits for a suspend commit before switching accounts", async () => {
    const harness = setup();
    const saving = deferred<null>();
    harness.api.addTime.mockReturnValueOnce(saving.promise);
    await harness.tracker.start();
    harness.setApps([{ id: "440", name: "Team Fortress 2" }]);
    harness.setNow(11_000);

    harness.suspend();
    await flush();
    const switching = harness.tracker.handleUserChange(USER_B);
    await flush();
    expect(harness.api.setCurrentUser).not.toHaveBeenCalledWith(USER_B);

    saving.resolve(null);
    await switching;
    expect(harness.api.setCurrentUser).toHaveBeenCalledWith(USER_B);
    harness.tracker.stop();
  });

  it("does not switch accounts when a commit finishes after a conflict", async () => {
    const harness = setup();
    const saving = deferred<null>();
    harness.api.addTime.mockReturnValueOnce(saving.promise);
    await harness.tracker.start();
    harness.setApps([{ id: "440", name: "Team Fortress 2" }]);
    harness.setNow(11_000);
    harness.setApps([]);

    const switching = harness.tracker.handleUserChange(USER_B);
    await flush();
    const conflicting = harness.tracker.setEligibility(true, true);
    saving.resolve(null);
    await Promise.all([switching, conflicting]);

    expect(harness.api.setCurrentUser).not.toHaveBeenCalledWith(USER_B);
    expect(harness.api.clearCurrentUser).toHaveBeenCalledOnce();
    harness.tracker.stop();
  });


  it("handles logout locally while PlayTime is disabled", async () => {
    const harness = setup({ enabled: false });
    await harness.tracker.start();

    await harness.tracker.handleUserChange(null);

    expect(harness.api.clearCurrentUser).not.toHaveBeenCalled();
    expect(harness.tracker.getCurrentUser()).toBeNull();
    harness.tracker.stop();
  });

  it("ignores invalid login-screen IDs and resumes tracking after login", async () => {
    let loginListener: ((username: string, ...rest: unknown[]) => void) | undefined;
    const originalApp = Object.getOwnPropertyDescriptor(globalThis, "App");
    const originalSteamClient = Object.getOwnPropertyDescriptor(globalThis, "SteamClient");
    const app = { m_CurrentUser: { strSteamID: "" } };
    const trackers: PlaytimeSessionTracker[] = [];
    Object.defineProperty(globalThis, "App", { configurable: true, writable: true, value: app });
    Object.defineProperty(globalThis, "SteamClient", {
      configurable: true,
      writable: true,
      value: {
        User: {
          RegisterForLoginStateChange: (listener: (username: string, ...rest: unknown[]) => void) => {
            loginListener = listener;
            return { unregister: () => { loginListener = undefined; } };
          },
        },
      },
    });
    try {
      for (const steamId of ["0", "", "login"]) {
        app.m_CurrentUser.strSteamID = steamId;
        const api = {
          setCurrentUser: vi.fn(async () => null),
          clearCurrentUser: vi.fn(async () => null),
          getCurrentUser: vi.fn(async () => null),
          addTime: vi.fn(async (_payload: AddTimeRequest) => null),
        };
        const tracker = new PlaytimeSessionTracker({ api, getEnabled: () => true });
        trackers.push(tracker);
        await expect(tracker.start()).resolves.toBeUndefined();
        expect(tracker.getCurrentUser()).toBeNull();
        expect(api.setCurrentUser).not.toHaveBeenCalled();

        app.m_CurrentUser.strSteamID = USER_B;
        loginListener?.("logged-in");
        await flush();
        expect(api.setCurrentUser).toHaveBeenCalledWith(USER_B);
        expect(tracker.getCurrentUser()).toBe(USER_B);
        tracker.stop();
      }
    } finally {
      trackers.forEach((tracker) => tracker.stop());
      if (originalApp) Object.defineProperty(globalThis, "App", originalApp);
      else Reflect.deleteProperty(globalThis, "App");
      if (originalSteamClient) Object.defineProperty(globalThis, "SteamClient", originalSteamClient);
      else Reflect.deleteProperty(globalThis, "SteamClient");
    }
  });

  it("refreshes the current user and running games when Steam hooks become available", async () => {
    let now = 1_000;
    let runningAppsObserver: ((change: { newValue?: unknown }) => void) | undefined;
    const originalApp = Object.getOwnPropertyDescriptor(globalThis, "App");
    const originalSteamClient = Object.getOwnPropertyDescriptor(globalThis, "SteamClient");
    const originalSteamUIStore = Object.getOwnPropertyDescriptor(globalThis, "SteamUIStore");
    const app = { m_CurrentUser: { strSteamID: USER_A } };
    const steamStore = { RunningApps: [{ appid: 730, display_name: "Counter-Strike 2" }] };
    Object.defineProperty(globalThis, "App", { configurable: true, writable: true, value: app });
    Reflect.deleteProperty(globalThis, "SteamClient");
    Reflect.deleteProperty(globalThis, "SteamUIStore");
    vi.useFakeTimers();
    const api = {
      setCurrentUser: vi.fn(async (_steamId: string) => null),
      clearCurrentUser: vi.fn(async () => null),
      getCurrentUser: vi.fn(async (): Promise<string | null> => null),
      addTime: vi.fn(async (_payload: AddTimeRequest) => null),
    };
    const tracker = new PlaytimeSessionTracker({ api, getEnabled: () => true, now: () => now });
    try {
      await tracker.start();
      now = 11_000;
      app.m_CurrentUser.strSteamID = USER_B;
      Object.defineProperty(steamStore, Symbol("mobx administration"), {
        value: {
          values_: new Map([["RunningApps", {
            observe_: (listener: (change: { newValue?: unknown }) => void) => {
              runningAppsObserver = listener;
              return () => { runningAppsObserver = undefined; };
            },
          }]]),
        },
      });
      Object.defineProperty(globalThis, "SteamUIStore", { configurable: true, writable: true, value: steamStore });
      Object.defineProperty(globalThis, "SteamClient", {
        configurable: true,
        writable: true,
        value: {
          User: {
            RegisterForLoginStateChange: () => ({ unregister: () => undefined }),
          },
        },
      });

      await vi.advanceTimersByTimeAsync(1_000);
      await flush();
      expect(runningAppsObserver).toBeDefined();
      now = 21_000;
      steamStore.RunningApps = [];
      runningAppsObserver?.({ newValue: [] });
      await flush();
      tracker.stop();
      await flush();

      expect(api.setCurrentUser.mock.calls.map(([steamId]) => steamId)).toEqual([USER_A, USER_B]);
      expect(api.addTime.mock.calls.map(([request]) => [request.steam_user_id, request.game_id]))
        .toEqual([[USER_B, "730"]]);
    } finally {
      tracker.stop();
      vi.useRealTimers();
      if (originalApp) Object.defineProperty(globalThis, "App", originalApp);
      else Reflect.deleteProperty(globalThis, "App");
      if (originalSteamClient) Object.defineProperty(globalThis, "SteamClient", originalSteamClient);
      else Reflect.deleteProperty(globalThis, "SteamClient");
      if (originalSteamUIStore) Object.defineProperty(globalThis, "SteamUIStore", originalSteamUIStore);
      else Reflect.deleteProperty(globalThis, "SteamUIStore");
    }
  });

  it("stops retrying a Steam registration after thirty attempts", async () => {
    const originalApp = Object.getOwnPropertyDescriptor(globalThis, "App");
    const originalSteamClient = Object.getOwnPropertyDescriptor(globalThis, "SteamClient");
    const originalSteamUIStore = Object.getOwnPropertyDescriptor(globalThis, "SteamUIStore");
    const attempts = vi.fn(() => { throw new Error("Unknown method"); });
    Object.defineProperty(globalThis, "App", { configurable: true, writable: true, value: { m_CurrentUser: { strSteamID: USER_A } } });
    Object.defineProperty(globalThis, "SteamClient", { configurable: true, writable: true, value: { User: { RegisterForLoginStateChange: attempts } } });
    Object.defineProperty(globalThis, "SteamUIStore", { configurable: true, writable: true, value: {} });
    vi.useFakeTimers();
    const tracker = new PlaytimeSessionTracker({ getEnabled: () => true });
    try {
      await tracker.start();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(attempts).toHaveBeenCalledTimes(30);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(attempts).toHaveBeenCalledTimes(30);
    } finally {
      tracker.stop();
      vi.useRealTimers();
      if (originalApp) Object.defineProperty(globalThis, "App", originalApp);
      else Reflect.deleteProperty(globalThis, "App");
      if (originalSteamClient) Object.defineProperty(globalThis, "SteamClient", originalSteamClient);
      else Reflect.deleteProperty(globalThis, "SteamClient");
      if (originalSteamUIStore) Object.defineProperty(globalThis, "SteamUIStore", originalSteamUIStore);
      else Reflect.deleteProperty(globalThis, "SteamUIStore");
    }
  });

  it("falls back to Steam User suspend hooks when System registration fails", async () => {
    const originalApp = Object.getOwnPropertyDescriptor(globalThis, "App");
    const originalSteamClient = Object.getOwnPropertyDescriptor(globalThis, "SteamClient");
    const originalSteamUIStore = Object.getOwnPropertyDescriptor(globalThis, "SteamUIStore");
    const registerUserSuspend = vi.fn(() => ({ unregister: () => undefined }));
    const registerUserResume = vi.fn(() => ({ unregister: () => undefined }));
    const registerSystemSuspend = vi.fn(() => { throw new Error("Unknown method"); });
    const registerSystemResume = vi.fn(() => ({ unregister: () => undefined }));
    Object.defineProperty(globalThis, "App", { configurable: true, writable: true, value: { m_CurrentUser: { strSteamID: USER_A } } });
    Object.defineProperty(globalThis, "SteamUIStore", { configurable: true, writable: true, value: {} });
    Object.defineProperty(globalThis, "SteamClient", {
      configurable: true,
      writable: true,
      value: {
        User: {
          RegisterForLoginStateChange: () => ({ unregister: () => undefined }),
          RegisterForPrepareForSystemSuspendProgress: registerUserSuspend,
          RegisterForResumeSuspendedGamesProgress: registerUserResume,
        },
        System: {
          RegisterForOnSuspendRequest: registerSystemSuspend,
          RegisterForOnResumeFromSuspend: registerSystemResume,
        },
      },
    });
    const tracker = new PlaytimeSessionTracker({ getEnabled: () => true });
    try {
      await tracker.start();
      expect(registerSystemSuspend).toHaveBeenCalledOnce();
      expect(registerSystemResume).not.toHaveBeenCalled();
      expect(registerUserSuspend).toHaveBeenCalledOnce();
      expect(registerUserResume).toHaveBeenCalledOnce();
    } finally {
      tracker.stop();
      if (originalApp) Object.defineProperty(globalThis, "App", originalApp);
      else Reflect.deleteProperty(globalThis, "App");
      if (originalSteamClient) Object.defineProperty(globalThis, "SteamClient", originalSteamClient);
      else Reflect.deleteProperty(globalThis, "SteamClient");
      if (originalSteamUIStore) Object.defineProperty(globalThis, "SteamUIStore", originalSteamUIStore);
      else Reflect.deleteProperty(globalThis, "SteamUIStore");
    }
  });

  it("retries login-state registration that Steam rejects right after a CEF reload", async () => {
    let attempts = 0;
    let loginListener: ((username: string, ...rest: unknown[]) => void) | undefined;
    const originalApp = Object.getOwnPropertyDescriptor(globalThis, "App");
    const originalSteamClient = Object.getOwnPropertyDescriptor(globalThis, "SteamClient");
    Object.defineProperty(globalThis, "App", { configurable: true, writable: true, value: { m_CurrentUser: { strSteamID: USER_A } } });
    Object.defineProperty(globalThis, "SteamClient", {
      configurable: true,
      writable: true,
      value: {
        User: {
          RegisterForLoginStateChange: (listener: (username: string, ...rest: unknown[]) => void) => {
            attempts += 1;
            if (attempts === 1) throw new Error("Unknown method");
            loginListener = listener;
            return { unregister: () => { loginListener = undefined; } };
          },
        },
      },
    });
    vi.useFakeTimers();
    const api = {
      setCurrentUser: vi.fn(async () => null),
      clearCurrentUser: vi.fn(async () => null),
      getCurrentUser: vi.fn(async () => null),
      addTime: vi.fn(async (_payload: AddTimeRequest) => null),
    };
    const tracker = new PlaytimeSessionTracker({ api, getEnabled: () => true });
    try {
      await expect(tracker.start()).resolves.toBeUndefined();
      expect(tracker.getCurrentUser()).toBe(USER_A);
      expect(loginListener).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1000);
      expect(loginListener).toBeDefined();
      tracker.stop();
      expect(loginListener).toBeUndefined();
    } finally {
      tracker.stop();
      vi.useRealTimers();
      if (originalApp) Object.defineProperty(globalThis, "App", originalApp);
      else Reflect.deleteProperty(globalThis, "App");
      if (originalSteamClient) Object.defineProperty(globalThis, "SteamClient", originalSteamClient);
      else Reflect.deleteProperty(globalThis, "SteamClient");
    }
  });
});
