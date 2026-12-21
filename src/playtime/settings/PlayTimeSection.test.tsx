import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as ReactModule from "react";

const harness = vi.hoisted(() => {
  const state = {
    settings: {
      enabled: false,
      contextMenu: true,
      reminderToTakeBreaksInterval: -1,
      displayTime: { showTimeInHours: true, showSeconds: false },
      coverScale: 1,
      selectedSortByOption: "mostPlayed",
      isMergedPlaytimeEnabled: false,
      weekStartsOn: 1,
      scope: "all" as "all" | "device",
      import_settings_done: true,
    },
    settingsLoaded: true,
    busy: false,
    conflict: { pluginName: null as string | null, detectionAvailable: true },
    currentUser: "76561198000000001" as string | null,
    scope: "all" as "all" | "device",
    lastError: "",
  };
  const value = {
    cursor: 0,
    slots: [] as unknown[],
    refs: [] as Array<{ current: unknown }>,
    effects: [] as Array<() => void | (() => void)>,
    cleanups: [] as Array<() => void>,
    closeModal: vi.fn(),
    modal: null as unknown,
    modalProps: null as Record<string, unknown> | null,
    snapshot: state,
    syncStatusValue: {
      device_id: "local-device-id",
      device_name: null as string | null,
      default_device_name: "deck-local",
      mode: "none" as "none" | "folder" | "r2",
      folder: { folder_id: "playtime-1234", path: null as string | null, default_path: "/home/deck/homebrew/data/Decky-Metadata/playtime-sync/playtime-1234", exists: false, peer_file_count: 0 },
      r2: { configured: false, bucket: null, endpoint_host: null },
      peers: [] as Array<{ device_id: string; imported_at: number; mtime: number; device_name: string | null }>,
      last_publish_at: null as number | null,
      last_sync_at: null as number | null,
      last_error: null as string | null,
    } as Record<string, any>,
    scanValue: {
      available: true,
      accounts: [
        { steam_id: "76561198000000001", sessions: 12, games: 3, last_played: "2026-01-01T00:00:00Z", already_imported: false },
        { steam_id: "76561198000000002", sessions: 4, games: 2, last_played: null, already_imported: false },
      ],
      legacy: { present: true as const, sessions: 2, games: 1, claimed_by: null as string | null, already_imported: false },
    },
    openFilePicker: vi.fn<(...args: unknown[]) => Promise<{ realpath: string }>>(async () => ({ realpath: "/home/deck/Downloads/r2.json" })),
    navigation: { Navigate: vi.fn() },
    openSettingsSubpage: vi.fn(),
    controller: {} as Record<string, any>,
    api: {} as Record<string, any>,
  };
  const mock = value;
  mock.controller = {
    getSnapshot: vi.fn(() => mock.snapshot),
    subscribe: vi.fn(() => () => undefined),
    setSettings: vi.fn(async (settings: typeof state.settings) => {
      mock.snapshot = { ...mock.snapshot, settings };
      return true;
    }),
  };
  mock.api = {
    importScan: vi.fn(async () => mock.scanValue),
    importRun: vi.fn(async () => ({ sources: [{ source: "legacy", target: "account", rows: 16, status: "imported" }] })),
    syncStatus: vi.fn(async () => mock.syncStatusValue),
    syncFolderSetup: vi.fn(async (req?: { path?: string | null }) => ({
      folder_id: "playtime-1234",
      path: req?.path || "/home/deck/homebrew/data/Decky-Metadata/playtime-sync/playtime-1234",
      default_path: "/home/deck/homebrew/data/Decky-Metadata/playtime-sync/playtime-1234",
    })),
    syncR2ImportConfig: vi.fn(async () => ({ bucket: "playtime", endpoint_host: "r2.example.test", access_key_prefix: "ABCD" })),
    syncR2Test: vi.fn(async () => ({ ok: true as const })),
    syncDisconnect: vi.fn(async () => ({ mode: "none" as const })),
    setSyncDeviceName: vi.fn(async (name: string | null) => {
      mock.syncStatusValue = { ...mock.syncStatusValue, device_name: name };
      return { device_name: name };
    }),
    syncNow: vi.fn(async () => ({ published: true, peers: { peers: [] } })),
    backupExport: vi.fn(async (format: string, destDir?: string | null) => ({
      path: `${destDir || "/home/deck/Downloads"}/Decky-Metadata-PlayTime-76561198000000001.${format}`,
      filename: `Decky-Metadata-PlayTime-76561198000000001.${format}`,
      format,
      bytes: 4096,
      games: 12,
      sessions: 45,
      finished_games: 3,
      covers: format === "zip" ? 2 : 0,
    })),
    backupInspect: vi.fn(async () => ({
      format: "zip" as const,
      games: 12,
      sessions: 45,
      finished_games: 3,
      covers: 2,
      steam_id: "76561198000000001",
      created_at: "2026-12-16T03:00:00Z",
    })),
    backupRestore: vi.fn(async (_path: string, mode: "merge" | "replace") => ({
      mode,
      safety_backup_path: "/home/deck/homebrew/data/Decky-Metadata/playtime/backups/pre-restore.zip",
      games: 14,
      sessions: 50,
      finished_games: 4,
      covers: 2,
    })),
  };
  return mock;
});

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof ReactModule>();
  return {
    ...actual,
    useState: (initial: unknown) => {
      const index = harness.cursor++;
      if (!(index in harness.slots)) harness.slots[index] = typeof initial === "function" ? (initial as () => unknown)() : initial;
      return [harness.slots[index], (next: unknown) => {
        harness.slots[index] = typeof next === "function" ? (next as (current: unknown) => unknown)(harness.slots[index]) : next;
      }];
    },
    useRef: (initial: unknown) => {
      const index = harness.cursor++;
      if (!(index in harness.refs)) harness.refs[index] = { current: initial };
      return harness.refs[index];
    },
    useEffect: (effect: () => void | (() => void)) => harness.effects.push(() => {
      const cleanup = effect();
      if (typeof cleanup === "function") harness.cleanups.push(cleanup);
    }),
  };
});
vi.mock("@decky/api", () => ({ openFilePicker: harness.openFilePicker }));
vi.mock("../../finished/controller", () => ({
  finishedBadgeController: { refreshFromBackend: vi.fn(async () => undefined) },
}));
vi.mock("@decky/ui", () => ({
  ButtonItem: "ButtonItem",
  ConfirmModal: "ConfirmModal",
  DialogButton: "DialogButton",
  DialogControlsSection: "DialogControlsSection",
  DialogControlsSectionHeader: "DialogControlsSectionHeader",
  DropdownItem: "DropdownItem",
  Field: "Field",
  Navigation: harness.navigation,
  ScrollPanel: "ScrollPanel",
  ScrollPanelGroup: "ScrollPanelGroup",
  ProgressBarWithInfo: "ProgressBarWithInfo",
  TextField: "TextField",
  ToggleField: "ToggleField",
  showModal: vi.fn((modal: ReactModule.ReactElement<{ modal: unknown }>, _parent: unknown, props?: Record<string, unknown>) => {
    harness.modal = modal.props.modal;
    harness.modalProps = props ?? null;
    harness.slots = [];
    harness.cursor = 0;
    return { Close: harness.closeModal };
  }),
}));
vi.mock("../../settingsRoute", () => ({ openSettingsSubpage: harness.openSettingsSubpage }));
vi.mock("../controller", () => ({ playtimeController: harness.controller }));
vi.mock("../api", () => harness.api);
vi.mock("../../i18n", () => ({
  formatDateTime: (value: Date) => value.toISOString(),
  formatNumber: (value: number) => String(value),
  translateBackendError: (error: unknown) => error instanceof Error ? error.message : String(error),
  useT: () => (key: string, values?: Record<string, unknown>) => values
    ? `${key} ${Object.values(values).join(" ")}`
    : key,
}));
vi.mock("../../pluginConflicts", () => ({
  featureConflictNotice: (conflict: { pluginName: string | null }) => (conflict.pluginName ? "playtime conflict" : ""),
}));
vi.mock("../../styles", () => ({ inlineStatusStyle: (status: string) => ({ status }), ButtonLabel: "ButtonLabel" }));
vi.mock("../formatters", () => ({ formatPlaytimeDate: (value: unknown) => value ? String(value) : "" }));

import { PlayTimeSection } from "./PlayTimeSection";
import { DeviceFreshnessList } from "./DeviceFreshnessList";
import { playtimeSetupStore } from "./store";

type Node = { type?: unknown; props?: Record<string, any> & { children?: unknown } };
const nodes = (value: unknown): Node[] => {
  if (value == null || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap(nodes);
  const element = value as Node;
  const childTree = typeof element.type === "function"
    ? (element.type as (props: Record<string, unknown>) => unknown)(element.props ?? {})
    : element.props?.children;
  return [element, ...nodes(childTree)];
};
const renderSection = () => {
  harness.cursor = 0;
  harness.effects = [];
  return PlayTimeSection();
};
const settle = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};
const mountedSection = async () => {
  renderSection();
  const effects = [...harness.effects];
  effects.forEach((effect) => effect());
  await settle();
  return renderSection();
};
const modalComponent = () => {
  const modal = harness.modal as { type: (props: Record<string, unknown>) => unknown; props: Record<string, unknown> };
  harness.cursor = 0;
  harness.effects = [];
  return modal.type(modal.props);
};
const control = (tree: unknown, type: string, value: string) => nodes(tree).find((node) =>
  node.type === type && (node.props?.label === value || node.props?.children === value),
);
const toolButtons = (tree: unknown) => nodes(tree).filter((node) =>
  String(node.props?.["data-settings-focus-key"] ?? "").startsWith("playtime-tool-"));

beforeEach(async () => {
  vi.clearAllMocks();
  delete (globalThis as Record<string, unknown>).App;
  delete (globalThis as Record<string, unknown>).friendStore;
  harness.cleanups.splice(0).forEach((cleanup) => cleanup());
  harness.cursor = 0;
  harness.slots = [];
  harness.refs = [];
  harness.effects = [];
  harness.modal = null;
  harness.modalProps = null;
  harness.closeModal.mockClear();
  harness.snapshot = {
    settings: {
      enabled: true,
      contextMenu: true,
      reminderToTakeBreaksInterval: -1,
      displayTime: { showTimeInHours: true, showSeconds: false },
      coverScale: 1,
      selectedSortByOption: "mostPlayed",
      isMergedPlaytimeEnabled: false,
      weekStartsOn: 1,
      scope: "all",
      import_settings_done: true,
    },
    settingsLoaded: true,
    busy: false,
    conflict: { pluginName: null, detectionAvailable: true },
    currentUser: "76561198000000001",
    scope: "all",
    lastError: "",
  };
  harness.syncStatusValue = {
    device_id: "local-device-id", device_name: null, default_device_name: "deck-local", mode: "none",
    folder: { folder_id: "playtime-1234", path: null, default_path: "/home/deck/homebrew/data/Decky-Metadata/playtime-sync/playtime-1234", exists: false, peer_file_count: 0 },
    r2: { configured: false, bucket: null, endpoint_host: null }, peers: [],
    last_publish_at: null, last_sync_at: null, last_error: null,
  };
  harness.scanValue = {
    available: true,
    accounts: [
      { steam_id: "76561198000000001", sessions: 12, games: 3, last_played: "2026-01-01T00:00:00Z", already_imported: false },
      { steam_id: "76561198000000002", sessions: 4, games: 2, last_played: null, already_imported: false },
    ],
    legacy: { present: true, sessions: 2, games: 1, claimed_by: null, already_imported: false },
  };
  harness.openFilePicker.mockResolvedValue({ realpath: "/home/deck/Downloads/r2.json" });
  await Promise.all([
    playtimeSetupStore.refreshSyncStatus(),
    playtimeSetupStore.refreshImportScan(),
  ]);
  vi.clearAllMocks();
});

describe("PlayTime settings setup", () => {
  it("loads sync and import data when PlayTime is enabled after mount", async () => {
    harness.snapshot.settings.enabled = false;
    renderSection();
    harness.effects.forEach((effect) => effect());
    vi.clearAllMocks();
    harness.snapshot.settings.enabled = true;
    renderSection();
    harness.effects.forEach((effect) => effect());
    await settle();
    expect(harness.api.syncStatus).toHaveBeenCalledOnce();
    expect(harness.api.importScan).toHaveBeenCalledOnce();
  });

  it("hides dependent setup UI while PlayTime is off and enabling keeps the other settings", async () => {
    harness.syncStatusValue.r2.configured = true;
    harness.snapshot.settings.enabled = false;
    const tree = await mountedSection();
    const toggle = control(tree, "ToggleField", "playtimeSetup.enableLabel")!;

    expect(toggle.props?.checked).toBe(false);
    expect(toggle.props?.disabled).toBe(false);
    expect(control(tree, "ToggleField", "playtimeSetup.contextMenuLabel")).toBeUndefined();
    expect(toolButtons(tree)).toHaveLength(0);
    expect(nodes(tree).some((node) => node.type === "DropdownItem")).toBe(false);
    expect(control(tree, "ButtonItem", "playtimeSetup.testConnection")).toBeUndefined();
    expect(control(tree, "ButtonItem", "playtimeSetup.disconnectR2")).toBeUndefined();
    expect(control(tree, "ButtonItem", "playtimeSetup.importFromPlayTime")).toBeUndefined();
    expect(nodes(tree).some((node) => node.type === "Field" && [
      "playtimeSetup.loading",
      "playtimeSetup.importScanLoading",
      "playtimeSetup.importScanEmpty",
    ].includes(String(node.props?.children)))).toBe(false);

    toggle.props?.onChange(true);
    expect(harness.controller.setSettings).toHaveBeenCalledWith(expect.objectContaining({
      enabled: true,
      contextMenu: true,
      reminderToTakeBreaksInterval: -1,
      displayTime: { showTimeInHours: true, showSeconds: false },
      coverScale: 1,
      selectedSortByOption: "mostPlayed",
      isMergedPlaytimeEnabled: false,
      weekStartsOn: 1,
      scope: "all",
    }));
  });
  it("keeps other controls enabled while a settings save is pending", async () => {
    harness.snapshot.busy = true;
    const tree = await mountedSection();
    expect(control(tree, "ToggleField", "playtimeSetup.showSeconds")?.props?.disabled).toBe(false);
    expect(control(tree, "ToggleField", "playtimeSetup.libraryBackground")?.props?.disabled).toBe(false);
  });

  it("blocks enabling PlayTime while a conflicting plugin is active", async () => {
    harness.snapshot.conflict.pluginName = "PlayTime";
    harness.snapshot.settings.enabled = false;
    const tree = await mountedSection();
    const toggle = control(tree, "ToggleField", "playtimeSetup.enableLabel")!;

    expect(toggle.props?.disabled).toBe(true);
    toggle.props?.onChange(true);
    expect(harness.controller.setSettings).not.toHaveBeenCalled();
  });

  it("lets an enabled PlayTime be turned off while a conflicting plugin is active", async () => {
    harness.snapshot.conflict.pluginName = "PlayTime";
    const tree = await mountedSection();
    const toggle = control(tree, "ToggleField", "playtimeSetup.enableLabel")!;

    expect(toggle.props?.checked).toBe(true);
    expect(toggle.props?.disabled).toBe(false);
    toggle.props?.onChange(false);
    expect(harness.controller.setSettings).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }));
  });

  it("saves the selected scope to PlayTime settings", async () => {
    const tree = await mountedSection();
    const scope = control(tree, "DropdownItem", "playtimeSetup.scopeLabel")!;

    scope.props?.onChange({ data: "device" });
    expect(harness.controller.setSettings).toHaveBeenCalledWith(expect.objectContaining({ scope: "device" }));
  });

  it("shows the PlayTime context menu toggle when enabled and saves changes", async () => {
    const tree = await mountedSection();
    const toggle = control(tree, "ToggleField", "playtimeSetup.contextMenuLabel")!;
    expect(toggle).toBeDefined();
    expect(toggle.props?.checked).toBe(true);
    expect(toggle.props?.disabled).toBe(false);

    toggle.props?.onChange(false);
    expect(harness.controller.setSettings).toHaveBeenCalledWith(expect.objectContaining({ contextMenu: false }));
  });

  it("configures folder sync with default or custom folder and disables Cancel while busy", async () => {
    const tree = await mountedSection();
    const configureBtn = nodes(tree).find((node) => node.type === "ButtonItem" && node.props?.label === "playtimeSetup.syncMode_folder")!;
    expect(configureBtn.props?.children).toBe("playtimeSetup.configureAction");
    configureBtn.props?.onClick();
    let modalTree = modalComponent();
    expect(nodes(modalTree).some((node) => node.type === "ScrollPanel")).toBe(true);
    expect(nodes(modalTree).some((node) => node.type === "ScrollPanelGroup")).toBe(false);
    expect(nodes(modalTree).find((node) => node.type === "ConfirmModal")?.props?.strOKButtonText).toBe("playtimeSetup.enableFolderSyncAction");
    expect(nodes(modalTree).some((node) => node.type === "Field" && node.props?.description === "/home/deck/homebrew/data/Decky-Metadata/playtime-sync/playtime-1234")).toBe(true);

    // Choose a custom folder via Decky folder picker (FileSelectionType.FOLDER = 1, includeFiles = false, includeFolders = true).
    harness.openFilePicker.mockResolvedValueOnce({ realpath: "/home/deck/Syncthing/PlayTime" });
    const chooseBtn = nodes(modalTree).find((node) => node.type === "ButtonItem" && node.props?.label === "playtimeSetup.folderSyncLocation")!;
    chooseBtn.props?.onClick();
    await settle();
    expect(harness.openFilePicker).toHaveBeenCalledWith(
      1,
      "/home/deck/homebrew/data/Decky-Metadata/playtime-sync/playtime-1234",
      false,
      true,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      expect.any(AbortSignal),
    );
    modalTree = modalComponent();
    expect(nodes(modalTree).some((node) => node.type === "Field" && node.props?.description === "/home/deck/Syncthing/PlayTime")).toBe(true);

    const pendingSetup = Promise.withResolvers<{ folder_id: string; path: string; default_path: string }>();
    harness.api.syncFolderSetup.mockImplementationOnce(() => pendingSetup.promise);
    const confirm = nodes(modalTree).find((node) => node.type === "ConfirmModal")!;
    const savePromise = confirm.props?.onOK();
    modalTree = modalComponent();
    expect(nodes(modalTree).find((node) => node.type === "ConfirmModal")?.props?.bCancelDisabled).toBe(true);
    pendingSetup.resolve({ folder_id: "playtime-1234", path: "/home/deck/Syncthing/PlayTime", default_path: "/home/deck/homebrew/data/Decky-Metadata/playtime-sync/playtime-1234" });
    await savePromise;

    expect(harness.api.syncFolderSetup).toHaveBeenCalledWith({ path: "/home/deck/Syncthing/PlayTime" });
  });

  it("displays folder sync path, peer file count, and lets the user turn off folder sync from Manage", async () => {
    harness.syncStatusValue = {
      ...harness.syncStatusValue,
      mode: "folder",
      folder: { folder_id: "playtime-1234", path: "/home/deck/Syncthing/PlayTime", default_path: "/default", exists: true, peer_file_count: 2 },
    };
    await playtimeSetupStore.refreshSyncStatus();
    const tree = await mountedSection();
    expect(nodes(tree).some((node) => node.type === "Field"
      && node.props?.label === "playtimeSetup.folderSyncPath"
      && node.props?.description === "/home/deck/Syncthing/PlayTime")).toBe(true);
    expect(nodes(tree).some((node) => node.props?.children === "playtimeSetup.folderSyncExternalToolHint")).toBe(false);
    expect(control(tree, "ButtonItem", "playtimeSetup.disconnectFolderLabel")).toBeUndefined();

    const manageBtn = control(tree, "ButtonItem", "playtimeSetup.syncMode_folder")!;
    expect(manageBtn.props?.children).toBe("playtimeScreens.manageAction");
    expect(manageBtn.props?.description).toBeUndefined();
    manageBtn.props?.onClick();

    const manageModal = modalComponent();
    expect(nodes(manageModal).find((node) => node.type === "ConfirmModal")?.props?.strOKButtonText).toBe("editor.save");
    const manageScroll = nodes(manageModal).find((node) => node.type === "ScrollPanel")!;
    expect(manageScroll.props?.["flow-children"]).toBe("column");
    const manageLabels = nodes(manageModal)
      .filter((node) => (node.type === "Field" || node.type === "ButtonItem") && typeof node.props?.label === "string")
      .map((node) => node.props?.label);
    expect(manageLabels[0]).toBe("playtimeSetup.folderSyncHowItWorksTitle");
    expect(manageLabels.indexOf("playtimeSetup.folderSyncHowItWorksTitle")).toBeLessThan(
      manageLabels.indexOf("playtimeSetup.folderSyncPath"),
    );
    const topInfoField = nodes(manageModal).find((node) => node.type === "Field" && node.props?.label === "playtimeSetup.folderSyncHowItWorksTitle")!;
    const pathField = nodes(manageModal).find((node) => node.type === "Field" && node.props?.label === "playtimeSetup.folderSyncPath")!;
    expect(topInfoField.props?.focusable).toBe(true);
    expect(topInfoField.props?.highlightOnFocus).toBe(true);
    expect(pathField.props?.focusable).toBe(true);
    expect(pathField.props?.highlightOnFocus).toBe(true);
    // Focusing the top field snaps the modal scroll container back to the top.
    const topWrapper = nodes(manageModal).find((node) => node.type === "div" && typeof node.props?.onFocusCapture === "function")!;
    const mockScrollEl = {
      scrollTop: 220,
      classList: { contains: (cls: string) => cls === "decky-metadata-folder-sync-modal-scroll" },
      parentElement: null,
    };
    (topWrapper.props?.onFocusCapture as (event: unknown) => void)({
      currentTarget: { parentElement: mockScrollEl },
    });
    expect(mockScrollEl.scrollTop).toBe(0);
    const turnOffBtn = nodes(manageModal).find((node) => node.type === "ButtonItem" && node.props?.label === "playtimeSetup.disconnectFolderLabel")!;
    turnOffBtn.props?.onClick();

    const confirm = nodes(harness.modal).find((node) => node.type === "ConfirmModal")!;
    expect(confirm.props?.strTitle).toBe("playtimeSetup.disconnectFolderTitle");
    await confirm.props?.onOK();
    expect(harness.api.syncDisconnect).toHaveBeenCalledOnce();
  });

  it("imports R2 JSON from Downloads and does not expose credentials", async () => {
    harness.api.syncR2ImportConfig.mockResolvedValue({
      bucket: "playtime", endpoint_host: "r2.example.test", access_key_prefix: "ABCD", secretAccessKey: "TOP-SECRET",
    });
    const tree = await mountedSection();
    const importButton = control(tree, "ButtonItem", "playtimeSetup.importR2Credentials")!;
    await importButton.props?.onClick();
    await settle();
    const modal = harness.modal as { props: Record<string, any> };

    expect(harness.openFilePicker).toHaveBeenCalledWith(
      0, "/home/deck/Downloads", true, true, undefined, ["json"],
      undefined, undefined, undefined, expect.any(AbortSignal),
    );
    expect(harness.api.syncR2ImportConfig).toHaveBeenCalledWith("/home/deck/Downloads/r2.json");
    expect(modal.props.summary).toEqual({ bucket: "playtime", endpoint_host: "r2.example.test", access_key_prefix: "ABCD" });
    expect(harness.api.syncStatus).toHaveBeenCalledTimes(2);
    const modalTree = modalComponent();
    expect(nodes(modalTree).some((node) => node.type === "ScrollPanel")).toBe(true);
    expect(nodes(modalTree).some((node) => node.type === "ScrollPanelGroup")).toBe(false);
    expect(JSON.stringify(nodes(modalTree))).not.toContain("TOP-SECRET");
  });

  it("closes a setup dialog when the settings section unmounts", async () => {
    const tree = await mountedSection();
    control(tree, "ButtonItem", "playtimeSetup.syncMode_folder")!.props?.onClick();
    expect(harness.modal).not.toBeNull();
    harness.cleanups.splice(0).forEach((cleanup) => cleanup());
    expect(harness.closeModal).toHaveBeenCalledOnce();
  });

  it("does not open the imported R2 dialog when the section unmounts while credentials import", async () => {
    const pending = Promise.withResolvers<{ bucket: string; endpoint_host: string; access_key_prefix: string }>();
    harness.api.syncR2ImportConfig.mockImplementationOnce(() => pending.promise);
    const tree = await mountedSection();
    control(tree, "ButtonItem", "playtimeSetup.importR2Credentials")!.props?.onClick();
    await settle();
    expect(harness.api.syncR2ImportConfig).toHaveBeenCalledOnce();
    harness.cleanups.splice(0).forEach((cleanup) => cleanup());
    harness.modal = null;
    pending.resolve({ bucket: "playtime", endpoint_host: "r2.example.test", access_key_prefix: "ABCD" });
    await settle();
    await settle();
    expect(harness.modal).toBeNull();
  });

  it("aborts the open file picker when settings unmount without importing credentials", async () => {
    harness.openFilePicker.mockImplementationOnce((...args) => {
      const { promise, reject } = Promise.withResolvers<{ realpath: string }>();
      const signal = args[9] as AbortSignal;
      signal.addEventListener("abort", () => reject(new DOMException("File picker aborted", "AbortError")), { once: true });
      return promise;
    });
    const tree = await mountedSection();
    control(tree, "ButtonItem", "playtimeSetup.importR2Credentials")!.props?.onClick();
    const signal = harness.openFilePicker.mock.calls[0]![9] as AbortSignal;
    expect(signal.aborted).toBe(false);
    harness.cleanups.splice(0).forEach((cleanup) => cleanup());
    await settle();
    expect(signal.aborted).toBe(true);
    expect(harness.api.syncR2ImportConfig).not.toHaveBeenCalled();
    expect(playtimeSetupStore.getSnapshot().syncError).toBe("");
  });

  it("does not import a late file selection from an older Loader after settings unmount", async () => {
    const pending = Promise.withResolvers<{ realpath: string }>();
    harness.openFilePicker.mockImplementationOnce(() => pending.promise);
    const tree = await mountedSection();
    control(tree, "ButtonItem", "playtimeSetup.importR2Credentials")!.props?.onClick();
    harness.cleanups.splice(0).forEach((cleanup) => cleanup());
    pending.resolve({ realpath: "/home/deck/Downloads/r2.json" });
    await settle();
    expect(harness.api.syncR2ImportConfig).not.toHaveBeenCalled();
    expect(harness.modal).toBeNull();
  });

  it("treats canceling the credentials picker as a no-op", async () => {
    harness.openFilePicker.mockResolvedValueOnce(undefined as never);
    const tree = await mountedSection();
    playtimeSetupStore.setSyncError("previous failure");
    await control(tree, "ButtonItem", "playtimeSetup.importR2Credentials")!.props?.onClick();
    await settle();

    expect(harness.api.syncR2ImportConfig).not.toHaveBeenCalled();
    expect(harness.modal).toBeNull();
    expect(playtimeSetupStore.getSnapshot().syncError).toBe("previous failure");
    expect(control(await mountedSection(), "ButtonItem", "playtimeSetup.importR2Credentials")?.props?.disabled).toBe(false);
  });

  it("ignores a credentials picker that resolves after the account changed", async () => {
    const pending = Promise.withResolvers<{ realpath: string }>();
    harness.openFilePicker.mockImplementationOnce(() => pending.promise);
    const tree = await mountedSection();
    control(tree, "ButtonItem", "playtimeSetup.importR2Credentials")!.props?.onClick();
    harness.snapshot.currentUser = "76561198000000009";
    renderSection();
    harness.effects.forEach((effect) => effect());
    pending.resolve({ realpath: "/home/deck/Downloads/r2.json" });
    await settle();

    const signal = harness.openFilePicker.mock.calls[0]![9] as AbortSignal;
    expect(signal.aborted).toBe(true);
    expect(harness.api.syncR2ImportConfig).not.toHaveBeenCalled();
    expect(harness.modal).toBeNull();
  });

  it("keeps the active provider until an R2 import commits and never tests R2 implicitly", async () => {
    harness.syncStatusValue = {
      ...harness.syncStatusValue,
      mode: "folder",
      folder: { folder_id: "folder", path: "/home/deck/PlayTime Sync/folder", default_path: "/default", exists: true, peer_file_count: 0 },
    };
    await playtimeSetupStore.refreshSyncStatus();
    harness.openFilePicker.mockResolvedValueOnce(undefined as never);
    const tree = await mountedSection();
    await control(tree, "ButtonItem", "playtimeSetup.importR2Credentials")!.props?.onClick();
    await settle();

    expect(harness.api.syncR2ImportConfig).not.toHaveBeenCalled();
    expect(playtimeSetupStore.getSnapshot().syncStatus?.mode).toBe("folder");
    expect(control(tree, "ButtonItem", "playtimeSetup.testConnection")).toBeUndefined();

    harness.api.syncR2ImportConfig.mockImplementationOnce(async () => {
      harness.syncStatusValue = {
        ...harness.syncStatusValue,
        mode: "r2",
        r2: { configured: true, bucket: "playtime", endpoint_host: "r2.example.test" },
      };
      return { bucket: "playtime", endpoint_host: "r2.example.test", access_key_prefix: "ABCD" };
    });
    await control(await mountedSection(), "ButtonItem", "playtimeSetup.importR2Credentials")!.props?.onClick();
    await settle();
    await settle();

    expect(harness.api.syncR2Test).not.toHaveBeenCalled();
    const modal = harness.modal as { props: Record<string, any> };
    expect(modal.props.summary).toEqual({
      bucket: "playtime", endpoint_host: "r2.example.test", access_key_prefix: "ABCD",
    });
    expect(playtimeSetupStore.getSnapshot().syncStatus?.mode).toBe("r2");
    expect(control(await mountedSection(), "ButtonItem", "playtimeSetup.testConnection")).toBeDefined();
  });

  it("reports published and unchanged results from manual sync, which needs a configured provider", async () => {
    const unconfigured = await mountedSection();
    expect(control(unconfigured, "ButtonItem", "playtimeSetup.manualSync")?.props?.disabled).toBe(true);

    harness.syncStatusValue = {
      ...harness.syncStatusValue,
      mode: "folder",
      folder: { folder_id: "folder", path: "/home/deck/PlayTime Sync/folder", default_path: "/default", exists: true, peer_file_count: 1 },
    };
    await playtimeSetupStore.refreshSyncStatus();
    let tree = await mountedSection();
    await control(tree, "ButtonItem", "playtimeSetup.manualSync")!.props?.onClick();
    await settle();
    tree = await mountedSection();
    expect(nodes(tree).find((node) => node.type === "div" && node.props?.style?.status === "success")?.props?.children)
      .toContain("playtimeSetup.syncPublished");

    harness.api.syncNow.mockResolvedValueOnce({
      published: false,
      peers: { peers: [{ device_id: "device-a", rows: 0, status: "imported", error: null }] },
    });
    await control(tree, "ButtonItem", "playtimeSetup.manualSync")!.props?.onClick();
    await settle();
    tree = await mountedSection();
    expect(nodes(tree).find((node) => node.type === "div" && node.props?.style?.status === "success")?.props?.children)
      .toContain("playtimeSetup.syncNoChange");
  });

  it("clears sync feedback and ignores a late sync result when the account changes", async () => {
    harness.syncStatusValue = {
      ...harness.syncStatusValue,
      mode: "folder",
      folder: { folder_id: "folder", path: "/home/deck/PlayTime Sync/folder", default_path: "/default", exists: true, peer_file_count: 1 },
    };
    await playtimeSetupStore.refreshSyncStatus();
    const tree = await mountedSection();
    await control(tree, "ButtonItem", "playtimeSetup.manualSync")!.props?.onClick();
    await settle();
    expect(nodes(await mountedSection()).some((node) => node.type === "div" && node.props?.style?.status === "success")).toBe(true);

    const pending = Promise.withResolvers<{ published: boolean; peers: { peers: [] } }>();
    harness.api.syncNow.mockImplementationOnce(() => pending.promise);
    await control(await mountedSection(), "ButtonItem", "playtimeSetup.manualSync")!.props?.onClick();
    harness.snapshot.currentUser = "76561198000000009";
    renderSection();
    harness.effects.forEach((effect) => effect());
    pending.resolve({ published: true, peers: { peers: [] } });
    await settle();

    const next = renderSection();
    expect(nodes(next).some((node) => node.type === "div" && node.props?.style?.status === "success")).toBe(false);
    expect(playtimeSetupStore.getSnapshot().syncError).toBe("");
  });

  it("forwards fnOnClose to the imported R2 setup dialog", async () => {
    const tree = await mountedSection();
    control(tree, "ButtonItem", "playtimeSetup.importR2Credentials")!.props?.onClick();
    await settle();
    await settle();
    expect(harness.modal).not.toBeNull();
    expect(harness.modalProps?.fnOnClose).toBeTypeOf("function");
    const calls = harness.api.syncStatus.mock.calls.length;
    (harness.modalProps?.fnOnClose as () => void)();
    expect(harness.api.syncStatus.mock.calls.length).toBe(calls + 1);
  });

  it("sends only the chosen legacy target from the import wizard", async () => {
    const tree = await mountedSection();
    control(tree, "ButtonItem", "playtimeSetup.importFromPlayTime")!.props?.onClick();
    let modalTree = modalComponent();
    const target = nodes(modalTree).find((node) => node.type === "DropdownItem" && node.props?.label === "playtimeSetup.legacyTarget")!;
    target.props?.onChange({ data: "76561198000000002" });
    const accountB = nodes(modalTree).find((node) => node.type === "ToggleField" && node.props?.label === "76561198000000002")!;
    accountB.props?.onChange(false);
    modalTree = modalComponent();
    const confirm = nodes(modalTree).find((node) => node.type === "ConfirmModal")!;
    await confirm.props?.onOK();

    expect(harness.api.importRun).toHaveBeenCalledWith({
      accounts: ["76561198000000001"],
      legacy_target: "76561198000000002",
    });
  });
  it("shows the existing legacy owner with proper Field label and does not offer a different target", async () => {
    harness.scanValue = {
      ...harness.scanValue,
      legacy: { present: true, sessions: 2, games: 1, claimed_by: "76561198000000002", already_imported: false },
    };
    await playtimeSetupStore.refreshImportScan();
    const tree = await mountedSection();
    control(tree, "ButtonItem", "playtimeSetup.importFromPlayTime")!.props?.onClick();
    const modalTree = modalComponent();
    expect(nodes(modalTree).some((node) => node.type === "DropdownItem" && node.props?.label === "playtimeSetup.legacyTarget")).toBe(false);
    expect(nodes(modalTree).some((node) => node.type === "Field"
      && node.props?.label === "playtimeSetup.legacyTarget"
      && node.props?.children === "76561198000000002")).toBe(true);
    const confirm = nodes(modalTree).find((node) => node.type === "ConfirmModal")!;
    expect(confirm.props?.strOKButtonText).toBe("playtimeSetup.importAction");
    // Account stats are folded into ToggleField description instead of split into a second Field
    const accountToggle = nodes(modalTree).find((node) => node.type === "ToggleField" && node.props?.label === "76561198000000001")!;
    expect(String(accountToggle.props?.description)).toContain("playtimeSetup.sessionCount");
    expect(String(accountToggle.props?.description)).toContain("playtimeSetup.gameCount");
    await confirm.props?.onOK();
    expect(harness.api.importRun).toHaveBeenCalledWith({
      accounts: ["76561198000000001", "76561198000000002"],
      legacy_target: "76561198000000002",
    });
  });

  it("hides the entire old PlayTime import section when no unimported data is available", async () => {
    harness.scanValue = {
      available: false,
      accounts: [],
      legacy: null,
    };
    await playtimeSetupStore.refreshImportScan();
    let tree = await mountedSection();
    expect(control(tree, "ButtonItem", "playtimeSetup.importFromPlayTime")).toBeUndefined();
    expect(nodes(tree).some((node) => node.props?.children === "playtimeSetup.importExisting")).toBe(false);
    expect(nodes(tree).some((node) => node.props?.children === "playtimeSetup.importScanEmpty")).toBe(false);

    harness.scanValue = {
      available: true,
      accounts: [
        { steam_id: "76561198000000001", sessions: 12, games: 3, last_played: "2026-01-01T00:00:00Z", already_imported: true },
      ],
      legacy: { present: true, sessions: 2, games: 1, claimed_by: "76561198000000001", already_imported: true },
    };
    await playtimeSetupStore.refreshImportScan();
    tree = await mountedSection();
    expect(control(tree, "ButtonItem", "playtimeSetup.importFromPlayTime")).toBeUndefined();
    expect(nodes(tree).some((node) => node.props?.children === "playtimeSetup.importExisting")).toBe(false);
    expect(nodes(tree).some((node) => node.props?.children === "playtimeSetup.importScanEmpty")).toBe(false);
  });

  it("explains that the import button migrates old standalone PlayTime plugin data when available", async () => {
    const tree = await mountedSection();
    expect(nodes(tree).some((node) => node.props?.children === "playtimeSetup.importExisting")).toBe(true);
    const importButton = control(tree, "ButtonItem", "playtimeSetup.importFromPlayTime")!;
    expect(importButton.props?.description).toBe("playtimeSetup.importFromPlayTimeHint");
  });

  it("displays the active Steam persona name instead of raw SteamID64 when available", async () => {
    (globalThis as Record<string, unknown>).App = {
      m_CurrentUser: { strSteamID: "76561198000000001", strPersonaName: "DeckPlayer" },
    };
    const tree = await mountedSection();
    const accountField = nodes(tree).find((node) => node.type === "Field" && node.props?.label === "playtimeSetup.activeAccount")!;
    expect(accountField.props?.children).toBe("DeckPlayer");

    control(tree, "ButtonItem", "playtimeSetup.importFromPlayTime")!.props?.onClick();
    const modalTree = modalComponent();
    expect(nodes(modalTree).some((node) => node.type === "ToggleField" && node.props?.label === "DeckPlayer")).toBe(true);
    expect(nodes(modalTree).some((node) => node.type === "ToggleField" && node.props?.label === "76561198000000002")).toBe(true);
  });

  it("shows the active account above the enable toggle", async () => {
    (globalThis as Record<string, unknown>).App = {
      m_CurrentUser: { strSteamID: "76561198000000001", strPersonaName: "DeckPlayer" },
    };
    const list = nodes(await mountedSection());
    const account = list.findIndex((node) => node.type === "Field" && node.props?.label === "playtimeSetup.activeAccount");
    const toggle = list.findIndex((node) => node.type === "ToggleField" && node.props?.label === "playtimeSetup.enableLabel");

    expect(account).toBeGreaterThan(-1);
    expect(toggle).toBeGreaterThan(account);
    expect(list[account].props?.children).toBe("DeckPlayer");
  });


  it("waits for disconnect confirmation before removing R2", async () => {
    harness.syncStatusValue = {
      ...harness.syncStatusValue,
      mode: "r2",
      r2: { configured: true, bucket: "playtime", endpoint_host: "r2.example.test" },
    };
    await playtimeSetupStore.refreshSyncStatus();
    const tree = await mountedSection();
    control(tree, "ButtonItem", "playtimeSetup.disconnectR2")!.props?.onClick();
    let confirm = nodes(harness.modal).find((node) => node.type === "ConfirmModal")!;

    expect(confirm.props?.bDestructiveWarning).toBe(true);
    expect(harness.api.syncDisconnect).not.toHaveBeenCalled();
    await confirm.props?.onOK();
    await settle();
    expect(harness.api.syncDisconnect).toHaveBeenCalledOnce();
  });
  it("hides PlayTime tools and shows no warning banner when PlayTime is simply off", async () => {
    harness.snapshot.settings.enabled = false;
    const tree = await mountedSection();

    expect(toolButtons(tree)).toHaveLength(0);
    expect(nodes(tree).some((node) => node.type === "div" && node.props?.children === "playtimeSetup.enableLabel")).toBe(false);
    expect(nodes(tree).some((node) => node.type === "div" && node.props?.style?.status === "warning")).toBe(false);
  });

  it("lists tools as Reports, manage playtime, tracking and linked games, then opens each with a stable focus key", async () => {
    const tree = await mountedSection();
    const expected = [
      ["playtime-tool-reports", "/decky-metadata-playtime/reports"],
      ["playtime-tool-adjust", "/decky-metadata-playtime/adjust"],
      ["playtime-tool-tracking", "/decky-metadata-playtime/tracking"],
      ["playtime-tool-associations", "/decky-metadata-playtime/associations"],
    ] as const;

    expect(toolButtons(tree).map((button) => button.props?.["data-settings-focus-key"]))
      .toEqual(expected.map(([focusKey]) => focusKey));
    for (const [focusKey, route] of expected) {
      const button = nodes(tree).find((node) => node.props?.["data-settings-focus-key"] === focusKey)!;
      expect(button.props?.navKey).toBe(focusKey);
      expect(button.props?.disabled).toBe(false);
      button.props?.onClick();
      expect(harness.openSettingsSubpage).toHaveBeenLastCalledWith(route, focusKey, "playtime");
    }
  });

  it("keeps tools unusable and shows the conflict reason under the toggle when a competing plugin is active", async () => {
    harness.snapshot.conflict.pluginName = "PlayTime";
    const list = nodes(await mountedSection());
    const toggle = list.findIndex((node) => node.type === "ToggleField" && node.props?.label === "playtimeSetup.enableLabel");
    const notice = list.findIndex((node) => node.type === "div" && node.props?.children === "playtime conflict");

    expect(toolButtons(list).every((node) => node.props?.disabled)).toBe(true);
    expect(notice).toBeGreaterThan(toggle);
  });

  it("offers Test connection for a configured R2 bucket", async () => {
    harness.syncStatusValue = {
      ...harness.syncStatusValue,
      mode: "r2",
      r2: { configured: true, bucket: "playtime", endpoint_host: "r2.example.test" },
    };
    await playtimeSetupStore.refreshSyncStatus();
    const tree = await mountedSection();
    const testButton = control(tree, "ButtonItem", "playtimeSetup.testConnection");
    const disconnectButton = nodes(tree).find((node) => node.type === "ButtonItem" && node.props?.children === "playtimeSetup.disconnectR2");

    expect(testButton).toBeDefined();
    expect(testButton?.props?.label).toBe("playtimeSetup.r2Connection");
    expect(disconnectButton?.props?.label).toContain("playtime");
    testButton?.props?.onClick();
    expect((harness.modal as Node).props?.summary).toEqual({ bucket: "playtime", endpoint_host: "r2.example.test" });
  });

  it("keeps the import OK button disabled until a source is selected", async () => {
    const tree = await mountedSection();
    control(tree, "ButtonItem", "playtimeSetup.importFromPlayTime")!.props?.onClick();
    let modalTree = modalComponent();
    expect(nodes(modalTree).some((node) => node.type === "ScrollPanel")).toBe(true);
    expect(nodes(modalTree).some((node) => node.type === "ScrollPanelGroup")).toBe(false);
    for (const account of nodes(modalTree).filter((node) => node.type === "ToggleField")) {
      account.props?.onChange(false);
    }
    const target = nodes(modalTree).find((node) => node.type === "DropdownItem" && node.props?.label === "playtimeSetup.legacyTarget")!;
    target.props?.onChange({ data: "" });
    modalTree = modalComponent();
    let confirm = nodes(modalTree).find((node) => node.type === "ConfirmModal")!;
    expect(confirm.props?.bOKDisabled).toBe(true);

    const selectedTarget = nodes(modalTree).find((node) => node.type === "DropdownItem" && node.props?.label === "playtimeSetup.legacyTarget")!;
    selectedTarget.props?.onChange({ data: "76561198000000002" });
    modalTree = modalComponent();
    confirm = nodes(modalTree).find((node) => node.type === "ConfirmModal")!;
    expect(confirm.props?.bOKDisabled).toBe(false);
    const noAccounts = nodes(modalTree).find((node) => node.type === "ToggleField" && node.props?.label === "76561198000000001")!;
    const noneTarget = nodes(modalTree).find((node) => node.type === "DropdownItem" && node.props?.label === "playtimeSetup.legacyTarget")!;
    noneTarget.props?.onChange({ data: "" });
    noAccounts.props?.onChange(true);
    modalTree = modalComponent();
    confirm = nodes(modalTree).find((node) => node.type === "ConfirmModal")!;
    expect(confirm.props?.bOKDisabled).toBe(false);
  });

  it("shows an import error without leaving the progress indicator in Importing state", async () => {
    harness.api.importRun.mockRejectedValueOnce(new Error("import failed"));
    const tree = await mountedSection();
    control(tree, "ButtonItem", "playtimeSetup.importFromPlayTime")!.props?.onClick();
    let modalTree = modalComponent();
    const confirm = nodes(modalTree).find((node) => node.type === "ConfirmModal")!;
    await confirm.props?.onOK();
    modalTree = modalComponent();

    expect(nodes(modalTree).some((node) => node.type === "ProgressBarWithInfo")).toBe(false);
    expect(nodes(modalTree).some((node) => node.type === "div" && node.props?.children === "import failed")).toBe(true);
  });

  it("uses SteamOS field descriptions and primary-action Test connection in the R2 modal", async () => {
    harness.syncStatusValue = {
      ...harness.syncStatusValue,
      mode: "r2",
      r2: { configured: true, bucket: "playtime", endpoint_host: "25efbe28f53bb267061239e5e1ef907d.r2.cloudflarestorage.com" },
    };
    await playtimeSetupStore.refreshSyncStatus();
    harness.api.syncR2Test.mockRejectedValueOnce(new Error("offline"));
    const pendingTest = Promise.withResolvers<{ ok: true }>();
    harness.api.syncR2Test.mockImplementationOnce(() => pendingTest.promise);
    const tree = await mountedSection();
    control(tree, "ButtonItem", "playtimeSetup.testConnection")!.props?.onClick();

    let modalTree = modalComponent();
    const section = nodes(modalTree).find((node) => node.type === "DialogControlsSection")!;
    expect(section.props?.style).toEqual({ marginTop: 0 });
    expect(nodes(modalTree).some((node) => node.type === "DialogButton")).toBe(false);

    const bucketField = nodes(modalTree).find((node) => node.type === "Field" && node.props?.label === "playtimeSetup.r2Bucket")!;
    const endpointField = nodes(modalTree).find((node) => node.type === "Field" && node.props?.label === "playtimeSetup.r2Endpoint")!;
    expect(bucketField.props?.children).toBeUndefined();
    expect(endpointField.props?.children).toBeUndefined();
    expect(nodes(bucketField.props?.description).some((node) => node.props?.children === "playtime")).toBe(true);
    const endpointWrap = nodes(endpointField.props?.description).find((node) => node.props?.children === "25efbe28f53bb267061239e5e1ef907d.r2.cloudflarestorage.com")!;
    expect(endpointWrap.props?.style?.overflowWrap).toBe("anywhere");

    let confirm = nodes(modalTree).find((node) => node.type === "ConfirmModal")!;
    expect(confirm.props?.strCancelButtonText).toBe("playtimeSetup.done");
    expect(nodes(confirm.props?.strOKButtonText).some((node) => node.type === "ButtonLabel" && node.props?.children === "playtimeSetup.testConnection")).toBe(true);

    // Primary OK button triggers Test connection without closing the modal.
    await confirm.props?.onOK();
    await settle();
    modalTree = modalComponent();
    expect(harness.closeModal).not.toHaveBeenCalled();
    expect(nodes(modalTree).some((node) => node.type === "div" && node.props?.style?.status === "error")).toBe(true);
    confirm = nodes(modalTree).find((node) => node.type === "ConfirmModal")!;
    expect(nodes(confirm.props?.strOKButtonText).some((node) => node.type === "ButtonLabel" && node.props?.children === "playtimeSetup.retry")).toBe(true);

    // Retry while pending disables both footer buttons and blocks closing.
    confirm.props?.onOK();
    modalTree = modalComponent();
    confirm = nodes(modalTree).find((node) => node.type === "ConfirmModal")!;
    const label = nodes(confirm.props?.strOKButtonText).find((node) => node.type === "ButtonLabel")!;
    expect(confirm.props?.bOKDisabled).toBe(true);
    expect(confirm.props?.bCancelDisabled).toBe(true);
    expect(label.props?.busy).toBe(true);
    confirm.props?.onCancel();
    confirm.props?.onEscKeypress();
    confirm.props?.onOK();
    expect(nodes(modalTree).some((node) => node.type === "ScrollPanel")).toBe(true);
    expect(nodes(modalTree).some((node) => node.type === "ScrollPanelGroup")).toBe(false);
    expect(harness.closeModal).not.toHaveBeenCalled();

    pendingTest.resolve({ ok: true });
    await settle();
    modalTree = modalComponent();

    expect(nodes(modalTree).some((node) => node.type === "div" && node.props?.style?.status === "error")).toBe(false);
    expect(nodes(modalTree).some((node) => node.type === "div" && node.props?.style?.status === "success")).toBe(true);
    confirm = nodes(modalTree).find((node) => node.type === "ConfirmModal")!;
    confirm.props?.onCancel();
    expect(harness.closeModal).toHaveBeenCalledOnce();
  });

  it("shows the device name field only when sync is configured and saves trimmed or cleared names on commit", async () => {
    const unconfigured = await mountedSection();
    expect(nodes(unconfigured).some((node) => node.type === "Field" && node.props?.label === "playtimeSetup.deviceNameLabel")).toBe(false);

    harness.syncStatusValue = {
      ...harness.syncStatusValue,
      mode: "folder",
      folder: { folder_id: "folder", path: "/sync", default_path: "/sync", exists: true, peer_file_count: 0 },
    };
    await playtimeSetupStore.refreshSyncStatus();
    let tree = await mountedSection();
    const nameField = () => nodes(tree).find((node) => node.type === "TextField");
    expect(nodes(tree).some((node) => node.type === "Field" && node.props?.label === "playtimeSetup.deviceNameLabel")).toBe(true);
    expect(nameField()?.props?.placeholder).toBe("deck-local");

    (nameField()?.props?.onChange as (event: { currentTarget: { value: string } }) => void)({ currentTarget: { value: "  Living Room  " } });
    tree = renderSection();
    (nodes(tree).find((node) => node.type === "TextField")?.props?.onBlur as () => void)();
    await settle();
    expect(harness.api.setSyncDeviceName).toHaveBeenCalledWith("Living Room");

    tree = await mountedSection();
    const statusCalls = harness.api.syncStatus.mock.calls.length;
    (nodes(tree).find((node) => node.type === "TextField")?.props?.onChange as (event: { currentTarget: { value: string } }) => void)({ currentTarget: { value: "   " } });
    tree = renderSection();
    (nodes(tree).find((node) => node.type === "TextField")?.props?.onBlur as () => void)();
    await settle();
    expect(harness.api.setSyncDeviceName).toHaveBeenLastCalledWith(null);
    expect(harness.api.syncStatus.mock.calls.length).toBeGreaterThan(statusCalls);

    harness.api.setSyncDeviceName.mockRejectedValueOnce(new Error("invalid_device_name"));
    tree = await mountedSection();
    (nodes(tree).find((node) => node.type === "TextField")?.props?.onChange as (event: { currentTarget: { value: string } }) => void)({ currentTarget: { value: "Bad" } });
    tree = renderSection();
    (nodes(tree).find((node) => node.type === "TextField")?.props?.onBlur as () => void)();
    await settle();
    tree = renderSection();
    expect(nodes(tree).some((node) => node.type === "div" && node.props?.style?.status === "error" && node.props?.children === "invalid_device_name")).toBe(true);
  });

  it("hides freshness warning rows when Sync is not configured", () => {
    const tree = DeviceFreshnessList({
      status: {
        device_id: "local-device-12345678",
        device_name: null,
        default_device_name: "",
        mode: "none",
        folder: { folder_id: null, path: null, default_path: null, exists: false, peer_file_count: 0 },
        r2: { configured: false, bucket: null, endpoint_host: null },
        peers: [],
        last_publish_at: null,
        last_sync_at: null,
        last_error: null,
      },
      scope: "all",
      onScopeChange: vi.fn(),
    });
    const list = nodes(tree);
    expect(list.some((node) => node.type === "DropdownItem" && node.props?.label === "playtimeSetup.scopeLabel")).toBe(true);
    expect(list.some((node) => node.type === "Field")).toBe(false);
    expect(list.some((node) => node.type === "div" && node.props?.style?.status === "warning")).toBe(false);
  });

  it("uses per-peer failures, right-aligned status, and This device label when Sync is configured", () => {
    const tree = DeviceFreshnessList({
      status: {
        device_id: "local",
        device_name: null,
        default_device_name: "",
        mode: "folder",
        folder: { folder_id: "f", path: "/p", default_path: "/p", exists: true, peer_file_count: 1 },
        r2: { configured: false, bucket: null, endpoint_host: null },
        peers: [
          { device_id: "device-b", imported_at: 1_700_000_000, mtime: 1_700_000_000_000_000_000, device_name: null },
        ],
        last_publish_at: null,
        last_sync_at: null,
        last_error: "global sync failed",
      },
      peerStatuses: [
        { device_id: "device-a", rows: 0, status: "invalid", error: "bad snapshot", device_name: null },
        { device_id: "device-b", rows: 2, status: "imported", error: null, device_name: null },
      ],
      scope: "all",
      onScopeChange: vi.fn(),
    });
    const list = nodes(tree);
    const errors = list.filter((node) => node.type === "div" && node.props?.style?.status === "error");

    expect(errors.map((node) => node.props?.children)).toEqual(["playtimeSetup.freshnessFailed", "playtimeSetup.freshnessFailed"]);
    expect(list.some((node) => node.type === "Field" && node.props?.label === "playtimeSetup.thisDevice" && node.props?.childrenLayout === undefined)).toBe(true);
    expect(list.some((node) => node.type === "Field" && node.props?.label === "device-b" && String(node.props?.description).includes("2023-11-14T22:13:20.000Z"))).toBe(true);
  });

  const syncErrorBanners = (tree: Parameters<typeof nodes>[0]) => nodes(tree).filter((node) =>
    node.type === "div" && node.props?.style?.status === "error" && node.props.children !== "playtimeSetup.freshnessFailed");

  it("explains missing R2 credentials instead of surfacing a raw OS error", async () => {
    harness.syncStatusValue = {
      ...harness.syncStatusValue,
      mode: "r2",
      r2: { configured: false, bucket: null, endpoint_host: null },
      last_error: "OS error 2",
    };
    await playtimeSetupStore.refreshSyncStatus();
    const tree = await mountedSection();
    const shown = syncErrorBanners(tree);

    expect(shown).toHaveLength(1);
    expect(String(shown[0]?.props?.children)).toContain("playtimeSetup.freshnessFailed");
    expect(String(shown[0]?.props?.children)).toContain("playtimeSetup.importR2Credentials");
    expect(String(shown[0]?.props?.children)).not.toContain("OS error 2");
    expect(control(tree, "ButtonItem", "playtimeSetup.testConnection")).toBeUndefined();
    expect(nodes(tree).find((node) => node.type === "ButtonLabel")?.props?.children).toBe("playtimeSetup.syncNow");

    await control(tree, "ButtonItem", "playtimeSetup.manualSync")!.props?.onClick();
    await settle();
    const next = await mountedSection();
    const failures = syncErrorBanners(next);

    expect(harness.api.syncNow).not.toHaveBeenCalled();
    expect(failures).toHaveLength(1);
    expect(String(failures[0]?.props?.children)).toContain("playtimeSetup.freshnessFailed");
    expect(String(failures[0]?.props?.children)).toContain("playtimeSetup.importR2Credentials");
    expect(String(failures[0]?.props?.children)).not.toContain("OS error 2");
    expect(nodes(next).find((node) => node.type === "ButtonLabel")?.props?.children).toBe("playtimeSetup.retry");
    expect(nodes(next).some((node) => node.type === "div" && node.props?.style?.status === "success")).toBe(false);
  });

  it("keeps a rejected manual sync visible after refreshing status without duplicating it", async () => {
    harness.syncStatusValue = {
      ...harness.syncStatusValue,
      mode: "folder",
      folder: { folder_id: "folder", path: "/home/deck/PlayTime Sync/folder", default_path: "/default", exists: true, peer_file_count: 1 },
    };
    await playtimeSetupStore.refreshSyncStatus();
    const tree = await mountedSection();
    const statusCalls = harness.api.syncStatus.mock.calls.length;
    harness.api.syncNow.mockImplementationOnce(async () => {
      harness.syncStatusValue = { ...harness.syncStatusValue, last_error: "disk full" };
      throw new Error("disk full");
    });

    await control(tree, "ButtonItem", "playtimeSetup.manualSync")!.props?.onClick();
    await settle();
    await settle();
    const next = await mountedSection();
    const failures = syncErrorBanners(next);

    expect(harness.api.syncStatus.mock.calls.length).toBeGreaterThan(statusCalls);
    expect(failures).toHaveLength(1);
    expect(failures[0]?.props?.children).toBe("disk full");
    expect(nodes(next).find((node) => node.type === "ButtonLabel")?.props?.children).toBe("playtimeSetup.retry");
  });

  it("does not show a green result when a peer failed during manual sync", async () => {
    harness.syncStatusValue = {
      ...harness.syncStatusValue,
      mode: "folder",
      folder: { folder_id: "folder", path: "/home/deck/PlayTime Sync/folder", default_path: "/default", exists: true, peer_file_count: 1 },
    };
    await playtimeSetupStore.refreshSyncStatus();
    harness.api.syncNow.mockResolvedValueOnce({
      published: true,
      peers: { peers: [{ device_id: "device-a", rows: 0, status: "invalid", error: "bad snapshot" }] },
    });
    const tree = await mountedSection();

    await control(tree, "ButtonItem", "playtimeSetup.manualSync")!.props?.onClick();
    await settle();
    await settle();
    const next = await mountedSection();
    const banner = nodes(next).find((node) => node.type === "Field"
      && node.props?.childrenLayout === "below"
      && nodes(node.props?.children).some((child) => child.type === "div"
        && child.props?.style?.status === "error"
        && child.props?.children === "playtimeSetup.freshnessFailed"));

    expect(nodes(next).some((node) => node.type === "div" && node.props?.style?.status === "success")).toBe(false);
    expect(banner).toBeDefined();
    expect(nodes(next).find((node) => node.type === "ButtonLabel")?.props?.children).toBe("playtimeSetup.retry");
  });

  it("clears the successful sync result when R2 is disconnected and sync mode becomes none", async () => {
    harness.syncStatusValue = {
      ...harness.syncStatusValue,
      mode: "r2",
      r2: { configured: true, bucket: "playtime", endpoint_host: "r2.example.test" },
    };
    await playtimeSetupStore.refreshSyncStatus();
    const tree = await mountedSection();
    await control(tree, "ButtonItem", "playtimeSetup.manualSync")!.props?.onClick();
    await settle();
    await settle();
    const synced = await mountedSection();
    const success = nodes(synced).find((node) => node.type === "div" && node.props?.style?.status === "success");
    expect(success?.props?.children).toContain("playtimeSetup.syncPublished");
    const oldSuccessText = String(success?.props?.children);

    harness.api.syncDisconnect.mockImplementationOnce(async () => {
      harness.syncStatusValue = {
        ...harness.syncStatusValue,
        mode: "none",
        r2: { configured: false, bucket: null, endpoint_host: null },
      };
      return { mode: "none" as const };
    });
    const parentSlots = harness.slots;
    const parentCursor = harness.cursor;
    control(synced, "ButtonItem", "playtimeSetup.disconnectR2")!.props?.onClick();
    // ConfirmModal is a stub string, so restore the section's hook state that showModal reset for the dialog.
    harness.slots = parentSlots;
    harness.cursor = parentCursor;
    const confirm = nodes(harness.modal).find((node) => node.type === "ConfirmModal")!;
    await confirm.props?.onOK();
    await settle();

    const after = await mountedSection();
    expect(harness.api.syncDisconnect).toHaveBeenCalledOnce();
    expect(nodes(after).some((node) => node.type === "div" && node.props?.style?.status === "success")).toBe(false);
    expect(nodes(after).some((node) => node.type === "div" && String(node.props?.children).includes("playtimeSetup.syncPublished"))).toBe(false);
    expect(nodes(after).some((node) => node.type === "div" && String(node.props?.children).includes(oldSuccessText))).toBe(false);
  });

  it("keeps a persisted sync failure visible alongside a successful sync result", async () => {
    harness.syncStatusValue = {
      ...harness.syncStatusValue,
      mode: "folder",
      folder: { folder_id: "folder", path: "/home/deck/PlayTime Sync/folder", default_path: "/default", exists: true, peer_file_count: 1 },
      last_error: "disk full",
    };
    await playtimeSetupStore.refreshSyncStatus();
    const tree = await mountedSection();
    await control(tree, "ButtonItem", "playtimeSetup.manualSync")!.props?.onClick();
    await settle();
    await settle();

    const after = await mountedSection();
    expect(nodes(after).find((node) => node.type === "div" && node.props?.style?.status === "success")?.props?.children)
      .toContain("playtimeSetup.syncPublished");
    const failures = syncErrorBanners(after);
    expect(failures).toHaveLength(1);
    expect(failures[0]?.props?.children).toBe("disk full");
  });

  it("keeps the active account visible when the snapshot user briefly clears after enabling", async () => {
    harness.snapshot.settings.enabled = false;
    const tree = await mountedSection();
    const toggle = control(tree, "ToggleField", "playtimeSetup.enableLabel")!;
    toggle.props?.onChange(true);
    expect(harness.controller.setSettings).toHaveBeenCalledWith(expect.objectContaining({ enabled: true }));

    harness.snapshot = { ...harness.snapshot, currentUser: null };
    const duringSwitch = await mountedSection();
    const account = nodes(duringSwitch).find((node) => node.type === "Field" && node.props?.label === "playtimeSetup.activeAccount");
    expect(account).toBeDefined();
    expect(account?.props?.children).toBe("76561198000000001");

    harness.snapshot = { ...harness.snapshot, currentUser: "76561198000000001" };
    const restored = await mountedSection();
    expect(nodes(restored).find((node) => node.type === "Field" && node.props?.label === "playtimeSetup.activeAccount")?.props?.children)
      .toBe("76561198000000001");
  });

  it("exports backups to Downloads by default or to a chosen custom folder", async () => {
    let tree = await mountedSection();
    await control(tree, "ButtonItem", "playtimeSetup.backupCreateLabel")!.props?.onClick();
    expect(harness.api.backupExport).toHaveBeenCalledWith("zip", null);

    await control(tree, "ButtonItem", "playtimeSetup.backupExportJsonLabel")!.props?.onClick();
    expect(harness.api.backupExport).toHaveBeenCalledWith("json", null);

    await control(tree, "ButtonItem", "playtimeSetup.backupExportCsvLabel")!.props?.onClick();
    expect(harness.api.backupExport).toHaveBeenCalledWith("csv", null);

    harness.openFilePicker.mockResolvedValueOnce({ realpath: "/run/media/mmcblk0p1/Backups" });
    await control(tree, "ButtonItem", "playtimeSetup.backupChooseFolderLabel")!.props?.onClick();
    tree = await mountedSection();
    expect(nodes(tree).some((node) => node.type === "Field"
      && node.props?.label === "playtimeSetup.backupDestinationLabel"
      && node.props?.description === "/run/media/mmcblk0p1/Backups")).toBe(true);

    await control(tree, "ButtonItem", "playtimeSetup.backupCreateLabel")!.props?.onClick();
    expect(harness.api.backupExport).toHaveBeenCalledWith("zip", "/run/media/mmcblk0p1/Backups");
  });

  it("inspects a selected backup file with folders visible and restores via Merge or Replace", async () => {
    harness.openFilePicker.mockResolvedValueOnce({ realpath: "/home/deck/Downloads/backup.zip" });
    const tree = await mountedSection();
    await control(tree, "ButtonItem", "playtimeSetup.backupRestoreLabel")!.props?.onClick();
    await settle();

    expect(harness.openFilePicker).toHaveBeenCalledWith(
      0,
      "/home/deck/Downloads",
      true,
      true,
      undefined,
      ["zip", "db"],
      undefined,
      undefined,
      undefined,
      expect.any(AbortSignal),
    );
    expect(harness.api.backupInspect).toHaveBeenCalledWith("/home/deck/Downloads/backup.zip");
    let modalTree = modalComponent();
    expect(nodes(modalTree).find((node) => node.type === "ConfirmModal")?.props?.strOKButtonText)
      .toBe("playtimeSetup.backupRestoreMergeAction");

    const modeDropdown = nodes(modalTree).find((node) => node.type === "DropdownItem" && node.props?.label === "playtimeSetup.backupRestoreModeLabel")!;
    modeDropdown.props?.onChange({ data: "replace" });
    modalTree = modalComponent();
    const confirm = nodes(modalTree).find((node) => node.type === "ConfirmModal")!;
    expect(confirm.props?.bDestructiveWarning).toBe(true);
    await confirm.props?.onOK();
    expect(harness.api.backupRestore).toHaveBeenCalledWith("/home/deck/Downloads/backup.zip", "replace");
  });
});
