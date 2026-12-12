import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyPlaytimeToDetails,
  applyPlaytimeToOverview,
  clearPlaytimeSnapshots,
  getPlaytimeOverviewAppIds,
  restorePlaytimeDetails,
  restorePlaytimeOverview,
} from "./overviewBridge";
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
  it("writes integer minute Steam overview fields for shortcuts and restores their native values", () => {
    const appId = 2155012430;
    const overview = makeOverview(appId, 1073741824);
    const entry = { secondsForever: 90, secondsLastTwoWeeks: 150, lastPlayedUnix: 123456, isMerged: false };
    setPlaytimeOverviewProvider({
      get: (id) => id === appId ? entry : undefined,
      appIds: () => [appId],
      isMergedPlaytimeEnabled: () => false,
    });

    expect(applyPlaytimeToOverview(appId, overview)).toBe(true);
    expect(overview.minutes_playtime_forever).toBe(2);
    expect(Number.isInteger(overview.minutes_playtime_forever)).toBe(true);
    expect(overview.minutes_playtime_last_two_weeks).toBe(3);
    expect(Number.isInteger(overview.minutes_playtime_last_two_weeks)).toBe(true);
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

  it("rounds sub-minute forever playtime up to 1 minute and preserves existing last-played when lastPlayedUnix <= 0", () => {
    const appId = 2155012431;
    const overview = makeOverview(appId, 1073741824);
    const details = { nPlaytimeForever: 12, rtLastTimePlayed: 555555 };
    let entry = { secondsForever: 20, secondsLastTwoWeeks: 20, lastPlayedUnix: 0, isMerged: false };
    setPlaytimeOverviewProvider({
      get: (id) => id === appId ? entry : undefined,
      appIds: () => [appId],
      isMergedPlaytimeEnabled: () => false,
    });

    expect(applyPlaytimeToOverview(appId, overview)).toBe(true);
    expect(overview.minutes_playtime_forever).toBe(1);
    expect(overview.minutes_playtime_last_two_weeks).toBe(0);
    expect(overview.rt_last_time_locally_played).toBe(101);
    expect(overview.rt_last_time_played).toBe(102);
    expect(overview.rt_last_time_played_or_installed).toBe(103);

    expect(applyPlaytimeToDetails(appId, details, overview)).toBe(true);
    expect(details.nPlaytimeForever).toBe(1);
    expect(details.rtLastTimePlayed).toBe(555555);

    // Updating with a positive lastPlayedUnix updates rtLastTimePlayed, and clearing restores it.
    entry = { secondsForever: 72, secondsLastTwoWeeks: 72, lastPlayedUnix: 1_700_000_000, isMerged: false };
    expect(applyPlaytimeToOverview(appId, overview)).toBe(true);
    expect(overview.minutes_playtime_forever).toBe(1);
    expect(overview.minutes_playtime_last_two_weeks).toBe(1);
    expect(overview.rt_last_time_played).toBe(1_700_000_000);
    expect(applyPlaytimeToDetails(appId, details, overview)).toBe(true);
    expect(details.nPlaytimeForever).toBe(1);
    expect(details.rtLastTimePlayed).toBe(1_700_000_000);

    // Switching back to manual-only (lastPlayedUnix: 0) restores native last-played timestamps.
    entry = { secondsForever: 180, secondsLastTwoWeeks: 0, lastPlayedUnix: 0, isMerged: false };
    expect(applyPlaytimeToOverview(appId, overview)).toBe(true);
    expect(overview.rt_last_time_played).toBe(102);
    expect(applyPlaytimeToDetails(appId, details, overview)).toBe(true);
    expect(details.nPlaytimeForever).toBe(3);
    expect(details.rtLastTimePlayed).toBe(555555);

    expect(restorePlaytimeDetails(appId, details)).toBe(true);
    expect(details).toEqual({ nPlaytimeForever: 12, rtLastTimePlayed: 555555 });
  });

  it("refreshes original snapshot for previously unwritten fields before overwriting them later", () => {
    const appId = 2155012433;
    const overview = {
      ...makeOverview(appId, 1073741824),
      rt_last_time_locally_played: 0,
      rt_last_time_played: 0,
      rt_last_time_played_or_installed: 0,
    };
    const details = { nPlaytimeForever: 12, rtLastTimePlayed: 0 };
    let entry = { secondsForever: 300, secondsLastTwoWeeks: 0, lastPlayedUnix: 0, isMerged: false };
    setPlaytimeOverviewProvider({
      get: (id) => id === appId ? entry : undefined,
      appIds: () => [appId],
      isMergedPlaytimeEnabled: () => false,
    });

    // Step 1: manual-only adjustment omits last-played fields from snapshot.applied.
    expect(applyPlaytimeToOverview(appId, overview)).toBe(true);
    expect(applyPlaytimeToDetails(appId, details, overview)).toBe(true);
    expect(overview.rt_last_time_played).toBe(0);
    expect(details.rtLastTimePlayed).toBe(0);

    // Step 2: Steam natively records a real last-played timestamp while PlayTime is not managing those fields.
    overview.rt_last_time_locally_played = 1_700_000_100;
    overview.rt_last_time_played = 1_700_000_100;
    overview.rt_last_time_played_or_installed = 1_700_000_100;
    details.rtLastTimePlayed = 1_700_000_100;

    // Step 3: a later PlayTime session writes last-played fields.
    entry = { secondsForever: 600, secondsLastTwoWeeks: 300, lastPlayedUnix: 1_700_000_500, isMerged: false };
    expect(applyPlaytimeToOverview(appId, overview)).toBe(true);
    expect(applyPlaytimeToDetails(appId, details, overview)).toBe(true);
    expect(overview.rt_last_time_played).toBe(1_700_000_500);
    expect(details.rtLastTimePlayed).toBe(1_700_000_500);

    // Step 4: disabling PlayTime restores Steam's real timestamp instead of wiping it back to stale 0.
    setPlaytimeOverviewProvider(null);
    expect(applyPlaytimeToOverview(appId, overview)).toBe(true);
    expect(applyPlaytimeToDetails(appId, details, overview)).toBe(true);
    expect(overview.rt_last_time_locally_played).toBe(1_700_000_100);
    expect(overview.rt_last_time_played).toBe(1_700_000_100);
    expect(overview.rt_last_time_played_or_installed).toBe(1_700_000_100);
    expect(details.rtLastTimePlayed).toBe(1_700_000_100);
  });

  it("keeps Steam overview and details untouched when PlayTime has no entry for the app", () => {
    const appId = 2155012432;
    const overview = makeOverview(appId, 1073741824);
    const details = { nPlaytimeForever: 42, rtLastTimePlayed: 999999 };
    setPlaytimeOverviewProvider({
      get: () => undefined,
      appIds: () => [],
      isMergedPlaytimeEnabled: () => false,
    });

    expect(applyPlaytimeToOverview(appId, overview)).toBe(false);
    expect(applyPlaytimeToDetails(appId, details, overview)).toBe(false);
    expect(overview).toMatchObject({
      minutes_playtime_forever: 12,
      minutes_playtime_last_two_weeks: 3,
      rt_last_time_locally_played: 101,
      rt_last_time_played: 102,
      rt_last_time_played_or_installed: 103,
    });
    expect(details).toEqual({ nPlaytimeForever: 42, rtLastTimePlayed: 999999 });
  });

  it("leaves Steam games untouched unless the merged-parent rule applies", () => {
    const appId = 55150;
    const game = makeOverview(appId, 1);
    const details = { nPlaytimeForever: 12, rtLastTimePlayed: 102 };
    let mergedEnabled = false;
    let entry = { secondsForever: 60, secondsLastTwoWeeks: 30, lastPlayedUnix: 98765, isMerged: false };
    setPlaytimeOverviewProvider({
      get: (id) => id === appId ? entry : undefined,
      appIds: () => [appId],
      isMergedPlaytimeEnabled: () => mergedEnabled,
    });
    expect(applyPlaytimeToOverview(appId, game)).toBe(false);
    expect(applyPlaytimeToDetails(appId, details, game)).toBe(false);
    expect(game.minutes_playtime_forever).toBe(12);
    expect(details.rtLastTimePlayed).toBe(102);

    entry = { ...entry, isMerged: true };
    expect(applyPlaytimeToOverview(appId, game)).toBe(false);
    expect(game.minutes_playtime_forever).toBe(12);

    mergedEnabled = true;
    expect(applyPlaytimeToOverview(appId, game)).toBe(true);
    expect(applyPlaytimeToDetails(appId, details, game)).toBe(true);
    expect(game.minutes_playtime_forever).toBe(1);
    expect(game.rt_last_time_played).toBe(98765);
    expect(details.nPlaytimeForever).toBe(1);
    expect(details.rtLastTimePlayed).toBe(98765);

    mergedEnabled = false;
    expect(applyPlaytimeToOverview(appId, game)).toBe(true);
    expect(applyPlaytimeToDetails(appId, details, game)).toBe(true);
    expect(game.minutes_playtime_forever).toBe(12);
    expect(details).toEqual({ nPlaytimeForever: 12, rtLastTimePlayed: 102 });
  });

  it("restores retained Steam values by id alone when the app is unloaded before its account returns", () => {
    const appId = 2155012434;
    const overview = makeOverview(appId, 1073741824);
    const details = { nPlaytimeForever: 12, rtLastTimePlayed: 102 };
    setPlaytimeOverviewProvider({
      get: (id) => id === appId
        ? { secondsForever: 90, secondsLastTwoWeeks: 150, lastPlayedUnix: 123456, isMerged: false }
        : undefined,
      appIds: () => [appId],
      isMergedPlaytimeEnabled: () => false,
    });
    expect(applyPlaytimeToOverview(appId, overview)).toBe(true);
    expect(applyPlaytimeToDetails(appId, details, overview)).toBe(true);
    expect(overview.minutes_playtime_forever).toBe(2);
    expect(details.nPlaytimeForever).toBe(2);

    // Disabling PlayTime keeps the snapshot ids so unloaded objects are still restored in place.
    setPlaytimeOverviewProvider(null);
    expect(getPlaytimeOverviewAppIds().has(appId)).toBe(true);
    expect(restorePlaytimeOverview(appId)).toBe(true);
    expect(overview).toMatchObject({
      minutes_playtime_forever: 12,
      minutes_playtime_last_two_weeks: 3,
      rt_last_time_locally_played: 101,
      rt_last_time_played: 102,
      rt_last_time_played_or_installed: 103,
    });
    expect(getPlaytimeOverviewAppIds().has(appId)).toBe(false);
    expect(restorePlaytimeOverview(appId)).toBe(false);

    expect(restorePlaytimeDetails(appId)).toBe(true);
    expect(details).toEqual({ nPlaytimeForever: 12, rtLastTimePlayed: 102 });
    expect(restorePlaytimeDetails(appId)).toBe(false);
  });

  it("stops publishing the previous account's app ids after a user switch clears snapshots", () => {
    const previous = 2155012435;
    const next = 2155012436;
    setPlaytimeOverviewProvider({
      get: (id) => id === previous
        ? { secondsForever: 90, secondsLastTwoWeeks: 150, lastPlayedUnix: 123456, isMerged: false }
        : undefined,
      appIds: () => [previous],
      isMergedPlaytimeEnabled: () => false,
    });
    expect(applyPlaytimeToOverview(previous, makeOverview(previous, 1073741824))).toBe(true);
    expect(getPlaytimeOverviewAppIds().has(previous)).toBe(true);

    // A Steam account switch clears snapshots before the next account's library is patched.
    clearPlaytimeSnapshots();
    setPlaytimeOverviewProvider({
      get: () => undefined,
      appIds: () => [next],
      isMergedPlaytimeEnabled: () => false,
    });
    expect([...getPlaytimeOverviewAppIds()]).toEqual([next]);

    // The previous account's ids are no longer claimed, so the bridge leaves Steam values alone.
    expect(applyPlaytimeToOverview(previous, makeOverview(previous, 1073741824))).toBe(false);
  });
});
