import { importScan, syncStatus } from "../api";
import type { PlaytimeImportScan, PlaytimeSyncPeer, PlaytimeSyncStatus } from "../api";
import { translateBackendError } from "../../i18n";

export type PlaytimeSetupSnapshot = Readonly<{
  syncStatus: PlaytimeSyncStatus | null;
  syncLoading: boolean;
  syncError: string;
  scan: PlaytimeImportScan | null;
  scanLoading: boolean;
  scanError: string;
  peerStatuses: PlaytimeSyncPeer[];
}>;

type PlaytimeSetupApi = {
  importScan: () => Promise<PlaytimeImportScan>;
  syncStatus: () => Promise<PlaytimeSyncStatus>;
};

type Listener = () => void;

export function createPlaytimeSetupStore(api: PlaytimeSetupApi = { importScan, syncStatus }) {
  let snapshot: PlaytimeSetupSnapshot = {
    syncStatus: null,
    syncLoading: true,
    syncError: "",
    scan: null,
    scanLoading: true,
    scanError: "",
    peerStatuses: [],
  };
  const listeners = new Set<Listener>();
  let syncStarted = false;
  let scanStarted = false;

  const update = (changes: Partial<PlaytimeSetupSnapshot>) => {
    snapshot = { ...snapshot, ...changes };
    listeners.forEach((listener) => listener());
  };

  const refreshSyncStatus = async () => {
    syncStarted = true;
    update({ syncLoading: true, syncError: "" });
    try {
      update({ syncStatus: await api.syncStatus() });
    } catch (error) {
      update({ syncError: translateBackendError(error) });
    } finally {
      update({ syncLoading: false });
    }
  };

  const refreshImportScan = async () => {
    scanStarted = true;
    update({ scanLoading: true, scanError: "" });
    try {
      update({ scan: await api.importScan() });
    } catch (error) {
      update({ scanError: translateBackendError(error) });
    } finally {
      update({ scanLoading: false });
    }
  };

  return {
    getSnapshot: () => snapshot,
    subscribe(listener: Listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    ensureLoaded() {
      const loads: Promise<void>[] = [];
      if (!syncStarted) loads.push(refreshSyncStatus());
      if (!scanStarted) loads.push(refreshImportScan());
      return Promise.all(loads).then(() => undefined);
    },
    refreshSyncStatus,
    refreshImportScan,
    setSyncError(syncError: string) {
      update({ syncError });
    },
    setPeerStatuses(peerStatuses: PlaytimeSyncPeer[]) {
      update({ peerStatuses });
    },
  };
}

export const playtimeSetupStore = createPlaytimeSetupStore();
