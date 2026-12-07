import { ConfirmModal, DialogButton, DialogControlsSection, Field } from "@decky/ui";
import { useState } from "react";
import { translateBackendError, useT } from "../../i18n";
import { inlineStatusStyle } from "../../styles";
import { syncR2Test } from "../api";
import type { R2ConfigSummary } from "../api";

type R2SetupModalProps = {
  summary: R2ConfigSummary;
  closeModal?: () => void;
};

export function R2SetupModal({ summary, closeModal }: R2SetupModalProps) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState("");
  const [failed, setFailed] = useState(false);

  const testConnection = async () => {
    if (busy) return;
    setBusy(true);
    setResult("");
    try {
      const tested = await syncR2Test();
      if ("error" in tested) {
        setFailed(true);
        setResult(translateBackendError(tested.error));
      } else {
        setResult(t("playtimeSetup.r2ConnectionSuccess"));
      }
    } catch (error) {
      setFailed(true);
      setResult(translateBackendError(error));
    } finally {
      setBusy(false);
    }
  };

  return <ConfirmModal
    strTitle={t("playtimeSetup.r2ReviewTitle")}
    strOKButtonText={t("playtimeSetup.done")}
    strCancelButtonText={t("editor.artwork.cancelAction")}
    onOK={() => closeModal?.()}
    onCancel={() => closeModal?.()}
    onEscKeypress={() => closeModal?.()}
    bDisableBackgroundDismiss={busy}
  >
    <DialogControlsSection>
      <Field label={t("playtimeSetup.r2Bucket")} focusable={false}>{summary.bucket}</Field>
      <Field label={t("playtimeSetup.r2Endpoint")} focusable={false}>{summary.endpoint_host || t("common.unknown")}</Field>
      <Field label={t("playtimeSetup.r2AccessKey")} focusable={false}>{summary.access_key_prefix}••••</Field>
      <DialogButton disabled={busy} onClick={() => void testConnection()}>{t("playtimeSetup.testConnection")}</DialogButton>
      {busy ? <Field focusable={false}>{t("playtimeSetup.testingConnection")}</Field> : null}
      {result ? <Field focusable={false} childrenLayout="below">
        <div style={inlineStatusStyle(failed ? "error" : "success")}>{result}</div>
      </Field> : null}
    </DialogControlsSection>
  </ConfirmModal>;
}
