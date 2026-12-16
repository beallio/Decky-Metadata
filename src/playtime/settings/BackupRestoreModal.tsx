import { ConfirmModal, DialogControlsSection, DropdownItem, Field } from "@decky/ui";
import { useState } from "react";
import { formatDateTime, formatNumber, translateBackendError, useT } from "../../i18n";
import { inlineStatusStyle } from "../../styles";
import { PLAYTIME_MODAL_SCROLL_STYLE, PlayTimeScrollPanel } from "../components/PlayTimeScrollPanel";
import {
  backupRestore,
  type PlaytimeBackupInspectResult,
  type PlaytimeBackupRestoreMode,
  type PlaytimeBackupRestoreResult,
} from "../api";

type BackupRestoreModalProps = {
  filePath: string;
  preview: PlaytimeBackupInspectResult;
  onRestored: (result: PlaytimeBackupRestoreResult) => void | Promise<void>;
  closeModal?: () => void;
};

function basename(path: string): string {
  const parts = path.split("/");
  return parts[parts.length - 1] || path;
}

export function BackupRestoreModal({ filePath, preview, onRestored, closeModal }: BackupRestoreModalProps) {
  const t = useT();
  const [mode, setMode] = useState<PlaytimeBackupRestoreMode>("merge");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const modeOptions = [
    { data: "merge" as const, label: t("playtimeSetup.backupRestoreMerge") },
    { data: "replace" as const, label: t("playtimeSetup.backupRestoreReplace") },
  ];

  const createdDate = preview.created_at ? new Date(preview.created_at) : null;
  const createdDisplay = createdDate && !Number.isNaN(createdDate.getTime())
    ? formatDateTime(createdDate)
    : null;

  const summaryParts = [
    t("playtimeSetup.gameCount", { count: preview.games, value: formatNumber(preview.games) }),
    t("playtimeSetup.sessionCount", { count: preview.sessions, value: formatNumber(preview.sessions) }),
  ];
  if (preview.finished_games > 0) {
    summaryParts.push(
      t("playtimeSetup.backupFinishedCount", {
        count: preview.finished_games,
        value: formatNumber(preview.finished_games),
      }),
    );
  }
  if (preview.covers > 0) {
    summaryParts.push(
      t("playtimeSetup.backupCoverCount", {
        count: preview.covers,
        value: formatNumber(preview.covers),
      }),
    );
  }

  const runRestore = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await backupRestore(filePath, mode);
      await onRestored(result);
      closeModal?.();
    } catch (reason) {
      setError(translateBackendError(reason));
    } finally {
      setBusy(false);
    }
  };

  return <ConfirmModal
    strTitle={t("playtimeSetup.backupRestoreTitle")}
    strOKButtonText={mode === "replace" ? t("playtimeSetup.backupRestoreReplaceAction") : t("playtimeSetup.backupRestoreMergeAction")}
    strCancelButtonText={t("editor.artwork.cancelAction")}
    bDestructiveWarning={mode === "replace"}
    bOKDisabled={busy}
    bCancelDisabled={busy}
    bDisableBackgroundDismiss={busy}
    {...(mode === "replace" ? { focusButton: "secondary" } : {})}
    onOK={runRestore}
    onCancel={() => { if (!busy) closeModal?.(); }}
    onEscKeypress={() => { if (!busy) closeModal?.(); }}
  >
    <PlayTimeScrollPanel style={PLAYTIME_MODAL_SCROLL_STYLE}>
      <DialogControlsSection style={{ marginTop: 0 }}>
        <Field
          label={t("playtimeSetup.backupFileLabel")}
          description={basename(filePath)}
          focusable={false}
        />
        <Field
          label={t("playtimeSetup.backupContentsLabel")}
          description={summaryParts.join(" · ")}
          focusable={false}
        />
        {createdDisplay ? <Field
          label={t("playtimeSetup.backupCreatedLabel")}
          description={createdDisplay}
          focusable={false}
        /> : null}
        <DropdownItem
          label={t("playtimeSetup.backupRestoreModeLabel")}
          description={mode === "merge"
            ? t("playtimeSetup.backupRestoreMergeHint")
            : t("playtimeSetup.backupRestoreReplaceHint")}
          rgOptions={modeOptions}
          selectedOption={mode}
          disabled={busy}
          onChange={(option) => setMode(option.data)}
        />
        <Field
          focusable={false}
          childrenLayout="below"
        >
          <div style={inlineStatusStyle(mode === "replace" ? "warning" : "idle")}>
            {t("playtimeSetup.backupSafetyNotice")}
          </div>
        </Field>
        {error ? <Field focusable={false} childrenLayout="below"><div style={inlineStatusStyle("error")}>{error}</div></Field> : null}
      </DialogControlsSection>
    </PlayTimeScrollPanel>
  </ConfirmModal>;
}
