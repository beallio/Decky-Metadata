import { isNativeNonSteamShortcut, isNativeSteamGame } from "../steam/core";
import type { PlaytimeOverviewEntry } from "./overviewProvider";
import { getPlaytimeOverviewProvider } from "./overviewProvider";

const OVERVIEW_FIELDS = [
  "minutes_playtime_forever",
  "minutes_playtime_last_two_weeks",
  "rt_last_time_locally_played",
  "rt_last_time_played",
  "rt_last_time_played_or_installed",
] as const;

type OverviewField = (typeof OVERVIEW_FIELDS)[number];
type OverviewLike = Record<string, unknown>;
type OverviewValues = Partial<Record<OverviewField, unknown>>;
type OverviewSnapshot = {
  target: OverviewLike;
  original: OverviewValues;
  applied: OverviewValues;
};
type DetailsSnapshot = { target: OverviewLike; original: unknown; applied: number };

const overviewSnapshots = new Map<number, OverviewSnapshot>();
const detailsSnapshots = new Map<number, DetailsSnapshot>();

export const getPlaytimeOverviewAppIds = (): Set<number> => {
  const appIds = new Set(getPlaytimeOverviewProvider()?.appIds() ?? []);
  for (const appId of overviewSnapshots.keys()) appIds.add(appId);
  return appIds;
};

const readField = (target: OverviewLike | null | undefined, field: string): unknown => {
  try {
    const value = target?.[field];
    return typeof value === "function" ? value.call(target) : value;
  } catch {
    return undefined;
  }
};

const writeField = (target: OverviewLike, field: string, value: unknown): boolean => {
  try {
    const setter = target[`set_${field}`];
    if (typeof setter === "function") setter.call(target, value);
    else target[field] = value;
    return Object.is(readField(target, field), value);
  } catch {
    return false;
  }
};

const eligibleOverview = (
  appId: number,
  overview: OverviewLike,
  entry: PlaytimeOverviewEntry,
  mergedPlaytimeEnabled: boolean,
): boolean => {
  const rawType = overview.app_type;
  const identity = typeof rawType === "function"
    ? {
        appid: appId,
        app_type: readField(overview, "app_type"),
        BIsShortcut: typeof overview.BIsShortcut === "function"
          ? overview.BIsShortcut.bind(overview)
          : undefined,
      }
    : overview;
  return isNativeNonSteamShortcut(identity) ||
    (mergedPlaytimeEnabled && entry.isMerged && isNativeSteamGame(identity));
};

const valuesFor = (entry: PlaytimeOverviewEntry | undefined): OverviewValues | null => {
  if (
    !entry || !Number.isFinite(entry.secondsForever) || entry.secondsForever <= 0 ||
    !Number.isFinite(entry.secondsLastTwoWeeks) || entry.secondsLastTwoWeeks < 0 ||
    !Number.isFinite(entry.lastPlayedUnix)
  ) return null;
  return {
    minutes_playtime_forever: +(entry.secondsForever / 60).toFixed(1),
    minutes_playtime_last_two_weeks: +(entry.secondsLastTwoWeeks / 60).toFixed(1),
    rt_last_time_locally_played: entry.lastPlayedUnix,
    rt_last_time_played: entry.lastPlayedUnix,
    rt_last_time_played_or_installed: entry.lastPlayedUnix,
  };
};

const restoreOverview = (appId: number, overview: OverviewLike, snapshot: OverviewSnapshot): boolean => {
  let changed = false;
  for (const field of OVERVIEW_FIELDS) {
    const current = readField(overview, field);
    if (
      Object.prototype.hasOwnProperty.call(snapshot.applied, field) &&
      Object.is(current, snapshot.applied[field]) &&
      !Object.is(current, snapshot.original[field])
    ) changed = writeField(overview, field, snapshot.original[field]) || changed;
  }
  overviewSnapshots.delete(appId);
  return changed;
};

/** Apply provider fields to native Steam overview objects, retaining Steam's values for restoration. */
export const applyPlaytimeToOverview = (appId: number, overview: OverviewLike): boolean => {
  if (!Number.isFinite(appId) || appId <= 0 || !overview) return false;
  const provider = getPlaytimeOverviewProvider();
  const entry = provider?.get(appId);
  const values = entry && provider && eligibleOverview(
    appId,
    overview,
    entry,
    provider.isMergedPlaytimeEnabled(),
  ) ? valuesFor(entry) : null;
  let snapshot = overviewSnapshots.get(appId);
  if (!values) return snapshot ? restoreOverview(appId, overview, snapshot) : false;

  if (!snapshot) {
    const original: OverviewValues = {};
    for (const field of OVERVIEW_FIELDS) original[field] = readField(overview, field);
    snapshot = { target: overview, original, applied: {} };
    overviewSnapshots.set(appId, snapshot);
  } else {
    for (const field of OVERVIEW_FIELDS) {
      const current = readField(overview, field);
      if (
        Object.prototype.hasOwnProperty.call(snapshot.applied, field) &&
        !Object.is(current, snapshot.applied[field])
      ) snapshot.original[field] = current;
    }
    snapshot.target = overview;
  }

  let changed = false;
  for (const field of OVERVIEW_FIELDS) {
    const value = values[field];
    if (!Object.is(readField(overview, field), value) && writeField(overview, field, value)) changed = true;
    if (Object.is(readField(overview, field), value)) snapshot.applied[field] = value;
  }
  return changed;
};

/** Apply merged/shortcut time to a details object when its native overview is eligible. */
export const applyPlaytimeToDetails = (
  appId: number,
  details: OverviewLike | null | undefined,
  overview: OverviewLike | null | undefined,
): boolean => {
  if (!Number.isFinite(appId) || appId <= 0) return false;
  const provider = getPlaytimeOverviewProvider();
  const entry = details && overview ? provider?.get(appId) : undefined;
  const values = entry && provider && eligibleOverview(
    appId,
    overview!,
    entry,
    provider.isMergedPlaytimeEnabled(),
  ) ? valuesFor(entry) : null;
  const value = values?.minutes_playtime_forever;
  const snapshot = detailsSnapshots.get(appId);

  if (typeof value !== "number") {
    if (!snapshot) return false;
    const target = details ?? snapshot.target;
    const current = readField(target, "nPlaytimeForever");
    const restored = Object.is(current, snapshot.applied) && !Object.is(current, snapshot.original)
      ? writeField(target, "nPlaytimeForever", snapshot.original)
      : false;
    detailsSnapshots.delete(appId);
    return restored;
  }

  const current = readField(details, "nPlaytimeForever");
  const original = snapshot && Object.is(current, snapshot.applied) ? snapshot.original : current;
  if (!snapshot) detailsSnapshots.set(appId, { target: details, original, applied: value });
  else Object.assign(snapshot, { target: details, original, applied: value });
  return Object.is(current, value) ? false : writeField(details, "nPlaytimeForever", value);
};

/** Restore and forget one overview snapshot, including when its app left Steam's map. */
export const restorePlaytimeOverview = (appId: number, overview?: OverviewLike): boolean => {
  const snapshot = overviewSnapshots.get(appId);
  return snapshot ? restoreOverview(appId, overview ?? snapshot.target, snapshot) : false;
};

/** Restore and forget one details snapshot, including after Steam drops its details object. */
export const restorePlaytimeDetails = (appId: number, details?: OverviewLike): boolean => {
  const snapshot = detailsSnapshots.get(appId);
  if (!snapshot) return false;
  const target = details ?? snapshot.target;
  const current = readField(target, "nPlaytimeForever");
  const changed = Object.is(current, snapshot.applied) && !Object.is(current, snapshot.original)
    ? writeField(target, "nPlaytimeForever", snapshot.original)
    : false;
  detailsSnapshots.delete(appId);
  return changed;
};

/** Drop snapshots for stale native objects after metadata patches are removed. */
export const clearPlaytimeSnapshots = (): void => {
  overviewSnapshots.clear();
  detailsSnapshots.clear();
};
