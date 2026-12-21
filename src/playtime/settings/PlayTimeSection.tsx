import {
  ButtonItem,
  ConfirmModal,
  DialogControlsSection,
  DropdownItem,
  Field,
  TextField,
  ToggleField,
} from "@decky/ui";
import { useEffect, useRef, useState, type ComponentProps, type FC } from "react";
import { SettingsSectionHeader } from "../../components/SettingsSectionHeader";
import {
  DEFAULT_DOWNLOADS_PATH,
  FilePickerUnavailableError,
  pickLocalFile,
  pickLocalFolder,
} from "../../deckyFilePicker";
import { finishedBadgeController } from "../../finished/controller";
import { formatNumber, translateBackendError, useT } from "../../i18n";
import { featureConflictNotice } from "../../pluginConflicts";
import { openSettingsSubpage } from "../../settingsRoute";
import { ButtonLabel, inlineStatusStyle } from "../../styles";
import { useOwnedModals, type ModalHandle } from "../components/ownedModals";
import { playtimeController } from "../controller";
import type { PlaytimeSettings } from "../controller";
import { PLAYTIME_ROUTES } from "../routes";
import {
  backupExport,
  backupInspect,
  setSyncDeviceName,
  syncDisconnect,
  syncNow,
  syncR2ImportConfig,
  type PlaytimeBackupFormat,
  type PlaytimeBackupRestoreResult,
} from "../api";
import { steamUserDisplayName } from "../steamUserDisplay";
import { BackupRestoreModal } from "./BackupRestoreModal";
import { DeviceFreshnessList } from "./DeviceFreshnessList";
import { FolderSyncSetupModal } from "./FolderSyncSetupModal";
import { ImportWizardModal } from "./ImportWizardModal";
import { R2SetupModal } from "./R2SetupModal";
import { playtimeSetupStore } from "./store";

// @decky/ui's ButtonItemProps omits Steam's NavNode navKey/data-* props forwarded to DialogButton.
type NavButtonItemProps = ComponentProps<typeof ButtonItem> & {
  navKey?: string;
  "data-settings-focus-key"?: string;
};
const NavButtonItem = ButtonItem as FC<NavButtonItemProps>;

const PLAYTIME_TOOL_FOCUS_KEYS = {
  reports: "playtime-tool-reports",
  tracking: "playtime-tool-tracking",
  associations: "playtime-tool-associations",
  adjust: "playtime-tool-adjust",
} as const;

function usePlaytimeSnapshot() {
  const [snapshot, setSnapshot] = useState(playtimeController.getSnapshot());
  useEffect(() => {
    const unsubscribe = playtimeController.subscribe(() => setSnapshot(playtimeController.getSnapshot()));
    setSnapshot(playtimeController.getSnapshot());
    return unsubscribe;
  }, []);
  return snapshot;
}

function usePlaytimeSetupSnapshot() {
  const [snapshot, setSnapshot] = useState(playtimeSetupStore.getSnapshot());
  useEffect(() => {
    const unsubscribe = playtimeSetupStore.subscribe(() => setSnapshot(playtimeSetupStore.getSnapshot()));
    setSnapshot(playtimeSetupStore.getSnapshot());
    return unsubscribe;
  }, []);
  return snapshot;
}

const sortOptions = ["name", "recentlyLaunched", "firstPlaytime", "mostPlayed", "leastPlayed", "mostLaunched", "leastLaunched", "mostAverageTimePlayed", "leastAverageTimePlayed"] as const;
const coverScales = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const;
const breakIntervals = [-1, 15, 30, 60, 120] as const;

export function PlayTimeSection() {
  const t = useT();
  const snapshot = usePlaytimeSnapshot();
  const setup = usePlaytimeSetupSnapshot();
  const showOwned = useOwnedModals();
  const pickerAbort = useRef<AbortController | null>(null);
  const activeUser = useRef(snapshot.currentUser);
  const deviceNameSavingRef = useRef(false);
  const feedbackUser = useRef(snapshot.currentUser);
  const accountUser = useRef(snapshot.currentUser);
  const previousSyncMode = useRef<string | null>(null);
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncResult, setSyncResult] = useState<{ text: string; tone: "success" | "error" } | null>(null);
  const [deviceNameDraft, setDeviceNameDraft] = useState("");
  const [deviceNameSaving, setDeviceNameSaving] = useState(false);
  const [deviceNameError, setDeviceNameError] = useState("");
  const [r2Busy, setR2Busy] = useState(false);
  const [exportDir, setExportDir] = useState<string>("");
  const [backupBusy, setBackupBusy] = useState<PlaytimeBackupFormat | "restore" | "folder" | null>(null);
  const [backupResult, setBackupResult] = useState<{ text: string; tone: "success" | "error" } | null>(null);
  activeUser.current = snapshot.currentUser;
  if (snapshot.currentUser) accountUser.current = snapshot.currentUser;
  useEffect(() => () => pickerAbort.current?.abort(), []);
  useEffect(() => {
    if (feedbackUser.current !== snapshot.currentUser) {
      feedbackUser.current = snapshot.currentUser;
      pickerAbort.current?.abort();
      setSyncResult(null);
      setBackupResult(null);
      playtimeSetupStore.setPeerStatuses([]);
    }
    if (snapshot.settings.enabled && !snapshot.conflict.pluginName && snapshot.currentUser) {
      void playtimeSetupStore.refreshSyncStatus();
      void playtimeSetupStore.refreshImportScan();
    } else {
      playtimeSetupStore.reset();
    }
  }, [snapshot.settings.enabled, snapshot.conflict.pluginName, snapshot.currentUser]);
  const { syncStatus, syncLoading, syncError, scan, scanError } = setup;
  useEffect(() => {
    setDeviceNameDraft(syncStatus?.device_name ?? "");
    setDeviceNameError("");
  }, [syncStatus?.device_name, syncStatus?.device_id, snapshot.currentUser]);
  // Saves queue and coalesce in the controller; disabling during a save made every other control flicker.
  const controlsDisabled = !snapshot.settingsLoaded;
  const settings = snapshot.settings;
  const notice = featureConflictNotice(snapshot.conflict, t("playtimeSetup.title"), settings.enabled);
  const toolsDisabled = controlsDisabled || Boolean(snapshot.conflict.pluginName);
  const accountDisplayUser = snapshot.currentUser || accountUser.current;
  const accountDisplayName = accountDisplayUser ? steamUserDisplayName(accountDisplayUser) : "";
  const refreshSyncStatus = playtimeSetupStore.refreshSyncStatus;
  const refreshImportScan = playtimeSetupStore.refreshImportScan;
  const missingCredentials = Boolean(syncStatus && syncStatus.mode === "r2" && !syncStatus.r2.configured);
  // Backend R2 failures surface as OS errors when no credentials file exists; point at the fix instead.
  const credentialFailure = `${t("playtimeSetup.freshnessFailed")}. ${t("playtimeSetup.importR2Credentials")}`;

  const updateSettings = (update: (current: PlaytimeSettings) => PlaytimeSettings) => {
    const current = playtimeController.getSnapshot();
    if (!current.settingsLoaded) return;
    const next = update(current.settings);
    if (next.enabled && !current.settings.enabled && current.conflict.pluginName) return;
    void playtimeController.setSettings(next);
  };
  const updateSetting = <K extends keyof PlaytimeSettings>(key: K, value: PlaytimeSettings[K]) =>
    updateSettings((current) => ({ ...current, [key]: value }));
  const updateDisplayTime = (key: keyof PlaytimeSettings["displayTime"], value: boolean) =>
    updateSettings((current) => ({ ...current, displayTime: { ...current.displayTime, [key]: value } }));

  const saveDeviceName = async (value = deviceNameDraft) => {
    if (
      !syncStatus
      || syncStatus.mode === "none"
      || deviceNameSavingRef.current
      || toolsDisabled
      || !snapshot.currentUser
    ) return;
    const trimmed = value.trim();
    if (trimmed === (syncStatus.device_name ?? "").trim()) return;
    const user = snapshot.currentUser;
    deviceNameSavingRef.current = true;
    setDeviceNameSaving(true);
    setDeviceNameError("");
    try {
      await setSyncDeviceName(trimmed || null);
      if (activeUser.current !== user) return;
      await refreshSyncStatus();
    } catch (error) {
      if (activeUser.current === user) setDeviceNameError(translateBackendError(error));
    } finally {
      deviceNameSavingRef.current = false;
      setDeviceNameSaving(false);
    }
  };

  const openFolderSyncSetup = () => {
    let modal: ModalHandle | undefined;
    modal = showOwned(<FolderSyncSetupModal
      status={syncStatus}
      onSaved={refreshSyncStatus}
      onTurnOff={syncStatus?.mode === "folder" ? () => { modal?.Close(); confirmDisconnect("folder"); } : undefined}
      closeModal={() => modal?.Close()}
    />);
  };
  const openImportWizard = () => {
    if (!scan || snapshot.conflict.pluginName) return;
    let modal: ModalHandle | undefined;
    modal = showOwned(<ImportWizardModal
      scan={scan}
      currentUser={snapshot.currentUser}
      onComplete={async () => { await refreshImportScan(); }}
      closeModal={() => modal?.Close()}
    />);
  };
  const openR2Test = () => {
    if (!syncStatus?.r2.configured) return;
    let modal: ModalHandle | undefined;
    modal = showOwned(<R2SetupModal
      summary={{ bucket: syncStatus.r2.bucket || t("common.unknown"), endpoint_host: syncStatus.r2.endpoint_host }}
      closeModal={() => { modal?.Close(); void refreshSyncStatus(); }}
    />);
  };
  const importR2Credentials = async () => {
    if (r2Busy) return;
    setR2Busy(true);
    const controller = new AbortController();
    pickerAbort.current = controller;
    const user = snapshot.currentUser;
    const stale = () => controller.signal.aborted || activeUser.current !== user;
    try {
      const path = await pickLocalFile({
        startPath: DEFAULT_DOWNLOADS_PATH,
        extensions: ["json"],
        signal: controller.signal,
      });
      if (stale()) return;
      // Canceling the picker keeps earlier feedback untouched.
      if (!path) return;
      playtimeSetupStore.setSyncError("");
      const imported = await syncR2ImportConfig(path);
      if (stale()) return;
      await refreshSyncStatus();
      if (stale()) return;
      const summary = {
        bucket: imported.bucket,
        endpoint_host: imported.endpoint_host,
        access_key_prefix: imported.access_key_prefix,
      };
      let modal: ModalHandle | undefined;
      modal = showOwned(
        <R2SetupModal summary={summary} closeModal={() => modal?.Close()} />,
        { fnOnClose: () => { void refreshSyncStatus(); } },
      );
    } catch (error) {
      if (stale()) return;
      if (error instanceof FilePickerUnavailableError) {
        playtimeSetupStore.setSyncError(t("playtimeSetup.filePickerUnavailable"));
      } else {
        playtimeSetupStore.setSyncError(translateBackendError(error));
      }
    } finally {
      pickerAbort.current = null;
      setR2Busy(false);
    }
  };
  const runSyncNow = async () => {
    if (syncBusy) return;
    const user = snapshot.currentUser;
    setSyncResult(null);
    playtimeSetupStore.setSyncError("");
    if (missingCredentials) {
      setSyncResult({ text: credentialFailure, tone: "error" });
      return;
    }
    setSyncBusy(true);
    playtimeSetupStore.setPeerStatuses([]);
    try {
      const result = await syncNow();
      if (activeUser.current !== user) return;
      void finishedBadgeController.refreshFromBackend();
      void playtimeController.refreshOverview?.();
      playtimeSetupStore.setPeerStatuses(result.peers.peers);
      const peers = result.peers.peers.length;
      const failed = result.peers.peers.some((peer) => peer.status === "invalid" || Boolean(peer.error));
      setSyncResult(failed
        ? { text: t("playtimeSetup.freshnessFailed"), tone: "error" }
        : {
          text: result.published
            ? t("playtimeSetup.syncPublished", { count: peers, value: formatNumber(peers) })
            : t("playtimeSetup.syncNoChange", { count: peers, value: formatNumber(peers) }),
          tone: "success",
        });
      await refreshSyncStatus();
    } catch (error) {
      if (activeUser.current !== user) return;
      // Keep the local failure visible; refreshing still picks up the persisted last_error.
      setSyncResult({
        text: translateBackendError(error),
        tone: "error",
      });
      await refreshSyncStatus();
    } finally {
      setSyncBusy(false);
    }
  };
  const confirmDisconnect = (kind: "folder" | "r2") => {
    const user = snapshot.currentUser;
    const isR2 = kind === "r2";
    let modal: ModalHandle | undefined;
    modal = showOwned(<ConfirmModal
      strTitle={t(isR2 ? "playtimeSetup.disconnectTitle" : "playtimeSetup.disconnectFolderTitle")}
      strDescription={t(isR2 ? "playtimeSetup.disconnectBody" : "playtimeSetup.disconnectFolderBody")}
      strOKButtonText={t(isR2 ? "playtimeSetup.disconnectR2" : "playtimeSetup.disconnectFolderAction")}
      strCancelButtonText={t("editor.artwork.cancelAction")}
      bDestructiveWarning={isR2}
      {...(isR2 ? { focusButton: "secondary" } : {})}
      onOK={async () => {
        if (activeUser.current !== user) { modal?.Close(); return; }
        try {
          await syncDisconnect();
          if (activeUser.current !== user) { modal?.Close(); return; }
          setSyncResult(null);
          playtimeSetupStore.setSyncError("");
          await refreshSyncStatus();
          modal?.Close();
        } catch (error) {
          if (activeUser.current === user) playtimeSetupStore.setSyncError(translateBackendError(error));
          modal?.Close();
        }
      }}
      onCancel={() => modal?.Close()}
      onEscKeypress={() => modal?.Close()}
    />);
  };

  const chooseExportFolder = async () => {
    if (backupBusy) return;
    setBackupBusy("folder");
    const controller = new AbortController();
    pickerAbort.current = controller;
    const user = snapshot.currentUser;
    const stale = () => controller.signal.aborted || activeUser.current !== user;
    try {
      const picked = await pickLocalFolder({
        startPath: exportDir || DEFAULT_DOWNLOADS_PATH,
        signal: controller.signal,
      });
      if (stale() || !picked) return;
      setExportDir(picked);
      setBackupResult(null);
    } catch (error) {
      if (stale()) return;
      setBackupResult({
        text: error instanceof FilePickerUnavailableError
          ? t("playtimeSetup.filePickerUnavailable")
          : translateBackendError(error),
        tone: "error",
      });
    } finally {
      pickerAbort.current = null;
      setBackupBusy(null);
    }
  };

  const runExport = async (format: PlaytimeBackupFormat) => {
    if (backupBusy) return;
    const user = snapshot.currentUser;
    setBackupBusy(format);
    setBackupResult(null);
    try {
      const result = await backupExport(format, exportDir || null);
      if (activeUser.current !== user) return;
      setBackupResult({
        text: t("playtimeSetup.backupSaved", {
          file: result.filename,
          games: formatNumber(result.games),
          sessions: formatNumber(result.sessions),
        }),
        tone: "success",
      });
    } catch (error) {
      if (activeUser.current !== user) return;
      setBackupResult({ text: translateBackendError(error), tone: "error" });
    } finally {
      setBackupBusy(null);
    }
  };

  const startRestore = async () => {
    if (backupBusy) return;
    setBackupBusy("restore");
    const controller = new AbortController();
    pickerAbort.current = controller;
    const user = snapshot.currentUser;
    const stale = () => controller.signal.aborted || activeUser.current !== user;
    try {
      const path = await pickLocalFile({
        startPath: exportDir || DEFAULT_DOWNLOADS_PATH,
        extensions: ["zip", "db"],
        signal: controller.signal,
      });
      if (stale() || !path) return;
      setBackupResult(null);
      const preview = await backupInspect(path);
      if (stale()) return;
      let modal: ModalHandle | undefined;
      modal = showOwned(<BackupRestoreModal
        filePath={path}
        preview={preview}
        onRestored={async (result: PlaytimeBackupRestoreResult) => {
          if (activeUser.current !== user) return;
          void finishedBadgeController.refreshFromBackend();
      void playtimeController.refreshOverview?.();
          await refreshSyncStatus();
          if (activeUser.current !== user) return;
          setBackupResult({
            text: t("playtimeSetup.backupRestored", {
              games: formatNumber(result.games),
              sessions: formatNumber(result.sessions),
            }),
            tone: "success",
          });
        }}
        closeModal={() => modal?.Close()}
      />);
    } catch (error) {
      if (stale()) return;
      setBackupResult({
        text: error instanceof FilePickerUnavailableError
          ? t("playtimeSetup.filePickerUnavailable")
          : translateBackendError(error),
        tone: "error",
      });
    } finally {
      pickerAbort.current = null;
      setBackupBusy(null);
    }
  };

  useEffect(() => {
    const mode = syncStatus?.mode ?? null;
    if (mode === "none" && previousSyncMode.current !== "none") {
      setSyncResult(null);
      playtimeSetupStore.setSyncError("");
    }
    previousSyncMode.current = mode;
  }, [syncStatus]);
  const persistedFailure = syncStatus?.last_error
    ? missingCredentials ? credentialFailure : translateBackendError(syncStatus.last_error)
    : "";
  const manualFailure = syncResult?.tone === "error" ? syncResult.text : "";
  const syncFailure = syncError || manualFailure || persistedFailure;
  const canImport = Boolean(scan?.available && (
    scan.accounts.some((account) => !account.already_imported)
    || Boolean(scan.legacy?.present && !scan.legacy.already_imported)
  ));
  const sortOptionsTranslated = sortOptions.map((value) => ({
    data: value,
    label: t(`playtimeSetup.sort_${value}`),
  }));
  const coverOptions = coverScales.map((value) => ({
    data: value,
    label: t("playtimeSetup.coverScaleOption", { value: formatNumber(value * 100) }),
  }));
  const breakOptions = breakIntervals.map((value) => ({
    data: value,
    label: value < 0 ? t("playtimeSetup.noReminder") : t("playtimeSetup.minuteOption", { value: formatNumber(value) }),
  }));
  const weekOptions = [
    { data: 1 as const, label: t("playtimeSetup.monday") },
    { data: 0 as const, label: t("playtimeSetup.sunday") },
  ];
  const folderActive = syncStatus?.mode === "folder";
  const folderPathDisplay = syncStatus?.folder.path || syncStatus?.folder.default_path || "";
  const peerFileCount = syncStatus?.folder.peer_file_count ?? 0;

  return <>
    <DialogControlsSection>
      {accountDisplayUser ? <Field
        label={t("playtimeSetup.activeAccount")}
        description={accountDisplayName !== accountDisplayUser ? accountDisplayUser : undefined}
        focusable={false}
      >
        {accountDisplayName}
      </Field> : null}
      <ToggleField
        label={t("playtimeSetup.enableLabel")}
        description={t("playtimeSetup.enableDescription")}
        checked={settings.enabled}
        disabled={controlsDisabled || (Boolean(snapshot.conflict.pluginName) && !settings.enabled)}
        onChange={(enabled) => updateSetting("enabled", enabled)}
      />
      {settings.enabled ? (
        <ToggleField
          label={t("playtimeSetup.contextMenuLabel")}
          description={t("playtimeSetup.contextMenuDescription")}
          checked={settings.contextMenu}
          disabled={controlsDisabled}
          onChange={(contextMenu) => updateSetting("contextMenu", contextMenu)}
        />
      ) : null}
      {!snapshot.settingsLoaded ? <Field focusable={false} childrenLayout="below"><div>{t("playtimeSetup.loading")}</div></Field> : null}
      {notice ? <Field focusable={false} childrenLayout="below"><div style={inlineStatusStyle("warning")}>{notice}</div></Field> : null}
      {snapshot.lastError ? <Field focusable={false} childrenLayout="below"><div style={inlineStatusStyle("error")}>{snapshot.lastError}</div></Field> : null}
    </DialogControlsSection>

    {settings.enabled ? <>
      <DialogControlsSection>
        <SettingsSectionHeader>{t("playtimeSetup.toolsHeading")}</SettingsSectionHeader>
        <NavButtonItem
          layout="inline"
          label={t("playtimeSetup.reports")}
          disabled={toolsDisabled}
          navKey={PLAYTIME_TOOL_FOCUS_KEYS.reports}
          data-settings-focus-key={PLAYTIME_TOOL_FOCUS_KEYS.reports}
          onClick={() => openSettingsSubpage(PLAYTIME_ROUTES.reports, PLAYTIME_TOOL_FOCUS_KEYS.reports, "playtime")}
        >{t("settings.action.view")}</NavButtonItem>
        <NavButtonItem
          layout="inline"
          label={t("playtimeScreens.managePlaytime")}
          disabled={toolsDisabled}
          navKey={PLAYTIME_TOOL_FOCUS_KEYS.adjust}
          data-settings-focus-key={PLAYTIME_TOOL_FOCUS_KEYS.adjust}
          onClick={() => openSettingsSubpage(PLAYTIME_ROUTES.adjust, PLAYTIME_TOOL_FOCUS_KEYS.adjust, "playtime")}
        >{t("playtimeScreens.manageAction")}</NavButtonItem>
        <NavButtonItem
          layout="inline"
          label={t("playtimeScreens.trackingRulesHeading")}
          disabled={toolsDisabled}
          navKey={PLAYTIME_TOOL_FOCUS_KEYS.tracking}
          data-settings-focus-key={PLAYTIME_TOOL_FOCUS_KEYS.tracking}
          onClick={() => openSettingsSubpage(PLAYTIME_ROUTES.tracking, PLAYTIME_TOOL_FOCUS_KEYS.tracking, "playtime")}
        >{t("playtimeScreens.manageAction")}</NavButtonItem>
        <NavButtonItem
          layout="inline"
          label={t("playtimeSetup.linkedGames")}
          disabled={toolsDisabled}
          navKey={PLAYTIME_TOOL_FOCUS_KEYS.associations}
          data-settings-focus-key={PLAYTIME_TOOL_FOCUS_KEYS.associations}
          onClick={() => openSettingsSubpage(PLAYTIME_ROUTES.associations, PLAYTIME_TOOL_FOCUS_KEYS.associations, "playtime")}
        >{t("playtimeScreens.manageAction")}</NavButtonItem>
      </DialogControlsSection>

      <DialogControlsSection>
        <SettingsSectionHeader>{t("playtimeSetup.displayHeading")}</SettingsSectionHeader>
        <ToggleField label={t("playtimeSetup.timeInHours")} checked={settings.displayTime.showTimeInHours} disabled={controlsDisabled} onChange={(value) => updateDisplayTime("showTimeInHours", value)} />
        <ToggleField label={t("playtimeSetup.showSeconds")} checked={settings.displayTime.showSeconds} disabled={controlsDisabled} onChange={(value) => updateDisplayTime("showSeconds", value)} />
        <ToggleField label={t("playtimeSetup.skipEmptyDays")} description={t("playtimeSetup.skipEmptyDaysHint")} checked={settings.skipEmptyDays} disabled={controlsDisabled} onChange={(value) => updateSetting("skipEmptyDays", value)} />
        <ToggleField label={t("playtimeSetup.libraryBackground")} description={t("playtimeSetup.libraryBackgroundHint")} checked={settings.libraryBackground} disabled={controlsDisabled} onChange={(value) => updateSetting("libraryBackground", value)} />
        <DropdownItem label={t("playtimeSetup.coverSize")} rgOptions={coverOptions} selectedOption={settings.coverScale} disabled={controlsDisabled} onChange={(option) => updateSetting("coverScale", option.data)} />
        <DropdownItem label={t("playtimeSetup.sortBy")} rgOptions={sortOptionsTranslated} selectedOption={settings.selectedSortByOption} disabled={controlsDisabled} onChange={(option) => updateSetting("selectedSortByOption", option.data)} />
        <DropdownItem label={t("playtimeSetup.weekStart")} rgOptions={weekOptions} selectedOption={settings.weekStartsOn} disabled={controlsDisabled} onChange={(option) => updateSetting("weekStartsOn", option.data)} />
      </DialogControlsSection>

      <DialogControlsSection>
        <SettingsSectionHeader>{t("playtimeScreens.editorTrackingHeading")}</SettingsSectionHeader>
        <DropdownItem label={t("playtimeSetup.breakReminder")} rgOptions={breakOptions} selectedOption={settings.reminderToTakeBreaksInterval} disabled={controlsDisabled} onChange={(option) => updateSetting("reminderToTakeBreaksInterval", option.data)} />
        <ToggleField label={t("playtimeSetup.mergedPlaytime")} description={t("playtimeSetup.mergeHint")} checked={settings.isMergedPlaytimeEnabled} disabled={controlsDisabled} onChange={(value) => updateSetting("isMergedPlaytimeEnabled", value)} />
      </DialogControlsSection>

      <DialogControlsSection>
        <SettingsSectionHeader>{t("playtimeSetup.syncHeading")}</SettingsSectionHeader>
        {syncLoading ? <Field label={t("playtimeSetup.syncStatus")} focusable={false}>{t("playtimeSetup.loading")}</Field> : syncStatus ? <Field label={t("playtimeSetup.syncStatus")} focusable={false}>
          {t(`playtimeSetup.syncMode_${syncStatus.mode}`)}
        </Field> : <Field label={t("playtimeSetup.syncStatus")} focusable={false}>{t("common.unknown")}</Field>}
        {syncStatus && syncStatus.mode !== "none" ? <>
          <Field
            label={t("playtimeSetup.deviceNameLabel")}
            description={t("playtimeSetup.deviceNameHint")}
            childrenLayout="below"
            childrenContainerWidth="max"
          >
            <TextField
              value={deviceNameDraft}
              placeholder={syncStatus.default_device_name || undefined}
              disabled={toolsDisabled || !snapshot.currentUser || deviceNameSaving}
              onChange={(event) => {
                setDeviceNameDraft(event.currentTarget?.value ?? event.target?.value ?? "");
                if (deviceNameError) setDeviceNameError("");
              }}
              onBlur={() => void saveDeviceName(deviceNameDraft)}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                void saveDeviceName(deviceNameDraft);
                event.currentTarget?.blur?.();
              }}
            />
          </Field>
          {deviceNameError ? <Field focusable={false} childrenLayout="below"><div style={inlineStatusStyle("error")}>{deviceNameError}</div></Field> : null}
        </> : null}
        {folderActive && folderPathDisplay ? <Field
          label={t("playtimeSetup.folderSyncPath")}
          description={folderPathDisplay}
          focusable={false}
        >
          {t("playtimeSetup.folderPeerFiles", { count: peerFileCount, value: formatNumber(peerFileCount) })}
        </Field> : null}
        {syncStatus ? <DeviceFreshnessList
          status={syncStatus}
          peerStatuses={setup.peerStatuses}
          scope={settings.scope}
          disabled={toolsDisabled || !snapshot.currentUser}
          onScopeChange={(scope) => updateSetting("scope", scope)}
        /> : null}
        {syncFailure ? <Field focusable={false} childrenLayout="below"><div style={inlineStatusStyle("error")}>{syncFailure}</div></Field> : null}
        <ButtonItem
          layout="inline"
          label={t("playtimeSetup.syncMode_folder")}
          description={folderActive ? undefined : t("playtimeSetup.folderSyncButtonDescription")}
          disabled={toolsDisabled || !snapshot.currentUser || !syncStatus || syncLoading}
          onClick={openFolderSyncSetup}
        >{t(folderActive ? "playtimeScreens.manageAction" : "playtimeSetup.configureAction")}</ButtonItem>
        <ButtonItem layout="inline" label={t("playtimeSetup.syncMode_r2")} disabled={toolsDisabled || !snapshot.currentUser || !syncStatus || r2Busy || syncLoading} onClick={() => void importR2Credentials()}>{t("playtimeSetup.importR2Credentials")}</ButtonItem>
        {syncStatus?.r2.configured ? <>
          <ButtonItem layout="inline" label={t("playtimeSetup.r2Connection")} disabled={toolsDisabled || !snapshot.currentUser || syncLoading} onClick={openR2Test}>{t("playtimeSetup.testConnection")}</ButtonItem>
          <ButtonItem layout="inline" label={`${t("playtimeSetup.r2Bucket")}: ${syncStatus.r2.bucket || t("common.unknown")}`} disabled={toolsDisabled || !snapshot.currentUser} onClick={() => confirmDisconnect("r2")}>{t("playtimeSetup.disconnectR2")}</ButtonItem>
        </> : null}
        <ButtonItem layout="inline" label={t("playtimeSetup.manualSync")} disabled={toolsDisabled || !snapshot.currentUser || !syncStatus || syncBusy || syncLoading || syncStatus.mode === "none"} onClick={() => void runSyncNow()}>
          <ButtonLabel busy={syncBusy}>
            {syncBusy ? t("playtimeSetup.syncing") : syncResult?.tone === "error" ? t("playtimeSetup.retry") : t("playtimeSetup.syncNow")}
          </ButtonLabel>
        </ButtonItem>
        {syncResult?.tone === "success" ? <Field focusable={false} childrenLayout="below"><div style={inlineStatusStyle("success")}>{syncResult.text}</div></Field> : null}
      </DialogControlsSection>

      <DialogControlsSection>
        <SettingsSectionHeader>{t("playtimeSetup.backupHeading")}</SettingsSectionHeader>
        <Field
          label={t("playtimeSetup.backupDestinationLabel")}
          description={exportDir || DEFAULT_DOWNLOADS_PATH}
          focusable={false}
        />
        <ButtonItem
          layout="inline"
          label={t("playtimeSetup.backupChooseFolderLabel")}
          disabled={toolsDisabled || !snapshot.currentUser || backupBusy !== null}
          onClick={() => void chooseExportFolder()}
        >{t("playtimeSetup.chooseFolderAction")}</ButtonItem>
        {exportDir ? <ButtonItem
          layout="inline"
          label={t("playtimeSetup.backupResetFolderLabel")}
          disabled={toolsDisabled || !snapshot.currentUser || backupBusy !== null}
          onClick={() => setExportDir("")}
        >{t("playtimeSetup.useDownloadsAction")}</ButtonItem> : null}
        <ButtonItem
          layout="inline"
          label={t("playtimeSetup.backupCreateLabel")}
          description={t("playtimeSetup.backupCreateHint")}
          disabled={toolsDisabled || !snapshot.currentUser || backupBusy !== null}
          onClick={() => void runExport("zip")}
        >
          <ButtonLabel busy={backupBusy === "zip"}>
            {backupBusy === "zip" ? t("playtimeSetup.backupExporting") : t("playtimeSetup.backupCreateAction")}
          </ButtonLabel>
        </ButtonItem>
        <ButtonItem
          layout="inline"
          label={t("playtimeSetup.backupExportJsonLabel")}
          description={t("playtimeSetup.backupExportJsonHint")}
          disabled={toolsDisabled || !snapshot.currentUser || backupBusy !== null}
          onClick={() => void runExport("json")}
        >
          <ButtonLabel busy={backupBusy === "json"}>
            {backupBusy === "json" ? t("playtimeSetup.backupExporting") : t("playtimeSetup.backupExportJsonAction")}
          </ButtonLabel>
        </ButtonItem>
        <ButtonItem
          layout="inline"
          label={t("playtimeSetup.backupExportCsvLabel")}
          description={t("playtimeSetup.backupExportCsvHint")}
          disabled={toolsDisabled || !snapshot.currentUser || backupBusy !== null}
          onClick={() => void runExport("csv")}
        >
          <ButtonLabel busy={backupBusy === "csv"}>
            {backupBusy === "csv" ? t("playtimeSetup.backupExporting") : t("playtimeSetup.backupExportCsvAction")}
          </ButtonLabel>
        </ButtonItem>
        <ButtonItem
          layout="inline"
          label={t("playtimeSetup.backupRestoreLabel")}
          description={t("playtimeSetup.backupRestoreHint")}
          disabled={toolsDisabled || !snapshot.currentUser || backupBusy !== null}
          onClick={() => void startRestore()}
        >
          <ButtonLabel busy={backupBusy === "restore"}>
            {t("playtimeSetup.backupRestoreAction")}
          </ButtonLabel>
        </ButtonItem>
        {backupResult ? <Field focusable={false} childrenLayout="below">
          <div style={inlineStatusStyle(backupResult.tone)}>{backupResult.text}</div>
        </Field> : null}
      </DialogControlsSection>

      {canImport || scanError ? <DialogControlsSection>
        <SettingsSectionHeader>{t("playtimeSetup.importExisting")}</SettingsSectionHeader>
        {scanError ? <Field focusable highlightOnFocus childrenLayout="below"><div style={inlineStatusStyle("error")}>{scanError}</div></Field> : null}
        {canImport ? <ButtonItem
          layout="inline"
          label={t("playtimeSetup.importFromPlayTime")}
          description={t("playtimeSetup.importFromPlayTimeHint")}
          disabled={toolsDisabled || !snapshot.currentUser}
          onClick={openImportWizard}
        >{t("playtimeSetup.importAction")}</ButtonItem> : null}
      </DialogControlsSection> : null}
    </> : null}
  </>;
}
