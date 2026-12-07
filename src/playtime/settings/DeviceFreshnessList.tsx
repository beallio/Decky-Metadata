import { DropdownItem, Field } from "@decky/ui";
import type { PlaytimeScope, PlaytimeSyncStatus } from "../api";
import { useT } from "../../i18n";
import { formatPlaytimeDate } from "../formatters";
import { inlineStatusStyle } from "../../styles";

type DeviceFreshnessListProps = {
  status: PlaytimeSyncStatus | null;
  scope: PlaytimeScope;
  disabled?: boolean;
  onScopeChange: (scope: PlaytimeScope) => void;
};

const shortDeviceId = (id: string) => id.length > 14 ? `${id.slice(0, 6)}…${id.slice(-4)}` : id;

export function DeviceFreshnessList({ status, scope, disabled = false, onScopeChange }: DeviceFreshnessListProps) {
  const t = useT();
  const options = [
    { data: "device" as const, label: t("playtimeSetup.thisDevice") },
    { data: "all" as const, label: t("playtimeSetup.allDevices") },
  ];
  const devices = status
    ? [
        { device_id: status.device_id, last_seen: status.last_sync_at, failed: Boolean(status.last_error) },
        ...status.peers.map((peer) => ({
          device_id: peer.device_id,
          last_seen: peer.mtime || peer.imported_at,
          failed: Boolean(status.last_error),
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
    {!status ? null : devices.length === 0 ? (
      <Field focusable={false}>{t("playtimeSetup.noDeviceData")}</Field>
    ) : devices.map((device) => {
      const timestamp = Number(device.last_seen);
      const fresh = Number.isFinite(timestamp) && timestamp > 0 && Date.now() / 1000 - timestamp < 86_400;
      const freshness = device.failed ? "error" : fresh ? "success" : "warning";
      const freshnessText = device.failed
        ? t("playtimeSetup.freshnessFailed")
        : fresh ? t("playtimeSetup.freshnessCurrent") : t("playtimeSetup.freshnessStale");
      const lastSynced = formatPlaytimeDate(Number.isFinite(timestamp) ? timestamp : null) || t("playtimeSetup.neverSynced");
      return <Field
        key={device.device_id}
        label={t("playtimeSetup.deviceLabel")}
        description={`${shortDeviceId(device.device_id)} · ${t("playtimeSetup.lastSynced", { value: lastSynced })}`}
        focusable={false}
        childrenLayout="below"
      >
        <div style={inlineStatusStyle(freshness)}>{freshnessText}</div>
      </Field>;
    })}
  </>;
}
