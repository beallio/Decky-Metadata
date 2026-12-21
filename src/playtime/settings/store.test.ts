import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  importScan: vi.fn(),
  syncStatus: vi.fn(),
}));

vi.mock("../api", () => api);
vi.mock("../../i18n", () => ({
  translateBackendError: (error: unknown) => error instanceof Error ? error.message : String(error),
}));

import { createPlaytimeSetupStore } from "./store";

import type { PlaytimeSyncStatus } from "../api";
describe("PlayTime setup store", () => {
  beforeEach(() => vi.clearAllMocks());

  it("keeps loaded settings data when the Settings tab unmounts and remounts", async () => {
    const status = {
      device_id: "local",
      device_name: null,
      default_device_name: "deck-local",
      mode: "none" as const,
      folder: { folder_id: null, path: null, default_path: null, exists: false, peer_file_count: 0 },
      r2: { configured: false, bucket: null, endpoint_host: null },
      peers: [],
      last_publish_at: null,
      last_sync_at: null,
      last_error: null,
    };
    const scan = { available: true, accounts: [], legacy: null };
    api.syncStatus.mockResolvedValue(status);
    api.importScan.mockResolvedValue(scan);
    const store = createPlaytimeSetupStore();
    let snapshot = store.getSnapshot();
    const unsubscribe = store.subscribe(() => { snapshot = store.getSnapshot(); });

    await store.ensureLoaded();
    unsubscribe();
    const beforeRemount = store.getSnapshot();
    const remountUnsubscribe = store.subscribe(() => { snapshot = store.getSnapshot(); });
    await store.ensureLoaded();

    expect(snapshot).toBe(beforeRemount);
    expect(store.getSnapshot().syncStatus).toEqual(status);
    expect(store.getSnapshot().scan).toEqual(scan);
    expect(api.syncStatus).toHaveBeenCalledOnce();
    expect(api.importScan).toHaveBeenCalledOnce();
    remountUnsubscribe();
  });
  it("starts idle and reset clears cached data", async () => {
    const store = createPlaytimeSetupStore({
      importScan: vi.fn(async () => ({ available: true, accounts: [], legacy: null })),
      syncStatus: vi.fn(async () => ({
        device_id: "local",
        device_name: null,
        default_device_name: "deck-local",
        mode: "none" as const,
        folder: { folder_id: null, path: null, default_path: null, exists: false, peer_file_count: 0 },
        r2: { configured: false, bucket: null, endpoint_host: null },
        peers: [],
        last_publish_at: null,
        last_sync_at: null,
        last_error: null,
      })),
    });
    expect(store.getSnapshot().syncLoading).toBe(false);
    expect(store.getSnapshot().scanLoading).toBe(false);
    await store.ensureLoaded();
    store.reset();
    expect(store.getSnapshot()).toMatchObject({
      syncStatus: null,
      syncLoading: false,
      scan: null,
      scanLoading: false,
      peerStatuses: [],
    });
  });

  it("ignores setup replies that finish after reset", async () => {
    let resolveStatus!: (status: PlaytimeSyncStatus) => void;
    const pending = new Promise<PlaytimeSyncStatus>((resolve) => { resolveStatus = resolve; });
    const store = createPlaytimeSetupStore({
      importScan: vi.fn(async () => ({ available: false, accounts: [], legacy: null })),
      syncStatus: () => pending,
    });
    const load = store.refreshSyncStatus();
    store.reset();
    resolveStatus({
      device_id: "old",
      device_name: null,
      default_device_name: "deck-local",
      mode: "none",
      folder: { folder_id: null, path: null, default_path: null, exists: false, peer_file_count: 0 },
      r2: { configured: false, bucket: null, endpoint_host: null },
      peers: [],
      last_publish_at: null,
      last_sync_at: null,
      last_error: null,
    });
    await load;
    expect(store.getSnapshot().syncStatus).toBeNull();
    expect(store.getSnapshot().syncLoading).toBe(false);
  });
  it("keeps the last good sync data and reports the failure when a refresh fails", async () => {
    const status = {
      device_id: "local",
      device_name: null,
      default_device_name: "deck-local",
      mode: "none" as const,
      folder: { folder_id: null, path: null, default_path: null, exists: false, peer_file_count: 0 },
      r2: { configured: false, bucket: null, endpoint_host: null },
      peers: [],
      last_publish_at: null,
      last_sync_at: null,
      last_error: null,
    };
    const store = createPlaytimeSetupStore({
      importScan: vi.fn(async () => ({ available: false, accounts: [], legacy: null })),
      syncStatus: vi.fn()
        .mockResolvedValueOnce(status)
        .mockRejectedValueOnce(new Error("sync unavailable")),
    });

    await store.refreshSyncStatus();
    await store.refreshSyncStatus();

    expect(store.getSnapshot().syncStatus).toEqual(status);
    expect(store.getSnapshot().syncError).toBe("sync unavailable");
    expect(store.getSnapshot().syncLoading).toBe(false);
  });

  it("ignores an older sync failure after a newer refresh succeeds", async () => {
    const firstReply = Promise.withResolvers<{ mode: string }>();
    const store = createPlaytimeSetupStore({
      importScan: vi.fn(async () => ({ available: false, accounts: [], legacy: null })),
      syncStatus: vi.fn()
        .mockReturnValueOnce(firstReply.promise)
        .mockResolvedValueOnce({ mode: "new" }),
    });

    const first = store.refreshSyncStatus();
    await store.refreshSyncStatus();
    firstReply.reject(new Error("sync unavailable"));
    await first;

    expect(store.getSnapshot().syncStatus?.mode).toBe("new");
    expect(store.getSnapshot().syncError).toBe("");
    expect(store.getSnapshot().syncLoading).toBe(false);
  });

  it("ignores an older sync reply after a newer refresh completes", async () => {
    let resolveFirst!: (value: { mode: string }) => void;
    const firstReply = new Promise<{ mode: string }>((resolve) => { resolveFirst = resolve; });
    const store = createPlaytimeSetupStore({
      importScan: vi.fn(async () => ({ available: false, accounts: [], legacy: null })),
      syncStatus: vi.fn()
        .mockReturnValueOnce(firstReply)
        .mockResolvedValueOnce({ mode: "new" }),
    });
    const first = store.refreshSyncStatus();
    await store.refreshSyncStatus();
    resolveFirst({ mode: "old" });
    await first;
    expect(store.getSnapshot().syncStatus?.mode).toBe("new");
  });
});
