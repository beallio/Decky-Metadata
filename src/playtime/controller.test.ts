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

function makeTracker(): TrackerPort & { user(steamId: string | null): void } {
  const listeners = new Set<(steamId: string | null) => void>();
  let currentUser: string | null = USER;
  return {
    start: () => { for (const listener of listeners) listener(currentUser); },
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
    applyManualTimeCorrection: vi.fn(async () => null),
    fetchPlaytimeInformation: vi.fn(async () => [{ game: { id: "440", name: "Team Fortress 2" }, totalTime: 123, lastPlayedDate: "2026-12-01T12:00:00", aliasesId: null }]),
    statisticsForLastTwoWeeks: vi.fn(async () => [{ game: { id: "440", name: "Team Fortress 2" }, totalTime: 45, lastPlayedDate: "2026-12-01T12:00:00", aliasesId: null }]),
  };
  const controller = new PlaytimeController({ settingsStore, conflicts, tracker, readLegacySettings, api });
  return { controller, settingsStore, conflicts, tracker, readLegacySettings, api, setConflict };
}

describe("PlaytimeController", () => {
  it("imports legacy settings once and saves the normalized backend shape", async () => {
    const harness = setup({ enabled: false, import_settings_done: false }, {
      reminderToTakeBreaksInterval: 30,
      displayTime: { showTimeInHours: 0, showSeconds: 1 },
      coverScale: "1.25",
      isEnabledDetectionOfGamesByFileChecksum: "1",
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
      isEnabledDetectionOfGamesByFileChecksum: true,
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
});
