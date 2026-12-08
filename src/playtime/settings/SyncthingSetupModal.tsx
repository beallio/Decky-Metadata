import { ConfirmModal, DialogControlsSection, Field, ScrollPanel, ToggleField } from "@decky/ui";
import type { ComponentType, CSSProperties, ReactNode } from "react";
import { useEffect, useState } from "react";
import { translateBackendError, useT } from "../../i18n";
import { inlineStatusStyle } from "../../styles";
import { statusColor } from "../../tokens";
import { syncSyncthingDetect, syncSyncthingSetup } from "../api";
import type { PlaytimeSyncStatus, SyncthingDetection } from "../api";

type ScrollPanelProps = { children?: ReactNode; style?: CSSProperties };
const ModalScrollPanel = (ScrollPanel ?? "div") as ComponentType<ScrollPanelProps>;
const modalScrollStyle = { maxHeight: "60vh", overflowY: "auto" } as const;

type SyncthingSetupModalProps = {
  status: PlaytimeSyncStatus | null;
  onSaved: () => void | Promise<void>;
  closeModal?: () => void;
};

export function SyncthingSetupModal({ status, onSaved, closeModal }: SyncthingSetupModalProps) {
  const t = useT();
  const [detection, setDetection] = useState<SyncthingDetection | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    void syncSyncthingDetect().then((result) => {
      if (!active) return;
      setDetection(result);
      if (result.detected) {
        const devices = result.devices.filter((device) => device.device_id !== result.my_id);
        const configured = new Set(status?.syncthing.device_ids ?? []);
        setSelected(devices.filter((device) => configured.size ? configured.has(device.device_id) : true).map((device) => device.device_id));
      }
    }).catch((reason: unknown) => {
      if (active) setError(translateBackendError(reason));
    });
    return () => { active = false; };
  }, [status]);

  const save = async () => {
    if (!detection?.detected || busy) return;
    setBusy(true);
    setError("");
    try {
      await syncSyncthingSetup({
        device_ids: selected,
        ...(status?.syncthing.path ? { path: status.syncthing.path } : {}),
      });
      await onSaved();
      closeModal?.();
    } catch (reason) {
      setError(translateBackendError(reason));
    } finally {
      setBusy(false);
    }
  };

  const devices = detection?.detected
    ? detection.devices.filter((device) => device.device_id !== detection.my_id)
    : [];
  return <ConfirmModal
    strTitle={t("playtimeSetup.configureSyncthing")}
    strOKButtonText={t("playtimeSetup.configureAction")}
    strCancelButtonText={t("editor.artwork.cancelAction")}
    bOKDisabled={!detection?.detected || busy}
    bCancelDisabled={busy}
    bDisableBackgroundDismiss={busy}
    onOK={save}
    onCancel={() => { if (!busy) closeModal?.(); }}
    onEscKeypress={() => { if (!busy) closeModal?.(); }}
  >
    <ModalScrollPanel style={modalScrollStyle}>
    <DialogControlsSection style={{ marginTop: 0 }}>
      {detection === null && !error ? <Field focusable={false} childrenLayout="below"><div>{t("playtimeSetup.loading")}</div></Field> : null}
      {detection && !detection.detected ? <Field
        label={<span style={{ color: statusColor("warning") }}>{t("playtimeSetup.syncthingNotDetected")}</span>}
        description={t("playtimeSetup.syncthingNotDetectedHint")}
        focusable={false}
      /> : null}
      <Field label={t("playtimeSetup.syncthingFolderPath")} description={status?.syncthing.path || t("playtimeSetup.syncthingDefaultFolderPath")} focusable={false} />
      {detection?.detected && devices.length === 0 ? <Field focusable={false} childrenLayout="below"><div>{t("playtimeSetup.syncthingNoDevices")}</div></Field> : null}
      {devices.map((device) => <ToggleField
        key={device.device_id}
        label={device.name || device.device_id}
        description={device.device_id}
        checked={selected.includes(device.device_id)}
        disabled={busy}
        onChange={(checked) => setSelected((current) => checked
          ? [...new Set([...current, device.device_id])]
          : current.filter((id) => id !== device.device_id))}
      />)}
      {error ? <Field focusable={false} childrenLayout="below"><div style={inlineStatusStyle("error")}>{error}</div></Field> : null}
    </DialogControlsSection>
    </ModalScrollPanel>
  </ConfirmModal>;
}
