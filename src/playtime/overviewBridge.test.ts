import { afterEach, describe, expect, it, vi } from "vitest";
import { clearPlaytimeSnapshots, applyPlaytimeToOverview } from "./overviewBridge";
import { setPlaytimeOverviewProvider } from "./overviewProvider";

vi.mock("@decky/ui", () => ({ afterPatch: vi.fn(), findInReactTree: vi.fn() }));

const makeOverview = (appId: number, appType: number) => ({
  appid: appId,
  app_type: appType,
  BIsShortcut: () => appType === 1073741824,
  BIsModOrShortcut: () => appType === 1073741824,
  minutes_playtime_forever: 12,
  minutes_playtime_last_two_weeks: 3,
  rt_last_time_locally_played: 101,
  rt_last_time_played: 102,
  rt_last_time_played_or_installed: 103,
});

afterEach(() => {
  setPlaytimeOverviewProvider(null);
  clearPlaytimeSnapshots();
});

describe("PlayTime overview bridge", () => {
  it("writes numeric Steam overview fields for shortcuts and restores their native values", () => {
    const appId = 2155012430;
    const overview = makeOverview(appId, 1073741824);
    const entry = { secondsForever: 90, secondsLastTwoWeeks: 150, lastPlayedUnix: 123456, isMerged: false };
    setPlaytimeOverviewProvider({
      get: (id) => id === appId ? entry : undefined,
      appIds: () => [appId],
      isMergedPlaytimeEnabled: () => false,
    });

    expect(applyPlaytimeToOverview(appId, overview)).toBe(true);
    expect(overview.minutes_playtime_forever).toBe(1.5);
    expect(typeof overview.minutes_playtime_forever).toBe("number");
    expect(overview.minutes_playtime_last_two_weeks).toBe(2.5);
    expect(overview.rt_last_time_locally_played).toBe(123456);
    expect(overview.rt_last_time_played).toBe(123456);
    expect(overview.rt_last_time_played_or_installed).toBe(123456);

    setPlaytimeOverviewProvider(null);
    expect(applyPlaytimeToOverview(appId, overview)).toBe(true);
    expect(overview).toMatchObject({
      minutes_playtime_forever: 12,
      minutes_playtime_last_two_weeks: 3,
      rt_last_time_locally_played: 101,
      rt_last_time_played: 102,
      rt_last_time_played_or_installed: 103,
    });
  });

  it("leaves Steam games untouched unless the merged-parent rule applies", () => {
    const appId = 55150;
    const game = makeOverview(appId, 1);
    let mergedEnabled = false;
    let entry = { secondsForever: 60, secondsLastTwoWeeks: 30, lastPlayedUnix: 98765, isMerged: false };
    setPlaytimeOverviewProvider({
      get: (id) => id === appId ? entry : undefined,
      appIds: () => [appId],
      isMergedPlaytimeEnabled: () => mergedEnabled,
    });
    expect(applyPlaytimeToOverview(appId, game)).toBe(false);
    expect(game.minutes_playtime_forever).toBe(12);

    entry = { ...entry, isMerged: true };
    expect(applyPlaytimeToOverview(appId, game)).toBe(false);
    expect(game.minutes_playtime_forever).toBe(12);

    mergedEnabled = true;
    expect(applyPlaytimeToOverview(appId, game)).toBe(true);
    expect(game.minutes_playtime_forever).toBe(1);
    expect(game.rt_last_time_played).toBe(98765);

    mergedEnabled = false;
    expect(applyPlaytimeToOverview(appId, game)).toBe(true);
    expect(game.minutes_playtime_forever).toBe(12);
  });
});
