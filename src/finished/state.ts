import { getSteamFinishedOverride } from "../hltb/steamOverrides";
import { metadataCache } from "../steam/core";

const SHORTCUT_APP_ID_BOUNDARY = 0x80000000;

export const isGameFinished = (appId: number): boolean => {
  if (!Number.isSafeInteger(appId) || appId <= 0 || appId > 0xffffffff) return false;
  if (appId >= SHORTCUT_APP_ID_BOUNDARY) {
    return metadataCache[String(appId)]?.finished === true;
  }
  return getSteamFinishedOverride(appId);
};
