import { isNativeNonSteamShortcut, isNativeSteamGame } from "../steam/core";
import { traceFieldChange } from "../steam/fieldChangeTrace";
import type { PlaytimeOverviewEntry } from "./overviewProvider";
import { getPlaytimeOverviewProvider } from "./overviewProvider";

const OVERVIEW_FIELDS = [
  "minutes_playtime_forever",
  "minutes_playtime_last_two_weeks",
  "rt_last_time_locally_played",
  "rt_last_time_played",
  "rt_last_time_played_or_installed",
] as const;

const DETAILS_FIELDS = [
  "nPlaytimeForever",
  "rtLastTimePlayed",
] as const;

type OverviewField = (typeof OVERVIEW_FIELDS)[number];
type DetailsField = (typeof DETAILS_FIELDS)[number];
type OverviewLike = Record<string, unknown>;
type OverviewValues = Partial<Record<OverviewField, unknown>>;
type DetailsValues = Partial<Record<DetailsField, unknown>>;
type FieldSnapshot<K extends string> = {
  target: OverviewLike;
  original: Partial<Record<K, unknown>>;
  applied: Partial<Record<K, unknown>>;
};
type OverviewSnapshot = FieldSnapshot<OverviewField>;
type DetailsSnapshot = FieldSnapshot<DetailsField>;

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
  const values: OverviewValues = {
    minutes_playtime_forever: Math.max(1, Math.round(entry.secondsForever / 60)),
    minutes_playtime_last_two_weeks: Math.round(entry.secondsLastTwoWeeks / 60),
  };
  if (entry.lastPlayedUnix > 0) {
    values.rt_last_time_locally_played = entry.lastPlayedUnix;
    values.rt_last_time_played = entry.lastPlayedUnix;
    values.rt_last_time_played_or_installed = entry.lastPlayedUnix;
  }
  return values;
};

const restoreFields = <K extends string>(
  fields: readonly K[],
  target: OverviewLike,
  snapshot: FieldSnapshot<K>,
): boolean => {
  let changed = false;
  for (const field of fields) {
    const current = readField(target, field);
    if (
      Object.prototype.hasOwnProperty.call(snapshot.applied, field) &&
      Object.is(current, snapshot.applied[field]) &&
      !Object.is(current, snapshot.original[field])
    ) changed = writeField(target, field, snapshot.original[field]) || changed;
  }
  return changed;
};

const applyFields = <K extends string>(
  appId: number,
  fields: readonly K[],
  target: OverviewLike,
  values: Partial<Record<K, unknown>>,
  snapshot: FieldSnapshot<K>,
): boolean => {
  let changed = false;
  for (const field of fields) {
    if (Object.prototype.hasOwnProperty.call(values, field)) {
      const value = values[field];
      const previous = readField(target, field);
      if (!Object.is(previous, value)) {
        changed = writeField(target, field, value) || changed;
        traceFieldChange(appId, field, previous, value, readField(target, field));
      }
      if (Object.is(readField(target, field), value)) snapshot.applied[field] = value;
    } else if (Object.prototype.hasOwnProperty.call(snapshot.applied, field)) {
      const current = readField(target, field);
      if (Object.is(current, snapshot.applied[field]) && !Object.is(current, snapshot.original[field])) {
        changed = writeField(target, field, snapshot.original[field]) || changed;
        traceFieldChange(appId, field, current, snapshot.original[field], readField(target, field));
      }
      delete snapshot.applied[field];
    }
  }
  return changed;
};

const prepareSnapshot = <K extends string>(
  map: Map<number, FieldSnapshot<K>>,
  appId: number,
  fields: readonly K[],
  target: OverviewLike,
): FieldSnapshot<K> => {
  let snapshot = map.get(appId);
  if (!snapshot) {
    const original: Partial<Record<K, unknown>> = {};
    for (const field of fields) original[field] = readField(target, field);
    snapshot = { target, original, applied: {} };
    map.set(appId, snapshot);
    return snapshot;
  }
  for (const field of fields) {
    const current = readField(target, field);
    if (
      !Object.prototype.hasOwnProperty.call(snapshot.applied, field) ||
      !Object.is(current, snapshot.applied[field])
    ) snapshot.original[field] = current;
  }
  snapshot.target = target;
  return snapshot;
};

const restoreOverview = (appId: number, overview: OverviewLike, snapshot: OverviewSnapshot): boolean => {
  const changed = restoreFields(OVERVIEW_FIELDS, overview, snapshot);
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
  const existing = overviewSnapshots.get(appId);
  if (!values) return existing ? restoreOverview(appId, overview, existing) : false;

  const snapshot = prepareSnapshot(overviewSnapshots, appId, OVERVIEW_FIELDS, overview);
  return applyFields(appId, OVERVIEW_FIELDS, overview, values, snapshot);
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
  const existing = detailsSnapshots.get(appId);

  if (!values || typeof values.minutes_playtime_forever !== "number") {
    if (!existing) return false;
    const restored = restoreFields(DETAILS_FIELDS, details ?? existing.target, existing);
    detailsSnapshots.delete(appId);
    return restored;
  }

  const detailValues: DetailsValues = { nPlaytimeForever: values.minutes_playtime_forever };
  if (typeof values.rt_last_time_played === "number" && values.rt_last_time_played > 0) {
    detailValues.rtLastTimePlayed = values.rt_last_time_played;
  }
  const snapshot = prepareSnapshot(detailsSnapshots, appId, DETAILS_FIELDS, details!);
  return applyFields(appId, DETAILS_FIELDS, details!, detailValues, snapshot);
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
  const changed = restoreFields(DETAILS_FIELDS, details ?? snapshot.target, snapshot);
  detailsSnapshots.delete(appId);
  return changed;
};

/** Drop snapshots for stale native objects after metadata patches are removed. */
export const clearPlaytimeSnapshots = (): void => {
  overviewSnapshots.clear();
  detailsSnapshots.clear();
};
