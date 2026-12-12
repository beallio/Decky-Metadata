import { ConfirmModal, DialogButton, DialogControlsSection, Field } from "@decky/ui";
import { useState } from "react";
import { translateBackendError, useT } from "../../i18n";
import { ButtonLabel, inlineStatusStyle } from "../../styles";
import { PLAYTIME_MODAL_SCROLL_STYLE, PlayTimeScrollPanel } from "../components/PlayTimeScrollPanel";
import { syncR2Test } from "../api";
import type { R2ConfigSummary } from "../api";

type R2SetupModalProps = {
  summary: Pick<R2ConfigSummary, "bucket" | "endpoint_host"> & Partial<Pick<R2ConfigSummary, "access_key_prefix">>;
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
    try {
      const tested = await syncR2Test();
      if ("error" in tested) {
        setFailed(true);
        setResult(translateBackendError(tested.error));
      } else {
        setFailed(false);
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
    bOKDisabled={busy}
    bCancelDisabled={busy}
    onOK={() => { if (!busy) closeModal?.(); }}
    onCancel={() => { if (!busy) closeModal?.(); }}
    onEscKeypress={() => { if (!busy) closeModal?.(); }}
    bDisableBackgroundDismiss={busy}
  >
    <PlayTimeScrollPanel style={PLAYTIME_MODAL_SCROLL_STYLE}>
    <DialogControlsSection>
      <Field label={t("playtimeSetup.r2Bucket")} focusable={false}>{summary.bucket}</Field>
      <Field label={t("playtimeSetup.r2Endpoint")} focusable={false}>{summary.endpoint_host || t("common.unknown")}</Field>
      {summary.access_key_prefix ? <Field label={t("playtimeSetup.r2AccessKey")} focusable={false}>{summary.access_key_prefix.slice(0, 4)}••••</Field> : null}
      <DialogButton disabled={busy} onClick={() => void testConnection()}>
        <ButtonLabel busy={busy}>{busy ? t("playtimeSetup.testingConnection") : failed ? t("playtimeSetup.retry") : t("playtimeSetup.testConnection")}</ButtonLabel>
      </DialogButton>
      {result ? <Field focusable={false} childrenLayout="below">
        <div style={inlineStatusStyle(failed ? "error" : "success")}>{result}</div>
      </Field> : null}
    </DialogControlsSection>
    </PlayTimeScrollPanel>
  </ConfirmModal>;
}
