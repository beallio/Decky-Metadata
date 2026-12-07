import { beforeEach, describe, expect, it, vi } from "vitest";

const harness = vi.hoisted(() => {
  const state = {
    settings: {
      enabled: false,
      reminderToTakeBreaksInterval: -1,
      displayTime: { showTimeInHours: true, showSeconds: false },
      coverScale: 1,
      selectedSortByOption: "mostPlayed",
      isEnabledDetectionOfGamesByFileChecksum: false,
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
    effects: [] as Array<() => void | (() => void)>,
    modal: null as unknown,
    snapshot: state,
    syncStatusValue: {
      device_id: "local-device-id",
      mode: "none" as "none" | "syncthing" | "r2",
      syncthing: { detected: false, folder_id: null, path: null, device_ids: [] as string[] },
      r2: { configured: false, bucket: null, endpoint_host: null },
      peers: [] as Array<{ device_id: string; imported_at: number; mtime: number }>,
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
      legacy: { present: true as const, sessions: 2, games: 1 },
    },
    openFilePicker: vi.fn(async () => ({ realpath: "/home/deck/Downloads/r2.json" })),
    navigation: { Navigate: vi.fn() },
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
    syncSyncthingDetect: vi.fn(async () => ({ detected: true, my_id: "local-id", devices: [
      { device_id: "local-id", name: "This device" },
      { device_id: "device-a", name: "Device A" },
      { device_id: "device-b", name: "Device B" },
    ] })),
    syncSyncthingSetup: vi.fn(async () => ({ folder_id: "folder", path: "/home/deck/PlayTime Sync/folder", device_ids: [] })),
    syncR2ImportConfig: vi.fn(async () => ({ bucket: "playtime", endpoint_host: "r2.example.test", access_key_prefix: "ABCD" })),
    syncR2Test: vi.fn(async () => ({ ok: true as const })),
    syncDisconnect: vi.fn(async () => ({ mode: "none" as const })),
    syncNow: vi.fn(async () => ({ published: true, peers: { peers: [] } })),
  };
  return mock;
});

vi.mock("react", () => ({
  useState: (initial: unknown) => {
    const index = harness.cursor++;
    if (index >= harness.slots.length) harness.slots.push(typeof initial === "function" ? (initial as () => unknown)() : initial);
    return [harness.slots[index], (next: unknown) => {
      harness.slots[index] = typeof next === "function" ? (next as (current: unknown) => unknown)(harness.slots[index]) : next;
    }];
  },
  useEffect: (effect: () => void | (() => void)) => harness.effects.push(effect),
}));
vi.mock("@decky/api", () => ({ openFilePicker: harness.openFilePicker }));
vi.mock("@decky/ui", () => ({
  ButtonItem: "ButtonItem",
  ConfirmModal: "ConfirmModal",
  DialogButton: "DialogButton",
  DialogControlsSection: "DialogControlsSection",
  DialogControlsSectionHeader: "DialogControlsSectionHeader",
  DropdownItem: "DropdownItem",
  Field: "Field",
  Navigation: harness.navigation,
  ProgressBarWithInfo: "ProgressBarWithInfo",
  ToggleField: "ToggleField",
  showModal: vi.fn((modal: unknown) => {
    harness.modal = modal;
    harness.slots = [];
    harness.cursor = 0;
    return { Close: vi.fn() };
  }),
}));
vi.mock("../controller", () => ({ playtimeController: harness.controller }));
vi.mock("../api", () => harness.api);
vi.mock("../../i18n", () => ({
  formatNumber: (value: number) => String(value),
  translateBackendError: (error: unknown) => error instanceof Error ? error.message : String(error),
  useT: () => (key: string) => key,
}));
vi.mock("../../pluginConflicts", () => ({ featureConflictNotice: () => "playtime conflict" }));
vi.mock("../../styles", () => ({ inlineStatusStyle: () => ({}), ButtonLabel: "ButtonLabel" }));
vi.mock("../formatters", () => ({ formatPlaytimeDate: (value: unknown) => value ? String(value) : "" }));

import { PlayTimeSection } from "./PlayTimeSection";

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
const settle = async () => { await Promise.resolve(); await Promise.resolve(); };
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

beforeEach(() => {
  vi.clearAllMocks();
  harness.cursor = 0;
  harness.slots = [];
  harness.effects = [];
  harness.modal = null;
  harness.snapshot = {
    settings: {
      enabled: false,
      reminderToTakeBreaksInterval: -1,
      displayTime: { showTimeInHours: true, showSeconds: false },
      coverScale: 1,
      selectedSortByOption: "mostPlayed",
      isEnabledDetectionOfGamesByFileChecksum: false,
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
    device_id: "local-device-id", mode: "none",
    syncthing: { detected: false, folder_id: null, path: null, device_ids: [] },
    r2: { configured: false, bucket: null, endpoint_host: null }, peers: [],
    last_publish_at: null, last_sync_at: null, last_error: null,
  };
  harness.scanValue = {
    available: true,
    accounts: [
      { steam_id: "76561198000000001", sessions: 12, games: 3, last_played: "2026-01-01T00:00:00Z", already_imported: false },
      { steam_id: "76561198000000002", sessions: 4, games: 2, last_played: null, already_imported: false },
    ],
    legacy: { present: true, sessions: 2, games: 1 },
  };
  harness.openFilePicker.mockResolvedValue({ realpath: "/home/deck/Downloads/r2.json" });
});

describe("PlayTime settings setup", () => {
  it("blocks enabling PlayTime while a conflicting plugin is active", async () => {
    harness.snapshot.conflict.pluginName = "PlayTime";
    const tree = await mountedSection();
    const toggle = control(tree, "ToggleField", "playtimeSetup.enableLabel")!;

    expect(toggle.props?.disabled).toBe(true);
    toggle.props?.onChange(true);
    expect(harness.controller.setSettings).not.toHaveBeenCalled();
  });

  it("saves the selected scope to PlayTime settings", async () => {
    const tree = await mountedSection();
    const scope = control(tree, "DropdownItem", "playtimeSetup.scopeLabel")!;

    scope.props?.onChange({ data: "device" });
    expect(harness.controller.setSettings).toHaveBeenCalledWith(expect.objectContaining({ scope: "device" }));
  });

  it("configures Syncthing with only the selected paired devices", async () => {
    const tree = await mountedSection();
    control(tree, "ButtonItem", "playtimeSetup.configureSyncthing")!.props?.onClick();
    const modal = modalComponent();
    const effects = [...harness.effects];
    effects.forEach((effect) => effect());
    await settle();
    let modalTree = modalComponent();
    const deviceB = nodes(modalTree).find((node) => node.type === "ToggleField" && node.props?.label === "Device B")!;
    deviceB.props?.onChange(false);
    modalTree = modalComponent();
    const confirm = nodes(modalTree).find((node) => node.type === "ConfirmModal")!;
    await confirm.props?.onOK();

    expect(harness.api.syncSyncthingSetup).toHaveBeenCalledWith({ device_ids: ["device-a"] });
  });

  it("imports R2 JSON from Downloads and does not expose credentials", async () => {
    harness.api.syncR2ImportConfig.mockResolvedValue({
      bucket: "playtime", endpoint_host: "r2.example.test", access_key_prefix: "ABCD", secretAccessKey: "TOP-SECRET",
    });
    const tree = await mountedSection();
    const importButton = control(tree, "ButtonItem", "playtimeSetup.importR2Credentials")!;
    importButton.props?.onClick();
    await settle();
    const modal = harness.modal as { props: Record<string, any> };

    expect(harness.openFilePicker).toHaveBeenCalledWith(0, "/home/deck/Downloads", true, false, undefined, ["json"]);
    expect(harness.api.syncR2ImportConfig).toHaveBeenCalledWith("/home/deck/Downloads/r2.json");
    expect(modal.props.summary).toEqual({ bucket: "playtime", endpoint_host: "r2.example.test", access_key_prefix: "ABCD" });
    const modalTree = modalComponent();
    expect(JSON.stringify(nodes(modalTree))).not.toContain("TOP-SECRET");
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

  it("waits for disconnect confirmation before removing R2", async () => {
    harness.syncStatusValue = {
      ...harness.syncStatusValue,
      mode: "r2",
      r2: { configured: true, bucket: "playtime", endpoint_host: "r2.example.test" },
    };
    const tree = await mountedSection();
    control(tree, "ButtonItem", "playtimeSetup.disconnectR2")!.props?.onClick();
    let confirm = nodes(harness.modal).find((node) => node.type === "ConfirmModal")!;

    expect(confirm.props?.bDestructiveWarning).toBe(true);
    expect(harness.api.syncDisconnect).not.toHaveBeenCalled();
    await confirm.props?.onOK();
    await settle();
    expect(harness.api.syncDisconnect).toHaveBeenCalledOnce();
  });
});
