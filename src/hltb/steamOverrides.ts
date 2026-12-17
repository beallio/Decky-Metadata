import type { SteamOverride } from "../types";

const MAX_STEAM_APP_ID = 0x7fffffff;

const validPositiveId = (value: unknown): number | null => {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 && id <= MAX_STEAM_APP_ID ? id : null;
};

const overrides = new Map<number, SteamOverride>();
const listeners = new Set<() => void>();

const notify = () => {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // One unmounting view cannot block other listeners.
    }
  }
};

const normalizeOverride = (value: SteamOverride | null | undefined): SteamOverride | null => {
  if (!value || typeof value !== "object") return null;
  const hltbId = validPositiveId(value.hltb_game_id);
  const finished = value.finished === true;
  if (hltbId === null && !finished) return null;
  const normalized: SteamOverride = {};
  if (hltbId !== null) normalized.hltb_game_id = hltbId;
  if (finished) normalized.finished = true;
  return normalized;
};

const sameOverride = (a: SteamOverride | undefined, b: SteamOverride | null): boolean => {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return (a.hltb_game_id ?? null) === (b.hltb_game_id ?? null) && Boolean(a.finished) === Boolean(b.finished);
};

export const getSteamOverrideCached = (appId: number): SteamOverride | undefined => {
  const id = validPositiveId(appId);
  return id === null ? undefined : overrides.get(id);
};

export const getSteamHltbOverride = (appId: number): number | null =>
  validPositiveId(getSteamOverrideCached(appId)?.hltb_game_id);

export const getSteamFinishedOverride = (appId: number): boolean =>
  getSteamOverrideCached(appId)?.finished === true;

export const setSteamOverrideCached = (appId: number, value: SteamOverride | null): void => {
  const id = validPositiveId(appId);
  if (id === null) return;
  const normalized = normalizeOverride(value);
  const previous = overrides.get(id);
  if (sameOverride(previous, normalized)) return;
  if (normalized === null) {
    overrides.delete(id);
  } else {
    overrides.set(id, normalized);
  }
  notify();
};

export const replaceSteamOverrides = (entries: Record<string, SteamOverride> | null | undefined): void => {
  overrides.clear();
  if (entries && typeof entries === "object") {
    for (const [key, entry] of Object.entries(entries)) {
      const appId = validPositiveId(key);
      const normalized = normalizeOverride(entry);
      if (appId !== null && normalized !== null) {
        overrides.set(appId, normalized);
      }
    }
  }
  notify();
};

export const clearSteamOverrideCache = (): void => {
  if (overrides.size === 0) return;
  overrides.clear();
  notify();
};

export const subscribeSteamOverrides = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
