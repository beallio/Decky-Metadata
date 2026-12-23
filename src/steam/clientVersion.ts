import { frontendLog } from "../backend";
import * as log from "../log";
import { steamInternals } from "./core";

type SteamSystemBoundary = {
  GetSystemInfo?: () => Promise<{ nSteamVersion?: number; sSteamBuildDate?: string }>;
};

/** Log the running Steam client's version, which only the frontend can read. */
export const logSteamClientVersion = async (): Promise<void> => {
  try {
    const system = steamInternals().SteamClient?.System as SteamSystemBoundary | undefined;
    // Name only the version fields: the full reply also holds the device's hostname.
    const info = await system?.GetSystemInfo?.();
    await frontendLog("load", "steam client version", {
      steam: info?.nSteamVersion ?? "Unknown",
      built: info?.sSteamBuildDate ?? "Unknown",
    }, "info");
  } catch (error) {
    log.warn("bridge", "Steam client version log failed", error);
  }
};
