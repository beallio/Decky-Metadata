import { ConfirmModal, DialogControlsSection, DialogControlsSectionHeader, DropdownItem, Field, ProgressBarWithInfo, ToggleField } from "@decky/ui";
import type { ComponentProps, ComponentType } from "react";
import { useState } from "react";
import { formatNumber, translateBackendError, useT } from "../../i18n";
import { inlineStatusStyle } from "../../styles";
import { formatPlaytimeDate } from "../formatters";
import { importRun } from "../api";
import type { PlaytimeImportReport, PlaytimeImportScan } from "../api";

type ImportWizardModalProps = {
  scan: PlaytimeImportScan;
  currentUser: string | null;
  onComplete: (report: PlaytimeImportReport) => void | Promise<void>;
  closeModal?: () => void;
};

type ProgressProps = ComponentProps<typeof ProgressBarWithInfo> & { childrenLayout?: "inline" | "below" };
const ProgressField = ProgressBarWithInfo as ComponentType<ProgressProps>;

export function ImportWizardModal({ scan, currentUser, onComplete, closeModal }: ImportWizardModalProps) {
  const t = useT();
  const accounts = scan.accounts.filter((account) => !account.already_imported);
  const [selectedAccounts, setSelectedAccounts] = useState(accounts.map((account) => account.steam_id));
  const [legacyTarget, setLegacyTarget] = useState(currentUser ?? "");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [result, setResult] = useState<PlaytimeImportReport | null>(null);
  const [error, setError] = useState("");

  const runImport = async () => {
    if (busy || result) return;
    setBusy(true);
    setError("");
    setProgress(0);
    try {
      const report = await importRun({
        accounts: selectedAccounts,
        legacy_target: legacyTarget || null,
      });
      setProgress(100);
      setResult(report);
      await onComplete(report);
    } catch (reason) {
      setError(translateBackendError(reason));
    } finally {
      setBusy(false);
    }
  };
  const rows = result?.sources.reduce((total, source) => total + source.rows, 0) ?? 0;
  const legacyAccountIds = [...new Set([
    ...scan.accounts.map((account) => account.steam_id),
    ...(currentUser ? [currentUser] : []),
  ])];
  const legacyOptions = [
    { data: "", label: t("playtimeSetup.legacyDoNotImport") },
    ...legacyAccountIds.map((steamId) => ({ data: steamId, label: steamId })),
  ];

  return <ConfirmModal
    strTitle={t("playtimeSetup.importFromPlayTime")}
    strOKButtonText={result ? t("playtimeSetup.done") : t("playtimeSetup.importFromPlayTime")}
    strCancelButtonText={t("editor.artwork.cancelAction")}
    bDisableBackgroundDismiss={busy}
    bOKDisabled={busy || (!result && selectedAccounts.length === 0 && !scan.legacy?.present)}
    onOK={result ? () => closeModal?.() : runImport}
    onCancel={() => { if (!busy) closeModal?.(); }}
    onEscKeypress={() => { if (!busy) closeModal?.(); }}
  >
    <DialogControlsSection>
      <DialogControlsSectionHeader>{t("playtimeSetup.importAccountsHeading")}</DialogControlsSectionHeader>
      {accounts.length === 0 ? <Field focusable={false}>{t("playtimeSetup.importNoAccounts")}</Field> : accounts.map((account) => <div key={account.steam_id}>
        <ToggleField
          label={account.steam_id}
          checked={selectedAccounts.includes(account.steam_id)}
          disabled={busy || Boolean(result)}
          onChange={(checked) => setSelectedAccounts((current) => checked
            ? [...new Set([...current, account.steam_id])]
            : current.filter((id) => id !== account.steam_id))}
        />
        <Field focusable={false} description={t("playtimeSetup.importLastPlayed", { value: formatPlaytimeDate(account.last_played) || t("common.unknown") })}>
          {t("playtimeSetup.importAccountSummary", {
            sessions: formatNumber(account.sessions),
            games: formatNumber(account.games),
          })}
        </Field>
      </div>)}
      {scan.legacy?.present ? <DropdownItem
        label={t("playtimeSetup.legacyTarget")}
        rgOptions={legacyOptions}
        selectedOption={legacyTarget}
        disabled={busy || Boolean(result)}
        onChange={(option) => setLegacyTarget(option.data)}
      /> : null}
      {progress !== null ? <ProgressField
        nProgress={progress}
        sOperationText={result ? t("playtimeSetup.done") : t("playtimeSetup.importing")}
        childrenLayout="below"
        childrenContainerWidth="max"
        focusable={false}
      /> : null}
      {error ? <Field focusable={false} childrenLayout="below"><div style={inlineStatusStyle("error")}>{error}</div></Field> : null}
      {result ? <Field focusable={false} childrenLayout="below">
        <div style={inlineStatusStyle("success")}>{t("playtimeSetup.importResultSummary", { count: formatNumber(rows) })}</div>
      </Field> : null}
      {!result && selectedAccounts.length === 0 && !scan.legacy?.present ? <Field focusable={false}>{t("playtimeSetup.importNoAccounts")}</Field> : null}
    </DialogControlsSection>
  </ConfirmModal>;
}
