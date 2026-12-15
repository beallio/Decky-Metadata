import { getSteamFinishedOverride } from "../hltb/steamOverrides";
import { metadataCache } from "../steam/core";
import type { FinishedBadgeSettings } from "../types";

const SHORTCUT_APP_ID_BOUNDARY = 0x80000000;

/**
 * Finished `game_id`s synced from PlayTime's SQLite `game_finished` table.
 * Covers removed games (e.g. deleted SNES shortcuts) and non-numeric legacy IDs
 * that no longer exist in Steam's active library.
 */
const playtimeFinishedIds = new Set<string>();

export const replacePlayTimeFinishedStates = (entries: Record<string, boolean> | null | undefined): void => {
  playtimeFinishedIds.clear();
  if (!entries) return;
  for (const [gameId, finished] of Object.entries(entries)) {
    if (gameId && finished === true) playtimeFinishedIds.add(gameId);
  }
};

export const setPlayTimeFinishedState = (gameId: string | number, finished: boolean): void => {
  const key = String(gameId).trim();
  if (!key) return;
  if (finished) playtimeFinishedIds.add(key);
  else playtimeFinishedIds.delete(key);
};

export const isGameFinished = (appIdOrGameId: number | string): boolean => {
  if (typeof appIdOrGameId === "string") {
    const trimmed = appIdOrGameId.trim();
    if (!trimmed) return false;
    if (playtimeFinishedIds.has(trimmed)) return true;
    if (!/^\d+$/.test(trimmed)) return false;
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > 0xffffffff) return false;
    if (parsed >= SHORTCUT_APP_ID_BOUNDARY) {
      return metadataCache[trimmed]?.finished === true;
    }
    return getSteamFinishedOverride(parsed);
  }
  if (!Number.isSafeInteger(appIdOrGameId) || appIdOrGameId <= 0 || appIdOrGameId > 0xffffffff) {
    return false;
  }
  if (appIdOrGameId >= SHORTCUT_APP_ID_BOUNDARY) {
    if (metadataCache[String(appIdOrGameId)]?.finished === true) return true;
    return playtimeFinishedIds.has(String(appIdOrGameId));
  }
  if (getSteamFinishedOverride(appIdOrGameId)) return true;
  return playtimeFinishedIds.has(String(appIdOrGameId));
};

export const shouldShowPlayTimeCoverBadge = (
  settings: Pick<FinishedBadgeSettings, "enabled" | "playtimeCoverStyle">,
  finished: boolean,
): boolean => finished && settings.enabled && settings.playtimeCoverStyle !== "off";

export const shouldShowPlayTimeRowTag = (
  settings: Pick<FinishedBadgeSettings, "enabled" | "playtimeCoverStyle" | "playtimeRowTag">,
  finished: boolean,
): boolean => {
  if (!finished) return false;
  if (settings.playtimeRowTag === "off") return false;
  if (settings.playtimeRowTag === "always") return true;
  return !shouldShowPlayTimeCoverBadge(settings, finished);
};
