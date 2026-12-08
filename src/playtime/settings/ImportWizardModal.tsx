import { ConfirmModal, DialogControlsSection, DialogControlsSectionHeader, DropdownItem, Field, ProgressBarWithInfo, ScrollPanel, ToggleField } from "@decky/ui";
import type { ComponentProps, ComponentType, CSSProperties, ReactNode } from "react";
import { useState } from "react";
import { formatNumber, translateBackendError, useT } from "../../i18n";
import { inlineStatusStyle } from "../../styles";
import { formatPlaytimeDate } from "../formatters";
import { importRun } from "../api";
import type { PlaytimeImportReport, PlaytimeImportScan } from "../api";
import { steamUserDisplayName } from "../steamUserDisplay";

type ImportWizardModalProps = {
  scan: PlaytimeImportScan;
  currentUser: string | null;
  onComplete: (report: PlaytimeImportReport) => void | Promise<void>;
  closeModal?: () => void;
};

type ProgressProps = ComponentProps<typeof ProgressBarWithInfo> & { childrenLayout?: "inline" | "below" };
const ProgressField = ProgressBarWithInfo as ComponentType<ProgressProps>;

type ScrollPanelProps = { children?: ReactNode; style?: CSSProperties };
const ModalScrollPanel = (ScrollPanel ?? "div") as ComponentType<ScrollPanelProps>;
const modalScrollStyle = { maxHeight: "60vh", overflowY: "auto" } as const;

export function ImportWizardModal({ scan, currentUser, onComplete, closeModal }: ImportWizardModalProps) {
  const t = useT();
  const accounts = scan.accounts.filter((account) => !account.already_imported);
  const [selectedAccounts, setSelectedAccounts] = useState(accounts.map((account) => account.steam_id));
  const [legacyTarget, setLegacyTarget] = useState(scan.legacy?.claimed_by ?? currentUser ?? "");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [result, setResult] = useState<PlaytimeImportReport | null>(null);
  const [error, setError] = useState("");
  const canImport = selectedAccounts.length > 0 || Boolean(scan.legacy?.present && legacyTarget);

  const runImport = async () => {
    if (busy || result || !canImport) return;
    setBusy(true);
    setError("");
    setProgress(0);
    try {
      const report = await importRun({
        accounts: selectedAccounts,
        legacy_target: scan.legacy?.present ? scan.legacy.claimed_by ?? (legacyTarget || null) : null,
      });
      setProgress(100);
      setResult(report);
      await onComplete(report);
    } catch (reason) {
      setError(translateBackendError(reason));
      setProgress(null);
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
    ...legacyAccountIds.map((steamId) => ({ data: steamId, label: steamUserDisplayName(steamId) })),
  ];

  return <ConfirmModal
    strTitle={t("playtimeSetup.importFromPlayTime")}
    strOKButtonText={result ? t("playtimeSetup.done") : t("playtimeSetup.importAction")}
    strCancelButtonText={t("editor.artwork.cancelAction")}
    bDisableBackgroundDismiss={busy}
    bOKDisabled={busy || (!result && !canImport)}
    bCancelDisabled={busy}
    onOK={result ? () => closeModal?.() : runImport}
    onCancel={() => { if (!busy) closeModal?.(); }}
    onEscKeypress={() => { if (!busy) closeModal?.(); }}
  >
    <ModalScrollPanel style={modalScrollStyle}>
    <DialogControlsSection style={{ marginTop: 0 }}>
      <DialogControlsSectionHeader>{t("playtimeSetup.importAccountsHeading")}</DialogControlsSectionHeader>
      {accounts.length === 0 ? (
        <Field focusable={false} childrenLayout="below"><div>{t("playtimeSetup.importNoAccounts")}</div></Field>
      ) : accounts.map((account) => {
        const summary = [
          t("playtimeSetup.sessionCount", { count: account.sessions, value: formatNumber(account.sessions) }),
          t("playtimeSetup.gameCount", { count: account.games, value: formatNumber(account.games) }),
          t("playtimeSetup.importLastPlayed", { value: formatPlaytimeDate(account.last_played) || t("common.unknown") }),
        ].join(" · ");
        return <ToggleField
          key={account.steam_id}
          label={steamUserDisplayName(account.steam_id)}
          description={summary}
          checked={selectedAccounts.includes(account.steam_id)}
          disabled={busy || Boolean(result)}
          onChange={(checked) => setSelectedAccounts((current) => checked
            ? [...new Set([...current, account.steam_id])]
            : current.filter((id) => id !== account.steam_id))}
        />;
      })}
      {scan.legacy?.present ? scan.legacy.claimed_by
        ? <Field label={t("playtimeSetup.legacyTarget")} focusable={false}>
          {steamUserDisplayName(scan.legacy.claimed_by)}
        </Field>
        : <DropdownItem
          label={t("playtimeSetup.legacyTarget")}
          rgOptions={legacyOptions}
          selectedOption={legacyTarget}
          disabled={busy || Boolean(result)}
          onChange={(option) => setLegacyTarget(option.data)}
        />
        : null}
      {progress !== null ? <ProgressField
        nProgress={progress}
        sOperationText={result ? t("playtimeSetup.done") : t("playtimeSetup.importing")}
        childrenLayout="below"
        childrenContainerWidth="max"
        focusable={false}
      /> : null}
      {error ? <Field focusable={false} childrenLayout="below"><div style={inlineStatusStyle("error")}>{error}</div></Field> : null}
      {result ? <Field focusable={false} childrenLayout="below">
        <div style={inlineStatusStyle("success")}>{t("playtimeSetup.importResultSummary", { count: rows, value: formatNumber(rows) })}</div>
      </Field> : null}
      {!result && selectedAccounts.length === 0 && !scan.legacy?.present ? (
        <Field focusable={false} childrenLayout="below"><div>{t("playtimeSetup.importNoAccounts")}</div></Field>
      ) : null}
    </DialogControlsSection>
    </ModalScrollPanel>
  </ConfirmModal>;
}
