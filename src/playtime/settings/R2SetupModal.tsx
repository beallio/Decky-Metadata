import { ConfirmModal, DialogButton, DialogControlsSection, Field, ScrollPanel } from "@decky/ui";
import type { ComponentType, CSSProperties, ReactNode } from "react";
import { useState } from "react";
import { translateBackendError, useT } from "../../i18n";
import { ButtonLabel, inlineStatusStyle } from "../../styles";
import { syncR2Test } from "../api";
import type { R2ConfigSummary } from "../api";

type ScrollPanelProps = { children?: ReactNode; style?: CSSProperties };
const ModalScrollPanel = (ScrollPanel ?? "div") as ComponentType<ScrollPanelProps>;
const modalScrollStyle = { maxHeight: "60vh", overflowY: "auto" } as const;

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
    setFailed(false);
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
    bOKDisabled={busy}
    bCancelDisabled={busy}
    onOK={() => { if (!busy) closeModal?.(); }}
    onCancel={() => { if (!busy) closeModal?.(); }}
    onEscKeypress={() => { if (!busy) closeModal?.(); }}
    bDisableBackgroundDismiss={busy}
  >
    <ModalScrollPanel style={modalScrollStyle}>
    <DialogControlsSection>
      <Field label={t("playtimeSetup.r2Bucket")} focusable={false}>{summary.bucket}</Field>
      <Field label={t("playtimeSetup.r2Endpoint")} focusable={false}>{summary.endpoint_host || t("common.unknown")}</Field>
      {summary.access_key_prefix !== undefined ? <Field label={t("playtimeSetup.r2AccessKey")} focusable={false}>{summary.access_key_prefix}••••</Field> : null}
      <DialogButton disabled={busy} onClick={() => void testConnection()}>
        <ButtonLabel busy={busy}>{busy ? t("playtimeSetup.testingConnection") : t("playtimeSetup.testConnection")}</ButtonLabel>
      </DialogButton>
      {result ? <Field focusable={false} childrenLayout="below">
        <div style={inlineStatusStyle(failed ? "error" : "success")}>{result}</div>
      </Field> : null}
    </DialogControlsSection>
    </ModalScrollPanel>
  </ConfirmModal>;
}
