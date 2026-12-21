import type { PlaytimeSyncStatus } from "./api";

type Translate = (key: string, options?: Record<string, unknown>) => string;

/**
 * Label for a device id in reports and sync lists: named local devices show
 * "<name> (this device)", named peers show their published name, otherwise the
 * caller's local or remote fallback.
 */
export const deviceDisplayName = (
  status: PlaytimeSyncStatus | null | undefined,
  deviceId: string | null | undefined,
  localDeviceId: string | null | undefined,
  t: Translate,
  fallback: string,
): string => {
  if (!deviceId) return "";
  if (localDeviceId && deviceId === localDeviceId) {
    const name = (status?.device_name ?? "").trim();
    return name ? t("playtimeScreens.thisDeviceNamed", { name }) : fallback;
  }
  const peerName = (status?.peers.find((peer) => peer.device_id === deviceId)?.device_name ?? "").trim();
  return peerName || fallback;
};
