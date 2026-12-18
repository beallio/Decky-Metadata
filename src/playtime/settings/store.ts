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
    syncLoading: false,
    syncError: "",
    scan: null,
    scanLoading: false,
    scanError: "",
    peerStatuses: [],
  };
  const listeners = new Set<Listener>();
  let syncStarted = false;
  let scanStarted = false;
  let syncGeneration = 0;
  let scanGeneration = 0;

  const update = (changes: Partial<PlaytimeSetupSnapshot>) => {
    snapshot = { ...snapshot, ...changes };
    listeners.forEach((listener) => listener());
  };

  const refreshSyncStatus = async () => {
    syncStarted = true;
    const generation = ++syncGeneration;
    update({ syncLoading: true, syncError: "" });
    try {
      const syncStatus = await api.syncStatus();
      if (generation === syncGeneration) update({ syncStatus });
    } catch (error) {
      if (generation === syncGeneration) update({ syncError: translateBackendError(error) });
    } finally {
      if (generation === syncGeneration) update({ syncLoading: false });
    }
  };

  const refreshImportScan = async () => {
    scanStarted = true;
    const generation = ++scanGeneration;
    update({ scanLoading: true, scanError: "" });
    try {
      const scan = await api.importScan();
      if (generation === scanGeneration) update({ scan });
    } catch (error) {
      if (generation === scanGeneration) update({ scanError: translateBackendError(error) });
    } finally {
      if (generation === scanGeneration) update({ scanLoading: false });
    }
  };

  const reset = () => {
    syncGeneration += 1;
    scanGeneration += 1;
    syncStarted = false;
    scanStarted = false;
    update({
      syncStatus: null,
      syncLoading: false,
      syncError: "",
      scan: null,
      scanLoading: false,
      scanError: "",
      peerStatuses: [],
    });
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
    reset,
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
