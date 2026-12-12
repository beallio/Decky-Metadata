import { DropdownItem, Field } from "@decky/ui";
import type { PlaytimeScope, PlaytimeSyncPeer, PlaytimeSyncStatus } from "../api";
import { formatDateTime, useT } from "../../i18n";
import { inlineStatusStyle } from "../../styles";

type DeviceFreshnessListProps = {
  status: PlaytimeSyncStatus | null;
  peerStatuses?: PlaytimeSyncPeer[];
  scope: PlaytimeScope;
  disabled?: boolean;
  onScopeChange: (scope: PlaytimeScope) => void;
};

const shortDeviceId = (id: string) => id.length > 14 ? `${id.slice(0, 6)}…${id.slice(-4)}` : id;

export function DeviceFreshnessList({ status, peerStatuses = [], scope, disabled = false, onScopeChange }: DeviceFreshnessListProps) {
  const t = useT();
  const options = [
    { data: "device" as const, label: t("playtimeSetup.thisDevice") },
    { data: "all" as const, label: t("playtimeSetup.allDevices") },
  ];
  const failedPeers = new Set(peerStatuses
    .filter((peer) => peer.status === "invalid" || Boolean(peer.error))
    .map((peer) => peer.device_id));
  const syncConfigured = Boolean(status && status.mode !== "none");
  const devices = syncConfigured && status
    ? [
        { device_id: status.device_id, last_seen: status.last_sync_at, failed: Boolean(status.last_error), isLocal: true },
        ...status.peers.map((peer) => ({
          device_id: peer.device_id,
          last_seen: peer.imported_at,
          failed: failedPeers.has(peer.device_id),
          isLocal: peer.device_id === status.device_id,
        })),
        ...[...failedPeers].map((device_id) => ({
          device_id,
          last_seen: null,
          failed: true,
          isLocal: device_id === status.device_id,
        })),
      ].filter((device, index, all) => all.findIndex((entry) => entry.device_id === device.device_id) === index)
    : [];

  return <>
    <DropdownItem
      label={t("playtimeSetup.scopeLabel")}
      rgOptions={options}
      selectedOption={scope}
      disabled={disabled}
      onChange={(option) => onScopeChange(option.data)}
    />
    {!syncConfigured ? null : <>
      <Field focusable={false} childrenLayout="below"><div>{t("playtimeSetup.deviceHint")}</div></Field>
      {devices.length === 0 ? (
        <Field focusable={false} childrenLayout="below"><div>{t("playtimeSetup.noDeviceData")}</div></Field>
      ) : devices.map((device) => {
        const timestamp = Number(device.last_seen);
        const synced = Number.isFinite(timestamp) && timestamp > 0;
        const fresh = synced && Date.now() / 1000 - timestamp < 86_400;
        const freshness = device.failed ? "error" : !synced ? "idle" : fresh ? "success" : "warning";
        const freshnessText = device.failed
          ? t("playtimeSetup.freshnessFailed")
          : !synced ? t("playtimeSetup.neverSynced")
          : fresh ? t("playtimeSetup.freshnessCurrent") : t("playtimeSetup.freshnessStale");
        return <Field
          key={device.device_id}
          label={device.isLocal ? t("playtimeSetup.thisDevice") : shortDeviceId(device.device_id)}
          description={synced ? t("playtimeSetup.lastSynced", { value: formatDateTime(new Date(timestamp * 1000)) }) : undefined}
          focusable={false}
        >
          <div style={inlineStatusStyle(freshness)}>{freshnessText}</div>
        </Field>;
      })}
    </>}
  </>;
}

