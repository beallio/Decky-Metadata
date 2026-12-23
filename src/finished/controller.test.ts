import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@decky/ui", () => ({
  afterPatch: vi.fn(),
  findInReactTree: vi.fn(),
}));
vi.mock("../backend", () => ({
  getMetadataIfChanged: vi.fn(async () => ({ revision: "", records: {} })),
  getAllSteamOverrides: vi.fn(async () => ({})),
  getFinishedBadgeSettings: vi.fn(),
  getPlayTimeFinishedGames: vi.fn(async () => ({})),
  setFinishedBadgeSettings: vi.fn(),
  setGameFinished: vi.fn(),
}));

import { clearSteamOverrideCache, getSteamFinishedOverride, getSteamHltbOverride, setSteamOverrideCached } from "../hltb/steamOverrides";
import { metadataCache, removeMetadataCacheEntry, setMetadataCacheEntry } from "../steam/core";
import type { FinishedBadgeSettings, MetadataData } from "../types";
import {
  DEFAULT_FINISHED_BADGE_SETTINGS,
  FinishedBadgeController,
  type FinishedBadgeSettingsStore,
} from "./controller";

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const makeMetadata = (overrides: Partial<MetadataData> = {}): MetadataData => ({
  title: "Shortcut",
  id: "1",
  description: "",
  store_categories: [],
  steam_dlc_appids: [],
  has_points_shop: false,
  ...overrides,
});

describe("FinishedBadgeController", () => {
  beforeEach(() => {
    clearSteamOverrideCache();
    for (const key of Object.keys(metadataCache)) delete metadataCache[key];
  });

  it("loads settings and Steam overrides on mount and updates finished state across Steam and shortcuts", async () => {
    const store: FinishedBadgeSettingsStore = {
      get: vi.fn(async (): Promise<FinishedBadgeSettings> => ({
        ...DEFAULT_FINISHED_BADGE_SETTINGS,
        style: "banner",
        coverPosition: "top-right",
      })),
      set: vi.fn(async (next: FinishedBadgeSettings) => next),
      getAllSteamOverrides: vi.fn(async () => ({ "65540": { hltb_game_id: 4031, finished: true } })),
      getPlayTimeFinishedGames: vi.fn(async () => ({ snes_super_metroid: true })),
      setGameFinished: vi.fn(async (appId: number | string, finished: boolean) =>
        typeof appId === "string"
          ? { kind: "playtime" as const, finished, game_id: appId }
          : appId < 0x80000000
            ? { kind: "steam_override" as const, finished, steam_override: finished ? { hltb_game_id: 4031, finished: true } : { hltb_game_id: 4031 } }
            : { kind: "metadata" as const, finished, metadata: makeMetadata({ title: "Chrono", finished: finished ? true : undefined }) },
      ),
    };
    const controller = new FinishedBadgeController(store);
    const finishedEvents = vi.fn();
    controller.subscribeFinishedState(finishedEvents);

    controller.mount();
    await flush();

    expect(controller.getSnapshot().settingsLoaded).toBe(true);
    expect(controller.getSnapshot().settings.contextMenu).toBe(true);
    expect(controller.getSnapshot().settings.style).toBe("banner");
    expect(controller.getSnapshot().settings.coverPosition).toBe("top-right");
    expect(controller.isGameFinished(65540)).toBe(true);
    expect(getSteamHltbOverride(65540)).toBe(4031);
    expect(getSteamFinishedOverride(65540)).toBe(true);

    // Toggle Steam game off: preserves HLTB override while clearing finished.
    await controller.toggleGameFinished(65540);
    expect(controller.isGameFinished(65540)).toBe(false);
    expect(getSteamHltbOverride(65540)).toBe(4031);

    // Toggle non-Steam shortcut on & off.
    const shortcutId = 0x80000042;
    expect(controller.isGameFinished(shortcutId)).toBe(false);
    await controller.toggleGameFinished(shortcutId, "Chrono");
    expect(controller.isGameFinished(shortcutId)).toBe(true);
    expect(metadataCache[String(shortcutId)]?.finished).toBe(true);

    await controller.toggleGameFinished(shortcutId, "Chrono");
    expect(controller.isGameFinished(shortcutId)).toBe(false);
    expect(finishedEvents).toHaveBeenCalled();

    // External metadataCache / SteamOverride mutations also notify listeners.
    finishedEvents.mockClear();
    setMetadataCacheEntry(shortcutId, makeMetadata({ title: "Chrono", finished: true }));
    expect(controller.isGameFinished(shortcutId)).toBe(true);
    expect(finishedEvents).toHaveBeenCalledTimes(1);

    removeMetadataCacheEntry(shortcutId);
    expect(controller.isGameFinished(shortcutId)).toBe(false);
    expect(finishedEvents).toHaveBeenCalledTimes(2);

    setSteamOverrideCached(65540, { hltb_game_id: 4031, finished: true });
    expect(controller.isGameFinished(65540)).toBe(true);
    expect(finishedEvents).toHaveBeenCalledTimes(3);

    // Removed/non-numeric PlayTime game IDs load and toggle cleanly.
    expect(controller.isGameFinished("snes_super_metroid")).toBe(true);
    await controller.toggleGameFinished("snes_super_metroid", "Super Metroid");
    expect(controller.isGameFinished("snes_super_metroid")).toBe(false);
    await controller.toggleGameFinished("snes_super_metroid", "Super Metroid");
    expect(controller.isGameFinished("snes_super_metroid")).toBe(true);

    controller.stop();
  });

  it("publishes settings optimistically, queues rapid edits, and rolls back on save failure", async () => {
    let resolveSave!: (value: FinishedBadgeSettings) => void;
    let rejectSecond!: (error: Error) => void;
    const setMock = vi
      .fn<(settings: FinishedBadgeSettings) => Promise<FinishedBadgeSettings>>()
      .mockImplementationOnce(() => new Promise((resolve) => { resolveSave = resolve; }))
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectSecond = reject; }));

    const controller = new FinishedBadgeController({
      get: vi.fn(async () => DEFAULT_FINISHED_BADGE_SETTINGS),
      set: setMock,
      getAllSteamOverrides: vi.fn(async () => ({})),
      setGameFinished: vi.fn(),
    });
    controller.mount();
    await flush();

    const p1 = controller.setSettings({ ...DEFAULT_FINISHED_BADGE_SETTINGS, coverPosition: "top-right" });
    expect(controller.getSnapshot().settings.coverPosition).toBe("top-right");
    resolveSave({ ...DEFAULT_FINISHED_BADGE_SETTINGS, coverPosition: "top-right" });
    expect(await p1).toBe(true);

    const p2 = controller.setSettings({ ...DEFAULT_FINISHED_BADGE_SETTINGS, coverPosition: "top-right", style: "sash" });
    expect(controller.getSnapshot().settings.style).toBe("sash");
    rejectSecond(new Error("disk full"));
    expect(await p2).toBe(false);
    expect(controller.getSnapshot().settings.style).toBe("medallion");
    expect(controller.getSnapshot().settingsError).toContain("disk full");

    controller.stop();
  });
});
