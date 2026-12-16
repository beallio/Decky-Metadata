import { ButtonItem, ConfirmModal, DialogControlsSection, Field } from "@decky/ui";
import { useEffect, useRef, useState } from "react";
import {
  DEFAULT_HOME_PATH,
  FilePickerUnavailableError,
  pickLocalFolder,
} from "../../deckyFilePicker";
import { translateBackendError, useT } from "../../i18n";
import { inlineStatusStyle } from "../../styles";
import type { CSSProperties } from "react";
import { PLAYTIME_MODAL_SCROLL_STYLE, PlayTimeScrollPanel } from "../components/PlayTimeScrollPanel";
import { syncFolderSetup } from "../api";
import type { PlaytimeSyncStatus } from "../api";

const FOLDER_SYNC_MODAL_SCROLL_CLASS = "decky-metadata-folder-sync-modal-scroll";
const FOLDER_SYNC_MODAL_SCROLL_STYLE: CSSProperties = {
  ...PLAYTIME_MODAL_SCROLL_STYLE,
  scrollPaddingTop: "56px",
};

type FolderSyncSetupModalProps = {
  status: PlaytimeSyncStatus | null;
  onSaved: () => void | Promise<void>;
  onTurnOff?: () => void;
  closeModal?: () => void;
};

export function FolderSyncSetupModal({ status, onSaved, onTurnOff, closeModal }: FolderSyncSetupModalProps) {
  const t = useT();
  const isActive = status?.mode === "folder";
  const defaultPath = status?.folder.default_path || "";
  const initialPath = status?.folder.path || "";
  const [selectedPath, setSelectedPath] = useState<string>(initialPath);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pickerAbort = useRef<AbortController | null>(null);

  useEffect(() => () => pickerAbort.current?.abort(), []);

  const effectivePath = selectedPath || defaultPath;
  const isCustomPath = Boolean(selectedPath && (!defaultPath || selectedPath !== defaultPath));

  const chooseFolder = async () => {
    if (busy || picking) return;
    setPicking(true);
    setError("");
    const controller = new AbortController();
    pickerAbort.current = controller;
    try {
      const picked = await pickLocalFolder({
        startPath: effectivePath || DEFAULT_HOME_PATH,
        signal: controller.signal,
      });
      if (controller.signal.aborted || !picked) return;
      setSelectedPath(picked);
    } catch (reason) {
      if (controller.signal.aborted) return;
      if (reason instanceof FilePickerUnavailableError) {
        setError(t("playtimeSetup.filePickerUnavailable"));
      } else {
        setError(translateBackendError(reason));
      }
    } finally {
      pickerAbort.current = null;
      setPicking(false);
    }
  };

  const save = async () => {
    if (busy || picking) return;
    setBusy(true);
    setError("");
    try {
      await syncFolderSetup(isCustomPath ? { path: selectedPath } : {});
      await onSaved();
      closeModal?.();
    } catch (reason) {
      setError(translateBackendError(reason));
    } finally {
      setBusy(false);
    }
  };

  return <ConfirmModal
    strTitle={t("playtimeSetup.configureFolderSync")}
    strOKButtonText={t(isActive ? "editor.save" : "playtimeSetup.enableFolderSyncAction")}
    strCancelButtonText={t("editor.artwork.cancelAction")}
    bOKDisabled={busy || picking}
    bCancelDisabled={busy}
    bDisableBackgroundDismiss={busy}
    onOK={save}
    onCancel={() => { if (!busy) closeModal?.(); }}
    onEscKeypress={() => { if (!busy) closeModal?.(); }}
  >
    <PlayTimeScrollPanel
      className={FOLDER_SYNC_MODAL_SCROLL_CLASS}
      flow-children="column"
      style={FOLDER_SYNC_MODAL_SCROLL_STYLE}
    >
      <DialogControlsSection style={{ marginTop: 0 }}>
        <div
          onFocusCapture={(event) => {
            let node: HTMLElement | null = event.currentTarget.parentElement;
            while (node) {
              if (node.classList?.contains(FOLDER_SYNC_MODAL_SCROLL_CLASS) || node.scrollTop > 0) {
                node.scrollTop = 0;
                if (node.classList?.contains(FOLDER_SYNC_MODAL_SCROLL_CLASS)) break;
              }
              node = node.parentElement;
            }
          }}
        >
          <Field
            label={t("playtimeSetup.folderSyncHowItWorksTitle")}
            description={t("playtimeSetup.folderSyncHowItWorksBody")}
            focusable
            highlightOnFocus
          />
        </div>
        <Field
          label={t("playtimeSetup.folderSyncPath")}
          description={effectivePath || t("playtimeSetup.folderSyncDefaultPath")}
          focusable
          highlightOnFocus
        />
        <ButtonItem
          layout="inline"
          label={t("playtimeSetup.folderSyncLocation")}
          disabled={busy || picking}
          onClick={() => void chooseFolder()}
        >
          {t("playtimeSetup.chooseFolderAction")}
        </ButtonItem>
        {isCustomPath ? <ButtonItem
          layout="inline"
          label={t("playtimeSetup.folderSyncResetLabel")}
          disabled={busy || picking}
          onClick={() => setSelectedPath("")}
        >
          {t("playtimeSetup.useDefaultFolderAction")}
        </ButtonItem> : null}
        {isActive && onTurnOff ? <ButtonItem
          layout="inline"
          label={t("playtimeSetup.disconnectFolderLabel")}
          disabled={busy || picking}
          onClick={onTurnOff}
        >
          {t("playtimeSetup.disconnectFolderAction")}
        </ButtonItem> : null}
        {error ? <Field focusable={false} childrenLayout="below"><div style={inlineStatusStyle("error")}>{error}</div></Field> : null}
      </DialogControlsSection>
    </PlayTimeScrollPanel>
  </ConfirmModal>;
}
