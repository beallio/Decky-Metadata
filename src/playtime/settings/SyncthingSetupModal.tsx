import { ConfirmModal, DialogButton, DialogControlsSection, Field, ToggleField } from "@decky/ui";
import { useEffect, useState } from "react";
import { translateBackendError, useT } from "../../i18n";
import { ButtonLabel, inlineStatusStyle } from "../../styles";
import { statusColor } from "../../tokens";
import { PLAYTIME_MODAL_SCROLL_STYLE, PlayTimeScrollPanel } from "../components/PlayTimeScrollPanel";
import { syncSyncthingDetect, syncSyncthingSetup } from "../api";
import type { PlaytimeSyncStatus, SyncthingDetection } from "../api";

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
  const [detecting, setDetecting] = useState(false);
  const [error, setError] = useState("");

  const applyDetection = (result: SyncthingDetection) => {
    setDetection(result);
    if (!result.detected) return;
    const devices = result.devices.filter((device) => device.device_id !== result.my_id);
    const configured = new Set(status?.syncthing.device_ids ?? []);
    setSelected(devices.filter((device) => configured.size ? configured.has(device.device_id) : true).map((device) => device.device_id));
  };

  useEffect(() => {
    let active = true;
    void syncSyncthingDetect().then((result) => {
      if (active) applyDetection(result);
    }).catch((reason: unknown) => {
      if (active) setError(translateBackendError(reason));
    });
    return () => { active = false; };
  }, [status]);

  const retryDetection = async () => {
    if (detecting) return;
    setDetecting(true);
    setError("");
    try {
      applyDetection(await syncSyncthingDetect());
    } catch (reason) {
      setError(translateBackendError(reason));
    } finally {
      setDetecting(false);
    }
  };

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
  const retryable = detection === null ? Boolean(error) : !detection.detected || devices.length === 0;
  return <ConfirmModal
    strTitle={t("playtimeSetup.configureSyncthing")}
    strOKButtonText={t("playtimeSetup.configureAction")}
    strCancelButtonText={t("editor.artwork.cancelAction")}
    bOKDisabled={!detection?.detected || busy || detecting}
    bCancelDisabled={busy}
    bDisableBackgroundDismiss={busy}
    onOK={save}
    onCancel={() => { if (!busy) closeModal?.(); }}
    onEscKeypress={() => { if (!busy) closeModal?.(); }}
  >
    <PlayTimeScrollPanel style={PLAYTIME_MODAL_SCROLL_STYLE}>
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
      {retryable ? <DialogButton disabled={busy || detecting} onClick={() => void retryDetection()}>
        <ButtonLabel busy={detecting}>{t("playtimeSetup.retry")}</ButtonLabel>
      </DialogButton> : null}
      {error ? <Field focusable={false} childrenLayout="below"><div style={inlineStatusStyle("error")}>{error}</div></Field> : null}
    </DialogControlsSection>
    </PlayTimeScrollPanel>
  </ConfirmModal>;
}
