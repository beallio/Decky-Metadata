import { describe, expect, it, vi } from "vitest";
vi.mock("../backend", () => ({
  getPlaytimeSettings: async () => ({ enabled: false }),
  setPlaytimeSettings: async (settings: unknown) => settings,
}));
vi.mock("./api", () => ({
  applyManualTimeCorrection: async () => null,
  fetchPlaytimeInformation: async () => [],
  statisticsForLastTwoWeeks: async () => [],
  addTime: async () => null,
  setCurrentUser: async () => null,
  clearCurrentUser: async () => null,
  getCurrentUser: async () => null,
}));
vi.mock("../toast", () => ({ toastWarn: () => undefined }));
import { getPlaytimeOverviewProvider } from "./overviewProvider";
import { PlaytimeController, type PlaytimeSettings, type TrackerPort } from "./controller";
import { DEFAULT_PLAYTIME_SETTINGS } from "./controller";

const USER = "76561198000000001";
const flush = async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); };
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
};

function makeTracker(): TrackerPort & { user(steamId: string | null): void } {
  const listeners = new Set<(steamId: string | null) => void>();
  let currentUser: string | null = USER;
  return {
    start: vi.fn(() => { for (const listener of listeners) listener(currentUser); }),
    stop: vi.fn(),
    setEligibility: vi.fn(),
    getCurrentUser: () => currentUser,
    subscribeUser: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    user(steamId) { currentUser = steamId; for (const listener of listeners) listener(steamId); },
  };
}

function setup(initial: Partial<PlaytimeSettings> = {}, legacy: unknown = undefined) {
  let stored: PlaytimeSettings = { ...DEFAULT_PLAYTIME_SETTINGS, ...initial };
  const settingsStore = {
    get: vi.fn(async () => stored),
    set: vi.fn(async (next: PlaytimeSettings) => { stored = next; return stored; }),
  };
  const conflictListeners = new Set<() => void>();
  let conflict = false;
  const conflicts = {
    getConflict: vi.fn(() => ({ pluginName: conflict ? "PlayTime" : null, detectionAvailable: true })),
    subscribe: (listener: () => void) => { conflictListeners.add(listener); return () => conflictListeners.delete(listener); },
  };
  const setConflict = (next: boolean) => { conflict = next; for (const listener of conflictListeners) listener(); };
  const tracker = makeTracker();
  const readLegacySettings = vi.fn(async () => legacy);
  const api = {
    fetchPlaytimeInformation: vi.fn(async () => [{ game: { id: "440", name: "Team Fortress 2" }, totalTime: 123, lastPlayedDate: "2026-12-01T12:00:00", aliasesId: null }]),
    statisticsForLastTwoWeeks: vi.fn(async () => [{ game: { id: "440", name: "Team Fortress 2" }, totalTime: 45, lastPlayedDate: "2026-12-01T12:00:00", aliasesId: null }]),
  };
  const controller = new PlaytimeController({ settingsStore, conflicts, tracker, readLegacySettings, api });
  return { controller, settingsStore, conflicts, tracker, readLegacySettings, api, setConflict };
}

describe("PlaytimeController", () => {
  it("syncs devices once after start or wake, publishes at once before sleep, and stops cleanly", async () => {
    vi.useFakeTimers();
    try {
      const syncNow = vi.fn(async () => null);
      const afterDeviceSync = vi.fn(async () => undefined);
      const controller = new PlaytimeController({
        settingsStore: { get: async () => DEFAULT_PLAYTIME_SETTINGS, set: async (settings) => settings },
        conflicts: { getConflict: () => ({ pluginName: null, detectionAvailable: true }), subscribe: () => () => undefined },
        tracker: makeTracker(),
        syncNow,
        deviceSyncDelayMs: 1_000,
      });
      controller.start({ afterDeviceSync });

      // A second wake before the delay ends restarts the wait instead of syncing twice.
      controller.scheduleDeviceSync();
      await vi.advanceTimersByTimeAsync(500);
      controller.scheduleDeviceSync();
      await vi.advanceTimersByTimeAsync(999);
      expect(syncNow).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await flush();
      expect(syncNow).toHaveBeenCalledOnce();
      expect(afterDeviceSync).toHaveBeenCalledOnce();

      // Sleeping cancels a pending wake sync and publishes immediately.
      controller.scheduleDeviceSync();
      controller.publishBeforeSleep();
      expect(syncNow).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(syncNow).toHaveBeenCalledTimes(2);

      controller.scheduleDeviceSync();
      controller.stop();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(syncNow).toHaveBeenCalledTimes(2);
      expect(afterDeviceSync).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("imports legacy settings once and saves the normalized backend shape", async () => {
    const harness = setup({ enabled: false, import_settings_done: false }, {
      reminderToTakeBreaksInterval: 30,
      displayTime: { showTimeInHours: 0, showSeconds: 1 },
      coverScale: "1.25",
      isMergedPlaytimeEnabled: 1,
    });
    harness.controller.start();
    await flush();
    expect(harness.readLegacySettings).toHaveBeenCalledOnce();
    expect(harness.settingsStore.set).toHaveBeenCalledWith(expect.objectContaining({
      enabled: false,
      reminderToTakeBreaksInterval: 30,
      displayTime: { showTimeInHours: false, showSeconds: true },
      isMergedPlaytimeEnabled: true,
      coverScale: 1.25,
      import_settings_done: true,
    }));
    harness.controller.stop();
    harness.controller.start();
    await flush();
    expect(harness.readLegacySettings).toHaveBeenCalledOnce();
    harness.controller.stop();
  });

  it("loads settings when Steam storage has no legacy PlayTime settings", async () => {
    const harness = setup({ enabled: false, import_settings_done: false });
    harness.readLegacySettings.mockRejectedValueOnce({ result: 2, message: "Not found" });
    harness.controller.start();
    await flush();
    expect(harness.controller.getSnapshot().settingsLoaded).toBe(true);
    expect(harness.controller.getSnapshot().lastError).toBe("");
    expect(harness.settingsStore.set).toHaveBeenCalledWith(expect.objectContaining({ import_settings_done: true }));
    harness.controller.stop();
  });

  it("loads settings and retries the legacy import later when Steam storage fails", async () => {
    const harness = setup({ enabled: false, import_settings_done: false });
    harness.readLegacySettings.mockRejectedValueOnce(new Error("storage unavailable"));
    harness.controller.start();
    await flush();
    expect(harness.controller.getSnapshot().settingsLoaded).toBe(true);
    expect(harness.settingsStore.set).not.toHaveBeenCalled();
    harness.controller.stop();
  });

  it("registers scope-aware overview values and clears them for conflicts and logout", async () => {
    const harness = setup({ enabled: true, isMergedPlaytimeEnabled: true, import_settings_done: true, scope: "device" });
    harness.controller.start();
    await flush();
    expect(harness.api.fetchPlaytimeInformation).toHaveBeenCalledWith("device");
    expect(harness.api.statisticsForLastTwoWeeks).toHaveBeenCalledWith("device");
    expect(getPlaytimeOverviewProvider()?.get(440)).toMatchObject({
      secondsForever: 123,
      secondsLastTwoWeeks: 45,
    });

    harness.setConflict(true);
    expect(getPlaytimeOverviewProvider()).toBeNull();
    harness.setConflict(false);
    await flush();
    expect(getPlaytimeOverviewProvider()?.get(440)).toBeDefined();
    harness.tracker.user(null);
    expect(getPlaytimeOverviewProvider()).toBeNull();
    harness.controller.stop();
  });

  it("refuses enabling during the standalone PlayTime conflict", async () => {
    const harness = setup({ enabled: false, import_settings_done: true });
    harness.controller.start();
    await flush();
    harness.setConflict(true);
    await expect(harness.controller.setSettings({ ...harness.controller.getSnapshot().settings, enabled: true })).resolves.toBe(false);
    expect(harness.settingsStore.set).not.toHaveBeenCalled();
    harness.controller.stop();
  });

  it("turns PlayTime off while the standalone PlayTime conflict is active", async () => {
    const harness = setup({ enabled: true, import_settings_done: true });
    harness.controller.start();
    await flush();
    harness.setConflict(true);

    await expect(harness.controller.setSettings({ ...harness.controller.getSnapshot().settings, enabled: false })).resolves.toBe(true);

    expect(harness.settingsStore.set).toHaveBeenCalledOnce();
    expect(harness.settingsStore.set).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }));
    expect(harness.controller.getSnapshot()).toMatchObject({ settings: { enabled: false }, busy: false, lastError: "" });
    harness.controller.stop();
  });

  it("keeps the active account when enabling fails", async () => {
    const harness = setup({ enabled: false, import_settings_done: true });
    harness.controller.start();
    await flush();
    harness.settingsStore.set.mockRejectedValueOnce(new Error("disk full"));

    await expect(harness.controller.setSettings({ ...harness.controller.getSnapshot().settings, enabled: true })).resolves.toBe(false);
    await flush();

    expect(harness.controller.getSnapshot().settings.enabled).toBe(false);
    expect(harness.controller.getSnapshot().currentUser).toBe(USER);
    expect(harness.controller.getSnapshot().lastError).not.toBe("");
    harness.controller.stop();
  });

  it("reads the current standalone conflict when startup begins", async () => {
    const harness = setup({ enabled: true, import_settings_done: true });
    harness.setConflict(true);

    harness.controller.start();
    await flush();

    expect(harness.controller.getSnapshot().conflict).toMatchObject({ pluginName: "PlayTime" });
    expect(harness.tracker.setEligibility).toHaveBeenCalledWith(true, true);
    harness.controller.stop();
  });

  it("waits for account setup before refreshing an enabled overview and clears recovered errors", async () => {
    const harness = setup({ import_settings_done: true });
    const ready = deferred<void>();
    const setEligibility = vi.fn((enabled: boolean) => enabled ? ready.promise : undefined);
    harness.tracker.setEligibility = setEligibility;
    harness.api.fetchPlaytimeInformation.mockRejectedValueOnce(new Error("overview unavailable"));
    harness.controller.start();
    await flush();

    await expect(harness.controller.setSettings({
      ...harness.controller.getSnapshot().settings,
      enabled: true,
    })).resolves.toBe(true);
    expect(harness.api.fetchPlaytimeInformation).not.toHaveBeenCalled();

    ready.resolve(undefined);
    await flush();
    expect(harness.api.fetchPlaytimeInformation).toHaveBeenCalledOnce();
    expect(harness.controller.getSnapshot().lastError).not.toBe("");

    await harness.controller.refreshOverview();
    expect(harness.controller.getSnapshot().lastError).toBe("");
    harness.controller.stop();
  });
  it("publishes an enabled account only after settings and its database are ready", async () => {
    const harness = setup({ import_settings_done: true });
    harness.controller.start();
    await flush();

    const events: string[] = [];
    const saving = deferred<PlaytimeSettings>();
    harness.settingsStore.set.mockImplementation((settings) => {
      events.push("set_playtime_settings");
      return saving.promise.then(() => settings);
    });
    const setCurrentUser = vi.fn(async () => { events.push("setCurrentUser"); });
    harness.tracker.setEligibility = vi.fn(async (enabled, conflict) => {
      if (!enabled || conflict) return;
      await setCurrentUser();
      harness.tracker.user(USER);
    });
    let wasReady = false;
    const unsubscribe = harness.controller.subscribe(() => {
      const snapshot = harness.controller.getSnapshot();
      const ready = snapshot.settings.enabled && !snapshot.conflict.pluginName && Boolean(snapshot.currentUser);
      if (ready && !wasReady) events.push("published snapshot");
      wasReady = ready;
    });

    const enabling = harness.controller.setSettings({
      ...harness.controller.getSnapshot().settings,
      enabled: true,
    });
    await flush();
    expect(events).toEqual(["set_playtime_settings"]);

    saving.resolve({ ...DEFAULT_PLAYTIME_SETTINGS, enabled: true, import_settings_done: true });
    await enabling;
    await flush();

    expect(events).toEqual(["set_playtime_settings", "setCurrentUser", "published snapshot"]);
    unsubscribe();
    harness.controller.stop();
  });

  it("does not publish an enabled account when a conflict clears until the database opens", async () => {
    const harness = setup({ enabled: true, import_settings_done: true });
    harness.setConflict(true);
    harness.controller.start();
    await flush();

    const events: string[] = [];
    const setCurrentUser = vi.fn(async () => { events.push("setCurrentUser"); });
    harness.tracker.setEligibility = vi.fn(async (enabled, conflict) => {
      if (!enabled || conflict) return;
      await setCurrentUser();
      harness.tracker.user(USER);
    });
    let wasReady = false;
    const unsubscribe = harness.controller.subscribe(() => {
      const snapshot = harness.controller.getSnapshot();
      const ready = snapshot.settings.enabled && !snapshot.conflict.pluginName && Boolean(snapshot.currentUser);
      if (ready && !wasReady) events.push("published snapshot");
      wasReady = ready;
    });

    harness.setConflict(false);
    await flush();

    expect(events).toEqual(["setCurrentUser", "published snapshot"]);
    unsubscribe();
    harness.controller.stop();
  });


  it("does not disable PlayTime when tracker startup fails", async () => {
    const harness = setup({ enabled: true, import_settings_done: true });
    const start = vi.fn(() => Promise.reject(new Error("user setup failed")));
    harness.tracker.start = start;

    harness.controller.start();
    await flush();

    expect(harness.tracker.setEligibility).toHaveBeenCalledWith(true, false);
    expect(harness.tracker.setEligibility).not.toHaveBeenCalledWith(false, false);
    harness.controller.stop();
  });

  it("restores the last confirmed settings and drops queued changes when a save fails", async () => {
    const harness = setup({ enabled: true, import_settings_done: true });
    harness.controller.start();
    await flush();

    harness.settingsStore.set.mockRejectedValueOnce(new Error("disk full"));
    const failed = harness.controller.setSettings({ ...harness.controller.getSnapshot().settings, reminderToTakeBreaksInterval: 15 });
    const queued = harness.controller.setSettings({ ...harness.controller.getSnapshot().settings, coverScale: 1.5 });
    expect(harness.settingsStore.set).toHaveBeenCalledOnce();
    expect(harness.controller.getSnapshot()).toMatchObject({
      settings: { enabled: true, reminderToTakeBreaksInterval: 15, coverScale: 1.5 },
      busy: true,
    });

    await expect(Promise.all([failed, queued])).resolves.toEqual([false, false]);
    await flush();
    expect(harness.settingsStore.set).toHaveBeenCalledOnce();
    expect(harness.controller.getSnapshot()).toMatchObject({
      settings: { enabled: true, reminderToTakeBreaksInterval: -1, coverScale: 1, import_settings_done: true },
      busy: false,
    });
    expect(harness.controller.getSnapshot().lastError).not.toBe("");

    await expect(harness.controller.setSettings({ ...harness.controller.getSnapshot().settings, coverScale: 1.25 })).resolves.toBe(true);
    await flush();
    expect(harness.settingsStore.set).toHaveBeenCalledTimes(2);
    expect(harness.controller.getSnapshot()).toMatchObject({ settings: { coverScale: 1.25 }, busy: false, lastError: "" });
    harness.controller.stop();
  });

  it("keeps the live Steam account when queued saves fail", async () => {
    const harness = setup({ enabled: true, import_settings_done: true });
    harness.controller.start();
    await flush();
    expect(harness.controller.getSnapshot().currentUser).toBe(USER);

    const otherUser = "76561198000000002";
    harness.settingsStore.set.mockRejectedValueOnce(new Error("disk full"));
    const failed = harness.controller.setSettings({ ...harness.controller.getSnapshot().settings, enabled: false });
    const queued = harness.controller.setSettings({ ...harness.controller.getSnapshot().settings, coverScale: 1.5 });
    harness.tracker.user(otherUser);

    await expect(Promise.all([failed, queued])).resolves.toEqual([false, false]);
    await flush();
    expect(harness.settingsStore.set).toHaveBeenCalledOnce();
    expect(harness.controller.getSnapshot().settings).toMatchObject({ enabled: true, coverScale: 1 });
    expect(harness.controller.getSnapshot().currentUser).toBe(otherUser);
    expect(harness.tracker.setEligibility).toHaveBeenLastCalledWith(true, false);
    harness.controller.stop();
  });

  it("provides high-ID shortcut time when merged Steam playtime is disabled", async () => {
    const appId = 2155012430;
    const harness = setup({ enabled: true, import_settings_done: true });
    harness.api.fetchPlaytimeInformation.mockResolvedValue([{
      game: { id: String(appId), name: "Shortcut" },
      totalTime: 90,
      lastPlayedDate: "2026-12-01T12:00:00",
      aliasesId: null,
    }]);
    harness.controller.start();
    await flush();

    const provider = getPlaytimeOverviewProvider();
    expect(provider?.get(appId)).toMatchObject({ secondsForever: 90, isMerged: false });
    expect([...provider!.appIds()]).toContain(appId);
    expect(provider?.isMergedPlaytimeEnabled()).toBe(false);

    harness.controller.stop();
  });

  it("switches the overview to the newly active account", async () => {
    const harness = setup({ enabled: true, import_settings_done: true });
    harness.controller.start();
    await flush();
    expect(getPlaytimeOverviewProvider()?.get(440)).toMatchObject({ secondsForever: 123 });

    const otherUser = "76561198000000002";
    harness.api.fetchPlaytimeInformation.mockResolvedValue([{
      game: { id: "440", name: "Team Fortress 2" },
      totalTime: 999,
      lastPlayedDate: "2026-12-02T12:00:00",
      aliasesId: null,
    }]);
    harness.tracker.user(otherUser);
    await flush();

    expect(harness.controller.getSnapshot().currentUser).toBe(otherUser);
    expect(getPlaytimeOverviewProvider()?.get(440)).toMatchObject({ secondsForever: 999 });
    harness.controller.stop();
  });

  it("clears the overview when PlayTime turns off and when it unloads", async () => {
    const harness = setup({ enabled: true, import_settings_done: true });
    harness.controller.start();
    await flush();
    expect(getPlaytimeOverviewProvider()).not.toBeNull();

    await expect(harness.controller.setSettings({ ...harness.controller.getSnapshot().settings, enabled: false })).resolves.toBe(true);
    expect(getPlaytimeOverviewProvider()).toBeNull();

    await expect(harness.controller.setSettings({ ...harness.controller.getSnapshot().settings, enabled: true })).resolves.toBe(true);
    await flush();
    expect(getPlaytimeOverviewProvider()).not.toBeNull();

    harness.controller.stop();
    expect(getPlaytimeOverviewProvider()).toBeNull();
  });

  it("reports whether an appId or linked alias has recorded playtime", async () => {
    const harness = setup({ enabled: true, import_settings_done: true });
    harness.api.fetchPlaytimeInformation.mockResolvedValue([
      {
        game: { id: "440", name: "Team Fortress 2" },
        totalTime: 120,
        lastPlayedDate: "2026-12-01T12:00:00",
        aliasesId: "2494384512, 999999",
      },
      {
        game: { id: "500", name: "Unplayed Entry" },
        totalTime: 0,
        lastPlayedDate: null,
        aliasesId: null,
      },
    ]);

    expect(harness.controller.hasRecordedPlaytime(440)).toBe(false);
    harness.controller.start();
    await flush();

    expect(harness.controller.hasRecordedPlaytime(440)).toBe(true);
    expect(harness.controller.hasRecordedPlaytime(2494384512)).toBe(true);
    expect(harness.controller.hasRecordedPlaytime(999999)).toBe(true);
    expect(harness.controller.hasRecordedPlaytime(500)).toBe(false);
    expect(harness.controller.hasRecordedPlaytime(12345)).toBe(false);

    harness.controller.stop();
    expect(harness.controller.hasRecordedPlaytime(440)).toBe(false);
  });
});
