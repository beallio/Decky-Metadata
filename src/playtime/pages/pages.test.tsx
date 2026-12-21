import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as ReactModule from "react";

type TestSnapshot = {
  settingsLoaded: boolean;
  settings: { enabled: boolean; scope: "device" | "all"; weekStartsOn: number; displayTime: { showTimeInHours: boolean; showSeconds: boolean }; coverScale: number; selectedSortByOption: string; isMergedPlaytimeEnabled?: boolean; skipEmptyDays?: boolean };
  conflict: { pluginName: string | null; detectionAvailable: boolean };
  currentUser: string;
  scope: "device" | "all";
  lastError: string;
  busy: boolean;
};
type TestElement = React.ReactElement<Record<string, unknown>>;
type ConfirmProps = { onOK: () => void; bDestructiveWarning?: boolean; closeModal?: () => void; focusButton?: string; strTitle?: string; strDescription?: string; strOKButtonText?: string; strCancelButtonText?: string; onCancel?: () => void };
type ButtonDownEvent = { detail: { button: number }; preventDefault: () => void };
type SelectEvent = { data: string };

const state = vi.hoisted(() => ({
  hookCursor: 0,
  states: [] as unknown[],
  memoValues: [] as unknown[],
  memoDeps: [] as Array<readonly unknown[] | undefined>,
  effectDeps: [] as Array<readonly unknown[] | undefined>,
  effectCleanup: [] as Array<(() => void) | undefined>,
  pendingEffects: [] as Array<{ index: number; effect: () => void | (() => void) }>,
  tCalls: [] as Array<{ key: string; options?: Record<string, unknown> }>,
  snapshot: {
    settings: { enabled: true, scope: "device", weekStartsOn: 1, displayTime: { showTimeInHours: true, showSeconds: false }, coverScale: 1, selectedSortByOption: "mostPlayed" },
    conflict: { pluginName: null, detectionAvailable: true },
    currentUser: "user",
    scope: "device",
    lastError: "",
    busy: false,
  } as TestSnapshot,
  api: {
    dailyStatisticsForPeriod: vi.fn(),
    allTimeSummary: vi.fn(),
    perGameOverallStatistics: vi.fn(),
    trackingGameTotals: vi.fn(),
    statisticsForLastTwoWeeks: vi.fn(),
    gameSessions: vi.fn(),
    applyManualTimeCorrection: vi.fn(),
    deleteSession: vi.fn(),
    updateSession: vi.fn(),
    deleteGame: vi.fn(),
    cleanupShortSessions: vi.fn(),
    getGamesDictionary: vi.fn(),
    fetchPlaytimeInformation: vi.fn(),
    getAllTrackingConfigs: vi.fn(),
    removeGameTrackingStatus: vi.fn(),
    setGameTrackingStatus: vi.fn(),
    getAllGameAssociations: vi.fn(),
    getAssociationCandidates: vi.fn(),
    getGameAssociationComponent: vi.fn(),
    confirmGameAssociationComponent: vi.fn(),
    detachGameAssociationMember: vi.fn(),
    dissolveGameAssociationComponent: vi.fn(),
    syncStatus: vi.fn(),
    importScan: vi.fn(),
    resolveCovers: vi.fn(),
  },
  ui: { showModal: vi.fn(), showContextMenu: vi.fn(), navigate: vi.fn(), navigateBack: vi.fn() },
  nativeFocus: {
    takeNativeFocus: vi.fn(() => true),
    nativeFocusedElement: vi.fn(() => null as Element | null),
  },
  controller: {
    subscribe: vi.fn(() => () => undefined),
    getSnapshot: vi.fn(() => state.snapshot),
    setScope: vi.fn(async () => true),
    setSettings: vi.fn(async (settings: TestSnapshot["settings"]) => {
      state.snapshot.settings = settings;
      return true;
    }),
    refreshOverview: vi.fn(async () => undefined),
  },
  finishedIds: new Set<string>(),
  finishedRevision: 0,
  finishedSettings: {
    enabled: true,
    contextMenu: true,
    home: true,
    library: true,
    focusOnly: false,
    style: "medallion" as const,
    coverPosition: "top-left" as const,
    accent: "green" as const,
    icon: "check" as const,
    opacity: 100,
    customAccentColor: null as string | null,
    playtimeCoverStyle: "banner" as "off" | "banner" | "sash",
    playtimeRowTag: "when_no_badge" as "when_no_badge" | "always" | "off",
  },
  finishedController: {
    subscribe: vi.fn(() => () => undefined),
    getSnapshot: vi.fn(() => ({
      settings: state.finishedSettings,
      settingsLoaded: true,
      busy: false,
      settingsError: "",
    })),
    subscribeFinishedState: vi.fn(() => () => undefined),
    getFinishedRevision: vi.fn(() => state.finishedRevision),
    isGameFinished: vi.fn((id: number | string) => state.finishedIds.has(String(id))),
    toggleGameFinished: vi.fn(async (id: number | string) => {
      const key = String(id);
      const next = !state.finishedIds.has(key);
      if (next) state.finishedIds.add(key);
      else state.finishedIds.delete(key);
      state.finishedRevision += 1;
      return next;
    }),
    refreshFromBackend: vi.fn(async () => undefined),
  },
  gamepadButton: {
    BUMPER_LEFT: 5,
    BUMPER_RIGHT: 6,
    TRIGGER_LEFT: 7,
    TRIGGER_RIGHT: 8,
    DIR_UP: 9,
    DIR_DOWN: 10,
    DIR_LEFT: 11,
    DIR_RIGHT: 12,
  },
  historyKey: null as string | null,
  routePath: null as string | null,
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof ReactModule>();
  const equalDeps = (left?: readonly unknown[], right?: readonly unknown[]) => Boolean(left && right)
    && left!.length === right!.length
    && left!.every((value, index) => Object.is(value, right![index]));
  return {
    ...actual,
    useState: <T,>(initial: T | (() => T)): [T, (next: T | ((previous: T) => T)) => void] => {
      const index = state.hookCursor++;
      if (!(index in state.states)) state.states[index] = typeof initial === "function" ? (initial as () => T)() : initial;
      return [state.states[index] as T, (next) => {
        state.states[index] = typeof next === "function" ? (next as (previous: T) => T)(state.states[index] as T) : next;
      }];
    },
    useRef: <T,>(initial: T): { current: T } => {
      const index = state.hookCursor++;
      if (!(index in state.states)) state.states[index] = { current: initial };
      return state.states[index] as { current: T };
    },
    useMemo: <T,>(factory: () => T, deps: readonly unknown[]): T => {
      const index = state.hookCursor++;
      if (!(index in state.memoValues) || !equalDeps(state.memoDeps[index], deps)) {
        state.memoValues[index] = factory();
        state.memoDeps[index] = deps;
      }
      return state.memoValues[index] as T;
    },
    useEffect: (effect: () => void | (() => void), deps?: readonly unknown[]) => {
      const index = state.hookCursor++;
      if (deps === undefined || !equalDeps(state.effectDeps[index], deps)) {
        state.effectCleanup[index]?.();
        state.effectDeps[index] = deps;
        state.pendingEffects.push({ index, effect });
      }
    },
    useSyncExternalStore: (_subscribe: unknown, getSnapshot: () => unknown) => {
      state.hookCursor++;
      return getSnapshot();
    },
  };
});
vi.mock("@decky/ui", () => ({
  ButtonItem: "ButtonItem",
  ConfirmModal: "ConfirmModal",
  DialogBody: "DialogBody",
  DialogBodyText: "DialogBodyText",
  DialogButton: "DialogButton",
  DialogButtonPrimary: "DialogButtonPrimary",
  DialogControlsSection: "DialogControlsSection",
  DialogControlsSectionHeader: "DialogControlsSectionHeader",
  DialogFooter: "DialogFooter",
  DialogHeader: "DialogHeader",
  DropdownItem: "DropdownItem",
  Field: "Field",
  Focusable: "Focusable",
  GamepadButton: state.gamepadButton,
  Menu: "Menu",
  MenuItem: "MenuItem",
  MenuSeparator: "MenuSeparator",
  ModalRoot: "ModalRoot",
  NavEntryPositionPreferences: { PREFERRED_CHILD: 4 },
  Navigation: { Navigate: state.ui.navigate, NavigateBack: state.ui.navigateBack },
  ScrollPanel: "ScrollPanel",
  ScrollPanelGroup: "ScrollPanelGroup",
  Spinner: "Spinner",
  SteamSpinner: "SteamSpinner",
  Tabs: "Tabs",
  TextField: "TextField",
  ToggleField: "ToggleField",
  gamepadDialogClasses: { GamepadDialogContent: "GamepadDialogContent" },
  showContextMenu: state.ui.showContextMenu,
  showModal: state.ui.showModal,
}));
vi.mock("../../steam/steamGlyph", () => ({
  SteamActionButton: { LeftBumper: 12, RightBumper: 13, LeftTrigger: 14, RightTrigger: 15 },
  SteamActionGlyph: "SteamActionGlyph",
}));
vi.mock("../../steam/nativeFocus", () => state.nativeFocus);
vi.mock("../../i18n", async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return {
    ...original,
    useT: () => (key: string, options?: Record<string, unknown>) => {
      state.tCalls.push({ key, options });
      return key;
    },
  };
});
vi.mock("../api", () => state.api);
vi.mock("../controller", () => ({ playtimeController: state.controller }));
vi.mock("../../finished/controller", () => ({ finishedBadgeController: state.finishedController }));
vi.mock("../../settingsRoute", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // Like Steam's history, only the route that is actually open has a key.
  currentRouteHistoryKey: (route: string) => (state.routePath === route ? state.historyKey : null),
}));

import { AssociationsPage } from "./AssociationsPage";
import { DailyReportPage } from "./DailyReportPage";
import { GameActivityPage } from "./GameActivityPage";
import { appendUnseenSessions, ManageGamePlaytimeModal, ManualAdjustPage, olderSessionsRequest } from "./ManualAdjustPage";
import { ReportsPage } from "./ReportsPage";
import { TrackingStatusPage } from "./TrackingStatusPage";
import { buildSessionIso, parseSessionDateTime, SessionEditModal } from "../components/SessionEditModal";
import { playtimeReportsCss } from "../components/reportsStyles";
import { playtimeAdjustRoute, playtimeDayRoute } from "../routes";
import { resetPlayTimeCoverCacheForTests } from "../coverCache";
import type { PlaytimeSession } from "../api";

const session = { sessionId: "sess-1", date: "2026-01-02T10:00:00", duration: 1800, migrated: "manually-changed", checksum: null, deviceId: "12345678abcdef" };
const game = { id: "42", name: "Example Game" };
const daily = (date: string) => ({
  data: [{ date, games: [{ game, totalTime: 3600, sessions: [session], lastSession: session }], total: 3600 }],
  hasPrev: true,
  hasNext: false,
});
const overall = [{ game, totalTime: 7200, totalSessions: 2, lastSession: session }];

function nodes(node: React.ReactNode): TestElement[] {
  const descend = (value: unknown): TestElement[] => {
    if (Array.isArray(value)) return value.flatMap(descend);
    if (typeof value === "object" && value !== null && "content" in value) return descend(value.content);
    const element = value as React.ReactNode;
    if (!React.isValidElement<Record<string, unknown>>(element)) return [];
    const validElement = element as React.ReactElement<Record<string, unknown>>;
    if (typeof validElement.type === "function") {
      return descend((validElement.type as (props: typeof validElement.props) => React.ReactNode)(validElement.props));
    }
    return [validElement, ...Object.values(validElement.props).flatMap(descend)];
  };
  return descend(node);
}

function hasWidth(node: TestElement, width: string): boolean {
  const style = node.props.style;
  return typeof style === "object" && style !== null && "width" in style && style.width === width;
}

function styleValue(node: TestElement, key: string): unknown {
  const style = node.props.style;
  return typeof style === "object" && style !== null && key in style ? Reflect.get(style, key) : undefined;
}

function stylePx(value: unknown): number {
  return Number.parseFloat(String(value));
}

function lastCall<T>(calls: readonly T[]): T {
  return calls[calls.length - 1]!;
}
// Owned dialogs are wrapped; tests act on the real dialog element.
function lastModal<T = Record<string, unknown>>(): React.ReactElement<T> {
  const wrapper = lastCall(state.ui.showModal.mock.calls)[0] as TestElement;
  return wrapper.props.modal as React.ReactElement<T>;
}
function reportTabButton(tree: TestElement[], id: string): TestElement {
  const button = tree.find((node) => node.type === "Focusable" && node.props["data-reports-tab"] === id);
  if (!button) throw new Error(`Report tab ${id} missing`);
  return button;
}

function activeReportTab(tree: TestElement[]): string | undefined {
  const active = tree.find(
    (node) => node.type === "Focusable" && node.props["data-reports-tab"] && String(node.props.className ?? "").includes("is-active"),
  );
  return active ? String(active.props["data-reports-tab"]) : undefined;
}

function manageTabButtons(tree: TestElement[]): TestElement[] {
  return tree.filter((node) => node.type === "Focusable" && typeof node.props["data-manage-tab"] === "string");
}

function manageTabIds(tree: TestElement[]): string[] {
  return manageTabButtons(tree).map((tab) => String(tab.props["data-manage-tab"]));
}

function activeManageTab(tree: TestElement[]): string | undefined {
  const active = manageTabButtons(tree).find((tab) => String(tab.props.className ?? "").includes("is-active"));
  return active ? String(active.props["data-manage-tab"]) : undefined;
}

function activeManageContent(tree: TestElement[]): TestElement[] {
  return tree;
}

function manageApplyButton(tree: TestElement[]): TestElement {
  const apply = activeManageContent(tree).find((node) => node.props["data-adjust-action"] === "apply");
  if (!apply) throw new Error("Manage apply button missing");
  return apply;
}

// Native controls act on press (onClick); older Focusable rows act on onActivate.
function press(node: TestElement): void {
  const handler = node.props.onClick ?? node.props.onActivate;
  if (typeof handler !== "function") throw new Error(`No press handler on ${String(node.type)}`);
  (handler as (event: { currentTarget: null }) => void)({ currentTarget: null });
}

// Effects queued before renderOnce are otherwise dropped when it clears the queue.
function runPendingEffects(): void {
  for (const { index, effect } of state.pendingEffects.splice(0)) state.effectCleanup[index] = effect() || undefined;
}

async function showManageTab(render: () => React.ReactNode, id: string): Promise<TestElement[]> {
  // Run mount effects before switching tabs so they are not lost with the first render's queue.
  runPendingEffects();
  const tree = nodes(renderOnce(render));
  runPendingEffects();
  const tab = manageTabButtons(tree).find((candidate) => candidate.props["data-manage-tab"] === id);
  if (!tab) throw new Error(`Manage tab ${id} missing`);
  press(tab);
  return nodes(await renderWithEffects(render));
}

// Lets preview/apply promises from an action handler settle before asserting on the next render.
async function settleAsync(): Promise<void> {
  for (let index = 0; index < 6; index += 1) await Promise.resolve();
}

function cleanupAction(tree: TestElement[], action: "cleanup-all" | "cleanup-game"): TestElement {
  const button = tree.find((node) => node.props["data-manage-action"] === action);
  if (!button) throw new Error(`${action} action missing`);
  return button;
}

// A different component must not read the previous component's hook slots.
function resetHooks(): void {
  state.hookCursor = 0;
  state.states = [];
  state.memoValues = [];
  state.memoDeps = [];
  state.effectDeps = [];
  state.effectCleanup = [];
  state.pendingEffects = [];
}

function reportGameRows(tree: TestElement[]): TestElement[] {
  return tree.filter((node) => node.type === "Focusable" && String(node.props.className ?? "").includes("__game-row"));
}

function reportGameNames(tree: TestElement[]): string[] {
  return tree
    .filter((node) => node.type === "span" && String(node.props.className ?? "").includes("__row-name"))
    .map((node) => String(node.props.children));
}

function reportKpiValues(tree: TestElement[]): string[] {
  return tree
    .filter((node) => String(node.props.className ?? "").includes("__kpi-value"))
    .map((node) => String(node.props.children));
}

function reportUsageSegments(tree: TestElement[]): Array<Record<string, unknown>> {
  return tree
    .filter((node) => String(node.props.className ?? "").includes("__usage-seg"))
    .map((node) => node.props.style as Record<string, unknown>);
}

function reportRowBar(tree: TestElement[], name: string): Record<string, unknown> | undefined {
  const row = reportGameRows(tree).find((candidate) => reportGameNames(nodes(candidate)).includes(name));
  if (!row) return undefined;
  return nodes(row).find((node) => String(node.props.className ?? "").includes("__row-bar-fill"))?.props.style as
    | Record<string, unknown>
    | undefined;
}

function hasSearchChip(tree: TestElement[]): boolean {
  return tree.some((node) => node.type === "span" && node.props.children === "playtimeScreens.searchChip");
}



function renderOnce(render: () => React.ReactNode): React.ReactNode {
  state.hookCursor = 0;
  state.pendingEffects = [];
  return render();
}

async function renderWithEffects(render: () => React.ReactNode): Promise<React.ReactNode> {
  let tree = renderOnce(render);
  for (let pass = 0; pass < 3; pass += 1) {
    const effects = state.pendingEffects.splice(0);
    for (const { index, effect } of effects) state.effectCleanup[index] = effect() || undefined;
    await Promise.resolve();
    await Promise.resolve();
    tree = renderOnce(render);
  }
  return tree;
}

beforeEach(() => {
  state.hookCursor = 0;
  state.states = [];
  state.memoValues = [];
  state.memoDeps = [];
  state.effectDeps = [];
  state.effectCleanup = [];
  state.pendingEffects = [];
  state.tCalls = [];
  state.snapshot = {
    settingsLoaded: true,
    settings: { enabled: true, scope: "device", weekStartsOn: 1, displayTime: { showTimeInHours: true, showSeconds: false }, coverScale: 1, selectedSortByOption: "mostPlayed" },
    conflict: { pluginName: null, detectionAvailable: true },
    currentUser: "user",
    scope: "device",
    lastError: "",
    busy: false,
  };
  vi.clearAllMocks();
  state.ui.showModal.mockImplementation(() => ({ Close: vi.fn() }));
  state.api.dailyStatisticsForPeriod.mockImplementation(async ({ start_date }: { start_date: string }) => daily(start_date));
  state.api.allTimeSummary.mockResolvedValue({ active_days: 3, first_sessions: { "42": session.date } });
  state.api.perGameOverallStatistics.mockResolvedValue(overall);
  state.api.trackingGameTotals.mockResolvedValue([{ gameId: game.id, totalTime: 7200 }]);
  state.api.statisticsForLastTwoWeeks.mockResolvedValue([{ game, totalTime: 3600, lastPlayedDate: session.date, aliasesId: null }]);
  state.api.gameSessions.mockResolvedValue({ sessions: [session], offset: 0, limit: 50, hasPrev: false, hasNext: true });
  state.api.applyManualTimeCorrection.mockResolvedValue(null);
  state.api.deleteSession.mockResolvedValue(true);
  state.api.updateSession.mockResolvedValue({ sessionId: "sess-1", replacedRemote: false });
  state.api.deleteGame.mockResolvedValue({ deleted: 2 });
  state.api.cleanupShortSessions.mockResolvedValue({ count: 0, seconds: 0, token: "preview-token" });
  state.api.getGamesDictionary.mockResolvedValue([{ game, files: [] }]);
  state.api.fetchPlaytimeInformation.mockResolvedValue([{ game, totalTime: 3600, lastPlayedDate: session.date }]);
  state.api.getAllTrackingConfigs.mockResolvedValue([{ gameId: game.id, gameName: game.name, status: "pause" }]);
  state.api.removeGameTrackingStatus.mockResolvedValue(true);
  state.api.setGameTrackingStatus.mockResolvedValue(true);
  state.api.getAllGameAssociations.mockResolvedValue([{ parentGameId: "parent", parentGameName: "Parent Game", childGameId: "child", childGameName: "Child Game", createdAt: null }]);
  state.api.getAssociationCandidates.mockResolvedValue([{ game, duration: 3600, devices: [] }]);
  state.api.getGameAssociationComponent.mockResolvedValue({ success: true, data: { anchorGameId: game.id, expectedParentGameId: null, existingMembers: [{ gameId: game.id, gameName: game.name }], fingerprint: "fingerprint", status: "unassociated", aliases: [] } });
  state.api.confirmGameAssociationComponent.mockResolvedValue({ success: true, data: {} });
  state.api.detachGameAssociationMember.mockResolvedValue({ success: true });
  state.api.dissolveGameAssociationComponent.mockResolvedValue({ success: true });
  state.api.syncStatus.mockResolvedValue({
    device_id: "local-device-id",
    device_name: null,
    mode: "none",
    folder: { folder_id: null, path: null, default_path: null, exists: false, peer_file_count: 0 },
    r2: { configured: false, bucket: null, endpoint_host: null },
    peers: [],
    last_publish_at: null,
    last_sync_at: null,
    last_error: null,
  });
  state.api.importScan.mockResolvedValue({ available: false, accounts: [], legacy: null });
  state.api.resolveCovers.mockResolvedValue({ covers: {} });
  resetPlayTimeCoverCacheForTests();
});

describe("PlayTime screens", () => {
  it.each([
    ["time", () => ReportsPage()],
    ["day", () => DailyReportPage({ date: "2026-01-01" })],
    ["game", () => GameActivityPage({ gameId: game.id })],
  ] as const)("keeps device hints on the %s report when switching scopes", async (_, render) => {
    for (const scope of ["device", "all", "device"] as const) {
      state.snapshot.scope = scope;
      const tree = nodes(await renderWithEffects(render));
      const hints = tree.filter((node) => String(node.props.className ?? "").endsWith("__scope-sub"));
      expect(hints.map((node) => node.props.children)).toEqual([
        "playtimeScreens.allDevicesHint", "playtimeScreens.thisDeviceHint",
      ]);
    }
  });
  it("renders Artwork bumper nav, SteamOS Storage scope pills, usage bar, and wide game rows following scope changes", async () => {
    const tree = nodes(await renderWithEffects(() => ReportsPage()));
    expect(state.api.dailyStatisticsForPeriod).toHaveBeenCalledWith(expect.objectContaining({ start_date: expect.any(String), end_date: expect.any(String) }), "device");
    expect(state.api.perGameOverallStatistics).toHaveBeenCalledWith("device");
    expect(state.api.statisticsForLastTwoWeeks).toHaveBeenCalledWith("device");
    // Bumper glyphs (L1/R1) + highlighted Weekly pill, pinned outside ScrollPanel without duplicative status row
    expect(tree.some((node) => node.type === "Tabs")).toBe(false);
    expect(tree.some((node) => String(node.props.className ?? "").includes("__status"))).toBe(false);
    expect(tree.some((node) => String(node.props.className ?? "").includes("__active-filters"))).toBe(false);
    const headerIndex = tree.findIndex((node) => String(node.props.className ?? "").includes("__header"));
    const scrollIndex = tree.findIndex((node) => node.type === "ScrollPanel");
    const bodyIndex = tree.findIndex((node) => String(node.props.className ?? "").includes("__body"));
    expect(headerIndex).toBeGreaterThan(-1);
    expect(scrollIndex).toBeGreaterThan(headerIndex);
    expect(bodyIndex).toBeGreaterThan(scrollIndex);
    expect(tree[bodyIndex]?.props["flow-children"]).toBe("column");
    const listControls = tree.find((node) => String(node.props.className ?? "").includes("__list-controls"));
    expect(listControls?.props["flow-children"]).toBe("row");
    const glyphs = tree.filter((node) => node.type === "SteamActionGlyph").map((node) => node.props.button);
    expect(glyphs).toContain(12);
    expect(glyphs).toContain(13);
    expect(activeReportTab(tree)).toBe("weekly");
    // Wide game row + proportional 100% bar
    expect(reportGameNames(tree)).toEqual([game.name]);
    expect(tree.some((node) => String(node.props.className ?? "").includes("__row-bar-fill") && hasWidth(node, "100%"))).toBe(true);
    // Storage-style Scope pills behave like tabs: D-pad entry lands on the selected pill, and focus alone switches.
    const scopePill = (scope: string) => tree.find((node) => node.type === "Focusable" && node.props["data-reports-scope"] === scope)!;
    expect(scopePill("device").props.preferredFocus).toBe(true);
    (scopePill("device").props.onGamepadFocus as () => void)();
    expect(state.controller.setScope).not.toHaveBeenCalled();
    (scopePill("all").props.onGamepadFocus as () => void)();
    expect(state.controller.setScope).toHaveBeenCalledWith("all");
    state.snapshot.scope = "all";
    await renderWithEffects(() => ReportsPage());
    expect(state.api.dailyStatisticsForPeriod).toHaveBeenLastCalledWith(expect.objectContaining({ start_date: expect.any(String), end_date: expect.any(String) }), "all");
    expect(state.api.perGameOverallStatistics).toHaveBeenLastCalledWith("all");
    expect(state.api.statisticsForLastTwoWeeks).toHaveBeenLastCalledWith("all");
  });

  it("cycles tabs with L1/R1 bumpers, moves native focus onto the newly active tab, and transitions without showing a spinner", async () => {
    let resolveMonthly!: (value: ReturnType<typeof daily>) => void;
    state.api.dailyStatisticsForPeriod
      .mockResolvedValueOnce(daily("2026-01-05"))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveMonthly = resolve; }));

    let tree = nodes(await renderWithEffects(() => ReportsPage()));
    const dailyCalls = state.api.dailyStatisticsForPeriod.mock.calls.length;
    const shell = tree.find((node) => node.type === "Focusable" && String(node.props.className).includes("GamepadDialogContent") && node.props.onButtonDown)!;

    // Simulate focus currently sitting on the Weekly tab pill when pressing L1.
    const weeklyTabEl = { closest: (sel: string) => sel === "[data-reports-tab]" ? weeklyTabEl : null } as unknown as HTMLElement;
    const allTimeTabEl = { id: "tab-allTime" } as unknown as HTMLElement;
    const monthlyTabEl = { id: "tab-monthly" } as unknown as HTMLElement;
    (shell.props.ref as { current: unknown }).current = {
      contains: (el: Element) => el === weeklyTabEl || el === allTimeTabEl || el === monthlyTabEl,
      querySelector: (selector: string) => {
        if (selector === '[data-reports-tab="allTime"]') return allTimeTabEl;
        if (selector === '[data-reports-tab="monthly"]') return monthlyTabEl;
        return null;
      },
    };
    state.nativeFocus.nativeFocusedElement.mockReturnValue(weeklyTabEl);

    // L1 wraps Weekly -> All Time and moves native white focus directly onto All Time.
    const preventDefault = vi.fn();
    (shell.props.onButtonDown as (event: ButtonDownEvent) => void)({
      detail: { button: state.gamepadButton.BUMPER_LEFT },
      preventDefault,
    });
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(state.nativeFocus.takeNativeFocus).toHaveBeenCalledWith(allTimeTabEl);
    tree = nodes(await renderWithEffects(() => ReportsPage()));
    expect(activeReportTab(tree)).toBe("allTime");
    expect(state.api.allTimeSummary).toHaveBeenCalledWith("device");
    expect(state.api.dailyStatisticsForPeriod).toHaveBeenCalledTimes(dailyCalls);
    expect(tree.some((node) => node.type === "SteamSpinner")).toBe(false);

    // L1 from All Time -> Monthly keeps existing UI mounted with zero SteamSpinner even while Monthly is pending.
    state.nativeFocus.takeNativeFocus.mockClear();
    state.nativeFocus.nativeFocusedElement.mockReturnValue(allTimeTabEl);
    (allTimeTabEl as unknown as { closest: (sel: string) => unknown }).closest = (sel: string) => sel === "[data-reports-tab]" ? allTimeTabEl : null;
    (shell.props.onButtonDown as (event: ButtonDownEvent) => void)({
      detail: { button: state.gamepadButton.BUMPER_LEFT },
      preventDefault: vi.fn(),
    });
    expect(state.nativeFocus.takeNativeFocus).toHaveBeenCalledWith(monthlyTabEl);
    tree = nodes(await renderWithEffects(() => ReportsPage()));
    expect(activeReportTab(tree)).toBe("monthly");
    expect(tree.some((node) => node.type === "SteamSpinner")).toBe(false);
    resolveMonthly(daily("2026-01-01"));
    await Promise.resolve();
  });

  it("renders all calendar days (1..last) with numeric labels, Month Year period label, and weekend shading on the Monthly chart", async () => {
    const now = new Date();
    const expectedDays = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    const expectedMonthLabel = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" }).format(
      new Date(now.getFullYear(), now.getMonth(), 1),
    );
    let tree = nodes(await renderWithEffects(() => ReportsPage()));
    (reportTabButton(tree, "monthly").props.onActivate as () => void)();
    tree = nodes(await renderWithEffects(() => ReportsPage()));

    const periodLabel = tree.find((node) => String(node.props.className ?? "").includes("__period-label"));
    expect(periodLabel?.props.children).toBe(expectedMonthLabel);
    expect(String(periodLabel?.props.children)).not.toContain("–");

    const dailyBars = tree.find((node) => String(node.props.className ?? "").includes("__daily-bars"))!;
    expect(String(dailyBars.props.className)).toContain("is-monthly");
    const dayCols = tree.filter((node) => String(node.props.className ?? "").includes("__daily-col"));
    expect(dayCols).toHaveLength(expectedDays);

    const dayLabels = tree
      .filter((node) => String(node.props.className ?? "").includes("__daily-label"))
      .map((node) => String(node.props.children));
    expect(dayLabels[0]).toBe("1");
    expect(dayLabels[dayLabels.length - 1]).toBe(String(expectedDays));
    expect(dayLabels.every((label) => /^\d+$/.test(label))).toBe(true);

    // Every Saturday (6) and Sunday (0) in the month receives the is-weekend modifier class.
    const expectedWeekends = Array.from({ length: expectedDays }, (_, i) => {
      const dow = new Date(now.getFullYear(), now.getMonth(), i + 1).getDay();
      return dow === 0 || dow === 6;
    });
    expect(dayCols.map((col) => String(col.props.className).includes("is-weekend"))).toEqual(expectedWeekends);
  });

  it("pages the per-game list 50 games at a time with button-only controls", async () => {
    state.api.perGameOverallStatistics.mockResolvedValue(Array.from({ length: 120 }, (_, index) => ({
      game: { id: String(1000 + index), name: `Game ${index}` },
      totalTime: 1000 - index,
      totalSessions: 1,
      lastSession: session,
    })));
    let tree = nodes(await renderWithEffects(() => ReportsPage()));
    expect(tree.some((node) => node.type === "ScrollPanel")).toBe(true);
    const filterBtn = tree.find((node) => node.type === "DialogButton" && node.props["data-reports-action"] === "filter")!;
    (filterBtn.props.onClick as () => void)();
    lastModal<{
      onApply: (filter: { search: string; source: "all" | "steam" | "nonSteam"; activity: "any" | "recent" | "multi"; minSeconds: 0 | 1800 | 3600 | 10800 }, scope: "device" | "all") => void;
    }>().props.onApply({ search: "Game", source: "all", activity: "any", minSeconds: 0 }, "device");
    tree = nodes(await renderWithEffects(() => ReportsPage()));
    expect(hasSearchChip(tree)).toBe(true);
    (reportTabButton(tree, "allTime").props.onActivate as () => void)();
    tree = nodes(await renderWithEffects(() => ReportsPage()));
    expect(reportGameRows(tree)).toHaveLength(50);
    expect(reportGameNames(tree)[0]).toBe("Game 0");
    // All Time hides L2/R2 period glyphs; bottom pagination stays button-only (only L1/R1 bumper glyphs remain)
    const glyphs = tree.filter((node) => node.type === "SteamActionGlyph").map((node) => node.props.button);
    expect(glyphs).toEqual([12, 13]);
    const nextButton = tree.find((node) => node.type === "DialogButton" && node.props.children === "playtimeScreens.next")!;
    // Simulate a scrolled Reports page before clicking Next -> scroll resets to top and focuses first row of page 2
    const shell = tree.find((node) => node.type === "Focusable" && String(node.props.className).includes("GamepadDialogContent") && node.props.ref)!;
    const scrollEl = { scrollTop: 940 } as HTMLElement;
    const firstRowEl = { isConnected: true } as HTMLElement;
    (shell.props.ref as { current: unknown }).current = {
      querySelector: (selector: string) => {
        if (selector === ".decky-metadata-playtime-scroll") return scrollEl;
        if (selector === "[data-reports-initial-focus]") return firstRowEl;
        return null;
      },
      querySelectorAll: () => [scrollEl],
    };
    (nextButton.props.onClick as () => void)();
    tree = nodes(await renderWithEffects(() => ReportsPage()));
    expect(reportGameRows(tree)).toHaveLength(50);
    expect(reportGameNames(tree)[0]).toBe("Game 50");
    expect(scrollEl.scrollTop).toBe(0);
    expect(state.nativeFocus.takeNativeFocus).toHaveBeenCalledWith(firstRowEl);
  });

  it("renders summary KPIs and SteamOS Storage list header controls on ReportsPage", async () => {
    const tree = nodes(await renderWithEffects(() => ReportsPage()));
    expect(tree.some((node) => node.type === "span" && String(node.props.className ?? "").includes("__kpi-label") && node.props.children === "playtimeScreens.total")).toBe(true);
    expect(tree.some((node) => node.type === "span" && String(node.props.className ?? "").includes("__kpi-value") && node.props.children === "1 h")).toBe(true);
    expect(tree.some((node) => node.type === "span" && String(node.props.className ?? "").includes("__kpi-label") && node.props.children === "playtimeScreens.activeDays")).toBe(true);
    expect(tree.some((node) => node.type === "DialogButton" && node.props["data-reports-action"] === "filter")).toBe(true);
    expect(tree.some((node) => node.type === "DialogButton" && node.props["data-reports-action"] === "sort")).toBe(true);
  });

  it("filters report games by Steam vs Non-Steam via the Filter modal and shows active filter pills", async () => {
    const steamGame = { id: "1145350", name: "Hades II" };
    const nonSteamGame = { id: "2147483649", name: "Retro Shortcut" };
    state.api.dailyStatisticsForPeriod.mockImplementation(async ({ start_date }: { start_date: string }) => ({
      data: [{
        date: start_date,
        games: [
          { game: steamGame, totalTime: 3600, sessions: [session], lastSession: session },
          { game: nonSteamGame, totalTime: 1800, sessions: [session], lastSession: session },
        ],
        total: 5400,
      }],
      hasPrev: false,
      hasNext: true,
    }));

    let tree = nodes(await renderWithEffects(() => ReportsPage()));
    expect(reportGameNames(tree)).toEqual(["Hades II", "Retro Shortcut"]);
    const kpisBeforeFilter = reportKpiValues(tree);
    const usageBeforeFilter = reportUsageSegments(tree);
    const retroBarBeforeFilter = reportRowBar(tree, "Retro Shortcut");
    expect(usageBeforeFilter.every((segment) => String(segment.width).endsWith("%"))).toBe(true);

    const filterBtn = tree.find((node) => node.type === "DialogButton" && node.props["data-reports-action"] === "filter")!;
    (filterBtn.props.onClick as () => void)();
    expect(state.ui.showModal).toHaveBeenCalledOnce();
    const modal = lastModal<{
      onApply: (filter: { search: string; source: "all" | "steam" | "nonSteam"; activity: "any" | "recent" | "multi"; minSeconds: 0 | 1800 | 3600 | 10800 }, scope: "device" | "all") => void;
    }>();
    modal.props.onApply({ search: "", source: "nonSteam", activity: "any", minSeconds: 0 }, "device");

    tree = nodes(await renderWithEffects(() => ReportsPage()));
    expect(reportGameNames(tree)).toEqual(["Retro Shortcut"]);
    expect(tree.some((node) => node.type === "span" && node.props.children === "playtimeScreens.filterSourceNonSteam")).toBe(true);
    // Hiding a game must not move period totals, color assignment, or share percentages.
    expect(reportKpiValues(tree)).toEqual(kpisBeforeFilter);
    expect(reportUsageSegments(tree)).toEqual(usageBeforeFilter);
    expect(reportRowBar(tree, "Retro Shortcut")).toEqual(retroBarBeforeFilter);

    const noMatchModal = lastModal<{
      onApply: (filter: { search: string; source: "all" | "steam" | "nonSteam"; activity: "any" | "recent" | "multi"; minSeconds: 0 | 1800 | 3600 | 10800 }, scope: "device" | "all") => void;
    }>();
    noMatchModal.props.onApply({ search: "no-such-game", source: "all", activity: "any", minSeconds: 0 }, "device");
    tree = nodes(await renderWithEffects(() => ReportsPage()));
    const noMatchMessage = tree.find((node) => node.props.role === "status")!;
    expect(nodes(noMatchMessage).some((node) => node.props.children === "playtimeScreens.noMatchingGames")).toBe(true);
    expect(reportKpiValues(tree)).toEqual(kpisBeforeFilter);
    expect(reportUsageSegments(tree)).toEqual(usageBeforeFilter);

    const clearBtn = tree.find((node) => node.type === "DialogButton" && node.props["data-reports-action"] === "clear-filters")!;
    (clearBtn.props.onClick as () => void)();
    tree = nodes(await renderWithEffects(() => ReportsPage()));
    expect(reportGameNames(tree)).toEqual(["Hades II", "Retro Shortcut"]);

    // Bumpers and period triggers keep working after filtering.
    let shell = tree.find((node) => node.type === "Focusable" && String(node.props.className).includes("GamepadDialogContent") && node.props.onButtonDown)!;
    (shell.props.onButtonDown as (event: ButtonDownEvent) => void)({
      detail: { button: state.gamepadButton.BUMPER_LEFT },
      preventDefault: vi.fn(),
    });
    tree = nodes(await renderWithEffects(() => ReportsPage()));
    expect(activeReportTab(tree)).toBe("allTime");
    shell = tree.find((node) => node.type === "Focusable" && String(node.props.className).includes("GamepadDialogContent") && node.props.onButtonDown)!;
    (shell.props.onButtonDown as (event: ButtonDownEvent) => void)({
      detail: { button: state.gamepadButton.BUMPER_RIGHT },
      preventDefault: vi.fn(),
    });
    tree = nodes(await renderWithEffects(() => ReportsPage()));
    expect(activeReportTab(tree)).toBe("weekly");
    const startBeforeTrigger = lastCall(state.api.dailyStatisticsForPeriod.mock.calls)[0].start_date;
    shell = tree.find((node) => node.type === "Focusable" && String(node.props.className).includes("GamepadDialogContent") && node.props.onButtonDown)!;
    (shell.props.onButtonDown as (event: ButtonDownEvent) => void)({
      detail: { button: state.gamepadButton.TRIGGER_RIGHT },
      preventDefault: vi.fn(),
    });
    tree = nodes(await renderWithEffects(() => ReportsPage()));
    expect(lastCall(state.api.dailyStatisticsForPeriod.mock.calls)[0].start_date).not.toBe(startBeforeTrigger);
  });

  it("requests backend cover resolution for non-Steam games lacking local Steam artwork", async () => {
    const nonSteamGame = { id: "3430092508", name: "Hades II" };
    state.api.dailyStatisticsForPeriod.mockImplementation(async ({ start_date }: { start_date: string }) => ({
      data: [{
        date: start_date,
        games: [{ game: nonSteamGame, totalTime: 1800, sessions: [session], lastSession: session }],
        total: 1800,
      }],
      hasPrev: false,
      hasNext: false,
    }));
    state.api.resolveCovers.mockResolvedValueOnce({
      covers: { "3430092508": "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/1145350/header.jpg" },
    });

    const tree = nodes(await renderWithEffects(() => ReportsPage()));
    expect(state.api.resolveCovers).toHaveBeenCalledWith([
      { game_id: "3430092508", name: "Hades II", allow_online: true },
    ]);
    expect(tree.some((node) => node.type === "img" && node.props.src === "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/1145350/header.jpg")).toBe(true);
  });

  it("does not load page data without a current user and reloads when the user changes", async () => {
    state.snapshot.currentUser = null;
    await renderWithEffects(() => ReportsPage());
    expect(state.api.dailyStatisticsForPeriod).not.toHaveBeenCalled();
    state.snapshot.currentUser = "other-user";
    await renderWithEffects(() => ReportsPage());
    expect(state.api.dailyStatisticsForPeriod).toHaveBeenCalledOnce();
  });


  it("changes the report period when the page-level controller trigger moves back", async () => {
    let view = await renderWithEffects(() => ReportsPage());
    const root = nodes(view);
    const initialDate = lastCall(state.api.dailyStatisticsForPeriod.mock.calls)[0].start_date;
    // Trigger handler is hoisted to the page shell Focusable, not trapped inside PeriodPager
    const shell = root.find((node) => node.type === "Focusable" && String(node.props.className).includes("GamepadDialogContent") && node.props.onButtonDown)!;
    expect(shell).toBeDefined();
    (shell.props.onButtonDown as (event: ButtonDownEvent) => void)({ detail: { button: state.gamepadButton.TRIGGER_LEFT }, preventDefault: vi.fn() });
    view = await renderWithEffects(() => ReportsPage());
    const previousDate = lastCall(state.api.dailyStatisticsForPeriod.mock.calls)[0].start_date;
    expect(previousDate).not.toBe(initialDate);
  });
  it("clamps report pages after switching to a shorter tab and resets on account change", async () => {
    const longList = Array.from({ length: 120 }, (_, index) => ({
      game: { id: String(index), name: `Game ${index}` },
      totalTime: 1000 - index,
      totalSessions: 1,
      lastSession: session,
    }));
    state.api.perGameOverallStatistics.mockResolvedValue(longList);
    let switched = false;
    const newAccountGame = { id: "new", name: "New account game" };
    state.api.dailyStatisticsForPeriod.mockImplementation(async ({ start_date }: { start_date: string }) => ({
      data: [{ date: start_date, games: switched
        ? [{ game: newAccountGame, totalTime: 60, sessions: [session], lastSession: session }]
        : longList.slice(0, 60).map((item) => ({
          game: item.game, totalTime: item.totalTime, sessions: [session], lastSession: session,
        })), total: 60 }],
      hasPrev: false,
      hasNext: false,
    }));
    let root = nodes(await renderWithEffects(() => ReportsPage()));
    (reportTabButton(root, "allTime").props.onActivate as () => void)();
    let tree = nodes(await renderWithEffects(() => ReportsPage()));
    for (let page = 0; page < 2; page += 1) {
      const nextButton = tree.find((node) => node.type === "DialogButton" && node.props.children === "playtimeScreens.next")!;
      (nextButton.props.onClick as () => void)();
      tree = nodes(await renderWithEffects(() => ReportsPage()));
    }
    (reportTabButton(tree, "weekly").props.onActivate as () => void)();
    tree = nodes(renderOnce(() => ReportsPage()));
    expect(tree.some((node) => String(node.props.children ?? "").includes("101–"))).toBe(false);
    switched = true;
    state.snapshot.currentUser = "other-user";
    state.api.perGameOverallStatistics.mockResolvedValue([{ ...overall[0]!, game: newAccountGame }]);
    tree = nodes(await renderWithEffects(() => ReportsPage()));
    expect(reportGameNames(tree)).toContain("New account game");
  });

  it.each(["all", "device"] as const)("shows the linked shortcut title and group totals and dates in %s scope", async (scope) => {
    state.snapshot.scope = scope;
    state.api.perGameOverallStatistics.mockResolvedValue([
      { ...overall[0], linkedNames: { "99": "Alternate edition" } },
    ]);
    const tree = nodes(await renderWithEffects(() => GameActivityPage({ gameId: "99" })));
    expect(tree.some((node) => node.props.children === "Alternate edition")).toBe(true);
    expect(reportKpiValues(tree)[1]).toBe("2 h");
    const subtitle = tree.find((node) => String(node.props.className).includes("__activity-subtitle"));
    expect(String(subtitle?.props.children)).toContain("playtimeScreens.firstRecordedMeta");
    expect(String(subtitle?.props.children)).toContain("playtimeScreens.lastPlayedMeta");
  });

  it("keeps daily-statistics failures visible when session paging loads", async () => {
    state.api.dailyStatisticsForPeriod.mockRejectedValueOnce(new Error("daily read failed"));
    const tree = nodes(await renderWithEffects(() => GameActivityPage({ gameId: game.id })));
    expect(tree.some((node) => node.type === "Field"
      && node.props.label === "playtimeScreens.monthlyActivity"
      && nodes(node.props.children as React.ReactNode).some((child) => child.props.children === "daily read failed"))).toBe(true);
  });

  it("ignores a stale daily-statistics rejection after the year changes", async () => {
    let rejectStale!: (error: Error) => void;
    state.api.dailyStatisticsForPeriod.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectStale = reject; }));
    state.api.dailyStatisticsForPeriod.mockResolvedValueOnce(daily("2026-01-02"));
    let tree = nodes(await renderWithEffects(() => GameActivityPage({ gameId: game.id })));
    const pager = tree.find((node) => node.type === "Focusable" && node.props.onButtonDown)!;
    (pager.props.onButtonDown as (event: ButtonDownEvent) => void)({
      detail: { button: state.gamepadButton.TRIGGER_LEFT }, preventDefault: vi.fn(),
    });
    tree = nodes(await renderWithEffects(() => GameActivityPage({ gameId: game.id })));
    rejectStale(new Error("stale daily failure"));
    await Promise.resolve();
    tree = nodes(renderOnce(() => GameActivityPage({ gameId: game.id })));
    expect(tree.some((node) => node.type === "Field" && node.props.label === "playtimeScreens.monthlyActivity"
      && nodes(node.props.children as React.ReactNode).some((child) => child.props.children === "stale daily failure"))).toBe(false);
  });

  it("resets game-session paging when the game or account changes", async () => {
    let tree = nodes(await renderWithEffects(() => GameActivityPage({ gameId: game.id })));
    const next = tree.find((node) => node.type === "DialogButton" && node.props.children === "playtimeScreens.next")!;
    (next.props.onClick as () => void)();
    await renderWithEffects(() => GameActivityPage({ gameId: game.id }));
    state.snapshot.currentUser = "other-user";
    tree = nodes(await renderWithEffects(() => GameActivityPage({ gameId: "99" })));
    expect(state.api.gameSessions).toHaveBeenLastCalledWith("99", expect.any(String), expect.any(String), "device", 0, 50);
  });

  it("disables the session pager while its next page is loading", async () => {
    let resolvePage!: (page: { sessions: typeof session[]; offset: number; limit: number; hasPrev: boolean; hasNext: boolean }) => void;
    state.api.gameSessions.mockImplementationOnce(async () => ({ sessions: [session], offset: 0, limit: 50, hasPrev: false, hasNext: true }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolvePage = resolve; }));
    let tree = nodes(await renderWithEffects(() => GameActivityPage({ gameId: game.id })));
    (tree.find((node) => node.type === "DialogButton" && node.props.children === "playtimeScreens.next")!.props.onClick as () => void)();
    tree = nodes(await renderWithEffects(() => GameActivityPage({ gameId: game.id })));
    expect(tree.find((node) => node.type === "DialogButton" && node.props.children === "playtimeScreens.next")?.props.disabled).toBe(true);
    resolvePage({ sessions: [], offset: 50, limit: 50, hasPrev: true, hasNext: false });
  });

  it("falls back to Steam's native overview title when opening an unplayed game directly", async () => {
    const previousAppStore = (globalThis as { appStore?: unknown }).appStore;
    (globalThis as { appStore?: unknown }).appStore = {
      GetAppOverviewByAppID: (appId: number) => (appId === 99999 ? { display_name: "Chrono Trigger" } : undefined),
    };
    try {
      const tree = nodes(await renderWithEffects(() => GameActivityPage({ gameId: "99999" })));
      expect(tree.some((node) => node.props?.children === "Chrono Trigger")).toBe(true);
    } finally {
      (globalThis as { appStore?: unknown }).appStore = previousAppStore;
    }
  });

  it("auto-opens ManageGamePlaytimeModal for initialGameId on ManualAdjustPage when opened from Edit Metadata", async () => {
    await renderWithEffects(() => ManualAdjustPage({ initialGameId: game.id }));
    expect(state.ui.showModal).toHaveBeenCalledOnce();
    const modal = lastCall(state.ui.showModal.mock.calls)[0] as React.ReactElement<Record<string, unknown>>;
    expect(modal.type).toBe(ManageGamePlaytimeModal);
    expect((modal.props.game as { id: string }).id).toBe(game.id);
    expect(modal.props.currentTotalSeconds).toBe(7200);
  });

  it("opens a route's Manage window once per history entry and restores it only if the page unmounted with it open", async () => {
    state.historyKey = "entry-remount-test";
    state.routePath = playtimeAdjustRoute(game.id);
    const handle = { Close: vi.fn() };
    state.ui.showModal.mockReturnValue(handle);
    const mount = async () => {
      state.states = [];
      state.memoValues = [];
      state.memoDeps = [];
      state.effectDeps = [];
      state.effectCleanup = [];
      await renderWithEffects(() => ManualAdjustPage({ initialGameId: game.id }));
    };
    const unmount = () => { for (const cleanup of state.effectCleanup) cleanup?.(); };
    await mount();
    expect(state.ui.showModal).toHaveBeenCalledTimes(1);
    // The page goes away (left and came back, or remounted) with the window open: close it, restore it once.
    unmount();
    expect(handle.Close).toHaveBeenCalledTimes(1);
    await mount();
    expect(state.ui.showModal).toHaveBeenCalledTimes(2);
    // After the user closes the window, the same history entry never reopens it.
    (lastCall(state.ui.showModal.mock.calls)[0] as React.ReactElement<{ onClosed: () => void }>).props.onClosed();
    unmount();
    await mount();
    expect(state.ui.showModal).toHaveBeenCalledTimes(2);
    expect(handle.Close).toHaveBeenCalledTimes(1);
    state.historyKey = null;
    state.routePath = null;
    state.ui.showModal.mockReset();
  });

  it("reloads ManualAdjustPage games list when the active account changes", async () => {
    await renderWithEffects(() => ManualAdjustPage());
    expect(state.api.perGameOverallStatistics).toHaveBeenCalledTimes(1);
    state.snapshot.currentUser = "other-user";
    await renderWithEffects(() => ManualAdjustPage());
    expect(state.api.perGameOverallStatistics).toHaveBeenCalledTimes(2);
  });

  it("keeps the Manage game rows mounted while a save refresh reloads", async () => {
    const pendingRefresh = Promise.withResolvers<typeof overall>();
    state.api.perGameOverallStatistics
      .mockResolvedValueOnce(overall)
      .mockImplementationOnce(() => pendingRefresh.promise);
    let view = await renderWithEffects(() => ManualAdjustPage());
    (reportGameRows(nodes(view))[0]!.props.onActivate as (opener: Element) => void)({} as Element);
    const modal = lastCall(state.ui.showModal.mock.calls)[0] as React.ReactElement<{ onChanged: (message: string) => void }>;
    modal.props.onChanged("playtimeScreens.adjustmentSaved");

    // Render once so the save's refresh effect is queued, run it, then render mid-reload.
    view = renderOnce(() => ManualAdjustPage());
    for (const { index, effect } of state.pendingEffects.splice(0)) state.effectCleanup[index] = effect() || undefined;
    view = renderOnce(() => ManualAdjustPage());
    expect(state.api.perGameOverallStatistics).toHaveBeenCalledTimes(2);
    const midReload = nodes(view);
    expect(midReload.some((node) => node.type === "SteamSpinner")).toBe(false);
    expect(reportGameRows(midReload)).toHaveLength(1);
    // Mid-reload totals are stale and Apply sends an absolute total, so the row must not open the window.
    const openedBefore = state.ui.showModal.mock.calls.length;
    (reportGameRows(midReload)[0]!.props.onActivate as (opener: Element) => void)({} as Element);
    expect(state.ui.showModal.mock.calls.length).toBe(openedBefore);

    pendingRefresh.resolve(overall);
    view = await renderWithEffects(() => ManualAdjustPage());
    expect(reportGameRows(nodes(view))).toHaveLength(1);
  });

  it("prefetches sessions when ManageGamePlaytimeModal opens and never flashes SteamSpinner on L1/R1 tab switches", async () => {
    const pendingSessions = Promise.withResolvers<{
      sessions: PlaytimeSession[];
      offset: number;
      limit: number;
      total: number;
      hasPrev: boolean;
      hasNext: boolean;
    }>();
    state.api.gameSessions.mockImplementationOnce(() => pendingSessions.promise);

    const renderModal = () => ManageGamePlaytimeModal({
      game,
      currentTotalSeconds: 3600,
      totalSessions: 1,
      displayTime: { showTimeInHours: true, showSeconds: false },
      localDeviceId: "local",
      onChanged: vi.fn(),
    });

    // Opening on Adjust total prefetches sessions in the background.
    let tree = nodes(renderOnce(renderModal));
    runPendingEffects();
    expect(state.api.gameSessions).toHaveBeenCalledTimes(1);
    expect(tree.some((node) => node.type === "SteamSpinner")).toBe(false);

    // Switching Adjust -> Sessions -> Adjust -> Sessions via R1/L1 while still pending must not
    // cancel/refetch or show a spinning SteamSpinner logo.
    const pressBumper = (currentTree: TestElement[], button: number) => {
      const root = currentTree.find((node) => node.type === "Focusable" && typeof node.props.onButtonDown === "function")!;
      (root.props.onButtonDown as (event: ButtonDownEvent) => void)({
        detail: { button },
        preventDefault: vi.fn(),
      });
    };

    pressBumper(tree, state.gamepadButton.BUMPER_RIGHT);
    tree = nodes(renderOnce(renderModal));
    runPendingEffects();
    expect(activeManageTab(tree)).toBe("sessions");
    expect(tree.some((node) => node.type === "SteamSpinner")).toBe(false);

    pressBumper(tree, state.gamepadButton.BUMPER_LEFT);
    tree = nodes(renderOnce(renderModal));
    runPendingEffects();
    expect(activeManageTab(tree)).toBe("adjust");

    pressBumper(tree, state.gamepadButton.BUMPER_RIGHT);
    tree = nodes(renderOnce(renderModal));
    runPendingEffects();
    expect(activeManageTab(tree)).toBe("sessions");
    expect(tree.some((node) => node.type === "SteamSpinner")).toBe(false);
    // Bumper switching must not re-fire gameSessions on every tab flip.
    expect(state.api.gameSessions).toHaveBeenCalledTimes(1);

    pendingSessions.resolve({ sessions: [session], offset: 0, limit: 50, total: 1, hasPrev: false, hasNext: false });
    await settleAsync();
    tree = nodes(renderOnce(renderModal));
    expect(tree.some((node) => node.type === "SteamSpinner")).toBe(false);
    expect(tree.some((node) => node.props["data-manage-session-edit"] === "sess-1" || node.props["data-manage-session-delete"] === "sess-1")).toBe(true);
  });

  it("shows a failed sessions prefetch in Sessions and retries when switching tabs", async () => {
    state.api.gameSessions
      .mockRejectedValueOnce(new Error("sessions prefetch failed"))
      .mockResolvedValueOnce({ sessions: [session], offset: 0, limit: 50, total: 1, hasPrev: false, hasNext: false });
    const renderModal = () => ManageGamePlaytimeModal({
      game,
      currentTotalSeconds: 3600,
      totalSessions: 1,
      displayTime: { showTimeInHours: true, showSeconds: false },
      localDeviceId: "local",
      onChanged: vi.fn(),
    });
    let tree = nodes(await renderWithEffects(renderModal));
    expect(state.api.gameSessions).toHaveBeenCalledTimes(1);
    expect(activeManageTab(tree)).toBe("adjust");
    // Prefetch failures belong to Sessions, not the Adjust action error.
    expect(activeManageContent(tree).some((node) => node.props.children === "sessions prefetch failed")).toBe(false);
    expect(activeManageContent(tree).some((node) => node.props.children === "playtimeScreens.editorNoSessionsRecorded")).toBe(false);

    // Switching to Sessions shows the session error instead of claiming no sessions exist.
    press(manageTabButtons(tree).find((tab) => tab.props["data-manage-tab"] === "sessions")!);
    tree = nodes(renderOnce(renderModal));
    expect(activeManageTab(tree)).toBe("sessions");
    expect(activeManageContent(tree).some((node) => node.props.children === "sessions prefetch failed")).toBe(true);
    expect(activeManageContent(tree).some((node) => node.props.children === "playtimeScreens.editorNoSessionsRecorded")).toBe(false);

    // Switching to Sessions retries the prefetch and recovers the recorded rows.
    for (const { index, effect } of state.pendingEffects.splice(0)) state.effectCleanup[index] = effect() || undefined;
    await settleAsync();
    tree = nodes(renderOnce(renderModal));
    expect(state.api.gameSessions).toHaveBeenCalledTimes(2);
    expect(activeManageContent(tree).some((node) => node.props.children === "sessions prefetch failed")).toBe(false);
    expect(activeManageContent(tree).some((node) => node.props["data-manage-session-delete"] === session.sessionId)).toBe(true);
  });

  it("does not reset the Adjust scroll position when the background sessions prefetch completes", async () => {
    const pendingSessions = Promise.withResolvers<{
      sessions: PlaytimeSession[];
      offset: number;
      limit: number;
      hasPrev: boolean;
      hasNext: boolean;
    }>();
    state.api.gameSessions.mockImplementationOnce(() => pendingSessions.promise);
    const renderModal = () => ManageGamePlaytimeModal({
      game,
      currentTotalSeconds: 3600,
      totalSessions: 1,
      displayTime: { showTimeInHours: true, showSeconds: false },
      localDeviceId: "local",
      onChanged: vi.fn(),
    });
    let view = renderOnce(renderModal);
    runPendingEffects();
    expect(state.api.gameSessions).toHaveBeenCalledTimes(1);
    let tree = nodes(view);
    const host = tree.find((node) => node.type === "Focusable"
      && typeof node.props.onButtonDown === "function"
      && typeof node.props.ref === "object"
      && node.props.ref !== null)!;
    const scrollEl = { scrollTop: 260 } as HTMLElement;
    (host.props.ref as { current: unknown }).current = {
      querySelector: (selector: string) => selector.includes("__manage-scroll") ? scrollEl : null,
    };
    pendingSessions.resolve({ sessions: [session], offset: 0, limit: 50, hasPrev: false, hasNext: false });
    await settleAsync();
    view = renderOnce(renderModal);
    runPendingEffects();
    tree = nodes(view);
    expect(activeManageTab(tree)).toBe("adjust");
    expect(scrollEl.scrollTop).toBe(260);
  });

  it("highlights the entire Linked games group row on focus instead of only the toggle sub-region", async () => {
    state.api.getAllGameAssociations.mockResolvedValue([
      { parentGameId: "1145350", parentGameName: "Hades II", childGameId: "3430092508", childGameName: "Hades II (Epic)", createdAt: null },
    ]);
    state.api.getAssociationCandidates.mockResolvedValue([
      { game: { id: "1145350", name: "Hades II" }, duration: 5400, devices: [] },
      { game: { id: "3430092508", name: "Hades II (Epic)" }, duration: 1800, devices: [] },
    ]);
    let tree = nodes(await renderWithEffects(() => AssociationsPage()));
    const collapsedCard = tree.find((node) => node.props["data-assoc-group"] === "1145350")!;
    expect(String(collapsedCard.props.className)).toContain("is-collapsed");
    expect(playtimeReportsCss).toContain("__assoc-card.is-collapsed.gpfocuswithin");
    expect(playtimeReportsCss).toContain("__assoc-card-header-row.gpfocuswithin");
    expect(playtimeReportsCss).not.toMatch(/__assoc-card-toggle\.gpfocus[\s\S]{0,120}background:\s*#3d4450/);

    press(tree.find((node) => node.props["data-assoc-group-toggle"] === "1145350")!);
    tree = nodes(renderOnce(() => AssociationsPage()));
    const expandedCard = tree.find((node) => node.props["data-assoc-group"] === "1145350")!;
    expect(String(expandedCard.props.className)).not.toContain("is-collapsed");
  });

  it("keeps the Manage session rows mounted while a save refresh reloads", async () => {
    const editable = { ...session, migrated: null };
    const pendingRefresh = Promise.withResolvers<{
      sessions: PlaytimeSession[];
      offset: number;
      limit: number;
      hasPrev: boolean;
      hasNext: boolean;
    }>();
    state.api.gameSessions
      .mockResolvedValueOnce({ sessions: [editable], offset: 0, limit: 50, hasPrev: false, hasNext: false })
      .mockImplementationOnce(() => pendingRefresh.promise);
    const onChanged = vi.fn();
    const renderModal = () => ManageGamePlaytimeModal({
      game,
      currentTotalSeconds: 3600,
      totalSessions: 1,
      displayTime: { showTimeInHours: true, showSeconds: false },
      localDeviceId: "local",
      onChanged,
    });
    let view = await showManageTab(renderModal, "sessions");
    press(activeManageContent(view).find((node) => node.props["data-manage-session-edit"] === "sess-1")!);
    await lastModal<{ onSaved: (replacedRemote: boolean) => Promise<void> }>().props.onSaved(false);

    // Render once so the save's refresh effect is queued, run it, then render mid-reload.
    renderOnce(renderModal);
    for (const { index, effect } of state.pendingEffects.splice(0)) state.effectCleanup[index] = effect() || undefined;
    expect(state.api.gameSessions).toHaveBeenCalledTimes(2);
    const midReload = nodes(renderOnce(renderModal));
    expect(activeManageContent(midReload).some((node) => node.type === "SteamSpinner")).toBe(false);
    expect(activeManageContent(midReload).some((node) => node.props["data-manage-session-edit"] === "sess-1")).toBe(true);

    pendingRefresh.resolve({ sessions: [editable], offset: 0, limit: 50, hasPrev: false, hasNext: false });
    view = nodes(await renderWithEffects(renderModal));
    expect(activeManageContent(view).some((node) => node.props["data-manage-session-edit"] === "sess-1")).toBe(true);
  });

  it("paginates game sessions, formats same-day end time as time-only, and labels local device as This device", async () => {
    state.api.gameSessions.mockResolvedValue({
      sessions: [
        session,
        { date: "2026-01-03T10:00:00", duration: 600, migrated: null, checksum: null, deviceId: "local-device-id" },
      ],
      offset: 0,
      limit: 50,
      total: 2,
      hasPrev: false,
      hasNext: true,
    });
    let tree = nodes(await renderWithEffects(() => GameActivityPage({ gameId: game.id })));
    expect(state.api.gameSessions).toHaveBeenCalledWith(game.id, expect.any(String), expect.any(String), "device", 0, 50);
    // Pinned header sits outside ScrollPanel; masked hero wash renders cleanly without opaque fade overlay
    const headerIndex = tree.findIndex((node) => String(node.props.className ?? "").includes("__header"));
    const scrollIndex = tree.findIndex((node) => node.type === "ScrollPanel");
    expect(headerIndex).toBeGreaterThan(-1);
    expect(scrollIndex).toBeGreaterThan(headerIndex);
    expect(tree.some((node) => String(node.props.className ?? "").includes("__hero-wash"))).toBe(true);
    expect(tree.some((node) => String(node.props.className ?? "").includes("__hero-wash-fade"))).toBe(false);
    // Session list is a column Focusable and every session row has onActivate so controller navigation focuses it
    expect(tree.some((node) => node.type === "Focusable" && node.props["flow-children"] === "column" && String(node.props.className ?? "").includes("__session-list"))).toBe(true);
    const sessionRowNodes = tree.filter((node) => node.type === "Focusable" && String(node.props.className ?? "").includes("__session-row"));
    expect(sessionRowNodes).toHaveLength(2);
    expect(sessionRowNodes.every((node) => typeof node.props.onActivate === "function" && typeof node.props.onClick === "function")).toBe(true);
    // Remote device shows a plain "Other device" label (never its raw ID) + manual tag; local device shows "This device"
    expect(tree.some((node) => String(node.props.className ?? "").includes("__meta-item") && JSON.stringify(node.props.children).includes("playtimeScreens.otherDevice"))).toBe(true);
    expect(tree.some((node) => [node.props.children].flat().some((child) => typeof child === "string" && child.includes("12345678")))).toBe(false);
    expect(tree.some((node) => String(node.props.className ?? "").includes("__tag-manual") && node.props.children === "playtimeScreens.manual")).toBe(true);
    expect(tree.some((node) => String(node.props.className ?? "").includes("__meta-item") && JSON.stringify(node.props.children).includes("playtimeScreens.thisDevice"))).toBe(true);
    // Saturday 2026-01-03 receives weekend date-tile tint; Friday 2026-01-02 does not
    const dateTiles = tree.filter((node) => String(node.props.className ?? "").includes("__date-tile") && !String(node.props.className ?? "").includes("__date-tile-"));
    expect(dateTiles.map((tile) => String(tile.props.className).includes("is-weekend"))).toEqual([false, true]);
    // Same-day session does not repeat the date twice in its range label
    const sameDayRange = tree.find((node) => String(node.props.className ?? "").includes("__session-range") && String(node.props.children ?? "").includes("–"))!;
    const [startPart, endPart] = String(sameDayRange.props.children).split(" – ");
    expect(startPart).toContain("26");
    expect(endPart).not.toContain("26");
    // Game title in pinned header and All Time KPI rendered cleanly
    expect(tree.some((node) => String(node.props.className ?? "").includes("__activity-title") && node.props.children === game.name)).toBe(true);
    expect(tree.some((node) => String(node.props.className ?? "").includes("__kpi-value") && node.props.children === "2 h")).toBe(true);
    // Session pager uses native SteamOS PeriodPager (row flow, standard DialogButtons without __action-btn shrink, centered range)
    expect(tree.some((node) => node.type === "Focusable" && node.props["flow-children"] === "row" && (node.props.style as Record<string, unknown> | undefined)?.display === "flex")).toBe(true);
    expect(tree.some((node) => node.type === "div" && node.props.children === "1–2 / 2" && (node.props.style as Record<string, unknown> | undefined)?.textAlign === "center")).toBe(true);
    const next = tree.find((node) => node.type === "DialogButton" && node.props.children === "playtimeScreens.next")!;
    expect(next.props.className).toBeUndefined();
    (next.props.onClick as () => void)();
    tree = nodes(await renderWithEffects(() => GameActivityPage({ gameId: game.id })));
    expect(state.api.gameSessions).toHaveBeenLastCalledWith(game.id, expect.any(String), expect.any(String), "device", 50, 50);
    expect(state.api.dailyStatisticsForPeriod).toHaveBeenCalledOnce();
  });
  it("hides the previous scope's totals while a scope loads and reuses a loaded scope", async () => {
    const render = () => GameActivityPage({ gameId: game.id });
    const kpiStrip = (tree: TestElement[]) => tree.find((node) => String(node.props.className ?? "").endsWith("__kpi-strip"))!;
    // KPI order: period total, All Time, sessions, average.
    const allTimeValue = (tree: TestElement[]) => tree.filter((node) => String(node.props.className ?? "").endsWith("__kpi-value"))[1]!;
    const hasSpinner = (tree: TestElement[]) => tree.some((node) => node.type === "SteamSpinner");
    let tree = nodes(await renderWithEffects(render));
    expect(hasSpinner(tree)).toBe(false);
    expect(allTimeValue(tree).props.children).toBe("2 h");

    // Slow library-wide totals: the chart and sessions show, only the All Time value waits.
    state.snapshot.scope = "all";
    state.api.perGameOverallStatistics.mockReturnValueOnce(new Promise(() => undefined));
    tree = nodes(await renderWithEffects(render));
    expect(hasSpinner(tree)).toBe(false);
    expect(kpiStrip(tree).props.style).toBeUndefined();
    expect(allTimeValue(tree).props.style).toEqual({ visibility: "hidden" });

    // A scope already loaded returns without new requests.
    const requests = [state.api.perGameOverallStatistics, state.api.dailyStatisticsForPeriod, state.api.gameSessions];
    const before = requests.map((mock) => mock.mock.calls.length);
    state.snapshot.scope = "device";
    tree = nodes(await renderWithEffects(render));
    expect(requests.map((mock) => mock.mock.calls.length)).toEqual(before);
    expect(hasSpinner(tree)).toBe(false);
    expect(allTimeValue(tree).props.style).toBeUndefined();
    expect(allTimeValue(tree).props.children).toBe("2 h");

    // Slow per-game data for a new account: the previous chart, sessions and totals are never shown.
    state.snapshot.currentUser = "other-user";
    state.api.dailyStatisticsForPeriod.mockReturnValueOnce(new Promise(() => undefined));
    tree = nodes(await renderWithEffects(render));
    expect(hasSpinner(tree)).toBe(true);
    expect(kpiStrip(tree).props.style).toEqual({ visibility: "hidden" });
  });
  it("resets session paging on scope changes and formats negative and invalid sessions safely", async () => {
    state.api.gameSessions.mockResolvedValue({
      sessions: [
        { ...session, date: "2026-01-02T10:00:00", duration: -60 },
        { ...session, date: "invalid-date", duration: 30 },
      ],
      offset: 0,
      limit: 50,
      hasPrev: true,
      hasNext: false,
    });
    let tree = nodes(await renderWithEffects(() => GameActivityPage({ gameId: game.id })));
    expect(tree.some((node) => String(node.props.className ?? "").includes("__session-duration") && String(node.props.className ?? "").includes("is-negative") && String(node.props.children).includes("−"))).toBe(true);
    expect(tree.some((node) => String(node.props.className ?? "").includes("__session-range") && node.props.children === "invalid-date")).toBe(true);
    const allDevicesPill = tree.find((node) => node.type === "Focusable" && node.props["data-activity-scope"] === "all")!;
    (allDevicesPill.props.onActivate as () => void)();
    expect(state.controller.setScope).toHaveBeenCalledWith("all");
    state.snapshot.scope = "all";
    tree = nodes(await renderWithEffects(() => GameActivityPage({ gameId: game.id })));
    expect(state.api.gameSessions).toHaveBeenLastCalledWith(game.id, expect.any(String), expect.any(String), "all", 0, 50);
  });

  it("filters sessions by clicking a month bar, supports clearing the month chip, and sorts sessions via the SteamOS menu", async () => {
    const janSession = { date: "2026-01-02T10:00:00", duration: 600, migrated: null, checksum: null, deviceId: "local-device-id" };
    const octSession = { date: "2026-10-18T14:00:00", duration: 3600, migrated: null, checksum: null, deviceId: "peer-device-99" };
    state.snapshot.scope = "all";
    state.api.dailyStatisticsForPeriod.mockResolvedValue({
      data: [
        { date: "2026-01-02", games: [{ game, totalTime: 600, sessions: [janSession], lastSession: janSession }], total: 600 },
        { date: "2026-10-18", games: [{ game, totalTime: 3600, sessions: [octSession], lastSession: octSession }], total: 3600 },
      ],
      hasPrev: false,
      hasNext: false,
    });
    state.api.gameSessions.mockResolvedValue({
      sessions: [octSession, janSession],
      offset: 0,
      limit: 50,
      total: 2,
      hasPrev: false,
      hasNext: false,
    });

    let tree = nodes(await renderWithEffects(() => GameActivityPage({ gameId: game.id })));
    // All 12 months render in the monthly bar chart
    const monthCols = tree.filter((node) => node.type === "Focusable" && node.props["data-activity-month"] !== undefined);
    expect(monthCols).toHaveLength(12);
    // Multi-device All scope shows Playtime by Device share bar + multi-device badge
    expect(tree.some((node) => String(node.props.className ?? "").includes("__activity-badge--merged"))).toBe(true);
    expect(tree.some((node) => String(node.props.className ?? "").includes("__usage-eyebrow") && JSON.stringify(node.props.children).includes("playtimeScreens.playtimeByDevice"))).toBe(true);

    // Clicking October (month index 9) scopes gameSessions to October 1..31 and shows the clearable chip
    const octCol = monthCols.find((node) => node.props["data-activity-month"] === 9)!;
    (octCol.props.onActivate as () => void)();
    tree = nodes(await renderWithEffects(() => GameActivityPage({ gameId: game.id })));
    const year = new Date().getFullYear();
    expect(state.api.gameSessions).toHaveBeenLastCalledWith(game.id, `${year}-10-01`, `${year}-10-31`, "all", 0, 50);
    const clearChip = tree.find((node) => node.type === "DialogButton" && node.props["data-activity-action"] === "clear-month")!;
    expect(clearChip).toBeDefined();

    // Clearing the chip returns to the full-year list already loaded, without a new request
    const sessionCalls = state.api.gameSessions.mock.calls.length;
    (clearChip.props.onClick as () => void)();
    tree = nodes(await renderWithEffects(() => GameActivityPage({ gameId: game.id })));
    expect(state.api.gameSessions).toHaveBeenCalledTimes(sessionCalls);
    expect(tree.some((node) => node.type === "DialogButton" && node.props["data-activity-action"] === "clear-month")).toBe(false);

    // Opening the sort menu and picking "oldest" passes sort="oldest" and reorders rows oldest-first
    const sortBtn = tree.find((node) => node.type === "DialogButton" && node.props["data-activity-action"] === "sort")!;
    (sortBtn.props.onClick as (event: { currentTarget: unknown }) => void)({ currentTarget: null });
    expect(state.ui.showContextMenu).toHaveBeenCalledOnce();
    const menuTree = nodes(lastCall(state.ui.showContextMenu.mock.calls)[0] as React.ReactElement);
    const oldestItem = menuTree.find((node) => node.type === "MenuItem" && String(node.props.children).includes("playtimeScreens.sessionSortOldest"))!;
    (oldestItem.props.onSelected as () => void)();
    tree = nodes(await renderWithEffects(() => GameActivityPage({ gameId: game.id })));
    expect(state.api.gameSessions).toHaveBeenLastCalledWith(game.id, `${year}-01-01`, `${year}-12-31`, "all", 0, 50, "oldest");
    const durations = tree
      .filter((node) => String(node.props.className ?? "").includes("__session-duration"))
      .map((node) => node.props.children);
    expect(durations).toEqual(["10 min", "1 h"]);
  });

  it("opens ManageGamePlaytimeModal from a game row, switches native tabs, keeps the draft, and applies it", async () => {
    const pageTree = nodes(await renderWithEffects(() => ManualAdjustPage()));
    const gameRow = reportGameRows(pageTree)[0]!;
    (gameRow.props.onActivate as () => void)();
    expect(state.ui.showModal).toHaveBeenCalledOnce();
    const modalEl = lastCall(state.ui.showModal.mock.calls)[0] as React.ReactElement<Record<string, unknown>>;

    // Render ManageGamePlaytimeModal in isolated hook state
    state.hookCursor = 0;
    state.states = [];
    state.memoValues = [];
    state.memoDeps = [];
    state.effectDeps = [];
    state.effectCleanup = [];
    state.pendingEffects = [];
    const closeModal = vi.fn();
    const onChanged = vi.fn();
    const modalProps = modalEl.props as Parameters<typeof ManageGamePlaytimeModal>[0];
    const renderModal = () => ManageGamePlaytimeModal({ ...modalProps, closeModal, onChanged });

    let modalTree = nodes(await renderWithEffects(renderModal));
    expect(modalTree.some((node) => node.type === "DialogHeader" && node.props.children === game.name)).toBe(true);
    // Avoids Steam's full-screen <Tabs> (which slides content off-screen inside a centered modal and nests scrolls).
    expect(modalTree.some((node) => node.type === "Tabs")).toBe(false);
    expect(modalTree.filter((node) => node.type === "ScrollPanel")).toHaveLength(1);
    const scrollPanelNode = modalTree.find((node) => node.type === "ScrollPanel")!;
    expect(nodes(scrollPanelNode).some((node) => node.type === "DialogFooter")).toBe(false);
    expect(manageTabIds(modalTree)).toEqual(["adjust", "sessions"]);
    expect(activeManageTab(modalTree)).toBe("adjust");
    // Adjust total uses SteamOS Settings sections, ToggleField for exact time, ButtonItem for reset,
    // and a pinned DialogFooter with DialogButtonPrimary for Apply adjustment.
    const adjustContent = activeManageContent(modalTree);
    expect(adjustContent.some((node) => node.type === "DialogControlsSection")).toBe(true);
    expect(adjustContent.some((node) => node.type === "ToggleField" && node.props["data-adjust-action"] === "toggle-exact")).toBe(true);
    const resetItem = adjustContent.find((node) => node.type === "ButtonItem" && node.props["data-adjust-action"] === "reset")!;
    expect(resetItem).toBeDefined();
    expect(resetItem.props.disabled).toBe(true);
    expect(adjustContent.some((node) => node.type === "DialogFooter")).toBe(true);
    // Apply stays disabled until the draft total differs from the recorded total.
    const initialApply = manageApplyButton(modalTree);
    expect(initialApply.type).toBe("DialogButtonPrimary");
    expect(initialApply.props.disabled).toBe(true);

    // Two -15m nudges turn 2h (7200s) into 1h 30m (5400s).
    const minus15 = adjustContent.find((node) => node.props["data-adjust-nudge"] === -15)!;
    press(minus15);
    press(minus15);
    modalTree = nodes(renderOnce(renderModal));
    expect(manageApplyButton(modalTree).props.disabled).toBe(false);
    expect(activeManageContent(modalTree).find((node) => node.type === "ButtonItem" && node.props["data-adjust-action"] === "reset")?.props.disabled).toBe(false);

    // Pressing R1 switches directly to Sessions without sliding off-screen; the draft survives the round trip.
    const modalFocusable = modalTree.find((node) => node.type === "Focusable" && typeof node.props.onButtonDown === "function")!;
    const bumperPrevent = vi.fn();
    (modalFocusable.props.onButtonDown as (event: ButtonDownEvent) => void)({
      detail: { button: state.gamepadButton.BUMPER_RIGHT },
      preventDefault: bumperPrevent,
    });
    expect(bumperPrevent).toHaveBeenCalledOnce();
    modalTree = nodes(await renderWithEffects(renderModal));
    expect(activeManageTab(modalTree)).toBe("sessions");
    expect(state.api.gameSessions).toHaveBeenCalledWith(game.id, null, null, "all", 0, 50, "newest");
    const sessionsContent = activeManageContent(modalTree);
    expect(sessionsContent.some((node) => node.props["data-adjust-action"] === "apply")).toBe(false);
    const sessionsFooter = sessionsContent.find((node) => node.type === "DialogFooter")!;
    expect(sessionsFooter).toBeDefined();
    expect(nodes(sessionsFooter).filter((node) => node.type === "DialogButton").map((node) => node.props.children)).toEqual([
      "playtimeScreens.closeAction",
    ]);
    expect(sessionsContent.some((node) => node.type === "ButtonItem" && node.props["data-adjust-action"] === "delete-game")).toBe(true);
    expect(sessionsContent.some((node) => node.type === "ButtonItem" && node.props["data-manage-action"] === "cleanup-game")).toBe(true);

    modalTree = await showManageTab(renderModal, "adjust");
    expect(activeManageTab(modalTree)).toBe("adjust");
    expect(activeManageContent(modalTree).some((node) => node.props.children === "playtimeScreens.closeAction")).toBe(false);
    const apply = manageApplyButton(modalTree);
    expect(apply.props.disabled).toBe(false);
    press(apply);
    await Promise.resolve();
    await Promise.resolve();
    expect(state.api.applyManualTimeCorrection).toHaveBeenCalledWith([{ game, time: 5400 }]);
    expect(state.controller.refreshOverview).toHaveBeenCalledOnce();
    expect(closeModal).toHaveBeenCalledOnce();
    expect(onChanged).toHaveBeenCalledWith("playtimeScreens.adjustmentSaved");
  });

  it("keeps whole seconds when a nudge moves a total that displays as whole minutes", async () => {
    const renderModal = () => ManageGamePlaytimeModal({
      game,
      currentTotalSeconds: 91,
      totalSessions: 1,
      displayTime: { showTimeInHours: true, showSeconds: false },
      localDeviceId: "local",
      onChanged: vi.fn(),
    });
    let tree = nodes(renderOnce(renderModal));
    // 91 s displays as 2 min; opening the modal alone must not enable Apply.
    expect(manageApplyButton(tree).props.disabled).toBe(true);

    press(activeManageContent(tree).find((node) => node.props["data-adjust-nudge"] === 5)!);
    tree = nodes(renderOnce(renderModal));
    expect(manageApplyButton(tree).props.disabled).toBe(false);
    press(manageApplyButton(tree));
    await Promise.resolve();
    await Promise.resolve();
    expect(state.api.applyManualTimeCorrection).toHaveBeenCalledWith([{ game, time: 391 }]);
  });

  it("saves a session's exact seconds when only its start time changes", async () => {
    const exact = { ...session, duration: 3625 };
    const renderEditor = () => SessionEditModal({
      gameName: game.name,
      session: exact,
      isRemote: false,
      displayTime: { showTimeInHours: true, showSeconds: false },
      onSaved: vi.fn(),
      onDeleted: vi.fn(),
      closeModal: vi.fn(),
    });
    let tree = nodes(renderOnce(renderEditor));
    const startTime = tree.find((node) => node.type === "TextField" && node.props.label === "playtimeScreens.sessionStartTimeLabel")!;
    (startTime.props.onChange as (event: { currentTarget: { value: string } }) => void)({ currentTarget: { value: "11:00" } });
    tree = nodes(renderOnce(renderEditor));
    (tree.find((node) => node.type === "ConfirmModal")!.props.onOK as () => void)();
    await Promise.resolve();
    expect(state.api.updateSession).toHaveBeenCalledWith({
      session_id: "sess-1",
      date_time: "2026-01-02T11:00:00",
      duration: 3625,
    });
  });

  it("loads older sessions in the Manage window beyond the first page without parking focus on Delete", async () => {
    const older = { ...session, sessionId: "sess-older", date: "2025-06-01T10:00:00", migrated: null };
    state.api.gameSessions
      .mockResolvedValueOnce({ sessions: [session], offset: 0, limit: 50, hasPrev: false, hasNext: true })
      .mockResolvedValueOnce({ sessions: [session, older], offset: 0, limit: 51, hasPrev: false, hasNext: false });
    const renderModal = () => ManageGamePlaytimeModal({
      game,
      currentTotalSeconds: 3600,
      totalSessions: 2,
      displayTime: { showTimeInHours: true, showSeconds: false },
      localDeviceId: "local",
      onChanged: vi.fn(),
    });
    let tree = await showManageTab(renderModal, "sessions");
    // The manual-only first page has no edit buttons, so focus parks on the close action instead.
    const closeButton = { id: "close" };
    const host = tree.find((node) => typeof node.props.ref === "object" && node.props.ref !== null)!;
    // The ref is the injected fake root; the test owns its shape.
    const modalRoot = host.props.ref as { current: unknown };
    modalRoot.current = {
      querySelectorAll: () => [],
      querySelector: (selector: string) => (selector === '[data-manage-action="close"]' ? closeButton : null),
    };
    const loadMore = activeManageContent(tree).find((node) => node.props["data-manage-action"] === "load-more-sessions")!;
    press(loadMore);
    expect(state.nativeFocus.takeNativeFocus).toHaveBeenCalledWith(closeButton);
    tree = nodes(await renderWithEffects(renderModal));
    // Re-reads from the newest session so sync changes cannot skip or repeat rows.
    expect(state.api.gameSessions).toHaveBeenLastCalledWith(game.id, null, null, "all", 0, 51, "newest");
    const sessions = activeManageContent(tree);
    // Manual corrections can only be deleted; recorded sessions are edited (their delete lives in the editor).
    expect(sessions.filter((node) => node.props["data-manage-session-delete"]).map((node) => node.props["data-manage-session-delete"]))
      .toEqual(["sess-1"]);
    expect(sessions.filter((node) => node.props["data-manage-session-edit"]).map((node) => node.props["data-manage-session-edit"]))
      .toEqual(["sess-older"]);
    expect(sessions.some((node) => node.props["data-manage-action"] === "load-more-sessions")).toBe(false);
  });

  it("opens the session editor for recorded sessions and offers deletion only on manual corrections", async () => {
    const editable = { ...session, sessionId: "sess-recorded", migrated: null };
    state.api.gameSessions.mockResolvedValue({ sessions: [editable, session], offset: 0, limit: 50, total: 2, hasPrev: false, hasNext: false });
    const renderModal = () => ManageGamePlaytimeModal({
      game,
      currentTotalSeconds: 3600,
      totalSessions: 2,
      displayTime: { showTimeInHours: true, showSeconds: false },
      localDeviceId: "local",
      onChanged: vi.fn(),
    });
    let tree = await showManageTab(renderModal, "sessions");
    let sessions = activeManageContent(tree);
    expect(sessions.some((node) => node.props["data-manage-session-delete"] === editable.sessionId)).toBe(false);
    expect(sessions.some((node) => node.props["data-manage-session-edit"] === session.sessionId)).toBe(false);
    const editRow = sessions.find((node) => node.props["data-manage-session-edit"] === editable.sessionId)!;
    const deleteRow = sessions.find((node) => node.props["data-manage-session-delete"] === session.sessionId)!;
    // Session rows are Focusable SteamOS Field-style rows with action-specific footer hints (not padded DialogButton slabs).
    expect(editRow.type).toBe("Focusable");
    expect(editRow.props.onOKActionDescription).toBe("playtimeScreens.editSessionTitle");
    expect(deleteRow.type).toBe("Focusable");
    expect(deleteRow.props.onOKActionDescription).toBe("playtimeScreens.deleteCorrectionAction");
    press(editRow);
    const editor = lastModal<{ session: PlaytimeSession }>();
    expect(editor.type).toBe(SessionEditModal);
    expect(editor.props.session.sessionId).toBe(editable.sessionId);

    // Manual corrections skip the editor and go straight to the cancel-first confirmation.
    state.ui.showModal.mockClear();
    tree = nodes(renderOnce(renderModal));
    sessions = activeManageContent(tree);
    press(sessions.find((node) => node.props["data-manage-session-delete"] === session.sessionId)!);
    expect(lastModal<ConfirmProps>().props.bDestructiveWarning).toBe(true);
    expect(state.api.deleteSession).not.toHaveBeenCalled();
  });

  it("shows exact seconds and a short-session badge for sub-minute sessions even when showSeconds is off", async () => {
    const shortSession = { ...session, sessionId: "sess-short", duration: 9, migrated: null };
    state.api.gameSessions.mockResolvedValue({ sessions: [shortSession], offset: 0, limit: 50, total: 1, hasPrev: false, hasNext: false });
    const renderModal = () => ManageGamePlaytimeModal({
      game,
      currentTotalSeconds: 9,
      totalSessions: 1,
      displayTime: { showTimeInHours: true, showSeconds: false },
      localDeviceId: "local",
      onChanged: vi.fn(),
    });
    const tree = await showManageTab(renderModal, "sessions");
    const row = activeManageContent(tree).find((node) => node.props["data-manage-session-edit"] === "sess-short")!;
    const rowText = JSON.stringify(nodes(row));
    expect(rowText).toContain("9 s");
    expect(rowText).toContain("playtimeScreens.shortSessionTag");
  });

  it("tags zero-second non-manual sessions as short without tagging manual or negative rows", async () => {
    const zero = { sessionId: "sess-zero", date: "2026-01-02T10:00:00", duration: 0, migrated: null, checksum: null, deviceId: "local" };
    const manual = { sessionId: "sess-manual", date: "2026-01-02T11:00:00", duration: 30, migrated: "manually-changed", checksum: null, deviceId: "local" };
    const negative = { sessionId: "sess-negative", date: "2026-01-02T12:00:00", duration: -30, migrated: null, checksum: null, deviceId: "local" };
    state.api.gameSessions.mockResolvedValue({ sessions: [zero, manual, negative], offset: 0, limit: 50, total: 3, hasPrev: false, hasNext: false });
    const renderModal = () => ManageGamePlaytimeModal({
      game,
      currentTotalSeconds: 0,
      totalSessions: 3,
      displayTime: { showTimeInHours: true, showSeconds: false },
      localDeviceId: "local",
      onChanged: vi.fn(),
    });
    const tree = await showManageTab(renderModal, "sessions");
    const content = activeManageContent(tree);
    const zeroRow = content.find((node) => node.props["data-manage-session-edit"] === "sess-zero")!;
    expect(JSON.stringify(nodes(zeroRow))).toContain("playtimeScreens.shortSessionTag");
    const manualRow = content.find((node) => node.props["data-manage-session-delete"] === "sess-manual")!;
    expect(JSON.stringify(nodes(manualRow))).not.toContain("playtimeScreens.shortSessionTag");
    expect(JSON.stringify(nodes(manualRow))).toContain("playtimeScreens.manual");
    const negativeRow = content.find((node) => node.props["data-manage-session-edit"] === "sess-negative")!;
    expect(JSON.stringify(nodes(negativeRow))).not.toContain("playtimeScreens.shortSessionTag");
  });

  it("keeps advancing past the backend's one-page limit even when synced newer rows repeat shown ones", () => {
    expect(olderSessionsRequest(4950, 4950)).toEqual({ offset: 0, limit: 5000, replace: true });
    // 5000 shown; sync inserted 50 newer rows, so OFFSET 5000 returns 50 rows already shown.
    const first = olderSessionsRequest(5000, 5000);
    expect(first).toEqual({ offset: 5000, limit: 50, replace: false });
    const shown = Array.from({ length: 5000 }, (_, index) => ({ ...session, sessionId: `s${index}` }));
    const repeated = shown.slice(4950);
    expect(appendUnseenSessions(shown, repeated)).toHaveLength(5000);
    // The read position still moves past those rows, so the next click reads further back.
    expect(olderSessionsRequest(5000, first.offset + repeated.length).offset).toBe(5050);
    const older = [{ ...session, sessionId: "b" }, { ...session, sessionId: "c" }];
    expect(appendUnseenSessions(shown.slice(0, 2), older).map((item) => item.sessionId)).toEqual(["s0", "s1", "b", "c"]);
  });

  it("uses report-style game rows and a report-style Filter modal with active filter chips on ManualAdjustPage", async () => {
    const render = () => ManualAdjustPage();
    let tree = nodes(await renderWithEffects(render));
    // Report-style list header: no inline TextField or Clear search button at the top.
    expect(tree.some((node) => node.type === "TextField")).toBe(false);
    expect(tree.some((node) => node.props["data-manage-action"] === "clear-search")).toBe(false);
    // Game rows use the shared report-style row with bar/share metadata.
    const initialRows = reportGameRows(tree);
    expect(initialRows).toHaveLength(1);
    expect(String(initialRows[0]!.props.className ?? "")).toContain("__game-row");
    const rowNodes = nodes(initialRows[0]!);
    expect(rowNodes.some((node) => String(node.props.className ?? "").includes("__row-bar-fill"))).toBe(true);
    expect(rowNodes.some((node) => String(node.props.className ?? "").includes("__row-share") && node.props.children === "playtimeScreens.allTimeShare")).toBe(true);

    // Pressing the Filter button opens ReportsFilterModal without the scope dropdown.
    const filterBtn = tree.find((node) => node.props["data-manage-action"] === "filter")!;
    expect(filterBtn).toBeDefined();
    press(filterBtn);
    const filterModal = lastModal<{
      showScope?: boolean;
      onApply: (filter: { search: string; source: string; activity: string; minSeconds: number }, scope: string) => void;
    }>();
    expect(filterModal.props.showScope).toBe(false);
    filterModal.props.onApply({ search: "no-such-title", source: "all", activity: "any", minSeconds: 0 }, "all");
    tree = nodes(renderOnce(render));
    expect(reportGameRows(tree)).toHaveLength(0);
    const clearFilters = tree.find((node) => node.props["data-manage-action"] === "clear-filters")!;
    expect(clearFilters).toBeDefined();
    press(clearFilters);
    tree = nodes(renderOnce(render));
    expect(reportGameRows(tree)).toHaveLength(1);
    expect(tree.some((node) => node.props["data-manage-action"] === "clear-filters")).toBe(false);
  });

  it("focuses the first matching game (or Clear filters when empty) after applying or clearing filters on Manage and Reports", async () => {
    vi.useFakeTimers();
    try {
      const steamGame = { id: "1145350", name: "Hades II" };
      const nonSteamGame = { id: "2147483649", name: "Retro Shortcut" };
      state.api.fetchPlaytimeInformation.mockResolvedValue([]);
      state.api.perGameOverallStatistics.mockResolvedValue([
        { game: steamGame, totalTime: 7200, totalSessions: 3, lastSession: session },
        { game: nonSteamGame, totalTime: 3600, totalSessions: 1, lastSession: session },
      ]);
      const renderManage = () => ManualAdjustPage();
      let tree = nodes(await renderWithEffects(renderManage));
      const shell = tree.find((node) => node.type === "Focusable" && String(node.props.className).includes("GamepadDialogContent") && node.props.ref)!;
      const steamRowEl = { isConnected: true } as HTMLElement;
      const nonSteamRowEl = { isConnected: true } as HTMLElement;
      const clearBtnEl = { isConnected: true } as HTMLElement;
      (shell.props.ref as { current: unknown }).current = {
        ownerDocument: { defaultView: { closed: false, setTimeout, clearTimeout } },
        querySelector: (selector: string) => {
          if (selector === '[data-playtime-focus-key="playtime-manage-1145350"]') return steamRowEl;
          if (selector === '[data-playtime-focus-key="playtime-manage-2147483649"]') return nonSteamRowEl;
          if (selector === '[data-manage-action="clear-filters"]') return clearBtnEl;
          return null;
        },
      };
      vi.advanceTimersByTime(100);
      state.nativeFocus.takeNativeFocus.mockClear();

      // Apply Non-Steam filter -> focuses first matching game (Retro Shortcut), not a random row.
      press(tree.find((node) => node.props["data-manage-action"] === "filter")!);
      lastModal<{ onApply: (f: { search: string; source: string; activity: string; minSeconds: number }, s: string) => void }>()
        .props.onApply({ search: "", source: "nonSteam", activity: "any", minSeconds: 0 }, "all");
      tree = nodes(await renderWithEffects(renderManage));
      vi.advanceTimersByTime(100);
      expect(state.nativeFocus.takeNativeFocus).toHaveBeenLastCalledWith(nonSteamRowEl);

      // Apply filter with 0 matches -> focuses Clear filters chip.
      state.nativeFocus.takeNativeFocus.mockClear();
      press(tree.find((node) => node.props["data-manage-action"] === "filter")!);
      lastModal<{ onApply: (f: { search: string; source: string; activity: string; minSeconds: number }, s: string) => void }>()
        .props.onApply({ search: "no-match", source: "all", activity: "any", minSeconds: 0 }, "all");
      tree = nodes(await renderWithEffects(renderManage));
      vi.advanceTimersByTime(100);
      expect(state.nativeFocus.takeNativeFocus).toHaveBeenLastCalledWith(clearBtnEl);

      // Clear filters -> focuses first restored game (Hades II).
      state.nativeFocus.takeNativeFocus.mockClear();
      press(tree.find((node) => node.props["data-manage-action"] === "clear-filters")!);
      tree = nodes(await renderWithEffects(renderManage));
      vi.advanceTimersByTime(100);
      expect(state.nativeFocus.takeNativeFocus).toHaveBeenLastCalledWith(steamRowEl);

      // Same deterministic post-filter focus on ReportsPage.
      resetHooks();
      state.api.dailyStatisticsForPeriod.mockImplementation(async ({ start_date }: { start_date: string }) => ({
        data: [{
          date: start_date,
          games: [
            { game: steamGame, totalTime: 7200, sessions: [session], lastSession: session },
            { game: nonSteamGame, totalTime: 3600, sessions: [session], lastSession: session },
          ],
          total: 10800,
        }],
        hasPrev: false,
        hasNext: false,
      }));
      const renderReports = () => ReportsPage();
      let rTree = nodes(await renderWithEffects(renderReports));
      const rShell = rTree.find((node) => node.type === "Focusable" && String(node.props.className).includes("GamepadDialogContent") && node.props.ref)!;
      const firstReportRowEl = { isConnected: true } as HTMLElement;
      const reportClearBtnEl = { isConnected: true } as HTMLElement;
      let hasReportRow = true;
      (rShell.props.ref as { current: unknown }).current = {
        ownerDocument: { defaultView: { closed: false, setTimeout, clearTimeout } },
        querySelector: (selector: string) => {
          if (selector === "[data-reports-initial-focus]" && hasReportRow) return firstReportRowEl;
          if (selector === '[data-reports-action="clear-filters"]') return reportClearBtnEl;
          return null;
        },
        querySelectorAll: () => [],
      };
      state.nativeFocus.takeNativeFocus.mockClear();
      press(rTree.find((node) => node.props["data-reports-action"] === "filter")!);
      lastModal<{ onApply: (f: { search: string; source: string; activity: string; minSeconds: number }, s: string) => void }>()
        .props.onApply({ search: "", source: "nonSteam", activity: "any", minSeconds: 0 }, "all");
      rTree = nodes(await renderWithEffects(renderReports));
      vi.advanceTimersByTime(100);
      expect(state.nativeFocus.takeNativeFocus).toHaveBeenLastCalledWith(firstReportRowEl);

      // Empty filter on ReportsPage -> focuses Clear filters.
      hasReportRow = false;
      state.nativeFocus.takeNativeFocus.mockClear();
      press(rTree.find((node) => node.props["data-reports-action"] === "filter")!);
      lastModal<{ onApply: (f: { search: string; source: string; activity: string; minSeconds: number }, s: string) => void }>()
        .props.onApply({ search: "no-match", source: "all", activity: "any", minSeconds: 0 }, "all");
      rTree = nodes(await renderWithEffects(renderReports));
      vi.advanceTimersByTime(100);
      expect(state.nativeFocus.takeNativeFocus).toHaveBeenLastCalledWith(reportClearBtnEl);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not offer a zero-total editor for excluded dictionary games or a missing report row", async () => {
    const hidden = { id: "hidden", name: "Hidden game" };
    const ignored = { id: "ignored", name: "Ignored game" };
    state.api.getGamesDictionary.mockResolvedValue([hidden, ignored, game].map((game) => ({ game, files: [] })));
    state.api.perGameOverallStatistics.mockResolvedValue([]);
    const tree = nodes(await renderWithEffects(() => ManualAdjustPage({ initialGameId: hidden.id })));
    expect(state.ui.showModal).not.toHaveBeenCalled();
    expect(tree.some((node) => node.props["data-manage-action"] === "add-unplayed")).toBe(false);
  });

  it("searches beyond the initial library results and opens the selected game at zero", async () => {
    const unplayed = Array.from({ length: 60 }, (_, index) => ({ game: { id: `u${index}`, name: `Unplayed ${index}` }, totalTime: 0, lastPlayedDate: null }));
    state.api.fetchPlaytimeInformation.mockResolvedValue(unplayed);
    const tree = nodes(await renderWithEffects(() => ManualAdjustPage()));
    press(tree.find((node) => node.props["data-manage-action"] === "add-unplayed")!);
    const picker = lastModal();
    state.states = [];
    state.memoDeps = [];
    let results = nodes(renderOnce(() => picker));
    const input = results.find((node) => node.type === "TextField")!;
    (input.props.onChange as (event: { currentTarget: { value: string } }) => void)({ currentTarget: { value: "PLAYED 59" } });
    results = nodes(renderOnce(() => picker));
    const rows = results.filter((node) => node.props["data-library-game"]);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.type).toBe("Focusable");
    expect(JSON.stringify(nodes(rows[0]!))).toContain("Unplayed 59");
    expect(results.some((node) => node.type === "DialogFooter")).toBe(true);
    press(rows[0]!);
    expect(lastCall(state.ui.showModal.mock.calls)[0]).toMatchObject({ props: { game: unplayed[59]!.game, currentTotalSeconds: 0 } });
  });

  it("adds visible Steam games and shortcuts without reintroducing excluded games, tools or aliases", async () => {
    vi.stubGlobal("appStore", { allApps: [1, 2, 3, 4, 5, 6, 2147483650].map((appid) => ({
      appid, display_name: `Game ${appid}`, app_type: appid === 3 ? 4 : appid > 6 ? 1073741824 : 1,
      visible_in_game_list: appid !== 4,
    })) });
    try {
      state.api.getGamesDictionary.mockResolvedValue([{ game: { id: "1", name: "Hidden" }, files: [] }]);
      state.api.getAllTrackingConfigs.mockResolvedValue([{ gameId: "2", status: "ignore" }]);
      state.api.getAllGameAssociations.mockResolvedValue([{ parentGameId: game.id, childGameId: "5" }]);
      const tree = nodes(await renderWithEffects(() => ManualAdjustPage()));
      press(tree.find((node) => node.props["data-manage-action"] === "add-unplayed")!);
      const picker = lastModal<{ games: Array<{ id: string }> }>();
      expect(picker.props.games.map((game) => game.id).sort()).toEqual(["2147483650", "6"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("hides Add game when every library game is already tracked", async () => {
    const tree = nodes(await renderWithEffects(() => ManualAdjustPage()));
    expect(tree.some((node) => node.props["data-manage-action"] === "add-unplayed")).toBe(false);
  });

  it("sorts the Manage picker by most played by default and re-sorts by the chosen option", async () => {
    const zeta = { id: "7", name: "Zeta" };
    const alpha = { id: "8", name: "Alpha" };
    state.api.fetchPlaytimeInformation.mockResolvedValue([]);
    state.api.perGameOverallStatistics.mockResolvedValue([
      { game: alpha, totalTime: 3600, totalSessions: 1, lastSession: { ...session, date: "2026-01-02T10:00:00" } },
      { game: zeta, totalTime: 7200, totalSessions: 2, lastSession: { ...session, date: "2025-12-01T10:00:00" } },
    ]);
    let tree = nodes(await renderWithEffects(() => ManualAdjustPage()));
    expect(reportGameNames(tree)).toEqual(["Zeta", "Alpha"]);

    press(tree.find((node) => node.props["data-manage-action"] === "sort")!);
    const menu = nodes(lastCall(state.ui.showContextMenu.mock.calls)[0] as React.ReactElement);
    const mostPlayedItem = menu.find((node) => node.type === "MenuItem" && String(node.props.children).includes("playtimeSetup.sort_mostPlayed"))!;
    expect(mostPlayedItem.props.selected).toBe(true);
    (menu.find((node) => node.type === "MenuItem" && String(node.props.children).includes("playtimeSetup.sort_name"))!.props.onSelected as () => void)();
    tree = nodes(await renderWithEffects(() => ManualAdjustPage()));
    expect(reportGameNames(tree)).toEqual(["Alpha", "Zeta"]);
    // The picker's order is a view choice, not a persisted PlayTime setting.
    expect(state.controller.setSettings).not.toHaveBeenCalled();
  });

  it("requires confirmation before removing a tracking rule via mode menu or remove button", async () => {
    const tree = nodes(await renderWithEffects(() => TrackingStatusPage()));
    // Mode button opens a SteamOS Menu with Track normally (Remove rule) after a separator.
    const modeBtn = tree.find((node) => node.props["data-tracking-mode"] === game.id)!;
    press(modeBtn);
    expect(state.ui.showContextMenu).toHaveBeenCalledOnce();
    const menu = nodes(lastCall(state.ui.showContextMenu.mock.calls)[0] as React.ReactElement);
    expect(menu.some((node) => node.type === "MenuSeparator")).toBe(true);
    const resetItem = menu.find((node) => node.type === "MenuItem" && node.props["data-tracking-menu-status"] === "default")!;
    (resetItem.props.onSelected as () => void)();
    const modal = lastModal<ConfirmProps>();
    expect(modal.props.bDestructiveWarning).toBe(true);
    expect(modal.props.focusButton).toBe("secondary");
    expect(state.api.removeGameTrackingStatus).not.toHaveBeenCalled();
    modal.props.onOK();
    await Promise.resolve();
    expect(state.api.removeGameTrackingStatus).toHaveBeenCalledWith(game.id);
  });

  it("supports filtering and sorting tracking rule exceptions, direct remove, and bulk reset via More menu", async () => {
    const alpha = { id: "10", name: "Alpha" };
    const beta = { id: "20", name: "Beta" };
    const gamma = { id: "30", name: "Gamma" };
    state.api.getGamesDictionary.mockResolvedValue([
      { game: alpha, files: [] },
      { game: beta, files: [] },
      { game: gamma, files: [] },
    ]);
    state.api.trackingGameTotals.mockResolvedValue([
      { gameId: alpha.id, totalTime: 600 },
      { gameId: beta.id, totalTime: 7200 },
      { gameId: gamma.id, totalTime: 0 },
    ]);
    state.api.getAllTrackingConfigs.mockResolvedValue([
      { gameId: alpha.id, gameName: alpha.name, status: "pause" },
      { gameId: beta.id, gameName: beta.name, status: "ignore" },
      { gameId: gamma.id, gameName: gamma.name, status: "hidden" },
    ]);

    let tree = nodes(await renderWithEffects(() => TrackingStatusPage()));
    const ruleIds = (items: TestElement[]) => items
      .filter((node) => typeof node.props["data-tracking-rule"] === "string")
      .map((node) => node.props["data-tracking-rule"]);

    // Default sort: alphabetical by game name.
    expect(ruleIds(tree)).toEqual(["10", "20", "30"]);

    // Filter to Ignored only via the Filter SteamOS menu.
    press(tree.find((node) => node.props["data-tracking-action"] === "filter")!);
    let filterMenu = nodes(lastCall(state.ui.showContextMenu.mock.calls)[0] as React.ReactElement);
    (filterMenu.find((node) => node.type === "MenuItem" && node.props["data-tracking-filter"] === "ignore")!.props.onSelected as () => void)();
    tree = nodes(await renderWithEffects(() => TrackingStatusPage()));
    expect(ruleIds(tree)).toEqual(["20"]);

    // Reset filter to All, then sort by Most played.
    press(tree.find((node) => node.props["data-tracking-action"] === "filter")!);
    filterMenu = nodes(lastCall(state.ui.showContextMenu.mock.calls)[0] as React.ReactElement);
    (filterMenu.find((node) => node.type === "MenuItem" && node.props["data-tracking-filter"] === "all")!.props.onSelected as () => void)();
    tree = nodes(await renderWithEffects(() => TrackingStatusPage()));
    press(tree.find((node) => node.props["data-tracking-action"] === "sort")!);
    const sortMenu = nodes(lastCall(state.ui.showContextMenu.mock.calls)[0] as React.ReactElement);
    (sortMenu.find((node) => node.type === "MenuItem" && node.props["data-tracking-sort"] === "playtime")!.props.onSelected as () => void)();
    tree = nodes(await renderWithEffects(() => TrackingStatusPage()));
    expect(ruleIds(tree)).toEqual(["20", "10", "30"]);

    // Direct remove button opens ConfirmModal for that game.
    press(tree.find((node) => node.props["data-tracking-remove"] === "20")!);
    const removeModal = lastModal<ConfirmProps>();
    expect(removeModal.props.bDestructiveWarning).toBe(true);
    expect(removeModal.props.focusButton).toBe("secondary");

    // Menu button (•••) opens More actions menu with destructive Reset all rules.
    const shell = tree.find((node) => node.type === "Focusable" && typeof node.props.onMenuButton === "function")!;
    (shell.props.onMenuButton as (event?: { currentTarget?: unknown }) => void)({});
    const moreMenu = nodes(lastCall(state.ui.showContextMenu.mock.calls)[0] as React.ReactElement);
    const resetAllItem = moreMenu.find((node) => node.type === "MenuItem" && node.props["data-tracking-more"] === "resetAll")!;
    expect(resetAllItem.props.tone).toBe("destructive");
    (resetAllItem.props.onSelected as () => void)();
    const resetModal = lastModal<ConfirmProps>();
    expect(resetModal.props.bDestructiveWarning).toBe(true);
    expect(resetModal.props.focusButton).toBe("secondary");
    resetModal.props.onOK();
    await Promise.resolve();
    await Promise.resolve();
    expect(state.api.removeGameTrackingStatus).toHaveBeenCalledWith("10");
    expect(state.api.removeGameTrackingStatus).toHaveBeenCalledWith("20");
    expect(state.api.removeGameTrackingStatus).toHaveBeenCalledWith("30");
  });

  it("shows and sorts tracking rule playtime from trackingGameTotals for hidden, ignored and linked member games", async () => {
    const hiddenGame = { id: "hidden", name: "Hidden Game" };
    const ignoredGame = { id: "ignored", name: "Ignored Game" };
    const linkedChild = { id: "linked-child", name: "Linked Child" };
    state.api.getGamesDictionary.mockResolvedValue([hiddenGame, ignoredGame, linkedChild].map((entry) => ({ game: entry, files: [] })));
    state.api.getAllTrackingConfigs.mockResolvedValue([
      { gameId: hiddenGame.id, gameName: hiddenGame.name, status: "hidden" },
      { gameId: ignoredGame.id, gameName: ignoredGame.name, status: "ignore" },
      { gameId: linkedChild.id, gameName: linkedChild.name, status: "pause" },
    ]);
    state.api.trackingGameTotals.mockResolvedValue([
      { gameId: hiddenGame.id, totalTime: 300 },
      { gameId: ignoredGame.id, totalTime: 420 },
      { gameId: linkedChild.id, totalTime: 2040 },
    ]);
    let tree = nodes(await renderWithEffects(() => TrackingStatusPage()));
    expect(state.api.trackingGameTotals).toHaveBeenCalledOnce();
    // Linked members and hidden/ignored rules still receive real totals instead of stats that hide them.
    const descText = (gameId: string) => nodes(tree.find((node) => node.props["data-tracking-rule"] === gameId)!)
      .find((node) => String(node.props.className ?? "").includes("__tracking-row-desc"))?.props.children;
    expect(descText(hiddenGame.id)).toBe("playtimeScreens.trackingRowHiddenWithTime · playtimeScreens.filterSourceNonSteam");
    expect(descText(ignoredGame.id)).toBe("playtimeScreens.trackingRowIgnoreWithTime · playtimeScreens.filterSourceNonSteam");
    expect(descText(linkedChild.id)).toBe("playtimeScreens.trackingRowPauseWithTime · playtimeScreens.filterSourceNonSteam");
    expect(state.tCalls.find((call) => call.key === "playtimeScreens.trackingRowHiddenWithTime")!.options).toEqual({ duration: "5 min" });
    expect(state.tCalls.find((call) => call.key === "playtimeScreens.trackingRowIgnoreWithTime")!.options).toEqual({ duration: "7 min" });
    expect(state.tCalls.find((call) => call.key === "playtimeScreens.trackingRowPauseWithTime")!.options).toEqual({ duration: "34 min" });

    // Playtime sort orders by those totals.
    press(tree.find((node) => node.props["data-tracking-action"] === "sort")!);
    const sortMenu = nodes(lastCall(state.ui.showContextMenu.mock.calls)[0] as React.ReactElement);
    (sortMenu.find((node) => node.type === "MenuItem" && node.props["data-tracking-sort"] === "playtime")!.props.onSelected as () => void)();
    tree = nodes(await renderWithEffects(() => TrackingStatusPage()));
    const ruleIds = tree
      .filter((node) => typeof node.props["data-tracking-rule"] === "string")
      .map((node) => node.props["data-tracking-rule"]);
    expect(ruleIds).toEqual(["linked-child", "ignored", "hidden"]);
  });

  it("applies a pending AddRule cover reply after the picker filter changes", async () => {
    const firstGame = { id: "3000000001", name: "Heroic One" };
    const secondGame = { id: "3000000002", name: "Heroic Two" };
    state.api.getAllTrackingConfigs.mockResolvedValue([]);
    state.api.getGamesDictionary.mockResolvedValue([firstGame, secondGame].map((entry) => ({ game: entry, files: [] })));
    const pendingCovers = Promise.withResolvers<{ covers: Record<string, string> }>();
    state.api.resolveCovers.mockImplementationOnce(() => pendingCovers.promise);
    const pageTree = nodes(await renderWithEffects(() => TrackingStatusPage()));
    const addRule = pageTree.find((node) => node.type === "ButtonItem" && node.props.label === "playtimeScreens.addGameRule")!;
    (addRule.props.onClick as () => void)();
    const trackingModal = (lastCall(state.ui.showModal.mock.calls)[0] as React.ReactElement<{ modal: React.ReactElement<Record<string, unknown>> }>).props.modal;
    state.hookCursor = 0;
    state.states = [];
    state.memoValues = [];
    state.memoDeps = [];
    state.effectDeps = [];
    state.effectCleanup = [];
    state.pendingEffects = [];
    const closeTracking = vi.fn();
    const renderAddRule = () => (trackingModal.type as (props: Record<string, unknown>) => React.ReactNode)({
      ...trackingModal.props,
      closeModal: closeTracking,
    });
    let trackingTree = nodes(await renderWithEffects(renderAddRule));
    expect(state.api.resolveCovers).toHaveBeenCalledWith([
      { game_id: firstGame.id, name: firstGame.name, allow_online: true },
      { game_id: secondGame.id, name: secondGame.name, allow_online: true },
    ]);
    expect(trackingTree.some((node) => node.type === "img" && node.props.src === "https://cdn.example/heroic-one.jpg")).toBe(false);

    // Narrow the picker while the cover lookup is still in flight; the reply must still land.
    const savedStates = state.states;
    const savedMemos = state.memoValues;
    const savedMemoDeps = state.memoDeps;
    const savedEffectDeps = state.effectDeps;
    const savedEffectCleanup = state.effectCleanup;
    press(trackingTree.find((node) => node.props["data-tracking-action"] === "pick-filter")!);
    const filterModal = (lastCall(state.ui.showModal.mock.calls)[0] as React.ReactElement<{ modal: React.ReactElement<Record<string, unknown>> }>).props.modal;
    state.hookCursor = 0;
    state.states = [];
    state.memoValues = [];
    state.memoDeps = [];
    state.effectDeps = [];
    const renderFilter = () => (filterModal.type as (props: Record<string, unknown>) => React.ReactNode)({
      ...filterModal.props,
      closeModal: vi.fn(),
    });
    let filterTree = nodes(renderFilter());
    (filterTree.find((node) => node.type === "TextField")!.props.onChange as (event: { currentTarget: { value: string } }) => void)({ currentTarget: { value: "one" } });
    state.hookCursor = 0;
    filterTree = nodes(renderFilter());
    const filterConfirm = filterTree.find((node) => node.type === "ConfirmModal")!;
    state.states = savedStates;
    state.memoValues = savedMemos;
    state.memoDeps = savedMemoDeps;
    state.effectDeps = savedEffectDeps;
    state.effectCleanup = savedEffectCleanup;
    (filterConfirm.props.onOK as () => void)();
    trackingTree = nodes(await renderWithEffects(renderAddRule));
    expect(trackingTree.some((node) => node.props["data-tracking-pick"] === firstGame.id)).toBe(true);
    expect(trackingTree.some((node) => node.props["data-tracking-pick"] === secondGame.id)).toBe(false);

    pendingCovers.resolve({ covers: { [firstGame.id]: "https://cdn.example/heroic-one.jpg" } });
    await settleAsync();
    trackingTree = nodes(renderOnce(renderAddRule));
    expect(trackingTree.some((node) => node.type === "img" && node.props.src === "https://cdn.example/heroic-one.jpg")).toBe(true);
  });

  it("requires confirmation before dissolving an association from the group Manage menu", async () => {
    const tree = nodes(await renderWithEffects(() => AssociationsPage()));
    press(tree.find((node) => node.props["data-assoc-manage"] === "parent")!);
    expect(state.ui.showContextMenu).toHaveBeenCalledOnce();
    const menu = nodes(lastCall(state.ui.showContextMenu.mock.calls)[0] as React.ReactElement);
    const dissolveItem = menu.find((node) => node.type === "MenuItem" && node.props["data-assoc-group-action"] === "dissolve")!;
    expect(dissolveItem.props.tone).toBe("destructive");
    (dissolveItem.props.onSelected as () => void)();
    const modal = lastModal<ConfirmProps>();
    expect(state.api.dissolveGameAssociationComponent).not.toHaveBeenCalled();
    expect(modal.props.bDestructiveWarning).toBe(true);
    expect(modal.props.focusButton).toBe("secondary");
    modal.props.onOK();
    await Promise.resolve();
    await Promise.resolve();
    expect(state.api.dissolveGameAssociationComponent).toHaveBeenCalledWith("parent");
    expect(state.controller.refreshOverview).toHaveBeenCalled();
  });
  it("sorts report games by the selected PlayTime option and persists changes", async () => {
    const earlier = { date: "2026-01-01T10:00:00", duration: 120, migrated: null, checksum: null, deviceId: "device-a" };
    const later = { ...earlier, date: "2026-01-02T10:00:00" };
    const first = { id: "first", name: "Alpha" };
    const second = { id: "second", name: "Beta" };
    state.api.dailyStatisticsForPeriod.mockImplementation(async ({ start_date }: { start_date: string }) => ({
      data: [{
        date: start_date,
        games: [
          { game: first, totalTime: 120, sessions: [later], lastSession: later },
          { game: second, totalTime: 60, sessions: [earlier], lastSession: earlier },
        ],
        total: 180,
      }],
      hasPrev: false,
      hasNext: false,
    }));
    state.snapshot.settings.selectedSortByOption = "leastPlayed";
    let tree = nodes(await renderWithEffects(() => ReportsPage()));
    expect(reportGameNames(tree)).toEqual(["Beta", "Alpha"]);
    const sortBtn = tree.find((node) => node.type === "DialogButton" && node.props["data-reports-action"] === "sort")!;
    (sortBtn.props.onClick as (event: { currentTarget: unknown }) => void)({ currentTarget: null });
    expect(state.ui.showContextMenu).toHaveBeenCalledOnce();
    const menu = lastCall(state.ui.showContextMenu.mock.calls)[0] as React.ReactElement;
    const mostPlayedItem = nodes(menu).find((node) => node.type === "MenuItem" && String(node.props.children).includes("playtimeSetup.sort_mostPlayed"))!;
    (mostPlayedItem.props.onSelected as () => void)();
    expect(state.controller.setSettings).toHaveBeenCalledWith(expect.objectContaining({ selectedSortByOption: "mostPlayed" }));
    tree = nodes(await renderWithEffects(() => ReportsPage()));
    expect(reportGameNames(tree)).toEqual(["Alpha", "Beta"]);
  });

  it("keeps active filters while sort and scope change, and still cycles tabs and periods", async () => {
    const alpha = { id: "alpha", name: "Alpha" };
    const beta = { id: "beta", name: "Beta" };
    state.api.dailyStatisticsForPeriod.mockImplementation(async ({ start_date }: { start_date: string }) => ({
      data: [{
        date: start_date,
        games: [
          { game: alpha, totalTime: 3600, sessions: [session], lastSession: session },
          { game: beta, totalTime: 1800, sessions: [{ ...session, sessionId: "sess-2" }], lastSession: session },
        ],
        total: 5400,
      }],
      hasPrev: true,
      hasNext: true,
    }));

    let tree = nodes(await renderWithEffects(() => ReportsPage()));
    const filterBtn = tree.find((node) => node.type === "DialogButton" && node.props["data-reports-action"] === "filter")!;
    (filterBtn.props.onClick as () => void)();
    lastModal<{
      onApply: (filter: { search: string; source: "all" | "steam" | "nonSteam"; activity: "any" | "recent" | "multi"; minSeconds: 0 | 1800 | 3600 | 10800 }, scope: "device" | "all") => void;
    }>().props.onApply({ search: "a", source: "all", activity: "any", minSeconds: 0 }, "device");
    tree = nodes(await renderWithEffects(() => ReportsPage()));
    expect(reportGameNames(tree)).toEqual(["Alpha", "Beta"]);
    expect(hasSearchChip(tree)).toBe(true);

    const sortBtn = tree.find((node) => node.type === "DialogButton" && node.props["data-reports-action"] === "sort")!;
    (sortBtn.props.onClick as (event: { currentTarget: unknown }) => void)({ currentTarget: null });
    const sortMenu = nodes(lastCall(state.ui.showContextMenu.mock.calls)[0] as React.ReactElement);
    const leastPlayed = sortMenu.find((node) => node.type === "MenuItem" && String(node.props.children).includes("playtimeSetup.sort_leastPlayed"))!;
    (leastPlayed.props.onSelected as () => void)();
    expect(state.controller.setSettings).toHaveBeenCalledWith(expect.objectContaining({ selectedSortByOption: "leastPlayed" }));
    tree = nodes(await renderWithEffects(() => ReportsPage()));
    expect(reportGameNames(tree)).toEqual(["Beta", "Alpha"]);
    expect(hasSearchChip(tree)).toBe(true);

    const allScope = tree.find((node) => node.type === "Focusable" && node.props["data-reports-scope"] === "all")!;
    (allScope.props.onActivate as () => void)();
    expect(state.controller.setScope).toHaveBeenCalledWith("all");
    state.snapshot.scope = "all";
    tree = nodes(await renderWithEffects(() => ReportsPage()));
    expect(lastCall(state.api.dailyStatisticsForPeriod.mock.calls)[1]).toBe("all");
    expect(reportGameNames(tree)).toEqual(["Beta", "Alpha"]);
    expect(hasSearchChip(tree)).toBe(true);

    let shell = tree.find((node) => node.type === "Focusable" && String(node.props.className).includes("GamepadDialogContent") && node.props.onButtonDown)!;
    (shell.props.onButtonDown as (event: ButtonDownEvent) => void)({
      detail: { button: state.gamepadButton.BUMPER_LEFT },
      preventDefault: vi.fn(),
    });
    tree = nodes(await renderWithEffects(() => ReportsPage()));
    expect(activeReportTab(tree)).toBe("allTime");
    expect(hasSearchChip(tree)).toBe(true);

    shell = tree.find((node) => node.type === "Focusable" && String(node.props.className).includes("GamepadDialogContent") && node.props.onButtonDown)!;
    (shell.props.onButtonDown as (event: ButtonDownEvent) => void)({
      detail: { button: state.gamepadButton.BUMPER_RIGHT },
      preventDefault: vi.fn(),
    });
    tree = nodes(await renderWithEffects(() => ReportsPage()));
    expect(activeReportTab(tree)).toBe("weekly");
    const startBeforeTrigger = lastCall(state.api.dailyStatisticsForPeriod.mock.calls)[0].start_date;
    shell = tree.find((node) => node.type === "Focusable" && String(node.props.className).includes("GamepadDialogContent") && node.props.onButtonDown)!;
    (shell.props.onButtonDown as (event: ButtonDownEvent) => void)({
      detail: { button: state.gamepadButton.TRIGGER_RIGHT },
      preventDefault: vi.fn(),
    });
    await renderWithEffects(() => ReportsPage());
    expect(lastCall(state.api.dailyStatisticsForPeriod.mock.calls)[0].start_date).not.toBe(startBeforeTrigger);
  });

  it("opens the Steam More menu with Refresh instead of refreshing on the Menu button", async () => {
    const tree = nodes(await renderWithEffects(() => ReportsPage()));
    const shell = tree.find((node) => node.type === "Focusable" && typeof node.props.onMenuButton === "function")!;
    const callsBeforeMenu = state.api.dailyStatisticsForPeriod.mock.calls.length;
    (shell.props.onMenuButton as (event: { currentTarget: unknown }) => void)({ currentTarget: null });
    expect(state.ui.showContextMenu).toHaveBeenCalledOnce();
    expect(state.api.dailyStatisticsForPeriod).toHaveBeenCalledTimes(callsBeforeMenu);

    const menu = nodes(lastCall(state.ui.showContextMenu.mock.calls)[0] as React.ReactElement);
    expect(menu.some((node) => node.type === "Menu" && node.props.label === "playtimeSetup.otherActions")).toBe(true);
    const refresh = menu.find((node) => node.type === "MenuItem" && String(node.props.children).includes("settings.action.refresh"))!;
    (refresh.props.onSelected as () => void)();
    await renderWithEffects(() => ReportsPage());
    expect(state.api.dailyStatisticsForPeriod).toHaveBeenCalledTimes(callsBeforeMenu + 1);
  });

  it("honors the backend previous-page bound", async () => {
    state.api.dailyStatisticsForPeriod.mockResolvedValue({ data: [], hasPrev: false, hasNext: false });
    let view = await renderWithEffects(() => ReportsPage());
    let root = nodes(view);
    const initialDate = lastCall(state.api.dailyStatisticsForPeriod.mock.calls)[0].start_date;
    const shell = root.find((node) => node.type === "Focusable" && String(node.props.className).includes("GamepadDialogContent") && node.props.onButtonDown)!;
    const prevButton = root.find((node) => node.props["data-reports-period"] === "prev")!;
    expect(prevButton.props["aria-disabled"]).toBe("true");
    const preventDefault = vi.fn();
    (shell.props.onButtonDown as (event: ButtonDownEvent) => void)({ detail: { button: state.gamepadButton.TRIGGER_LEFT }, preventDefault });
    await renderWithEffects(() => ReportsPage());
    expect(lastCall(state.api.dailyStatisticsForPeriod.mock.calls)[0].start_date).toBe(initialDate);
    expect(preventDefault).not.toHaveBeenCalled();
  });

  it("ignores L2/R2 period triggers while ReportsPage is loading", async () => {
    let resolveReport!: (value: ReturnType<typeof daily>) => void;
    state.api.dailyStatisticsForPeriod
      .mockResolvedValueOnce({ ...daily("2026-01-05"), hasPrev: true, hasNext: true })
      .mockImplementationOnce(() => new Promise((resolve) => { resolveReport = resolve; }));

    let view = await renderWithEffects(() => ReportsPage());
    let root = nodes(view);
    const firstShell = root.find((node) => node.type === "Focusable" && String(node.props.className).includes("GamepadDialogContent") && node.props.onButtonDown)!;
    const firstPrevent = vi.fn();
    (firstShell.props.onButtonDown as (event: ButtonDownEvent) => void)({
      detail: { button: state.gamepadButton.TRIGGER_LEFT },
      preventDefault: firstPrevent,
    });
    expect(firstPrevent).toHaveBeenCalledOnce();

    // While the previous period is still fetching, stale hasPrev/hasNext must not allow a second step.
    view = await renderWithEffects(() => ReportsPage());
    const callsWhileLoading = state.api.dailyStatisticsForPeriod.mock.calls.length;
    root = nodes(view);
    const loadingShell = root.find((node) => node.type === "Focusable" && String(node.props.className).includes("GamepadDialogContent") && node.props.onButtonDown)!;
    const secondPrevent = vi.fn();
    (loadingShell.props.onButtonDown as (event: ButtonDownEvent) => void)({
      detail: { button: state.gamepadButton.TRIGGER_LEFT },
      preventDefault: secondPrevent,
    });
    (loadingShell.props.onButtonDown as (event: ButtonDownEvent) => void)({
      detail: { button: state.gamepadButton.TRIGGER_RIGHT },
      preventDefault: secondPrevent,
    });
    expect(secondPrevent).not.toHaveBeenCalled();
    await renderWithEffects(() => ReportsPage());
    expect(state.api.dailyStatisticsForPeriod).toHaveBeenCalledTimes(callsWhileLoading);
    resolveReport(daily("2025-12-29"));
    await Promise.resolve();
  });

  it("switches Game activity between Yearly, Monthly, and Weekly and returns to the opened view from a day", async () => {
    const iso = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    state.api.dailyStatisticsForPeriod.mockImplementation(async ({ start_date }: { start_date: string }) => ({
      data: [{ date: start_date, games: [{ game, totalTime: 3600, sessions: [session], lastSession: session }], total: 3600 }],
      hasPrev: true,
      hasNext: false,
    }));
    const render = async () => nodes(await renderWithEffects(() => GameActivityPage({ gameId: game.id })));
    const activeView = (tree: TestElement[]) => tree
      .find((node) => node.type === "Focusable" && String(node.props.className ?? "").includes("__tab is-active"))
      ?.props["data-activity-view"];
    const bars = (tree: TestElement[]) => tree
      .filter((node) => node.type === "Focusable" && typeof node.props["data-activity-month"] === "number");
    const press = (tree: TestElement[], button: number) => {
      const shell = tree.find((node) => node.type === "Focusable" && node.props.onButtonDown)!;
      (shell.props.onButtonDown as (event: ButtonDownEvent) => void)({ detail: { button }, preventDefault: vi.fn() });
    };
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0);

    let tree = await render();
    expect(activeView(tree)).toBe("yearly");
    expect(bars(tree)).toHaveLength(12);

    press(tree, state.gamepadButton.BUMPER_RIGHT);
    tree = await render();
    expect(activeView(tree)).toBe("monthly");
    expect(lastCall(state.api.dailyStatisticsForPeriod.mock.calls)[0]).toMatchObject({ start_date: iso(monthStart), end_date: iso(monthEnd) });
    expect(bars(tree)).toHaveLength(monthEnd.getDate());

    // L2 steps the Monthly view back one month.
    press(tree, state.gamepadButton.TRIGGER_LEFT);
    tree = await render();
    const previousMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    expect(lastCall(state.api.dailyStatisticsForPeriod.mock.calls)[0].start_date).toBe(iso(previousMonth));

    press(tree, state.gamepadButton.BUMPER_RIGHT);
    tree = await render();
    expect(activeView(tree)).toBe("weekly");
    expect(bars(tree)).toHaveLength(7);
    press(tree, state.gamepadButton.BUMPER_RIGHT);
    tree = await render();
    expect(activeView(tree)).toBe("yearly");
    press(tree, state.gamepadButton.BUMPER_LEFT);
    tree = await render();
    expect(activeView(tree)).toBe("weekly");
    press(tree, state.gamepadButton.BUMPER_LEFT);
    tree = await render();
    expect(activeView(tree)).toBe("monthly");

    // A on a Monthly day with playtime opens that day's report; B comes back to Monthly.
    (bars(tree)[0]!.props.onActivate as () => void)();
    expect(state.ui.navigate).toHaveBeenCalledWith(`/decky-metadata-playtime/day/${iso(monthStart)}`);
    state.hookCursor = 0;
    state.states = [];
    state.memoValues = [];
    state.memoDeps = [];
    state.effectDeps = [];
    state.effectCleanup = [];
    state.pendingEffects = [];
    tree = await render();
    expect(activeView(tree)).toBe("monthly");
    expect(bars(tree)).toHaveLength(monthEnd.getDate());
  });

  it("ignores L2/R2 period triggers while GameActivityPage is loading", async () => {
    let resolveActivity!: (value: ReturnType<typeof daily>) => void;
    state.api.dailyStatisticsForPeriod
      .mockResolvedValueOnce({ ...daily("2026-01-02"), hasPrev: true, hasNext: true })
      .mockImplementationOnce(() => new Promise((resolve) => { resolveActivity = resolve; }));

    let activityView = await renderWithEffects(() => GameActivityPage({ gameId: game.id }));
    let activityRoot = nodes(activityView);
    const activityShell = activityRoot.find((node) => node.type === "Focusable" && node.props.onButtonDown)!;
    const activityFirstPrevent = vi.fn();
    (activityShell.props.onButtonDown as (event: ButtonDownEvent) => void)({
      detail: { button: state.gamepadButton.TRIGGER_LEFT },
      preventDefault: activityFirstPrevent,
    });
    expect(activityFirstPrevent).toHaveBeenCalledOnce();

    activityView = await renderWithEffects(() => GameActivityPage({ gameId: game.id }));
    const activityCallsWhileLoading = state.api.dailyStatisticsForPeriod.mock.calls.length;
    activityRoot = nodes(activityView);
    const activityLoadingShell = activityRoot.find((node) => node.type === "Focusable" && node.props.onButtonDown)!;
    const activitySecondPrevent = vi.fn();
    (activityLoadingShell.props.onButtonDown as (event: ButtonDownEvent) => void)({
      detail: { button: state.gamepadButton.TRIGGER_LEFT },
      preventDefault: activitySecondPrevent,
    });
    (activityLoadingShell.props.onButtonDown as (event: ButtonDownEvent) => void)({
      detail: { button: state.gamepadButton.TRIGGER_RIGHT },
      preventDefault: activitySecondPrevent,
    });
    expect(activitySecondPrevent).not.toHaveBeenCalled();
    await renderWithEffects(() => GameActivityPage({ gameId: game.id }));
    expect(state.api.dailyStatisticsForPeriod).toHaveBeenCalledTimes(activityCallsWhileLoading);
    resolveActivity(daily("2025-01-02"));
    await Promise.resolve();
  });

  it("shows the empty-week state and this-device scope hint", async () => {
    state.api.dailyStatisticsForPeriod.mockResolvedValue({ data: [], hasPrev: false, hasNext: false });
    const tree = nodes(await renderWithEffects(() => ReportsPage()));
    expect(tree.some((node) => node.type === "div" && node.props.children === "playtimeScreens.noPeriodActivity")).toBe(true);
    expect(tree.some((node) => node.type === "div" && node.props.children === "playtimeScreens.scope: playtimeScreens.thisDevice")).toBe(true);
    // Period and game-list empty states both use the shared message block.
    expect(tree.filter((node) => node.props.role === "status")).toHaveLength(2);
  });
  it("offers a retry after report loading fails", async () => {
    state.api.dailyStatisticsForPeriod.mockRejectedValueOnce(new Error("temporary read failure"));
    const tree = nodes(await renderWithEffects(() => ReportsPage()));
    const errorMessage = tree.find((node) => node.props.role === "alert")!;
    expect(nodes(errorMessage).some((node) => node.props.children === "temporary read failure")).toBe(true);
    const retry = tree.find((node) => node.type === "DialogButton" && node.props.children === "settings.action.refresh")!;
    const callsBeforeRetry = state.api.dailyStatisticsForPeriod.mock.calls.length;
    (retry.props.onClick as () => void)();
    await renderWithEffects(() => ReportsPage());
    expect(state.api.dailyStatisticsForPeriod).toHaveBeenCalledTimes(callsBeforeRetry + 1);
  });

  it("shows a missing-game error without requesting game data or rendering a standalone Back button", async () => {
    const tree = nodes(await renderWithEffects(() => GameActivityPage({ gameId: "" })));
    expect(tree.some((node) => node.type === "div" && node.props.children === "playtimeScreens.missingGameId")).toBe(true);
    expect(tree.some((node) => node.type === "DialogButton" && node.props.children === "playtimeScreens.back")).toBe(false);
    expect(tree.some((node) => node.type === "Focusable" && node.props.noFocusRing === true)).toBe(true);
    expect(state.api.gameSessions).not.toHaveBeenCalled();
  });

  it("does not show a 1–0 range when no sessions are available", async () => {
    state.api.gameSessions.mockResolvedValue({ sessions: [], offset: 0, limit: 50, total: 0, hasPrev: false, hasNext: false });
    const tree = nodes(await renderWithEffects(() => GameActivityPage({ gameId: game.id })));
    expect(tree.some((node) => String(node.props.children ?? "").includes("1–0"))).toBe(false);
    expect(tree.some((node) => node.type === "span" && node.props.children === "playtimeScreens.noSessions")).toBe(true);
  });

  it("deletes all game history only from the Sessions tab after destructive confirmation", async () => {
    const closeModal = vi.fn();
    const onChanged = vi.fn();
    const renderModal = () => ManageGamePlaytimeModal({
      game,
      currentTotalSeconds: 7200,
      totalSessions: 2,
      displayTime: state.snapshot.settings.displayTime,
      localDeviceId: "local-device-id",
      onChanged,
      closeModal,
    });
    let tree = nodes(renderOnce(renderModal));
    // Deletion is separate from correction: Adjust total has no game-history action.
    expect(activeManageContent(tree).some((node) => node.props["data-adjust-action"] === "delete-game")).toBe(false);
    tree = await showManageTab(renderModal, "sessions");
    press(activeManageContent(tree).find((node) => node.props["data-adjust-action"] === "delete-game")!);
    const owned = lastCall(state.ui.showModal.mock.calls)[0] as React.ReactElement<{ modal: React.ReactElement<ConfirmProps> }>;
    const confirmModal = owned.props.modal;
    expect(confirmModal.props.bDestructiveWarning).toBe(true);
    expect(state.api.deleteGame).not.toHaveBeenCalled();
    await confirmModal.props.onOK();
    expect(state.api.deleteGame).toHaveBeenCalledWith(game.id);
    expect(state.controller.refreshOverview).toHaveBeenCalledOnce();
    expect(closeModal).toHaveBeenCalledOnce();
  });

  it("previews a game's short sessions with a cancel-first confirmation and deletes nothing on cancel", async () => {
    state.api.cleanupShortSessions.mockResolvedValueOnce({ count: 3, seconds: 87, token: "game-preview" });
    const closeModal = vi.fn();
    const onChanged = vi.fn();
    const renderModal = () => ManageGamePlaytimeModal({
      game,
      currentTotalSeconds: 7200,
      totalSessions: 2,
      displayTime: state.snapshot.settings.displayTime,
      localDeviceId: "local-device-id",
      onChanged,
      closeModal,
    });
    const tree = await showManageTab(renderModal, "sessions");
    const cleanupBtn = cleanupAction(activeManageContent(tree), "cleanup-game");
    expect(cleanupBtn.type).toBe("ButtonItem");
    expect(cleanupBtn.props.label).toBe("playtimeScreens.cleanupGame");
    press(cleanupBtn);
    await settleAsync();

    // Preview leaves the data alone and asks the backend for a token for this game only.
    expect(state.api.cleanupShortSessions).toHaveBeenCalledOnce();
    expect(state.api.cleanupShortSessions).toHaveBeenCalledWith(game.id, null);
    const confirm = lastModal<ConfirmProps>();
    expect(confirm.type).toBe("ConfirmModal");
    expect(confirm.props.bDestructiveWarning).toBe(true);
    expect(confirm.props.focusButton).toBe("secondary");
    expect(confirm.props.strTitle).toBe("playtimeScreens.cleanupGameTitle");
    expect(confirm.props.strDescription).toBe("playtimeScreens.cleanupWarning");
    expect(confirm.props.strOKButtonText).toBe("playtimeScreens.cleanupConfirm");
    expect(confirm.props.strCancelButtonText).toBe("editor.artwork.cancelAction");
    expect(state.tCalls.find((call) => call.key === "playtimeScreens.cleanupGameTitle")!.options).toEqual({ game: game.name });
    const warning = state.tCalls.find((call) => call.key === "playtimeScreens.cleanupWarning")!;
    // Count plus the exact duration removed, second-precise even when the page hides seconds.
    expect(warning.options).toEqual({ count: 3, seconds: "1 min 27 s" });
    expect(state.api.cleanupShortSessions).not.toHaveBeenCalledWith(game.id, "game-preview");

    // Cancelling the cancel-first confirmation deletes nothing and keeps the window open.
    confirm.props.onCancel?.();
    await settleAsync();
    expect(state.api.cleanupShortSessions).toHaveBeenCalledOnce();
    expect(state.api.cleanupShortSessions).not.toHaveBeenCalledWith(game.id, "game-preview");
    expect(state.controller.refreshOverview).not.toHaveBeenCalled();
    expect(closeModal).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("removes a game's short sessions with the preview token, then closes before refreshing", async () => {
    state.api.cleanupShortSessions
      .mockResolvedValueOnce({ count: 3, seconds: 87, token: "game-preview" })
      .mockResolvedValueOnce({ count: 3, seconds: 87, token: "game-preview" });
    const closeModal = vi.fn();
    const onChanged = vi.fn();
    const renderModal = () => ManageGamePlaytimeModal({
      game,
      currentTotalSeconds: 7200,
      totalSessions: 2,
      displayTime: state.snapshot.settings.displayTime,
      localDeviceId: "local-device-id",
      onChanged,
      closeModal,
    });
    const tree = await showManageTab(renderModal, "sessions");
    press(cleanupAction(activeManageContent(tree), "cleanup-game"));
    await settleAsync();
    await lastModal<ConfirmProps>().props.onOK();
    await settleAsync();

    expect(lastCall(state.api.cleanupShortSessions.mock.calls)).toEqual([game.id, "game-preview"]);
    expect(state.controller.refreshOverview).toHaveBeenCalledOnce();
    // The window closes before the page refresh so the old draft can never overwrite the cleanup.
    expect(closeModal).toHaveBeenCalledOnce();
    expect(onChanged).toHaveBeenCalledWith("playtimeScreens.cleanupDone");
    expect(state.tCalls.find((call) => call.key === "playtimeScreens.cleanupDone")!.options).toEqual({ count: 3, seconds: "1 min 27 s" });
  });

  it("previews and cleans short sessions across all games from the Manage page header", async () => {
    state.api.cleanupShortSessions
      .mockResolvedValueOnce({ count: 4, seconds: 190, token: "all-preview" })
      .mockResolvedValueOnce({ count: 4, seconds: 190, token: "all-preview" });
    let tree = nodes(await renderWithEffects(() => ManualAdjustPage()));
    const pageLoads = state.api.fetchPlaytimeInformation.mock.calls.length;
    // A message left by an earlier game window must not outlive the account-wide cleanup.
    (reportGameRows(tree)[0]!.props.onActivate as (opener: Element) => void)({} as Element);
    (lastCall(state.ui.showModal.mock.calls)[0] as React.ReactElement<{ onChanged: (message: string) => void }>)
      .props.onChanged("old result");
    tree = nodes(await renderWithEffects(() => ManualAdjustPage()));
    expect(tree.some((node) => node.props.children === "old result")).toBe(true);
    // The account-wide action is independent of the active filter: hide every row and it stays available.
    press(tree.find((node) => node.props["data-manage-action"] === "filter")!);
    const filterModal = lastModal<{
      onApply: (filter: { search: string; source: string; activity: string; minSeconds: number }, scope: string) => void;
    }>();
    filterModal.props.onApply({ search: "no-such-title", source: "all", activity: "any", minSeconds: 0 }, "all");
    tree = nodes(renderOnce(() => ManualAdjustPage()));
    const pageHeader = tree.find((node) => String(node.props.className ?? "").includes("__header"))!;
    expect(nodes(pageHeader).some((node) => node.props["data-manage-action"] === "cleanup-all")).toBe(false);
    expect(nodes(pageHeader).some((node) => node.props["data-manage-action"] === "add-unplayed")).toBe(false);
    const cleanupAll = cleanupAction(tree, "cleanup-all");
    expect(cleanupAll.type).toBe("ButtonItem");
    expect(cleanupAll.props.label).toBe("playtimeScreens.cleanupAll");
    press(cleanupAll);
    await settleAsync();

    // An explicit null game means every game for this account, not the filtered rows.
    expect(state.api.cleanupShortSessions).toHaveBeenCalledWith(null, null);
    const confirm = lastModal<ConfirmProps>();
    expect(confirm.props.bDestructiveWarning).toBe(true);
    expect(confirm.props.focusButton).toBe("secondary");
    expect(confirm.props.strTitle).toBe("playtimeScreens.cleanupAllTitle");
    expect(confirm.props.strDescription).toBe("playtimeScreens.cleanupWarning");
    expect(confirm.props.strOKButtonText).toBe("playtimeScreens.cleanupConfirm");
    expect(state.api.cleanupShortSessions).not.toHaveBeenCalledWith(null, "all-preview");

    await confirm.props.onOK();
    await settleAsync();
    expect(lastCall(state.api.cleanupShortSessions.mock.calls)).toEqual([null, "all-preview"]);
    expect(state.controller.refreshOverview).toHaveBeenCalledOnce();
    expect(state.tCalls.find((call) => call.key === "playtimeScreens.cleanupDone")!.options).toEqual({ count: 4, seconds: "3 min 10 s" });

    // The refresh counter reloads the list (and its totals) on the next render.
    tree = nodes(await renderWithEffects(() => ManualAdjustPage()));
    expect(state.api.fetchPlaytimeInformation.mock.calls.length).toBeGreaterThan(pageLoads);
    expect(tree.some((node) => node.props.children === "playtimeScreens.cleanupDone")).toBe(true);
    // The new result replaces the old one instead of stacking beneath it.
    expect(tree.some((node) => node.props.children === "old result")).toBe(false);
  });

  it("shows the empty cleanup state without opening a confirmation or deleting anything", async () => {
    state.api.cleanupShortSessions.mockResolvedValue({ count: 0, seconds: 0, token: "empty-preview" });
    const closeModal = vi.fn();
    const onChanged = vi.fn();
    const renderModal = () => ManageGamePlaytimeModal({
      game,
      currentTotalSeconds: 7200,
      totalSessions: 2,
      displayTime: state.snapshot.settings.displayTime,
      localDeviceId: "local-device-id",
      onChanged,
      closeModal,
    });
    let tree = await showManageTab(renderModal, "sessions");
    press(cleanupAction(activeManageContent(tree), "cleanup-game"));
    await settleAsync();

    expect(state.ui.showModal).not.toHaveBeenCalled();
    expect(state.api.cleanupShortSessions).toHaveBeenCalledOnce();
    tree = nodes(await renderWithEffects(renderModal));
    expect(tree.some((node) => node.props.children === "playtimeScreens.cleanupEmpty")).toBe(true);
    expect(closeModal).not.toHaveBeenCalled();

    // Same for the account-wide action: nothing to remove, nothing to confirm.
    resetHooks();
    const page = nodes(await renderWithEffects(() => ManualAdjustPage()));
    press(cleanupAction(page, "cleanup-all"));
    await settleAsync();
    expect(state.ui.showModal).not.toHaveBeenCalled();
    expect(state.api.cleanupShortSessions).toHaveBeenCalledTimes(2);
    expect(state.api.cleanupShortSessions).toHaveBeenLastCalledWith(null, null);
    const emptyPage = nodes(await renderWithEffects(() => ManualAdjustPage()));
    expect(emptyPage.some((node) => node.props.children === "playtimeScreens.cleanupEmpty")).toBe(true);
  });

  it("keeps every session when the preview token went stale and surfaces the change", async () => {
    state.api.cleanupShortSessions
      .mockResolvedValueOnce({ count: 2, seconds: 30, token: "stale-preview" })
      .mockRejectedValueOnce(new Error("playtime_cleanup_changed"));
    const closeModal = vi.fn();
    const onChanged = vi.fn();
    const renderModal = () => ManageGamePlaytimeModal({
      game,
      currentTotalSeconds: 7200,
      totalSessions: 2,
      displayTime: state.snapshot.settings.displayTime,
      localDeviceId: "local-device-id",
      onChanged,
      closeModal,
    });
    const tree = await showManageTab(renderModal, "sessions");
    press(cleanupAction(activeManageContent(tree), "cleanup-game"));
    await settleAsync();
    const confirm = lastModal<ConfirmProps>();
    await confirm.props.onOK();
    await settleAsync();

    // The backend rejected the stale token: no refresh, no close, no success message.
    expect(lastCall(state.api.cleanupShortSessions.mock.calls)).toEqual([game.id, "stale-preview"]);
    expect(state.controller.refreshOverview).not.toHaveBeenCalled();
    expect(closeModal).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
    const after = nodes(await renderWithEffects(renderModal));
    expect(after.some((node) => node.props.children === "playtimeScreens.cleanupChanged")).toBe(true);
    expect(activeManageContent(after).some((node) => node.props["data-manage-session-delete"] === session.sessionId)).toBe(true);
  });

  it("releases cleanup busy after a coded stale-token failure so the preview can be retried", async () => {
    const staleError = Object.assign(new Error("cleanup preview expired"), { code: "playtime_cleanup_changed" });
    state.api.cleanupShortSessions
      .mockResolvedValueOnce({ count: 2, seconds: 30, token: "stale-preview" })
      .mockRejectedValueOnce(staleError)
      .mockResolvedValueOnce({ count: 0, seconds: 0, token: "empty-preview" });
    const closeModal = vi.fn();
    const onChanged = vi.fn();
    const renderModal = () => ManageGamePlaytimeModal({
      game,
      currentTotalSeconds: 7200,
      totalSessions: 2,
      displayTime: state.snapshot.settings.displayTime,
      localDeviceId: "local-device-id",
      onChanged,
      closeModal,
    });
    const tree = await showManageTab(renderModal, "sessions");
    press(cleanupAction(activeManageContent(tree), "cleanup-game"));
    await settleAsync();
    await lastModal<ConfirmProps>().props.onOK();
    await settleAsync();

    expect(lastCall(state.api.cleanupShortSessions.mock.calls)).toEqual([game.id, "stale-preview"]);
    expect(state.controller.refreshOverview).not.toHaveBeenCalled();
    expect(closeModal).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
    const after = nodes(await renderWithEffects(renderModal));
    expect(after.some((node) => node.props.children === "playtimeScreens.cleanupChanged")).toBe(true);
    const cleanupBtn = cleanupAction(activeManageContent(after), "cleanup-game");
    expect(cleanupBtn.props.disabled).toBe(false);
    press(cleanupBtn);
    await settleAsync();
    expect(state.api.cleanupShortSessions).toHaveBeenCalledTimes(3);
    expect(lastCall(state.api.cleanupShortSessions.mock.calls)).toEqual([game.id, null]);
  });

  it("shows a preview failure and never opens a destructive confirmation", async () => {
    state.api.cleanupShortSessions.mockRejectedValueOnce(new Error("preview unavailable"));
    const renderModal = () => ManageGamePlaytimeModal({
      game,
      currentTotalSeconds: 7200,
      totalSessions: 2,
      displayTime: state.snapshot.settings.displayTime,
      localDeviceId: "local-device-id",
      onChanged: vi.fn(),
      closeModal: vi.fn(),
    });
    const tree = await showManageTab(renderModal, "sessions");
    press(cleanupAction(activeManageContent(tree), "cleanup-game"));
    await settleAsync();

    expect(state.api.cleanupShortSessions).toHaveBeenCalledOnce();
    expect(state.ui.showModal).not.toHaveBeenCalled();
    const after = nodes(await renderWithEffects(renderModal));
    expect(after.some((node) => typeof node.props.children === "string" && node.props.children.includes("preview unavailable"))).toBe(true);
  });

  it("removes the final session from Manage and leaves no pending total change", async () => {
    state.api.gameSessions
      .mockResolvedValueOnce({ sessions: [session], offset: 0, limit: 50, total: 1, hasPrev: false, hasNext: false })
      .mockResolvedValue({ sessions: [], offset: 0, limit: 50, total: 0, hasPrev: false, hasNext: false });
    const closeModal = vi.fn();
    const onChanged = vi.fn();
    const renderModal = () => ManageGamePlaytimeModal({
      game,
      currentTotalSeconds: 1800,
      totalSessions: 1,
      displayTime: state.snapshot.settings.displayTime,
      localDeviceId: "local-device-id",
      onChanged,
      closeModal,
    });
    let tree = await showManageTab(renderModal, "sessions");
    press(activeManageContent(tree).find((node) => node.props["data-manage-session-delete"] === session.sessionId)!);
    const confirm = lastModal<ConfirmProps>();
    expect(confirm.props.bDestructiveWarning).toBe(true);
    await confirm.props.onOK();
    tree = nodes(await renderWithEffects(renderModal));
    expect(state.api.deleteSession).toHaveBeenCalledWith(session.sessionId);
    expect(state.controller.refreshOverview).toHaveBeenCalledOnce();
    expect(onChanged).toHaveBeenCalledWith("playtimeScreens.sessionDeletedSynced");
    expect(activeManageContent(tree).some((node) => node.props["data-manage-session-delete"] !== undefined)).toBe(false);
    expect(activeManageContent(tree).some((node) => node.props.children === "playtimeScreens.editorNoSessionsRecorded")).toBe(true);
    tree = await showManageTab(renderModal, "adjust");
    expect(manageApplyButton(tree).props.disabled).toBe(true);
  });

  it("keeps a failed session and its total, then retries the failed total save", async () => {
    state.api.gameSessions.mockResolvedValue({ sessions: [session], offset: 0, limit: 50, total: 2, hasPrev: false, hasNext: false });
    state.api.deleteSession.mockRejectedValueOnce(new Error("delete rejected"));
    state.api.applyManualTimeCorrection.mockRejectedValueOnce(new Error("save rejected"));
    const closeModal = vi.fn();
    const onChanged = vi.fn();
    const renderModal = () => ManageGamePlaytimeModal({
      game,
      currentTotalSeconds: 7200,
      totalSessions: 2,
      displayTime: state.snapshot.settings.displayTime,
      localDeviceId: "local-device-id",
      onChanged,
      closeModal,
    });
    let tree = await showManageTab(renderModal, "sessions");
    press(activeManageContent(tree).find((node) => node.props["data-manage-session-delete"] === session.sessionId)!);
    await lastModal<ConfirmProps>().props.onOK();
    tree = nodes(renderOnce(renderModal));
    expect(activeManageContent(tree).some((node) => node.props.children === "delete rejected")).toBe(true);
    expect(activeManageContent(tree).some((node) => node.props["data-manage-session-delete"] === session.sessionId)).toBe(true);
    expect(state.api.deleteSession).toHaveBeenCalledOnce();
    expect(onChanged).not.toHaveBeenCalled();

    tree = await showManageTab(renderModal, "adjust");
    expect(manageApplyButton(tree).props.disabled).toBe(true);
    const minus15 = activeManageContent(tree).find((node) => node.props["data-adjust-nudge"] === -15)!;
    press(minus15);
    press(minus15);
    tree = nodes(renderOnce(renderModal));
    press(manageApplyButton(tree));
    await Promise.resolve();
    await Promise.resolve();
    tree = nodes(renderOnce(renderModal));
    expect(activeManageContent(tree).some((node) => node.props.children === "save rejected")).toBe(true);
    expect(manageApplyButton(tree).props.disabled).toBe(false);
    expect(closeModal).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
    expect(state.api.applyManualTimeCorrection).toHaveBeenLastCalledWith([{ game, time: 5400 }]);

    press(manageApplyButton(tree));
    await Promise.resolve();
    await Promise.resolve();
    expect(state.api.applyManualTimeCorrection).toHaveBeenCalledTimes(2);
    expect(state.api.applyManualTimeCorrection).toHaveBeenLastCalledWith([{ game, time: 5400 }]);
    expect(closeModal).toHaveBeenCalledOnce();
    expect(onChanged).toHaveBeenCalledWith("playtimeScreens.adjustmentSaved");
  });

  it("clamps a negative correction at zero instead of sending a negative total", async () => {
    const closeModal = vi.fn();
    const renderModal = () => ManageGamePlaytimeModal({
      game,
      currentTotalSeconds: 600,
      totalSessions: 1,
      displayTime: state.snapshot.settings.displayTime,
      localDeviceId: "local-device-id",
      onChanged: vi.fn(),
      closeModal,
    });
    let tree = nodes(renderOnce(renderModal));
    press(activeManageContent(tree).find((node) => node.props["data-adjust-nudge"] === -15)!);
    tree = nodes(renderOnce(renderModal));
    expect(activeManageContent(tree).some((node) => String(node.props.children).startsWith("−"))).toBe(true);
    press(manageApplyButton(tree));
    await Promise.resolve();
    await Promise.resolve();
    expect(state.api.applyManualTimeCorrection).toHaveBeenCalledWith([{ game, time: 0 }]);
    expect(closeModal).toHaveBeenCalledOnce();
  });

  it("closes the Manage window's open dialogs when the window goes away, but not ones already closed", async () => {
    const editorHandle = { Close: vi.fn() };
    const confirmHandle = { Close: vi.fn() };
    state.ui.showModal.mockReturnValueOnce(editorHandle).mockReturnValueOnce(confirmHandle);
    state.api.gameSessions.mockResolvedValue({ sessions: [session], offset: 0, limit: 50, total: 1, hasPrev: false, hasNext: false });
    const renderModal = () => ManageGamePlaytimeModal({
      game,
      currentTotalSeconds: 7200,
      totalSessions: 2,
      displayTime: state.snapshot.settings.displayTime,
      localDeviceId: "local-device-id",
      onChanged: vi.fn(),
    });
    const tree = await showManageTab(renderModal, "sessions");
    press(activeManageContent(tree).find((node) => node.props["data-adjust-action"] === "delete-game")!);
    press(activeManageContent(tree).find((node) => node.props["data-adjust-action"] === "delete-game")!);
    // The user already dismissed the first dialog; only the second is still showing.
    const first = state.ui.showModal.mock.calls[0]![0] as React.ReactElement<{ onGone: () => void }>;
    first.props.onGone();
    for (const cleanup of state.effectCleanup) cleanup?.();
    expect(editorHandle.Close).not.toHaveBeenCalled();
    expect(confirmHandle.Close).toHaveBeenCalledOnce();
    state.ui.showModal.mockReset();
  });

  it("closes dialogs owned by each PlayTime page when that page unmounts", async () => {
    const mounts: Array<{
      name: string;
      prepare?: () => void;
      render: () => React.ReactNode;
      open: (tree: TestElement[]) => void | Promise<void>;
    }> = [
      {
        name: "ReportsPage",
        render: () => ReportsPage(),
        open: (tree) => {
          (tree.find((node) => node.type === "DialogButton" && node.props["data-reports-action"] === "filter")!.props.onClick as () => void)();
        },
      },
      {
        name: "DailyReportPage",
        prepare: () => {
          state.api.dailyStatisticsForPeriod.mockResolvedValue({
            data: [{ date: "2026-12-09", games: [{ game, totalTime: 3600, sessions: [session], lastSession: session }], total: 3600 }],
            hasPrev: false,
            hasNext: false,
          });
        },
        render: () => DailyReportPage({ date: "2026-12-09" }),
        open: async (tree) => {
          (tree.find((node) => node.type === "Focusable" && node.props["data-timeline-session"] !== undefined)!.props.onActivate as () => void)();
          const expanded = nodes(await renderWithEffects(() => DailyReportPage({ date: "2026-12-09" })));
          (expanded.find((node) => node.type === "DialogButton" && node.props["data-daily-session-edit"] !== undefined)!.props.onClick as () => void)();
        },
      },
      {
        name: "GameActivityPage",
        render: () => GameActivityPage({ gameId: game.id }),
        open: (tree) => {
          (tree.find((node) => node.props["data-activity-session-row"] !== undefined)!.props.onActivate as () => void)();
        },
      },
      {
        name: "TrackingStatusPage",
        render: () => TrackingStatusPage(),
        open: (tree) => {
          press(tree.find((node) => node.props["data-tracking-remove"] === game.id)!);
        },
      },
      {
        name: "AssociationsPage",
        render: () => AssociationsPage(),
        open: (tree) => {
          press(tree.find((node) => node.props["data-assoc-group-toggle"] === "parent")!);
          const expanded = nodes(renderOnce(() => AssociationsPage()));
          press(expanded.find((node) => node.props["data-assoc-detach"] === "child")!);
        },
      },
    ];
    for (const mount of mounts) {
      state.hookCursor = 0;
      state.states = [];
      state.memoValues = [];
      state.memoDeps = [];
      state.effectDeps = [];
      state.effectCleanup = [];
      state.pendingEffects = [];
      state.ui.showModal.mockClear();
      const handle = { Close: vi.fn() };
      state.ui.showModal.mockReturnValue(handle);
      mount.prepare?.();
      const tree = nodes(await renderWithEffects(mount.render));
      await mount.open(tree);
      expect(state.ui.showModal, `${mount.name} should own its dialog`).toHaveBeenCalledOnce();
      for (const cleanup of state.effectCleanup) cleanup?.();
      expect(handle.Close, `${mount.name} should close its dialog on unmount`).toHaveBeenCalledOnce();
    }
  });

  it("does not close a dialog its PlayTime page already dismissed", async () => {
    state.api.getAllTrackingConfigs.mockResolvedValue([
      { gameId: game.id, gameName: game.name, status: "pause" },
      { gameId: "99", gameName: "Balatro", status: "hidden" },
    ]);
    const first = { Close: vi.fn() };
    const second = { Close: vi.fn() };
    state.ui.showModal.mockReturnValueOnce(first).mockReturnValueOnce(second);
    const tree = nodes(await renderWithEffects(() => TrackingStatusPage()));
    for (const id of [game.id, "99"]) {
      press(tree.find((node) => node.props["data-tracking-remove"] === id)!);
    }
    expect(state.ui.showModal).toHaveBeenCalledTimes(2);
    const firstDialog = state.ui.showModal.mock.calls[0]![0] as TestElement;
    (firstDialog.props.onGone as () => void)();
    for (const cleanup of state.effectCleanup) cleanup?.();
    expect(first.Close).not.toHaveBeenCalled();
    expect(second.Close).toHaveBeenCalledOnce();
  });

  it("does not open the association editor when its page unmounts while candidates load", async () => {
    const pending = Promise.withResolvers<Array<{ game: typeof game; duration: number; devices: string[] }>>();
    state.api.getAssociationCandidates.mockImplementationOnce(() => pending.promise);
    const tree = nodes(await renderWithEffects(() => AssociationsPage()));
    (tree.find((node) => node.type === "ButtonItem" && node.props["data-assoc-create"] !== undefined)!.props.onClick as () => void)();
    for (const cleanup of state.effectCleanup) cleanup?.();
    pending.resolve([{ game, duration: 3600, devices: [] }]);
    await Promise.resolve();
    await Promise.resolve();
    expect(state.ui.showModal).not.toHaveBeenCalled();
  });

  it("keeps tracking and association editor modals open until async save succeeds and uses ScrollPanel", async () => {
    const steamGame = { id: "400", name: "Portal" };
    const nonSteamGame = { id: "3200001001", name: "Heroic Games Launcher" };
    state.api.getAllTrackingConfigs.mockResolvedValue([]);
    state.api.getGamesDictionary.mockResolvedValue([
      { game: steamGame, files: [] },
      { game: nonSteamGame, files: [] },
    ]);
    state.api.resolveCovers.mockResolvedValue({
      covers: { [nonSteamGame.id]: "https://cdn.example/heroic-header.jpg" },
    });
    const tracking = nodes(await renderWithEffects(() => TrackingStatusPage()));
    const addRule = tracking.find((node) => node.type === "ButtonItem" && node.props.label === "playtimeScreens.addGameRule")!;
    expect(addRule.props.children).toBe("playtimeScreens.addAction");
    (addRule.props.onClick as () => void)();
    const closeTracking = vi.fn();
    const trackingModal = (lastCall(state.ui.showModal.mock.calls)[0] as React.ReactElement<{ modal: React.ReactElement<Record<string, unknown>> }>).props.modal;
    state.hookCursor = 0;
    state.states = [];
    state.memoValues = [];
    state.memoDeps = [];
    state.effectDeps = [];
    state.effectCleanup = [];
    state.pendingEffects = [];
    const renderAddRule = () => (trackingModal.type as (props: Record<string, unknown>) => React.ReactNode)({
      ...trackingModal.props,
      closeModal: closeTracking,
    });
    let trackingTree = nodes(await renderWithEffects(renderAddRule));
    // Step 1 uses ModalRoot + ScrollPanel with a condensed Filter button (no inline TextField).
    expect(trackingTree.some((node) => node.type === "ModalRoot")).toBe(true);
    expect(trackingTree.some((node) => node.type === "ScrollPanel")).toBe(true);
    expect(trackingTree.some((node) => node.type === "TextField")).toBe(false);
    // Cover resolution runs for eligible non-Steam games in the picker just like ReportsPage.
    expect(state.api.resolveCovers).toHaveBeenCalledWith([
      { game_id: nonSteamGame.id, name: nonSteamGame.name, allow_online: true },
    ]);
    expect(trackingTree.some((node) => node.type === "img" && node.props.src === "https://cdn.example/heroic-header.jpg")).toBe(true);
    // Clicking Filter opens a native SteamOS Filter modal with search + library source dropdown.
    const savedStates = state.states;
    const savedMemos = state.memoValues;
    const savedMemoDeps = state.memoDeps;
    const savedEffectDeps = state.effectDeps;
    const savedEffectCleanup = state.effectCleanup;
    press(trackingTree.find((node) => node.props["data-tracking-action"] === "pick-filter")!);
    const filterModal = (lastCall(state.ui.showModal.mock.calls)[0] as React.ReactElement<{ modal: React.ReactElement<Record<string, unknown>> }>).props.modal;
    state.hookCursor = 0;
    state.states = [];
    state.memoValues = [];
    state.memoDeps = [];
    state.effectDeps = [];
    const renderFilter = () => (filterModal.type as (props: Record<string, unknown>) => React.ReactNode)({
      ...filterModal.props,
      closeModal: vi.fn(),
    });
    let filterTree = nodes(renderFilter());
    const filterSearch = filterTree.find((node) => node.type === "TextField")!;
    const filterSource = filterTree.find((node) => node.type === "DropdownItem")!;
    (filterSource.props.onChange as (option: SelectEvent) => void)({ data: "steam" });
    (filterSearch.props.onChange as (event: { currentTarget: { value: string } }) => void)({ currentTarget: { value: "port" } });
    state.hookCursor = 0;
    filterTree = nodes(renderFilter());
    const filterConfirm = filterTree.find((node) => node.type === "ConfirmModal")!;
    // Restore AddRuleModal hook state before invoking onOK so its setSearch/setSource target AddRuleModal's slots.
    state.states = savedStates;
    state.memoValues = savedMemos;
    state.memoDeps = savedMemoDeps;
    state.effectDeps = savedEffectDeps;
    state.effectCleanup = savedEffectCleanup;
    (filterConfirm.props.onOK as () => void)();
    state.hookCursor = 0;
    trackingTree = nodes(renderAddRule());
    const pickPortal = trackingTree.find((node) => node.props["data-tracking-pick"] === steamGame.id)!;
    expect(trackingTree.some((node) => node.props["data-tracking-pick"] === nonSteamGame.id)).toBe(false);
    expect(trackingTree.some((node) => node.props["data-tracking-action"] === "clear-pick-filters")).toBe(true);
    // Selecting a game advances to Step 2 (Valve-style mode radio cards, never offering "default").
    press(pickPortal);
    state.hookCursor = 0;
    trackingTree = nodes(renderAddRule());
    const modeOptions = trackingTree
      .filter((node) => typeof node.props["data-tracking-option"] === "string")
      .map((node) => node.props["data-tracking-option"]);
    expect(modeOptions).toEqual(["pause", "hidden", "ignore"]);
    press(trackingTree.find((node) => node.props["data-tracking-option"] === "hidden")!);
    state.hookCursor = 0;
    trackingTree = nodes(renderAddRule());
    // Failed save keeps modal open.
    state.api.setGameTrackingStatus.mockResolvedValueOnce(false);
    let confirmBtn = trackingTree.find((node) => node.props["data-tracking-confirm"] !== undefined)!;
    await (confirmBtn.props.onClick as () => Promise<void>)();
    expect(closeTracking).not.toHaveBeenCalled();
    // Retry succeeds -> saves chosen game & status and closes modal.
    state.api.setGameTrackingStatus.mockResolvedValueOnce(true);
    state.hookCursor = 0;
    trackingTree = nodes(renderAddRule());
    confirmBtn = trackingTree.find((node) => node.props["data-tracking-confirm"] !== undefined)!;
    await (confirmBtn.props.onClick as () => Promise<void>)();
    expect(state.api.setGameTrackingStatus).toHaveBeenCalledWith({ game_id: steamGame.id, status: "hidden" });
    expect(closeTracking).toHaveBeenCalledOnce();

    state.hookCursor = 0;
    state.states = [];
    state.memoValues = [];
    state.memoDeps = [];
    state.effectDeps = [];
    state.effectCleanup = [];
    const associations = nodes(await renderWithEffects(() => AssociationsPage()));
    const create = associations.find((node) => node.type === "ButtonItem" && node.props["data-assoc-create"] !== undefined)!;
    expect(create.props.children).toBe("playtimeScreens.linkGamesAction");
    (create.props.onClick as () => void)();
    await Promise.resolve();
    await Promise.resolve();
    const closeAssociations = vi.fn();
    const associationWrapper = lastCall(state.ui.showModal.mock.calls)[0] as React.ReactElement<{ modal: React.ReactElement<Record<string, unknown>> }>;
    const associationModal = associationWrapper.props.modal;
    state.hookCursor = 0;
    state.states = [];
    state.memoValues = [];
    state.memoDeps = [];
    state.effectDeps = [];
    state.effectCleanup = [];
    const associationTree = nodes((associationModal.type as (props: Record<string, unknown>) => React.ReactNode)({
      ...associationModal.props,
      closeModal: closeAssociations,
    }));
    const associationRoot = associationTree.find((node) => node.type === "ModalRoot")!;
    expect(associationTree.find((node) => node.type === "DialogHeader")?.props.children).toBe("playtimeScreens.linkGamesAction");
    expect(associationTree.some((node) => node.type === "ScrollPanel")).toBe(true);
    expect(associationTree.some((node) => node.type === "ScrollPanelGroup")).toBe(false);
    expect(associationTree.some((node) => node.props["data-assoc-action"] === "filter")).toBe(true);
    expect(associationTree.some((node) => typeof node.props["data-assoc-pick"] === "string")).toBe(true);
    (associationRoot.props.onCancel as () => void)();
    expect(closeAssociations).toHaveBeenCalledOnce();

    // Opening the editor via the group Manage menu -> Change main game uses the changeParent modal title and radio cards.
    press(associations.find((node) => node.props["data-assoc-manage"] === "parent")!);
    const assocMenu = nodes(lastCall(state.ui.showContextMenu.mock.calls)[0] as React.ReactElement);
    (assocMenu.find((node) => node.type === "MenuItem" && node.props["data-assoc-group-action"] === "changeParent")!.props.onSelected as () => void)();
    await Promise.resolve();
    await Promise.resolve();
    const editWrapper = lastCall(state.ui.showModal.mock.calls)[0] as React.ReactElement<{ modal: React.ReactElement<Record<string, unknown>> }>;
    const editModal = editWrapper.props.modal;
    state.hookCursor = 0;
    state.states = [];
    state.memoValues = [];
    state.memoDeps = [];
    state.effectDeps = [];
    state.effectCleanup = [];
    const editTree = nodes(await renderWithEffects(() => (editModal.type as (props: Record<string, unknown>) => React.ReactNode)({
      ...editModal.props,
      closeModal: vi.fn(),
    })));
    expect(editTree.find((node) => node.type === "DialogHeader")?.props.children).toBe("playtimeScreens.linkedChangeMainAction");
    expect(editTree.some((node) => node.props.role === "radiogroup")).toBe(true);
  });

  it("shows SteamSpinner without a Back button while pages are loading", () => {
    state.snapshot.settingsLoaded = false;
    const tree = nodes(renderOnce(() => TrackingStatusPage()));
    expect(tree.some((node) => node.type === "SteamSpinner")).toBe(true);
    expect(tree.some((node) => node.type === "DialogButton" && node.props.children === "playtimeScreens.back")).toBe(false);
  });

  it("configures entry focus, focusableIfEmpty across loading transitions, and one-press B back on all 4 scrollable sub-pages while keeping Reports Tabs autoFocusContents", async () => {
    const scrollablePages: Array<{
      name: string;
      render: () => React.ReactNode;
      firstControlType: string;
      firstControlLabel?: string;
      firstControlAction?: string;
      firstControlScopeClass?: string;
    }> = [
      {
        name: "TrackingStatusPage",
        render: () => TrackingStatusPage(),
        firstControlType: "DialogButton",
        firstControlAction: "filter",
        firstControlScopeClass: "__body",
      },
      {
        name: "AssociationsPage",
        render: () => AssociationsPage(),
        firstControlType: "ButtonItem",
        firstControlLabel: "playtimeScreens.linkGamesAction",
        firstControlScopeClass: "__body",
      },
      {
        name: "ManualAdjustPage",
        render: () => ManualAdjustPage(),
        firstControlType: "DialogButton",
        firstControlAction: "filter",
        // Report-style list header carries Filter/Sort controls at the top of the page body.
        firstControlScopeClass: "__body",
      },
    ];

    for (const page of scrollablePages) {
      state.hookCursor = 0;
      state.states = [];
      state.memoValues = [];
      state.memoDeps = [];
      state.effectDeps = [];
      state.effectCleanup = [];
      state.pendingEffects = [];
      state.ui.navigateBack.mockClear();

      // While initial loading state renders, outer shell holds autoFocus + focusableIfEmpty
      // and the spinner does not mount a separate Focusable that blurs focus on unmount.
      const loadingTree = nodes(renderOnce(page.render));
      const loadingRoot = loadingTree.find((node) => node.type === "Focusable")!;
      expect(loadingRoot.props.autoFocus, `${page.name} loading autoFocus`).toBe(true);
      expect(loadingRoot.props.focusableIfEmpty, `${page.name} loading focusableIfEmpty`).toBe(true);
      expect(loadingRoot.props.noFocusRing, `${page.name} loading noFocusRing`).toBe(true);
      expect(loadingTree.some((node) => node.type === "SteamSpinner"), `${page.name} loading spinner`).toBe(true);
      (loadingRoot.props.onCancelButton as () => void)();
      expect(state.ui.navigateBack, `${page.name} loading B back`).toHaveBeenCalledOnce();

      // Flush effects from the loading render so async loading resolves and replaces the spinner.
      let loadedView: React.ReactNode = null;
      for (let pass = 0; pass < 3; pass += 1) {
        const effects = state.pendingEffects.splice(0);
        for (const { index, effect } of effects) state.effectCleanup[index] = effect() || undefined;
        await Promise.resolve();
        await Promise.resolve();
        loadedView = renderOnce(page.render);
      }
      const loadedTree = nodes(loadedView);
      const loadedRoot = loadedTree.find((node) => node.type === "Focusable")!;
      expect(loadedRoot.props.autoFocus, `${page.name} loaded autoFocus`).toBe(true);
      expect(loadedRoot.props.focusableIfEmpty, `${page.name} loaded focusableIfEmpty`).toBe(true);
      const scopeClass = page.firstControlScopeClass;
      const scopeIndex = scopeClass ? loadedTree.findIndex((node) => String(node.props.className ?? "").includes(scopeClass)) : 0;
      expect(scopeIndex, `${page.name} control scope`).toBeGreaterThan(-1);
      const firstControl = loadedTree.slice(scopeIndex).find((node) =>
        node.type === "DropdownItem" || node.type === "ButtonItem" || node.type === "DialogButton" || node.type === "TextField",
      )!;
      expect(firstControl.type, `${page.name} first control type`).toBe(page.firstControlType);
      if (page.firstControlLabel) {
        expect(firstControl.props.label, `${page.name} first control label`).toBe(page.firstControlLabel);
      }
      if (page.firstControlAction) {
        expect(firstControl.props["data-manage-action"] ?? firstControl.props["data-tracking-action"], `${page.name} first control action`).toBe(page.firstControlAction);
      }
      expect(firstControl.props.disabled, `${page.name} first control enabled`).not.toBe(true);
      state.ui.navigateBack.mockClear();
      (loadedRoot.props.onCancelButton as () => void)();
      expect(state.ui.navigateBack, `${page.name} loaded B back`).toHaveBeenCalledOnce();
    }

    // GameActivityPage mounts pinned header + Storage scope pills, binds Y sort & Menu refresh, and leaves on first B press.
    state.hookCursor = 0;
    state.states = [];
    state.memoValues = [];
    state.memoDeps = [];
    state.effectDeps = [];
    state.effectCleanup = [];
    state.pendingEffects = [];
    const activityLoadingTree = nodes(renderOnce(() => GameActivityPage({ gameId: game.id })));
    const activityLoadingRoot = activityLoadingTree.find((node) => node.type === "Focusable")!;
    expect(activityLoadingRoot.props.autoFocus).toBe(true);
    expect(activityLoadingRoot.props.focusableIfEmpty).toBe(true);
    expect(activityLoadingTree.some((node) => node.type === "SteamSpinner")).toBe(true);
    const activityTree = nodes(await renderWithEffects(() => GameActivityPage({ gameId: game.id })));
    const activityRoot = activityTree.find((node) => node.type === "Focusable")!;
    expect(activityRoot.props.autoFocus).toBe(true);
    expect(activityRoot.props.focusableIfEmpty).toBe(true);
    expect(activityRoot.props.onSecondaryActionDescription).toBe("playtimeScreens.sortActionHint");
    expect(activityRoot.props.onMenuActionDescription).toBe("playtimeScreens.refreshActionHint");
    expect(activityTree.some((node) => node.type === "Focusable" && node.props["data-activity-scope"] === "all")).toBe(true);
    state.ui.navigateBack.mockClear();
    (activityRoot.props.onCancelButton as () => void)();
    expect(state.ui.navigateBack).toHaveBeenCalledOnce();

    // ReportsPage mounts inside ScrollPanel with Artwork-style bumper pills and leaves on first B press.
    state.hookCursor = 0;
    state.states = [];
    state.memoValues = [];
    state.memoDeps = [];
    state.effectDeps = [];
    state.effectCleanup = [];
    state.pendingEffects = [];
    const reportsTree = nodes(await renderWithEffects(() => ReportsPage()));
    const reportsRoot = reportsTree.find((node) => node.type === "Focusable")!;
    expect(reportsRoot.props.autoFocus).toBe(true);
    expect(reportsRoot.props.focusableIfEmpty).toBe(true);
    expect(reportsRoot.props.onSecondaryActionDescription).toBe("editor.artwork.filterActionHint");
    expect(reportsRoot.props.onOptionsActionDescription).toBe("playtimeScreens.sortActionHint");
    expect(reportsRoot.props.onMenuActionDescription).toBe("playtimeSetup.otherActions");
    const filterAction = reportsTree.find((node) => node.type === "DialogButton" && node.props["data-reports-action"] === "filter")!;
    expect(filterAction.props.onOKActionDescription).toBe("editor.artwork.filterActionHint");
    const sortAction = reportsTree.find((node) => node.type === "DialogButton" && node.props["data-reports-action"] === "sort")!;
    expect(sortAction.props.onOKActionDescription).toBe("playtimeScreens.sortActionHint");
    const allScopeAction = reportsTree.find((node) => node.type === "Focusable" && node.props["data-reports-scope"] === "all")!;
    expect(allScopeAction.props.onOKActionDescription).toBe("playtimeScreens.allDevices");
    const gameRowAction = reportGameRows(reportsTree)[0]!;
    expect(gameRowAction.props.onOKActionDescription).toBe("playtimeScreens.gameActivityActionHint");
    state.ui.navigateBack.mockClear();
    (reportsRoot.props.onCancelButton as () => void)();
    expect(state.ui.navigateBack).toHaveBeenCalledOnce();
  });

  it("restores the active Reports tab and activated game row focus when returning from Game activity", async () => {
    vi.useFakeTimers();
    try {
      const setHistory = (pathname: string, key: string) =>
        vi.stubGlobal("SteamUIStore", {
          WindowStore: { GamepadUIMainWindowInstance: { m_history: { location: { pathname, key, state: { FocusNavHistoryID: `State_${key}` } } } } },
        });
      const resetHooks = () => {
        state.hookCursor = 0;
        state.states = [];
        state.memoValues = [];
        state.memoDeps = [];
        state.effectDeps = [];
        state.effectCleanup = [];
        state.pendingEffects = [];
      };

      setHistory("/decky-metadata-playtime/reports", "rep1");
      let view = await renderWithEffects(() => ReportsPage());
      let root = nodes(view);
      (reportTabButton(root, "allTime").props.onActivate as () => void)();
      view = await renderWithEffects(() => ReportsPage());
      const allTimeTree = nodes(view);
      const gameRow = reportGameRows(allTimeTree)[0]!;
      expect(gameRow.props.navKey).toBe(`playtime-game-${game.id}`);
      expect(gameRow.props["data-playtime-focus-key"]).toBe(`playtime-game-${game.id}`);
      (gameRow.props.onActivate as () => void)();
      expect(state.ui.navigate).toHaveBeenCalledWith(`/decky-metadata-playtime/game/${game.id}`);

      // Game activity leaves on one B press.
      resetHooks();
      setHistory(`/decky-metadata-playtime/game/${game.id}`, "game1");
      const activityRoot = nodes(await renderWithEffects(() => GameActivityPage({ gameId: game.id })))
        .find((node) => node.type === "Focusable")!;
      state.ui.navigateBack.mockClear();
      (activityRoot.props.onCancelButton as () => void)();
      expect(state.ui.navigateBack).toHaveBeenCalledOnce();

      // Returning to Reports on the same history entry restores the All Time tab and focuses the activated game row once loaded.
      resetHooks();
      setHistory("/decky-metadata-playtime/reports", "rep1");
      const targetRow = {
        isConnected: true,
        getAttribute: (name: string) => name === "data-playtime-focus-key" ? `playtime-game-${game.id}` : null,
        contains: () => false,
      } as unknown as HTMLElement;
      let returnedView = renderOnce(() => ReportsPage());
      const returnedTree = nodes(returnedView);
      const returnedRoot = returnedTree.find((node) => node.type === "Focusable")!;
      expect(activeReportTab(returnedTree)).toBe("allTime");
      (returnedRoot.props.ref as { current: unknown }).current = {
        contains: () => true,
        querySelectorAll: (selector: string) => selector === "[data-playtime-focus-key]" ? [targetRow] : [],
      };
      for (let pass = 0; pass < 3; pass += 1) {
        const effects = state.pendingEffects.splice(0);
        for (const { index, effect } of effects) state.effectCleanup[index] = effect() || undefined;
        await Promise.resolve();
        await Promise.resolve();
        returnedView = renderOnce(() => ReportsPage());
      }
      vi.advanceTimersByTime(30);
      expect(state.nativeFocus.takeNativeFocus).toHaveBeenCalledWith(targetRow);

      // Focus outside the page (for example, in a popup) must not be stolen.
      state.nativeFocus.takeNativeFocus.mockClear();
      const activeRow = reportGameRows(nodes(returnedView))[0]!;
      (activeRow.props.onActivate as () => void)();
      resetHooks();
      setHistory(`/decky-metadata-playtime/game/${game.id}`, "game2");
      const secondActivityRoot = nodes(await renderWithEffects(() => GameActivityPage({ gameId: game.id })))
        .find((node) => node.type === "Focusable")!;
      (secondActivityRoot.props.onCancelButton as () => void)();
      resetHooks();
      state.api.dailyStatisticsForPeriod.mockResolvedValueOnce(daily("2025-01-02"));
      setHistory("/decky-metadata-playtime/reports", "rep1");
      const outside = {} as Element;
      state.nativeFocus.nativeFocusedElement.mockReturnValue(outside);
      let outsideView = renderOnce(() => ReportsPage());
      const outsideRoot = nodes(outsideView).find((node) => node.type === "Focusable")!;
      (outsideRoot.props.ref as { current: unknown }).current = {
        contains: () => false,
        querySelectorAll: () => [targetRow],
      };
      for (let pass = 0; pass < 3; pass += 1) {
        const effects = state.pendingEffects.splice(0);
        for (const { index, effect } of effects) state.effectCleanup[index] = effect() || undefined;
        await Promise.resolve();
        await Promise.resolve();
        outsideView = renderOnce(() => ReportsPage());
      }
      vi.advanceTimersByTime(30);
      expect(state.nativeFocus.takeNativeFocus).not.toHaveBeenCalled();

      // A fresh Reports visit on a new history entry starts on Weekly without re-focusing an old game row.
      state.nativeFocus.takeNativeFocus.mockClear();
      resetHooks();
      setHistory("/decky-metadata-playtime/reports", "rep2");
      const freshView = await renderWithEffects(() => ReportsPage());
      expect(activeReportTab(nodes(freshView))).toBe("weekly");
      vi.advanceTimersByTime(30);
      expect(state.nativeFocus.takeNativeFocus).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it("restores the Reports scroll position after focus, even when the activated row already has focus", async () => {
    vi.useFakeTimers();
    try {
      const setHistory = (pathname: string, key: string) =>
        vi.stubGlobal("SteamUIStore", {
          WindowStore: { GamepadUIMainWindowInstance: { m_history: { location: { pathname, key, state: { FocusNavHistoryID: `State_${key}` } } } } },
        });
      const resetHooks = () => {
        state.hookCursor = 0;
        state.states = [];
        state.memoValues = [];
        state.memoDeps = [];
        state.effectDeps = [];
        state.effectCleanup = [];
        state.pendingEffects = [];
      };

      setHistory("/decky-metadata-playtime/reports", "reports-scroll");
      const view = await renderWithEffects(() => ReportsPage());
      const row = reportGameRows(nodes(view))[0]!;
      const scrollEl = { scrollTop: 720 } as HTMLElement;
      const shell = nodes(view).find((node) => node.type === "Focusable"
        && String(node.props.className).includes("GamepadDialogContent")
        && node.props.ref)!;
      (shell.props.ref as { current: unknown }).current = {
        querySelector: (selector: string) => selector === ".decky-metadata-playtime-scroll" ? scrollEl : null,
      };
      (row.props.onActivate as () => void)();
      expect(state.ui.navigate).toHaveBeenCalledWith(`/decky-metadata-playtime/game/${game.id}`);

      resetHooks();
      setHistory("/decky-metadata-playtime/reports", "reports-scroll");
      const targetRow = {
        isConnected: true,
        getAttribute: (name: string) => name === "data-playtime-focus-key" ? `playtime-game-${game.id}` : null,
        contains: () => false,
      } as unknown as HTMLElement;
      const returnedScrollEl = { scrollTop: 0 } as HTMLElement;
      state.nativeFocus.nativeFocusedElement.mockReturnValue(targetRow);
      state.nativeFocus.takeNativeFocus.mockClear();
      let returnedView = renderOnce(() => ReportsPage());
      const returnedRoot = nodes(returnedView).find((node) => node.type === "Focusable")!;
      (returnedRoot.props.ref as { current: unknown }).current = {
        contains: (element: Element) => element === targetRow,
        querySelectorAll: (selector: string) => selector === "[data-playtime-focus-key]" ? [targetRow] : [],
        querySelector: (selector: string) => selector === ".decky-metadata-playtime-scroll" ? returnedScrollEl : null,
      };
      for (let pass = 0; pass < 3; pass += 1) {
        const effects = state.pendingEffects.splice(0);
        for (const { index, effect } of effects) state.effectCleanup[index] = effect() || undefined;
        await Promise.resolve();
        await Promise.resolve();
        returnedView = renderOnce(() => ReportsPage());
      }
      vi.advanceTimersByTime(30);
      // Already-focused row: focus is not stolen, but the scroll offset is still restored.
      expect(state.nativeFocus.takeNativeFocus).not.toHaveBeenCalled();
      expect(returnedScrollEl.scrollTop).toBe(720);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it.each(["scope", "sort"] as const)("does not restore the Reports game row after a %s change during loading", async (interaction) => {
    vi.useFakeTimers();
    try {
      const setHistory = (pathname: string, key: string) =>
        vi.stubGlobal("SteamUIStore", {
          WindowStore: { GamepadUIMainWindowInstance: { m_history: { location: { pathname, key, state: { FocusNavHistoryID: `State_${key}` } } } } },
        });
      const resetHooks = () => {
        state.hookCursor = 0;
        state.states = [];
        state.memoValues = [];
        state.memoDeps = [];
        state.effectDeps = [];
        state.effectCleanup = [];
        state.pendingEffects = [];
      };

      setHistory("/decky-metadata-playtime/reports", `reports-${interaction}`);
      let view = await renderWithEffects(() => ReportsPage());
      let reportTree = nodes(view);
      (reportGameRows(reportTree)[0]!.props.onActivate as () => void)();
      resetHooks();
      setHistory(`/decky-metadata-playtime/game/${game.id}`, `game-${interaction}`);
      const activity = nodes(await renderWithEffects(() => GameActivityPage({ gameId: game.id })))
        .find((node) => node.type === "Focusable")!;
      (activity.props.onCancelButton as () => void)();

      const pendingDaily = Promise.withResolvers<ReturnType<typeof daily>>();
      state.api.dailyStatisticsForPeriod.mockReturnValueOnce(pendingDaily.promise);
      const resolveDaily = pendingDaily.resolve;
      resetHooks();
      setHistory("/decky-metadata-playtime/reports", `reports-${interaction}`);
      let returnedView = renderOnce(() => ReportsPage());
      const returnedTree = nodes(returnedView);
      const root = returnedTree.find((node) => node.type === "Focusable")!;
      const target = {
        isConnected: true,
        getAttribute: (name: string) => name === "data-playtime-focus-key" ? `playtime-game-${game.id}` : null,
        contains: () => false,
      } as unknown as HTMLElement;
      const focused = {} as Element;
      (root.props.ref as { current: unknown }).current = {
        contains: (element: Element) => element === focused,
        querySelectorAll: () => [target],
      };
      state.nativeFocus.nativeFocusedElement.mockReturnValue(focused);
      const loadingEffects = state.pendingEffects.splice(0);
      for (const { index, effect } of loadingEffects) state.effectCleanup[index] = effect() || undefined;

      if (interaction === "scope") {
        const allPill = returnedTree.find((node) => node.type === "Focusable" && node.props["data-reports-scope"] === "all")!;
        (allPill.props.onActivate as () => void)();
      } else {
        (root.props.onOptionsButton as (event: { currentTarget: unknown }) => void)({ currentTarget: null });
        const menu = lastCall(state.ui.showContextMenu.mock.calls)[0] as React.ReactElement;
        const nameItem = nodes(menu).find((node) => node.type === "MenuItem" && String(node.props.children).includes("playtimeSetup.sort_name"))!;
        (nameItem.props.onSelected as () => void)();
      }

      resolveDaily(daily("2026-01-02"));
      returnedView = await renderWithEffects(() => ReportsPage());
      expect(nodes(returnedView).some((node) => node.type === "SteamSpinner")).toBe(false);
      vi.advanceTimersByTime(30);
      expect(state.nativeFocus.takeNativeFocus).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it("shows disabled and conflict notices without loading report data", () => {
    state.snapshot.settings.enabled = false;
    let tree = nodes(ReportsPage());
    expect(tree.some((node) => node.type === "Field" && node.props.description === "playtimeScreens.disabledNotice")).toBe(true);
    expect(state.api.dailyStatisticsForPeriod).not.toHaveBeenCalled();
    state.snapshot.settings.enabled = true;
    state.snapshot.conflict.pluginName = "PlayTime";
    tree = nodes(ReportsPage());
    expect(tree.some((node) => node.type === "Field" && String(node.props.description).includes("PlayTime"))).toBe(true);
    expect(state.api.dailyStatisticsForPeriod).not.toHaveBeenCalled();
  });

  it("selects the latest Weekly day with playtime, not the longest one", async () => {
    const shiftDay = (iso: string, days: number) => {
      const date = new Date(`${iso}T00:00:00`);
      date.setDate(date.getDate() + days);
      return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    };
    state.api.dailyStatisticsForPeriod.mockImplementation(async ({ start_date }: { start_date: string }) => ({
      data: [
        { date: start_date, games: [{ game, totalTime: 7200, sessions: [session], lastSession: session }], total: 7200 },
        { date: shiftDay(start_date, 2), games: [{ game, totalTime: 600, sessions: [session], lastSession: session }], total: 600 },
      ],
      hasPrev: false,
      hasNext: false,
    }));
    const tree = nodes(await renderWithEffects(() => ReportsPage()));
    const dayCols = tree.filter((node) => node.type === "Focusable" && typeof node.props["data-reports-day"] === "string");
    const selected = dayCols
      .filter((node) => String(node.props.className).includes(" is-selected"))
      .map((node) => node.props["data-reports-day"]);
    expect(selected).toEqual([shiftDay(String(dayCols[0]!.props["data-reports-day"]), 2)]);
  });

  it("renders stacked per-game colored segments in Weekly bars and opens DailyReportPage only for days with playtime", async () => {
    const game2 = { id: "99", name: "Balatro" };
    state.api.dailyStatisticsForPeriod.mockImplementation(async ({ start_date }: { start_date: string }) => ({
      data: [{
        date: start_date,
        games: [
          { game, totalTime: 3600, sessions: [session], lastSession: session },
          { game: game2, totalTime: 1800, sessions: [{ ...session, sessionId: "sess-2" }], lastSession: session },
        ],
        total: 5400,
      }],
      hasPrev: false,
      hasNext: false,
    }));

    const tree = nodes(await renderWithEffects(() => ReportsPage()));
    const dayCols = tree.filter((node) => node.type === "Focusable" && typeof node.props["data-reports-day"] === "string");
    expect(dayCols).toHaveLength(7);

    // Day 0 has 2 games stacked with 2 distinct colors
    const firstDaySegs = nodes(dayCols[0]!).filter((node) => String(node.props.className ?? "").includes("__daily-seg"));
    expect(firstDaySegs).toHaveLength(2);
    const colors = firstDaySegs.map((seg) => (seg.props.style as Record<string, string>).background);
    expect(colors[0]).not.toBe(colors[1]);

    // Clicking an empty day (day 1) does NOT navigate
    (dayCols[1]!.props.onActivate as () => void)();
    expect(state.ui.navigate).not.toHaveBeenCalled();

    // Clicking day 0 (has playtime) opens the Daily Report route for that date
    const activeDate = String(dayCols[0]!.props["data-reports-day"]);
    (dayCols[0]!.props.onActivate as () => void)();
    expect(state.ui.navigate).toHaveBeenCalledWith(`/decky-metadata-playtime/day/${encodeURIComponent(activeDate)}`);
  });

  it("renders combined DailyReportPage with 24h timeline, expandable game drawers, and inline session edit/delete", async () => {
    const game2 = { id: "99", name: "Balatro" };
    const s1 = { sessionId: "s1", date: "2026-12-09T10:15:00", duration: 3600, migrated: null, checksum: null, deviceId: "local-device-id" };
    const s2 = { sessionId: "s2", date: "2026-12-09T18:30:00", duration: 1800, migrated: null, checksum: null, deviceId: "remote-device-id" };
    state.api.dailyStatisticsForPeriod.mockResolvedValue({
      data: [{
        date: "2026-12-09",
        games: [
          { game, totalTime: 3600, sessions: [s1], lastSession: s1 },
          { game: game2, totalTime: 1800, sessions: [s2], lastSession: s2 },
        ],
        total: 5400,
      }],
      hasPrev: true,
      hasNext: true,
    });

    let tree = nodes(await renderWithEffects(() => DailyReportPage({ date: "2026-12-09" })));
    const blocks = tree.filter((node) => node.type === "Focusable" && typeof node.props["data-timeline-session"] === "string");
    expect(blocks).toHaveLength(2);

    // Selecting game2's timeline block expands game2's inline drawer and exposes Edit / Delete session buttons
    const game2Block = blocks.find((b) => b.props["data-timeline-session"] === "s2")!;
    (game2Block.props.onActivate as () => void)();
    tree = nodes(renderOnce(() => DailyReportPage({ date: "2026-12-09" })));
    const editBtn = tree.find((node) => node.type === "DialogButton" && node.props["data-daily-session-edit"] === "s2")!;
    const deleteBtn = tree.find((node) => node.type === "DialogButton" && node.props["data-daily-session-delete"] === "s2")!;
    expect(editBtn).toBeDefined();
    expect(deleteBtn).toBeDefined();

    // Clicking Edit opens SessionEditModal; clicking Delete opens destructive confirm and calls deleteSession
    (editBtn.props.onClick as () => void)();
    expect(state.ui.showModal).toHaveBeenCalledTimes(1);
    (deleteBtn.props.onClick as () => void)();
    const confirmModal = lastModal<ConfirmProps>();
    expect(confirmModal.props.bDestructiveWarning).toBe(true);
    await confirmModal.props.onOK();
    expect(state.api.deleteSession).toHaveBeenCalledWith("s2");
  });

  it("keeps the Daily drawers and the edited session's opener mounted while a save refresh reloads", async () => {
    const pendingRefresh = Promise.withResolvers<ReturnType<typeof daily>>();
    state.api.dailyStatisticsForPeriod
      .mockResolvedValueOnce(daily("2026-01-02"))
      .mockImplementationOnce(() => pendingRefresh.promise);
    let view = await renderWithEffects(() => DailyReportPage({ date: "2026-01-02" }));
    (nodes(view).find((node) => node.props["data-daily-game-toggle"] === game.id)!.props.onActivate as () => void)();
    view = renderOnce(() => DailyReportPage({ date: "2026-01-02" }));
    const editButton = nodes(view).find(
      (node) => node.type === "DialogButton" && node.props["data-daily-session-edit"] === "sess-1",
    )!;
    (editButton.props.onClick as () => void)();
    lastModal<{ onSaved: () => void }>().props.onSaved();

    // Render once so the save's refresh effect is queued, run it, then render mid-reload.
    view = renderOnce(() => DailyReportPage({ date: "2026-01-02" }));
    for (const { index, effect } of state.pendingEffects.splice(0)) state.effectCleanup[index] = effect() || undefined;
    view = renderOnce(() => DailyReportPage({ date: "2026-01-02" }));
    expect(state.api.dailyStatisticsForPeriod).toHaveBeenCalledTimes(2);
    const midReload = nodes(view);
    expect(midReload.some((node) => node.type === "SteamSpinner")).toBe(false);
    expect(midReload.some(
      (node) => node.type === "DialogButton" && node.props["data-daily-session-edit"] === "sess-1",
    )).toBe(true);

    pendingRefresh.resolve(daily("2026-01-02"));
    view = await renderWithEffects(() => DailyReportPage({ date: "2026-01-02" }));
    expect(nodes(view).some(
      (node) => node.type === "DialogButton" && node.props["data-daily-session-edit"] === "sess-1",
    )).toBe(true);
  });

  it("keeps the loaded Daily day mounted while the previous day loads, then shows it collapsed", async () => {
    const pendingDay = Promise.withResolvers<ReturnType<typeof daily>>();
    state.api.dailyStatisticsForPeriod
      .mockResolvedValueOnce(daily("2026-01-02"))
      .mockImplementationOnce(() => pendingDay.promise);
    const prev = (view: React.ReactNode) => nodes(view).find((node) => node.props["data-daily-nav"] === "prev")!;
    const openers = (view: React.ReactNode) => nodes(view).filter((node) => typeof node.props["data-daily-open-game"] === "string");
    let view = await renderWithEffects(() => DailyReportPage({ date: "2026-01-02" }));
    expect(openers(view)).toHaveLength(0);
    (nodes(view).find((node) => node.props["data-daily-game-toggle"] === game.id)!.props.onActivate as () => void)();
    view = renderOnce(() => DailyReportPage({ date: "2026-01-02" }));
    expect(openers(view)).toHaveLength(1);
    (prev(view).props.onClick as () => void)();

    view = renderOnce(() => DailyReportPage({ date: "2026-01-02" }));
    for (const { index, effect } of state.pendingEffects.splice(0)) state.effectCleanup[index] = effect() || undefined;
    view = renderOnce(() => DailyReportPage({ date: "2026-01-02" }));
    expect(lastCall(state.api.dailyStatisticsForPeriod.mock.calls)[0].start_date).toBe("2026-01-01");
    // Swapping the loaded day for the full-page spinner flashed the Steam logo on L2/R2 steps.
    expect(nodes(view).some((node) => node.type === "SteamSpinner")).toBe(false);
    expect(nodes(view).some((node) => node.props["data-daily-game-toggle"] === game.id)).toBe(true);
    // The previous day's rows must not expand or edit while the new day loads.
    (nodes(view).find((node) => node.props["data-daily-game-toggle"] === game.id)!.props.onActivate as () => void)();
    (nodes(view).find((node) => typeof node.props["data-timeline-session"] === "string")!.props.onActivate as () => void)();
    view = renderOnce(() => DailyReportPage({ date: "2026-01-02" }));
    expect(openers(view)).toHaveLength(0);
    (prev(view).props.onClick as () => void)();
    view = renderOnce(() => DailyReportPage({ date: "2026-01-02" }));
    for (const { index, effect } of state.pendingEffects.splice(0)) state.effectCleanup[index] = effect() || undefined;
    expect(state.api.dailyStatisticsForPeriod).toHaveBeenCalledTimes(2);

    pendingDay.resolve(daily("2026-01-01"));
    view = await renderWithEffects(() => DailyReportPage({ date: "2026-01-02" }));
    expect(openers(view)).toHaveLength(0);
    (prev(view).props.onClick as () => void)();
    await renderWithEffects(() => DailyReportPage({ date: "2026-01-02" }));
    expect(lastCall(state.api.dailyStatisticsForPeriod.mock.calls)[0].start_date).toBe("2025-12-31");
  });

  it("skips Daily days without playtime when the setting is on", async () => {
    state.snapshot.settings.skipEmptyDays = true;
    state.api.dailyStatisticsForPeriod
      .mockResolvedValueOnce({ ...daily("2026-01-10"), hasNext: true, prevDay: "2026-01-03", nextDay: null })
      .mockResolvedValue({ ...daily("2026-01-03"), prevDay: null, nextDay: "2026-01-10" });
    const nav = (view: React.ReactNode, which: string) => nodes(view).find((node) => node.props["data-daily-nav"] === which)!;
    let view = await renderWithEffects(() => DailyReportPage({ date: "2026-01-10" }));
    // hasNext alone does not enable Next: no later day has playtime.
    expect(nav(view, "next").props["aria-disabled"]).toBe("true");
    (nav(view, "prev").props.onClick as () => void)();
    view = await renderWithEffects(() => DailyReportPage({ date: "2026-01-10" }));
    expect(lastCall(state.api.dailyStatisticsForPeriod.mock.calls)[0].start_date).toBe("2026-01-03");
    expect(nav(view, "prev").props["aria-disabled"]).toBe("true");

    const shell = nodes(view).find((node) => node.type === "Focusable" && node.props.onButtonDown)!;
    (shell.props.onButtonDown as (event: ButtonDownEvent) => void)({ detail: { button: state.gamepadButton.TRIGGER_RIGHT }, preventDefault: vi.fn() });
    await renderWithEffects(() => DailyReportPage({ date: "2026-01-10" }));
    expect(lastCall(state.api.dailyStatisticsForPeriod.mock.calls)[0].start_date).toBe("2026-01-10");
  });

  it("drops stale day bounds when skipping empty days and a day load fails", async () => {
    state.snapshot.settings.skipEmptyDays = true;
    state.api.dailyStatisticsForPeriod
      .mockResolvedValueOnce({ ...daily("2026-01-10"), hasNext: true, prevDay: "2026-01-03", nextDay: "2026-01-14" })
      .mockRejectedValueOnce(new Error("day read failed"));
    const nav = (view: React.ReactNode, which: string) => nodes(view).find((node) => node.props["data-daily-nav"] === which)!;
    let view = await renderWithEffects(() => DailyReportPage({ date: "2026-01-10" }));
    (nav(view, "next").props.onClick as () => void)();
    view = await renderWithEffects(() => DailyReportPage({ date: "2026-01-10" }));
    expect(state.api.dailyStatisticsForPeriod).toHaveBeenCalledTimes(2);
    expect(lastCall(state.api.dailyStatisticsForPeriod.mock.calls)[0].start_date).toBe("2026-01-14");
    // The failed day must not keep the old day's skip bounds or step to its prevDay/nextDay.
    expect(nodes(view).some((node) => node.props.children === "day read failed")).toBe(true);
    expect(nav(view, "prev").props["aria-disabled"]).toBe("true");
    expect(nav(view, "next").props["aria-disabled"]).toBe("true");
    const shell = nodes(view).find((node) => node.type === "Focusable" && node.props.onButtonDown)!;
    const preventDefault = vi.fn();
    (shell.props.onButtonDown as (event: ButtonDownEvent) => void)({ detail: { button: state.gamepadButton.TRIGGER_LEFT }, preventDefault });
    (shell.props.onButtonDown as (event: ButtonDownEvent) => void)({ detail: { button: state.gamepadButton.TRIGGER_RIGHT }, preventDefault });
    await renderWithEffects(() => DailyReportPage({ date: "2026-01-10" }));
    expect(preventDefault).not.toHaveBeenCalled();
    expect(state.api.dailyStatisticsForPeriod).toHaveBeenCalledTimes(2);
  });

  it("keeps non-overlapping timeline sessions in one lane and stacks only overlapping sessions", async () => {
    const game2 = { id: "99", name: "Balatro" };
    const first = { sessionId: "lane-1", date: "2026-12-09T10:00:00", duration: 3600, migrated: null, checksum: null, deviceId: "local-device-id" };
    const adjacent = { sessionId: "lane-2", date: "2026-12-09T11:00:00", duration: 1800, migrated: null, checksum: null, deviceId: "local-device-id" };
    const overlapping = { sessionId: "lane-3", date: "2026-12-09T10:30:00", duration: 1800, migrated: null, checksum: null, deviceId: "local-device-id" };
    const renderDay = async (second: typeof adjacent) => {
      state.api.dailyStatisticsForPeriod.mockResolvedValue({
        data: [{
          date: "2026-12-09",
          games: [
            { game, totalTime: 3600, sessions: [first], lastSession: first },
            { game: game2, totalTime: 1800, sessions: [second], lastSession: second },
          ],
          total: 5400,
        }],
        hasPrev: false,
        hasNext: false,
      });
      return nodes(await renderWithEffects(() => DailyReportPage({ date: "2026-12-09" })));
    };
    const timelineBlocks = (tree: TestElement[]) => tree
      .filter((node) => node.type === "Focusable" && typeof node.props["data-timeline-session"] === "string");
    const trackNode = (tree: TestElement[]) => tree
      .find((node) => node.type === "Focusable" && String(node.props.className ?? "").includes("__timeline-track"))!;

    // A session that starts exactly when the previous one ends shares the first lane.
    let tree = await renderDay(adjacent);
    let blocks = timelineBlocks(tree);
    const top = (block: TestElement) => stylePx(styleValue(block, "top"));
    const bottom = (block: TestElement) => top(block) + stylePx(styleValue(block, "height"));
    expect(blocks).toHaveLength(2);
    expect(top(blocks[0]!)).toBe(top(blocks[1]!));
    expect(bottom(blocks[1]!)).toBeLessThanOrEqual(stylePx(styleValue(trackNode(tree), "height")));

    // Overlapping windows get a second lane instead of covering each other.
    state.hookCursor = 0;
    state.states = [];
    state.memoValues = [];
    state.memoDeps = [];
    state.effectDeps = [];
    state.effectCleanup = [];
    state.pendingEffects = [];
    tree = await renderDay(overlapping);
    blocks = timelineBlocks(tree);
    expect(blocks).toHaveLength(2);
    expect(top(blocks[1]!)).toBeGreaterThanOrEqual(bottom(blocks[0]!));
    expect(bottom(blocks[1]!)).toBeLessThanOrEqual(stylePx(styleValue(trackNode(tree), "height")));
  });

  it("stacks short timeline sessions whose starts fall within the minimum block width", async () => {
    const first = { sessionId: "short-1", date: "2026-12-09T10:00:00", duration: 120, migrated: null, checksum: null, deviceId: "local-device-id" };
    const second = { sessionId: "short-2", date: "2026-12-09T10:04:00", duration: 120, migrated: null, checksum: null, deviceId: "local-device-id" };
    state.api.dailyStatisticsForPeriod.mockResolvedValue({
      data: [{
        date: "2026-12-09",
        games: [{ game, totalTime: 240, sessions: [first, second], lastSession: second }],
        total: 240,
      }],
      hasPrev: false,
      hasNext: false,
    });
    const tree = nodes(await renderWithEffects(() => DailyReportPage({ date: "2026-12-09" })));
    const blocks = tree.filter((node) => node.type === "Focusable" && typeof node.props["data-timeline-session"] === "string");
    // Both blocks render at the 0.8%-of-day minimum, so starts four minutes apart still overlap.
    const top = (block: TestElement) => stylePx(styleValue(block, "top"));
    const bottom = (block: TestElement) => top(block) + stylePx(styleValue(block, "height"));
    expect(blocks).toHaveLength(2);
    expect(top(blocks[1]!)).toBeGreaterThanOrEqual(bottom(blocks[0]!));
  });

  it("steps Daily timeline blocks chronologically on Left/Right and exits cleanly Up/Down", async () => {
    const game2 = { id: "99", name: "Balatro" };
    const s1 = { sessionId: "tl-1", date: "2026-12-09T10:00:00", duration: 3600, migrated: null, checksum: null, deviceId: "local-device-id" };
    const s2 = { sessionId: "tl-2", date: "2026-12-09T10:30:00", duration: 1800, migrated: null, checksum: null, deviceId: "local-device-id" };
    const s3 = { sessionId: "tl-3", date: "2026-12-09T14:00:00", duration: 1800, migrated: null, checksum: null, deviceId: "local-device-id" };
    state.api.dailyStatisticsForPeriod.mockResolvedValue({
      data: [{
        date: "2026-12-09",
        games: [
          { game, totalTime: 5400, sessions: [s1, s3], lastSession: s3 },
          { game: game2, totalTime: 1800, sessions: [s2], lastSession: s2 },
        ],
        total: 7200,
      }],
      hasPrev: false,
      hasNext: false,
    });
    const tree = nodes(await renderWithEffects(() => DailyReportPage({ date: "2026-12-09" })));
    const blocks = tree.filter((node) => node.type === "Focusable" && typeof node.props["data-timeline-session"] === "string");
    expect(blocks.map((b) => b.props["data-timeline-session"])).toEqual(["tl-1", "tl-2", "tl-3"]);

    const blockEls: Record<string, HTMLElement> = {
      "tl-1": { id: "tl-1", isConnected: true } as HTMLElement,
      "tl-2": { id: "tl-2", isConnected: true } as HTMLElement,
      "tl-3": { id: "tl-3", isConnected: true } as HTMLElement,
    };
    const scopeEl = { id: "scope-device", isConnected: true } as HTMLElement;
    const gameRowEl = { id: "game-row-0", isConnected: true } as HTMLElement;
    const shell = tree.find((node) => node.type === "Focusable"
      && String(node.props.className ?? "").includes("GamepadDialogContent")
      && node.props.ref)!;
    (shell.props.ref as { current: unknown }).current = {
      querySelector: (selector: string) => {
        const tlMatch = /\[data-timeline-session="([^"]+)"\]/.exec(selector);
        if (tlMatch) return blockEls[tlMatch[1]!] ?? null;
        if (selector.includes("data-daily-scope")) return scopeEl;
        if (selector.includes("data-daily-game-toggle")) return gameRowEl;
        return null;
      },
    };

    const dirEvent = (button: number) => ({
      detail: { button },
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    });

    // Right from lane-0 block 0 steps chronologically into overlapping lane-1 block 1.
    const right0 = dirEvent(state.gamepadButton.DIR_RIGHT);
    (blocks[0]!.props.onGamepadDirection as (evt: ReturnType<typeof dirEvent>) => void)(right0);
    expect(right0.preventDefault).toHaveBeenCalledOnce();
    expect(state.nativeFocus.takeNativeFocus).toHaveBeenLastCalledWith(blockEls["tl-2"]);

    // Left from block 0 clamps instead of falling off the timeline.
    state.nativeFocus.takeNativeFocus.mockClear();
    const left0 = dirEvent(state.gamepadButton.DIR_LEFT);
    (blocks[0]!.props.onGamepadDirection as (evt: ReturnType<typeof dirEvent>) => void)(left0);
    expect(left0.preventDefault).toHaveBeenCalledOnce();
    expect(state.nativeFocus.takeNativeFocus).not.toHaveBeenCalled();

    // Up exits cleanly to the active scope pill; Down exits cleanly to the first game row.
    const up1 = dirEvent(state.gamepadButton.DIR_UP);
    (blocks[1]!.props.onGamepadDirection as (evt: ReturnType<typeof dirEvent>) => void)(up1);
    expect(up1.preventDefault).toHaveBeenCalledOnce();
    expect(state.nativeFocus.takeNativeFocus).toHaveBeenLastCalledWith(scopeEl);

    const down1 = dirEvent(state.gamepadButton.DIR_DOWN);
    (blocks[1]!.props.onGamepadDirection as (evt: ReturnType<typeof dirEvent>) => void)(down1);
    expect(down1.preventDefault).toHaveBeenCalledOnce();
    expect(state.nativeFocus.takeNativeFocus).toHaveBeenLastCalledWith(gameRowEl);
  });

  it("stacks per-device month contributions and keeps unattributed time in the month total", async () => {
    const localSession = { sessionId: "month-local", date: "2026-10-18T14:00:00", duration: 1200, migrated: null, checksum: null, deviceId: "local-device-id" };
    const remoteSession = { sessionId: "month-remote", date: "2026-10-18T15:00:00", duration: 3600, migrated: null, checksum: null, deviceId: "peer-device-99" };
    const januarySession = { sessionId: "month-jan", date: "2026-01-02T10:00:00", duration: 600, migrated: null, checksum: null, deviceId: "local-device-id" };
    const marchLocal = { sessionId: "month-march-local", date: "2026-03-03T08:00:00", duration: 100, migrated: null, checksum: null, deviceId: "local-device-id" };
    const unattributed = { sessionId: "month-unknown", date: "2026-03-03T09:00:00", duration: 200, migrated: null, checksum: null, deviceId: null };
    state.snapshot.scope = "all";
    state.api.dailyStatisticsForPeriod.mockResolvedValue({
      data: [
        { date: "2026-01-02", games: [{ game, totalTime: 600, sessions: [januarySession], lastSession: januarySession }], total: 600 },
        { date: "2026-03-03", games: [{ game, totalTime: 300, sessions: [marchLocal, unattributed], lastSession: unattributed }], total: 300 },
        { date: "2026-10-18", games: [{ game, totalTime: 4800, sessions: [localSession, remoteSession], lastSession: remoteSession }], total: 4800 },
      ],
      hasPrev: false,
      hasNext: false,
    });

    const tree = nodes(await renderWithEffects(() => GameActivityPage({ gameId: game.id })));
    const monthColumn = (month: number) => tree
      .find((node) => node.type === "Focusable" && node.props["data-activity-month"] === month)!;
    const monthSegments = (month: number) => nodes(monthColumn(month))
      .filter((node) => typeof node.props["data-activity-month-device"] === "string");

    // October splits into local and remote contributions that reuse the device share colors.
    const october = monthSegments(9);
    expect(october.map((segment) => segment.props["data-activity-month-device"])).toEqual(["local-device-id", "peer-device-99"]);
    expect(october.map((segment) => segment.props["data-activity-month-seconds"])).toEqual([1200, 3600]);
    expect(october.map((segment) => stylePx(styleValue(segment, "height")))).toEqual([25, 75]);
    const octoberStack = nodes(monthColumn(9)).find((node) => node.props["data-activity-month-stack"] === 9)!;
    expect(octoberStack.props["data-activity-month-total"]).toBe(4800);
    expect(october.reduce((sum, segment) => sum + Number(segment.props["data-activity-month-seconds"]), 0)).toBe(4800);
    const shareColors = tree
      .filter((node) => String(node.props.className ?? "").includes("__usage-dot"))
      .map((node) => styleValue(node, "background"));
    expect(october.map((segment) => styleValue(segment, "background")).every((color) => shareColors.includes(color))).toBe(true);
    expect(new Set(october.map((segment) => styleValue(segment, "background"))).size).toBe(2);

    // A single-device month stays one full-height segment.
    const january = monthSegments(0);
    expect(january.map((segment) => segment.props["data-activity-month-device"])).toEqual(["local-device-id"]);
    expect(stylePx(styleValue(january[0]!, "height"))).toBe(100);

    // Time recorded without a device remains in the month total as an unknown segment.
    const march = monthSegments(2);
    expect(march.map((segment) => segment.props["data-activity-month-device"])).toEqual(["local-device-id", "unknown"]);
    expect(march.map((segment) => segment.props["data-activity-month-seconds"])).toEqual([100, 200]);
    expect(march.reduce((sum, segment) => sum + Number(segment.props["data-activity-month-seconds"]), 0)).toBe(300);
    expect(styleValue(march[1]!, "background")).not.toEqual(styleValue(march[0]!, "background"));
    expect(nodes(monthColumn(2)).some((node) => node.props["data-activity-month-total"] === 300)).toBe(true);

    // A month without playtime keeps the empty fill instead of an empty stack.
    expect(nodes(monthColumn(3)).some((node) => node.props["data-activity-month-stack"] === 3)).toBe(false);
  });

  it("focuses a timeline session without expanding it, then activation focuses the exact session and keeps it selected", async () => {
    const game2 = { id: "99", name: "Balatro" };
    const s1 = { sessionId: "s1", date: "2026-12-09T10:00:00", duration: 3600, migrated: null, checksum: null, deviceId: "local-device-id" };
    const s2 = { sessionId: "s2", date: "2026-12-09T12:00:00", duration: 1800, migrated: null, checksum: null, deviceId: "local-device-id" };
    state.api.dailyStatisticsForPeriod.mockResolvedValue({
      data: [{
        date: "2026-12-09",
        games: [
          { game, totalTime: 3600, sessions: [s1], lastSession: s1 },
          { game: game2, totalTime: 1800, sessions: [s2], lastSession: s2 },
        ],
        total: 5400,
      }],
      hasPrev: false,
      hasNext: false,
    });
    const dayTree = async () => nodes(await renderWithEffects(() => DailyReportPage({ date: "2026-12-09" })));
    const blockOf = (tree: TestElement[], key: string) => tree
      .find((node) => node.type === "Focusable" && node.props["data-timeline-session"] === key)!;
    const isSelected = (tree: TestElement[], key: string) => String(blockOf(tree, key).props.className ?? "").includes("is-selected");
    const hasSessionEdit = (tree: TestElement[], key: string) => tree
      .some((node) => node.type === "DialogButton" && node.props["data-daily-session-edit"] === key);

    let tree = await dayTree();
    // Every drawer starts collapsed; focusing a game's block must not expand it.
    (blockOf(tree, "s2").props.onGamepadFocus as () => void)();
    tree = nodes(renderOnce(() => DailyReportPage({ date: "2026-12-09" })));
    expect(isSelected(tree, "s2")).toBe(true);
    expect(hasSessionEdit(tree, "s1")).toBe(false);
    expect(hasSessionEdit(tree, "s2")).toBe(false);

    // Activation scrolls and takes native focus on the exact session's Edit button, not just the game drawer.
    const target = {
      isConnected: true,
      getAttribute: (name: string) => name === "data-daily-session-edit" ? "s2" : null,
      scrollIntoView: vi.fn(),
    } as unknown as HTMLElement;
    const shell = tree.find((node) => node.type === "Focusable"
      && String(node.props.className ?? "").includes("GamepadDialogContent")
      && node.props.ref)!;
    const shellRef = shell.props.ref as { current: unknown };
    shellRef.current = {
      querySelector: () => null,
      querySelectorAll: (selector: string) => selector.includes("data-daily-session-edit") ? [target] : [],
      contains: () => true,
    };
    (blockOf(tree, "s2").props.onActivate as () => void)();
    tree = await dayTree();
    expect(target.scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
    expect(state.nativeFocus.takeNativeFocus).toHaveBeenCalledWith(target);
    expect(hasSessionEdit(tree, "s2")).toBe(true);

    // The activated session stays selected across re-renders.
    tree = nodes(renderOnce(() => DailyReportPage({ date: "2026-12-09" })));
    expect(isSelected(tree, "s2")).toBe(true);
    expect(isSelected(tree, "s1")).toBe(false);
  });

  it("moves the Daily game outline with controller focus", async () => {
    const day = "2026-01-02";
    const otherGame = { id: "99", name: "Balatro" };
    const first = { ...session, sessionId: "sess-1", date: `${day}T10:00:00` };
    const later = { ...session, sessionId: "sess-2", date: `${day}T18:30:00` };
    state.api.dailyStatisticsForPeriod.mockResolvedValue({
      data: [{
        date: day,
        games: [
          { game, totalTime: 3600, sessions: [first], lastSession: first },
          { game: otherGame, totalTime: 1800, sessions: [later], lastSession: later },
        ],
        total: 5400,
      }],
      hasPrev: false,
      hasNext: false,
    });
    const outlined = (tree: TestElement[]) => tree
      .filter((node) => String(node.props.className ?? "").includes("is-highlighted"))
      .map((node) => node.props["data-daily-game-group"]);

    let tree = nodes(await renderWithEffects(() => DailyReportPage({ date: day })));
    expect(outlined(tree)).toEqual([]);
    expect(tree.some((node) => String(node.props.className ?? "").includes("__timeline-block is-selected"))).toBe(false);

    (tree.find((node) => node.type === "Focusable" && node.props["data-daily-game-toggle"] === otherGame.id)!
      .props.onGamepadFocus as () => void)();
    tree = nodes(renderOnce(() => DailyReportPage({ date: day })));

    expect(outlined(tree)).toEqual([otherGame.id]);
  });

  it("restores the expanded Daily game, its activity opener focus, and scroll when returning from Game activity", async () => {
    vi.useFakeTimers();
    try {
      const activityDate = "2026-01-02";
      const otherGame = { id: "99", name: "Balatro" };
      const otherSession = { ...session, sessionId: "sess-2", date: "2026-01-02T18:30:00" };
      state.api.dailyStatisticsForPeriod.mockResolvedValue({
        data: [{
          date: activityDate,
          games: [
            { game, totalTime: 3600, sessions: [session], lastSession: session },
            { game: otherGame, totalTime: 1800, sessions: [otherSession], lastSession: otherSession },
          ],
          total: 5400,
        }],
        hasPrev: false,
        hasNext: false,
      });
      const resetHooks = () => {
        state.hookCursor = 0;
        state.states = [];
        state.memoValues = [];
        state.memoDeps = [];
        state.effectDeps = [];
        state.effectCleanup = [];
        state.pendingEffects = [];
      };

      state.historyKey = "day-activity-return";
      state.routePath = playtimeDayRoute(activityDate);
      state.snapshot.currentUser = "user";
      let tree = nodes(await renderWithEffects(() => DailyReportPage({ date: activityDate })));
      // Drawers start collapsed; expanding the second proves the return state is what restores it.
      (tree.find((node) => node.type === "Focusable" && node.props["data-daily-game-toggle"] === otherGame.id)!
        .props.onActivate as () => void)();
      tree = nodes(renderOnce(() => DailyReportPage({ date: activityDate })));
      const opener = tree.find((node) => node.type === "DialogButton" && node.props["data-daily-open-game"] === otherGame.id)!;
      expect(opener).toBeDefined();
      const scrollEl = { scrollTop: 640 } as HTMLElement;
      const shell = tree.find((node) => node.type === "Focusable"
        && String(node.props.className).includes("GamepadDialogContent")
        && node.props.ref)!;
      // The fake harness stores refs as { current } objects; drive the shell DOM handle directly.
      const shellRef = shell.props.ref as { current: unknown };
      shellRef.current = {
        querySelector: (selector: string) => selector === ".decky-metadata-playtime-scroll" ? scrollEl : null,
      };
      (opener.props.onClick as () => void)();
      expect(state.ui.navigate).toHaveBeenCalledWith(`/decky-metadata-playtime/game/${otherGame.id}`);

      // Game activity leaves on one B press.
      resetHooks();
      const activityRoot = nodes(await renderWithEffects(() => GameActivityPage({ gameId: otherGame.id })))
        .find((node) => node.type === "Focusable")!;
      state.ui.navigateBack.mockClear();
      (activityRoot.props.onCancelButton as () => void)();
      expect(state.ui.navigateBack).toHaveBeenCalledOnce();

      // Returning on the same history entry restores the drawer, the opener that launched activity, and scroll.
      resetHooks();
      state.nativeFocus.nativeFocusedElement.mockReturnValue(null);
      state.nativeFocus.takeNativeFocus.mockClear();
      const target = {
        isConnected: true,
        getAttribute: (name: string) => name === "data-daily-focus-key" ? `playtime-day-game-${otherGame.id}` : null,
        contains: () => false,
      } as unknown as HTMLElement;
      const restoredScrollEl = { scrollTop: 0 } as HTMLElement;
      let returnedView = renderOnce(() => DailyReportPage({ date: activityDate }));
      const returnedRoot = nodes(returnedView).find((node) => node.type === "Focusable"
        && String(node.props.className).includes("GamepadDialogContent")
        && node.props.ref)!;
      const returnedRef = returnedRoot.props.ref as { current: unknown };
      returnedRef.current = {
        contains: () => true,
        querySelectorAll: (selector: string) => selector === "[data-daily-focus-key]" ? [target] : [],
        querySelector: (selector: string) => selector === ".decky-metadata-playtime-scroll" ? restoredScrollEl : null,
      };
      for (let pass = 0; pass < 3; pass += 1) {
        const effects = state.pendingEffects.splice(0);
        for (const { index, effect } of effects) state.effectCleanup[index] = effect() || undefined;
        await Promise.resolve();
        await Promise.resolve();
        returnedView = renderOnce(() => DailyReportPage({ date: activityDate }));
      }
      vi.advanceTimersByTime(30);
      expect(state.nativeFocus.takeNativeFocus).toHaveBeenCalledWith(target);
      expect(restoredScrollEl.scrollTop).toBe(640);
      const restoredOpeners = nodes(returnedView)
        .filter((node) => node.type === "DialogButton" && typeof node.props["data-daily-open-game"] === "string")
        .map((node) => node.props["data-daily-open-game"]);
      expect(restoredOpeners).toEqual([otherGame.id]);
    } finally {
      state.historyKey = null;
      state.routePath = null;
      vi.useRealTimers();
    }
  });

  it("restores the stepped-to Daily day, expanded drawers, opener focus, and scroll after Game activity", async () => {
    vi.useFakeTimers();
    try {
      const routeDate = "2026-01-02";
      const steppedDate = "2026-01-03";
      const otherGame = { id: "99", name: "Balatro" };
      state.api.dailyStatisticsForPeriod.mockImplementation(async ({ start_date }: { start_date: string }) => ({
        data: [{
          date: start_date,
          games: [
            { game, totalTime: 3600, sessions: [{ ...session, date: `${start_date}T10:00:00` }], lastSession: session },
            {
              game: otherGame,
              totalTime: 1800,
              sessions: [{ ...session, sessionId: "sess-2", date: `${start_date}T18:30:00` }],
              lastSession: session,
            },
          ],
          total: 5400,
        }],
        hasPrev: true,
        hasNext: true,
      }));
      const resetHooks = () => {
        state.hookCursor = 0;
        state.states = [];
        state.memoValues = [];
        state.memoDeps = [];
        state.effectDeps = [];
        state.effectCleanup = [];
        state.pendingEffects = [];
      };

      state.historyKey = "day-stepped-return";
      state.routePath = playtimeDayRoute(routeDate);
      state.snapshot.currentUser = "user";
      let tree = nodes(await renderWithEffects(() => DailyReportPage({ date: routeDate })));
      // RT moves the shown day while the route keeps its original date.
      const shell = tree.find((node) => node.type === "Focusable"
        && String(node.props.className).includes("GamepadDialogContent")
        && node.props.onButtonDown)!;
      const preventDefault = vi.fn();
      (shell.props.onButtonDown as (event: ButtonDownEvent) => void)({
        detail: { button: state.gamepadButton.TRIGGER_RIGHT },
        preventDefault,
      });
      expect(preventDefault).toHaveBeenCalledOnce();
      tree = nodes(await renderWithEffects(() => DailyReportPage({ date: routeDate })));
      expect(lastCall(state.api.dailyStatisticsForPeriod.mock.calls)[0].start_date).toBe(steppedDate);

      // Expand the second game and launch its activity from the drawer opener.
      (tree.find((node) => node.type === "Focusable" && node.props["data-daily-game-toggle"] === otherGame.id)!
        .props.onActivate as () => void)();
      tree = nodes(renderOnce(() => DailyReportPage({ date: routeDate })));
      const scrollEl = { scrollTop: 512 } as HTMLElement;
      const steppedShell = tree.find((node) => node.type === "Focusable"
        && String(node.props.className).includes("GamepadDialogContent")
        && node.props.ref)!;
      (steppedShell.props.ref as { current: unknown }).current = {
        querySelector: (selector: string) => selector === ".decky-metadata-playtime-scroll" ? scrollEl : null,
      };
      (tree.find((node) => node.type === "DialogButton" && node.props["data-daily-open-game"] === otherGame.id)!
        .props.onClick as () => void)();
      expect(state.ui.navigate).toHaveBeenCalledWith(`/decky-metadata-playtime/game/${otherGame.id}`);

      // Returning to the same history entry restores the stepped day, not the route's original date.
      resetHooks();
      state.nativeFocus.nativeFocusedElement.mockReturnValue(null);
      state.nativeFocus.takeNativeFocus.mockClear();
      const target = {
        isConnected: true,
        getAttribute: (name: string) => name === "data-daily-focus-key" ? `playtime-day-game-${otherGame.id}` : null,
        contains: () => false,
      } as unknown as HTMLElement;
      const restoredScrollEl = { scrollTop: 0 } as HTMLElement;
      let returnedView = renderOnce(() => DailyReportPage({ date: routeDate }));
      const returnedRoot = nodes(returnedView).find((node) => node.type === "Focusable"
        && String(node.props.className).includes("GamepadDialogContent")
        && node.props.ref)!;
      (returnedRoot.props.ref as { current: unknown }).current = {
        contains: () => true,
        querySelectorAll: (selector: string) => selector === "[data-daily-focus-key]" ? [target] : [],
        querySelector: (selector: string) => selector === ".decky-metadata-playtime-scroll" ? restoredScrollEl : null,
      };
      for (let pass = 0; pass < 3; pass += 1) {
        const effects = state.pendingEffects.splice(0);
        for (const { index, effect } of effects) state.effectCleanup[index] = effect() || undefined;
        await Promise.resolve();
        await Promise.resolve();
        returnedView = renderOnce(() => DailyReportPage({ date: routeDate }));
      }
      vi.advanceTimersByTime(30);
      expect(lastCall(state.api.dailyStatisticsForPeriod.mock.calls)[0].start_date).toBe(steppedDate);
      expect(state.nativeFocus.takeNativeFocus).toHaveBeenCalledWith(target);
      expect(restoredScrollEl.scrollTop).toBe(512);
      const restoredOpeners = nodes(returnedView)
        .filter((node) => node.type === "DialogButton" && typeof node.props["data-daily-open-game"] === "string")
        .map((node) => node.props["data-daily-open-game"]);
      expect(restoredOpeners).toEqual([otherGame.id]);
    } finally {
      state.historyKey = null;
      state.routePath = null;
      vi.useRealTimers();
    }
  });

  it.each(["account", "day"] as const)("does not restore Daily expansion, opener focus, or scroll after a %s mismatch", async (mismatch) => {
    vi.useFakeTimers();
    try {
      const activityDate = "2026-01-02";
      const otherGame = { id: "99", name: "Balatro" };
      const otherSession = { ...session, sessionId: "sess-2", date: "2026-01-02T18:30:00" };
      state.api.dailyStatisticsForPeriod.mockResolvedValue({
        data: [{
          date: activityDate,
          games: [
            { game, totalTime: 3600, sessions: [session], lastSession: session },
            { game: otherGame, totalTime: 1800, sessions: [otherSession], lastSession: otherSession },
          ],
          total: 5400,
        }],
        hasPrev: false,
        hasNext: false,
      });
      const resetHooks = () => {
        state.hookCursor = 0;
        state.states = [];
        state.memoValues = [];
        state.memoDeps = [];
        state.effectDeps = [];
        state.effectCleanup = [];
        state.pendingEffects = [];
      };

      state.historyKey = `day-mismatch-${mismatch}`;
      state.routePath = playtimeDayRoute(activityDate);
      state.snapshot.currentUser = "user";
      let tree = nodes(await renderWithEffects(() => DailyReportPage({ date: activityDate })));
      (tree.find((node) => node.type === "Focusable" && node.props["data-daily-game-toggle"] === otherGame.id)!
        .props.onActivate as () => void)();
      tree = nodes(renderOnce(() => DailyReportPage({ date: activityDate })));
      const scrollEl = { scrollTop: 640 } as HTMLElement;
      const shell = tree.find((node) => node.type === "Focusable"
        && String(node.props.className).includes("GamepadDialogContent")
        && node.props.ref)!;
      // The fake harness stores refs as { current } objects; drive the shell DOM handle directly.
      const shellRef = shell.props.ref as { current: unknown };
      shellRef.current = {
        querySelector: (selector: string) => selector === ".decky-metadata-playtime-scroll" ? scrollEl : null,
      };
      (tree.find((node) => node.type === "DialogButton" && node.props["data-daily-open-game"] === otherGame.id)!
        .props.onClick as () => void)();
      expect(state.ui.navigate).toHaveBeenCalledWith(`/decky-metadata-playtime/game/${otherGame.id}`);

      // Another account (or another day) must never inherit this entry's expansion, focus, or scroll.
      resetHooks();
      state.snapshot.currentUser = mismatch === "account" ? "someone-else" : "user";
      const returnDate = mismatch === "day" ? "2026-01-03" : activityDate;
      state.nativeFocus.nativeFocusedElement.mockReturnValue(null);
      state.nativeFocus.takeNativeFocus.mockClear();
      const target = {
        isConnected: true,
        getAttribute: (name: string) => name === "data-daily-focus-key" ? `playtime-day-game-${otherGame.id}` : null,
        contains: () => false,
      } as unknown as HTMLElement;
      const restoredScrollEl = { scrollTop: 0 } as HTMLElement;
      let returnedView = renderOnce(() => DailyReportPage({ date: returnDate }));
      const returnedRoot = nodes(returnedView).find((node) => node.type === "Focusable"
        && String(node.props.className).includes("GamepadDialogContent")
        && node.props.ref)!;
      const returnedRef = returnedRoot.props.ref as { current: unknown };
      returnedRef.current = {
        contains: () => true,
        querySelectorAll: (selector: string) => selector === "[data-daily-focus-key]" ? [target] : [],
        querySelector: (selector: string) => selector === ".decky-metadata-playtime-scroll" ? restoredScrollEl : null,
      };
      for (let pass = 0; pass < 3; pass += 1) {
        const effects = state.pendingEffects.splice(0);
        for (const { index, effect } of effects) state.effectCleanup[index] = effect() || undefined;
        await Promise.resolve();
        await Promise.resolve();
        returnedView = renderOnce(() => DailyReportPage({ date: returnDate }));
      }
      vi.advanceTimersByTime(30);
      expect(state.nativeFocus.takeNativeFocus).not.toHaveBeenCalled();
      expect(restoredScrollEl.scrollTop).toBe(0);
      const restoredOpeners = nodes(returnedView)
        .filter((node) => node.type === "DialogButton" && typeof node.props["data-daily-open-game"] === "string")
        .map((node) => node.props["data-daily-open-game"]);
      expect(restoredOpeners).toEqual([]);
    } finally {
      state.historyKey = null;
      state.routePath = null;
      vi.useRealTimers();
    }
  });

  it("parses and builds valid ISO local session datetimes in SessionEditModal helpers", () => {
    expect(parseSessionDateTime("2026-12-09T20:20:15")).toEqual({
      datePart: "2026-12-09",
      timePart: "20:20",
      secondsPart: 15,
    });
    expect(buildSessionIso("2026-12-09", "8:05", 0)).toBe("2026-12-09T08:05:00");
    expect(buildSessionIso("2026-02-30", "10:00", 0)).toBeNull();
    expect(buildSessionIso("2026-12-09", "25:00", 0)).toBeNull();
  });

  it("fetches association candidates once at page level, not per editor, and refetches via More actions menu", async () => {
    const tree = nodes(await renderWithEffects(() => AssociationsPage()));
    expect(state.api.getAssociationCandidates).toHaveBeenCalledOnce();

    const create = tree.find((node) => node.type === "ButtonItem" && node.props["data-assoc-create"] !== undefined)!;
    (create.props.onClick as () => void)();
    await Promise.resolve();
    expect(state.ui.showModal).toHaveBeenCalledOnce();
    // The editor receives the page-level candidate list; opening it must not fetch again.
    expect(state.api.getAssociationCandidates).toHaveBeenCalledOnce();

    // Refresh lives in the SteamOS More actions menu instead of a standalone Settings row.
    expect(tree.some((node) => node.type === "ButtonItem" && node.props.label === "playtimeScreens.refreshList")).toBe(false);
    press(tree.find((node) => node.props["data-assoc-action"] === "more")!);
    const moreMenu = nodes(lastCall(state.ui.showContextMenu.mock.calls)[0] as React.ReactElement);
    const refreshItem = moreMenu.find((node) => node.type === "MenuItem" && node.props["data-assoc-more"] === "refresh")!;
    (refreshItem.props.onSelected as () => void)();
    nodes(await renderWithEffects(() => AssociationsPage()));
    expect(state.api.getAssociationCandidates).toHaveBeenCalledTimes(2);
  });

  it("does not fetch association candidates when the feature is unavailable", async () => {
    state.snapshot.settings.enabled = false;
    const tree = nodes(await renderWithEffects(() => AssociationsPage()));
    expect(state.api.getAssociationCandidates).not.toHaveBeenCalled();
    expect(tree.some((node) => node.type === "ButtonItem" && node.props["data-assoc-create"] !== undefined)).toBe(false);
    expect(tree.some((node) => node.type === "Field" && node.props.description === "playtimeScreens.disabledNotice")).toBe(true);
  });

  it("surfaces a candidate fetch failure and refuses to open the association editor", async () => {
    state.api.getAssociationCandidates.mockRejectedValueOnce(new Error("candidates unavailable"));
    const tree = nodes(await renderWithEffects(() => AssociationsPage()));
    expect(tree.find((node) => node.props.role === "alert")?.props.children).toBe("candidates unavailable");

    const create = tree.find((node) => node.type === "ButtonItem" && node.props["data-assoc-create"] !== undefined)!;
    (create.props.onClick as () => void)();
    expect(state.ui.showModal).not.toHaveBeenCalled();
    const after = nodes(renderOnce(() => AssociationsPage()));
    expect(after.find((node) => node.props.role === "alert")?.props.children).toBe("playtimeScreens.emptyCandidates");
  });

  it("renders collapsed SteamOS Linked Games cards by default, expands/collapses on selection, supports Library merge toggle, sort, and focusable help rows", async () => {
    state.snapshot.settings.isMergedPlaytimeEnabled = true;
    state.api.getAllGameAssociations.mockResolvedValue([
      { parentGameId: "1145350", parentGameName: "Hades II", childGameId: "3430092508", childGameName: "Hades II (Epic)", createdAt: null },
      { parentGameId: "292030", parentGameName: "The Witcher 3", childGameId: "3430092512", childGameName: "Witcher 3 (GOG)", createdAt: null },
      { parentGameId: "292030", parentGameName: "The Witcher 3", childGameId: "3430092513", childGameName: "Witcher 3 (Beta)", createdAt: null },
    ]);
    state.api.getAssociationCandidates.mockResolvedValue([
      { game: { id: "1145350", name: "Hades II" }, duration: 5400, devices: [] },
      { game: { id: "3430092508", name: "Hades II (Epic)" }, duration: 1800, devices: [] },
      { game: { id: "292030", name: "The Witcher 3" }, duration: 7200, devices: [] },
      { game: { id: "3430092512", name: "Witcher 3 (GOG)" }, duration: 3600, devices: [] },
      { game: { id: "3430092513", name: "Witcher 3 (Beta)" }, duration: 1800, devices: [] },
      { game: { id: "413150", name: "Stardew Valley" }, duration: 900, devices: [] },
    ]);
    state.api.resolveCovers.mockResolvedValue({
      covers: { "3430092508": "https://cdn.example/hades-epic.jpg" },
    });

    let tree = nodes(await renderWithEffects(() => AssociationsPage()));

    // Pinned SteamOS title uses Linked games (matching Settings entry, no double heading).
    expect(tree.some((node) => String(node.props.className ?? "").includes("__activity-title") && node.props.children === "playtimeSetup.linkedGames")).toBe(true);

    // Governing Library merge ToggleField updates playtimeController.setSettings directly.
    const mergeToggle = tree.find((node) => node.type === "ToggleField" && node.props["data-assoc-merge-toggle"] !== undefined)!;
    expect(mergeToggle.props.checked).toBe(true);
    (mergeToggle.props.onChange as (value: boolean) => void)(false);
    expect(state.controller.setSettings).toHaveBeenCalledWith(expect.objectContaining({ isMergedPlaytimeEnabled: false }));

    // Default sort is combined playtime descending: Witcher 3 (3h 30m) before Hades II (2h).
    const groupOrder = (nodesList: TestElement[]) =>
      nodesList.filter((node) => typeof node.props["data-assoc-group"] === "string").map((node) => node.props["data-assoc-group"]);
    expect(groupOrder(tree)).toEqual(["292030", "1145350"]);
    expect(tree.find((node) => node.props["data-assoc-group-combined"] === "1145350")!.props.children).toBe("2 h");
    expect(tree.find((node) => node.props["data-assoc-group-combined"] === "292030")!.props.children).toBe("3 h 30 min");

    // Groups start collapsed: proportional bars render on cards, but member rows stay hidden until selected.
    const hadesToggle = tree.find((node) => node.props["data-assoc-group-toggle"] === "1145350")!;
    expect(hadesToggle.props["aria-expanded"]).toBe(false);
    expect(tree.some((node) => node.props["data-assoc-member-row"] === "3430092508")).toBe(false);
    expect(tree.filter((node) => String(node.props.className ?? "").includes("__assoc-share-seg"))).toHaveLength(5);

    // Selecting a group expands it and reveals its member rows + triggers cover lookup for expanded members.
    press(hadesToggle);
    tree = nodes(await renderWithEffects(() => AssociationsPage()));
    expect(tree.find((node) => node.props["data-assoc-group-toggle"] === "1145350")!.props["aria-expanded"]).toBe(true);
    expect(tree.find((node) => node.props["data-assoc-member-time"] === "1145350")!.props.children).toBe("1 h 30 min");
    expect(tree.find((node) => node.props["data-assoc-member-time"] === "3430092508")!.props.children).toBe("30 min");
    expect(state.api.resolveCovers).toHaveBeenCalled();

    // Selecting the expanded group again collapses it back cleanly.
    press(tree.find((node) => node.props["data-assoc-group-toggle"] === "1145350")!);
    tree = nodes(renderOnce(() => AssociationsPage()));
    expect(tree.find((node) => node.props["data-assoc-group-toggle"] === "1145350")!.props["aria-expanded"]).toBe(false);
    expect(tree.some((node) => node.props["data-assoc-member-row"] === "3430092508")).toBe(false);

    // More actions menu supports Expand all and Collapse all.
    press(tree.find((node) => node.props["data-assoc-action"] === "more")!);
    const expandAllMenu = nodes(lastCall(state.ui.showContextMenu.mock.calls)[0] as React.ReactElement);
    (expandAllMenu.find((node) => node.type === "MenuItem" && node.props["data-assoc-more"] === "expandAll")!.props.onSelected as () => void)();
    tree = nodes(renderOnce(() => AssociationsPage()));
    expect(tree.find((node) => node.props["data-assoc-group-toggle"] === "1145350")!.props["aria-expanded"]).toBe(true);
    expect(tree.find((node) => node.props["data-assoc-group-toggle"] === "292030")!.props["aria-expanded"]).toBe(true);

    // Sort menu switches to Alphabetical (Hades II before The Witcher 3).
    press(tree.find((node) => node.props["data-assoc-action"] === "sort")!);
    const sortMenu = nodes(lastCall(state.ui.showContextMenu.mock.calls)[0] as React.ReactElement);
    (sortMenu.find((node) => node.type === "MenuItem" && node.props["data-assoc-sort"] === "name")!.props.onSelected as () => void)();
    tree = nodes(renderOnce(() => AssociationsPage()));
    expect(groupOrder(tree)).toEqual(["1145350", "292030"]);

    // Detaching the sole linked game from a 2-game group warns that it also dissolves the group;
    // detaching from a 3-game group uses the standard named detach copy.
    press(tree.find((node) => node.props["data-assoc-detach"] === "3430092508")!);
    const twoGameDetach = lastModal<ConfirmProps>();
    expect(twoGameDetach.props.strDescription).toBe("playtimeScreens.linkedDetachDissolvesBody");
    expect(twoGameDetach.props.bDestructiveWarning).toBe(true);
    expect(twoGameDetach.props.focusButton).toBe("secondary");

    press(tree.find((node) => node.props["data-assoc-detach"] === "3430092512")!);
    const threeGameDetach = lastModal<ConfirmProps>();
    expect(threeGameDetach.props.strDescription).toBe("playtimeScreens.linkedDetachNamedBody");

    // How linking works cards are focusable so controller D-pad scrolls to the bottom cleanly.
    const helpCards = tree.filter((node) => node.type === "Field" && typeof node.props["data-assoc-help"] === "string");
    expect(helpCards).toHaveLength(2);
    for (const card of helpCards) expect(card.props.focusable).toBe(true);
  });

  it("batches resolveCovers calls in chunks of 8 and retains covers across re-renders without dropping in-flight lookups", async () => {
    const records = Array.from({ length: 10 }, (_, idx) => ({
      parentGameId: `nonsteam-p-${idx}`,
      parentGameName: `NonSteam Parent ${idx}`,
      childGameId: `nonsteam-c-${idx}`,
      childGameName: `NonSteam Child ${idx}`,
      createdAt: null,
    }));
    const candidatesList = records.flatMap((rec) => [
      { game: { id: rec.parentGameId, name: rec.parentGameName }, duration: 3600, devices: [] },
      { game: { id: rec.childGameId, name: rec.childGameName }, duration: 1800, devices: [] },
    ]);
    state.api.getAllGameAssociations.mockResolvedValue(records);
    state.api.getAssociationCandidates.mockResolvedValue(candidatesList);
    state.api.resolveCovers.mockImplementation(async (reqs: Array<{ game_id: string }>) => ({
      covers: Object.fromEntries(reqs.map((r) => [r.game_id, `https://cdn.example/${r.game_id}.jpg`])),
    }));

    const tree = nodes(await renderWithEffects(() => AssociationsPage()));
    await settleAsync();
    // 10 non-Steam parent covers split cleanly into <= 8 per backend call (8 + 2) so online cap never drops items.
    const batchSizes = state.api.resolveCovers.mock.calls.map((call) => (call[0] as unknown[]).length);
    expect(batchSizes.every((size) => size <= 8)).toBe(true);
    expect(batchSizes.reduce((sum, n) => sum + n, 0)).toBeGreaterThanOrEqual(10);
    const updated = nodes(renderOnce(() => AssociationsPage()));
    expect(updated.some((node) => node.type === "img" && node.props.src === "https://cdn.example/nonsteam-p-9.jpg")).toBe(true);
    expect(tree.length).toBeGreaterThan(0);
  });

  it("supports Dissolve all groups from the More actions menu with destructive confirmation", async () => {
    state.api.getAllGameAssociations.mockResolvedValue([
      { parentGameId: "p1", parentGameName: "Parent One", childGameId: "c1", childGameName: "Child One", createdAt: null },
      { parentGameId: "p2", parentGameName: "Parent Two", childGameId: "c2", childGameName: "Child Two", createdAt: null },
    ]);
    state.api.getAssociationCandidates.mockResolvedValue([
      { game: { id: "p1", name: "Parent One" }, duration: 3600, devices: [] },
      { game: { id: "c1", name: "Child One" }, duration: 1800, devices: [] },
      { game: { id: "p2", name: "Parent Two" }, duration: 3600, devices: [] },
      { game: { id: "c2", name: "Child Two" }, duration: 1800, devices: [] },
    ]);
    const tree = nodes(await renderWithEffects(() => AssociationsPage()));
    press(tree.find((node) => node.props["data-assoc-action"] === "more")!);
    const menu = nodes(lastCall(state.ui.showContextMenu.mock.calls)[0] as React.ReactElement);
    const dissolveAll = menu.find((node) => node.type === "MenuItem" && node.props["data-assoc-more"] === "dissolveAll")!;
    expect(dissolveAll.props.tone).toBe("destructive");
    (dissolveAll.props.onSelected as () => void)();
    const confirm = lastModal<ConfirmProps>();
    expect(confirm.props.bDestructiveWarning).toBe(true);
    expect(confirm.props.focusButton).toBe("secondary");
    confirm.props.onOK();
    await settleAsync();
    expect(state.api.dissolveGameAssociationComponent).toHaveBeenCalledWith("p1");
    expect(state.api.dissolveGameAssociationComponent).toHaveBeenCalledWith("p2");
    expect(state.controller.refreshOverview).toHaveBeenCalled();
  });

  it("blocks Change main game, Swap and Make main game until candidates load, then opens with real durations", async () => {
    const parentGame = { id: "3000000010", name: "Parent Game" };
    const childGame = { id: "3000000011", name: "Child Game" };
    state.api.getAllGameAssociations.mockResolvedValue([
      { parentGameId: parentGame.id, parentGameName: parentGame.name, childGameId: childGame.id, childGameName: childGame.name, createdAt: null },
    ]);
    const pendingCandidates = Promise.withResolvers<Array<{ game: typeof parentGame; duration: number; devices: string[] }>>();
    state.api.getAssociationCandidates.mockImplementationOnce(() => pendingCandidates.promise);
    state.api.getGameAssociationComponent.mockResolvedValue({
      success: true,
      data: {
        anchorGameId: parentGame.id,
        expectedParentGameId: parentGame.id,
        existingMembers: [
          { gameId: parentGame.id, gameName: parentGame.name },
          { gameId: childGame.id, gameName: childGame.name },
        ],
        fingerprint: "fp",
        status: "associated",
        aliases: [],
      },
    });
    let tree = nodes(await renderWithEffects(() => AssociationsPage()));
    expect(state.api.getAssociationCandidates).toHaveBeenCalledOnce();
    expect(tree.find((node) => node.props["data-assoc-create"] !== undefined)!.props.disabled).toBe(true);
    press(tree.find((node) => node.props["data-assoc-group-toggle"] === parentGame.id)!);
    tree = nodes(renderOnce(() => AssociationsPage()));

    const swapButton = tree.find((node) => node.props["data-assoc-swap"] === parentGame.id)!;
    expect(swapButton.props.disabled).toBe(true);
    press(swapButton);
    expect(state.ui.showModal).not.toHaveBeenCalled();

    press(tree.find((node) => node.props["data-assoc-manage"] === parentGame.id)!);
    let groupMenu = nodes(lastCall(state.ui.showContextMenu.mock.calls)[0] as React.ReactElement);
    let changeMain = groupMenu.find((node) => node.type === "MenuItem" && node.props["data-assoc-group-action"] === "changeParent")!;
    expect(changeMain.props.disabled).toBe(true);
    (changeMain.props.onSelected as () => void)();
    expect(state.ui.showModal).not.toHaveBeenCalled();

    (tree.find((node) => node.props["data-assoc-member-row"] === childGame.id)!.props.onSecondaryButton as (event: { currentTarget: unknown }) => void)({ currentTarget: null });
    const memberMenu = nodes(lastCall(state.ui.showContextMenu.mock.calls)[0] as React.ReactElement);
    const makeMain = memberMenu.find((node) => node.type === "MenuItem" && node.props["data-assoc-member-action"] === "makeMain")!;
    expect(makeMain.props.disabled).toBe(true);
    (makeMain.props.onSelected as () => void)();
    expect(state.ui.showModal).not.toHaveBeenCalled();

    pendingCandidates.resolve([
      { game: parentGame, duration: 5400, devices: [] },
      { game: childGame, duration: 1800, devices: [] },
    ]);
    await settleAsync();
    tree = nodes(await renderWithEffects(() => AssociationsPage()));
    expect(tree.find((node) => node.props["data-assoc-swap"] === parentGame.id)!.props.disabled).toBe(false);

    press(tree.find((node) => node.props["data-assoc-manage"] === parentGame.id)!);
    groupMenu = nodes(lastCall(state.ui.showContextMenu.mock.calls)[0] as React.ReactElement);
    changeMain = groupMenu.find((node) => node.type === "MenuItem" && node.props["data-assoc-group-action"] === "changeParent")!;
    expect(changeMain.props.disabled).toBe(false);
    (changeMain.props.onSelected as () => void)();
    const modal = lastModal();

    state.hookCursor = 0;
    state.states = [];
    state.memoValues = [];
    state.memoDeps = [];
    state.effectDeps = [];
    state.effectCleanup = [];
    state.pendingEffects = [];
    const renderEditor = () => (modal.type as React.FunctionComponent<Record<string, unknown>>)({
      ...modal.props,
      closeModal: vi.fn(),
    }) as React.ReactNode;
    const editorTree = nodes(await renderWithEffects(renderEditor));
    expect(state.api.getGameAssociationComponent).toHaveBeenCalledWith(parentGame.id);
    expect(editorTree.find((node) => node.props["data-assoc-combined"] !== undefined)!.props.children).toBe("2 h");
    const parentDurations = JSON.stringify(nodes(editorTree.find((node) => node.props["data-assoc-parent"] === parentGame.id)!));
    const childDurations = JSON.stringify(nodes(editorTree.find((node) => node.props["data-assoc-parent"] === childGame.id)!));
    expect(parentDurations).toContain("1 h 30 min · 75%");
    expect(childDurations).toContain("30 min · 25%");
  });

  it("refreshes records after a partial Dissolve all failure and retries only remaining groups", async () => {
    const firstRecord = { parentGameId: "p1", parentGameName: "Parent One", childGameId: "c1", childGameName: "Child One", createdAt: null };
    const secondRecord = { parentGameId: "p2", parentGameName: "Parent Two", childGameId: "c2", childGameName: "Child Two", createdAt: null };
    state.api.getAllGameAssociations
      .mockResolvedValueOnce([firstRecord, secondRecord])
      .mockResolvedValueOnce([secondRecord])
      .mockResolvedValue([]);
    state.api.getAssociationCandidates.mockResolvedValue([
      { game: { id: "p1", name: "Parent One" }, duration: 3600, devices: [] },
      { game: { id: "c1", name: "Child One" }, duration: 1800, devices: [] },
      { game: { id: "p2", name: "Parent Two" }, duration: 3600, devices: [] },
      { game: { id: "c2", name: "Child Two" }, duration: 1800, devices: [] },
    ]);
    state.api.dissolveGameAssociationComponent
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({ success: false, error: { code: "busy", message: "group busy" } });
    let tree = nodes(await renderWithEffects(() => AssociationsPage()));
    const groupIds = (items: TestElement[]) => items
      .filter((node) => typeof node.props["data-assoc-group"] === "string")
      .map((node) => node.props["data-assoc-group"]);
    expect(groupIds(tree)).toEqual(["p1", "p2"]);
    press(tree.find((node) => node.props["data-assoc-action"] === "more")!);
    let menu = nodes(lastCall(state.ui.showContextMenu.mock.calls)[0] as React.ReactElement);
    (menu.find((node) => node.type === "MenuItem" && node.props["data-assoc-more"] === "dissolveAll")!.props.onSelected as () => void)();
    lastModal<ConfirmProps>().props.onOK();
    await settleAsync();
    tree = nodes(await renderWithEffects(() => AssociationsPage()));
    expect(state.api.dissolveGameAssociationComponent.mock.calls).toEqual([["p1"], ["p2"]]);
    expect(state.api.getAllGameAssociations).toHaveBeenCalledTimes(2);
    expect(groupIds(tree)).toEqual(["p2"]);
    expect(tree.some((node) => node.props.role === "alert" && node.props.children === "group busy")).toBe(true);

    press(tree.find((node) => node.props["data-assoc-action"] === "more")!);
    menu = nodes(lastCall(state.ui.showContextMenu.mock.calls)[0] as React.ReactElement);
    (menu.find((node) => node.type === "MenuItem" && node.props["data-assoc-more"] === "dissolveAll")!.props.onSelected as () => void)();
    lastModal<ConfirmProps>().props.onOK();
    await settleAsync();
    tree = nodes(await renderWithEffects(() => AssociationsPage()));
    expect(state.api.dissolveGameAssociationComponent.mock.calls).toEqual([["p1"], ["p2"], ["p2"]]);
    expect(state.api.getAllGameAssociations).toHaveBeenCalledTimes(3);
    expect(groupIds(tree)).toEqual([]);
    expect(tree.some((node) => node.props.role === "alert")).toBe(false);
  });

  it("does not resolve covers for unlinked candidates hidden in changeParent mode", async () => {
    const parentGame = { id: "3000000020", name: "Linked Entry" };
    const childGame = { id: "3000000021", name: "Linked Member" };
    const unlinkedGame = { id: "3000000022", name: "Hidden Unlinked" };
    state.api.getAllGameAssociations.mockResolvedValue([
      { parentGameId: parentGame.id, parentGameName: parentGame.name, childGameId: childGame.id, childGameName: childGame.name, createdAt: null },
    ]);
    state.api.getAssociationCandidates.mockResolvedValue([
      { game: parentGame, duration: 5400, devices: [] },
      { game: childGame, duration: 1800, devices: [] },
      { game: unlinkedGame, duration: 1200, devices: [] },
    ]);
    state.api.getGameAssociationComponent.mockResolvedValue({
      success: true,
      data: {
        anchorGameId: parentGame.id,
        expectedParentGameId: parentGame.id,
        existingMembers: [
          { gameId: parentGame.id, gameName: parentGame.name },
          { gameId: childGame.id, gameName: childGame.name },
        ],
        fingerprint: "fp",
        status: "associated",
        aliases: [],
      },
    });
    state.api.resolveCovers.mockResolvedValue({ covers: {} });
    const pageTree = nodes(await renderWithEffects(() => AssociationsPage()));
    press(pageTree.find((node) => node.props["data-assoc-manage"] === parentGame.id)!);
    const groupMenu = nodes(lastCall(state.ui.showContextMenu.mock.calls)[0] as React.ReactElement);
    (groupMenu.find((node) => node.type === "MenuItem" && node.props["data-assoc-group-action"] === "changeParent")!.props.onSelected as () => void)();
    const modal = lastModal();
    state.hookCursor = 0;
    state.states = [];
    state.memoValues = [];
    state.memoDeps = [];
    state.effectDeps = [];
    state.effectCleanup = [];
    state.pendingEffects = [];
    state.api.resolveCovers.mockClear();
    const renderEditor = () => (modal.type as React.FunctionComponent<Record<string, unknown>>)({
      ...modal.props,
      closeModal: vi.fn(),
    }) as React.ReactNode;
    const editorTree = nodes(await renderWithEffects(renderEditor));
    const requestedGameIds = state.api.resolveCovers.mock.calls.flatMap((call) =>
      (call[0] as Array<{ game_id: string }>).map((item) => item.game_id));
    expect(requestedGameIds).toContain(parentGame.id);
    expect(requestedGameIds).toContain(childGame.id);
    expect(requestedGameIds).not.toContain(unlinkedGame.id);
    expect(editorTree.find((node) => node.props["data-assoc-combined"] !== undefined)!.props.children).toBe("2 h");
  });

  it("keeps an expanded group expanded under its new main game after swapping", async () => {
    const oldMain = { id: "3000000030", name: "Old Main" };
    const newMain = { id: "3000000031", name: "New Main" };
    state.api.getAllGameAssociations
      .mockResolvedValueOnce([
        { parentGameId: oldMain.id, parentGameName: oldMain.name, childGameId: newMain.id, childGameName: newMain.name, createdAt: null },
      ])
      .mockResolvedValue([
        { parentGameId: newMain.id, parentGameName: newMain.name, childGameId: oldMain.id, childGameName: oldMain.name, createdAt: null },
      ]);
    state.api.getAssociationCandidates.mockResolvedValue([
      { game: oldMain, duration: 5400, devices: [] },
      { game: newMain, duration: 1800, devices: [] },
    ]);
    state.api.getGameAssociationComponent.mockResolvedValue({
      success: true,
      data: {
        anchorGameId: oldMain.id,
        expectedParentGameId: oldMain.id,
        existingMembers: [
          { gameId: oldMain.id, gameName: oldMain.name },
          { gameId: newMain.id, gameName: newMain.name },
        ],
        fingerprint: "fp",
        status: "associated",
        aliases: [],
      },
    });
    let tree = nodes(await renderWithEffects(() => AssociationsPage()));
    press(tree.find((node) => node.props["data-assoc-group-toggle"] === oldMain.id)!);
    const expandedView = await renderWithEffects(() => AssociationsPage());
    const pageSlots = state.hookCursor;
    const trimModalSlots = () => {
      state.states.length = pageSlots;
      state.memoValues.length = pageSlots;
      state.memoDeps.length = pageSlots;
      state.effectDeps.length = pageSlots;
      state.effectCleanup.length = pageSlots;
    };
    trimModalSlots();
    state.pendingEffects = [];
    tree = nodes(expandedView);
    expect(tree.find((node) => node.props["data-assoc-group-toggle"] === oldMain.id)!.props["aria-expanded"]).toBe(true);

    press(tree.find((node) => node.props["data-assoc-manage"] === oldMain.id)!);
    const groupMenu = nodes(lastCall(state.ui.showContextMenu.mock.calls)[0] as React.ReactElement);
    (groupMenu.find((node) => node.type === "MenuItem" && node.props["data-assoc-group-action"] === "changeParent")!.props.onSelected as () => void)();
    const modal = lastModal();
    trimModalSlots();

    const closeModal = vi.fn();
    const renderEditorOnce = () => {
      state.hookCursor = pageSlots;
      state.pendingEffects = [];
      return (modal.type as React.FunctionComponent<Record<string, unknown>>)({
        ...modal.props,
        closeModal,
      }) as React.ReactNode;
    };
    let editorView = renderEditorOnce();
    for (let pass = 0; pass < 3; pass += 1) {
      for (const { index, effect } of state.pendingEffects.splice(0)) state.effectCleanup[index] = effect() || undefined;
      await Promise.resolve();
      await Promise.resolve();
      editorView = renderEditorOnce();
    }
    let editorTree = nodes(editorView);
    press(editorTree.find((node) => node.props["data-assoc-parent"] === newMain.id)!);
    editorTree = nodes(renderEditorOnce());
    const confirmButton = editorTree.find((node) => node.props["data-assoc-confirm"] !== undefined)!;
    expect(confirmButton.props.disabled).toBe(false);
    await (confirmButton.props.onClick as () => Promise<void>)();
    expect(state.api.confirmGameAssociationComponent).toHaveBeenCalledWith(expect.objectContaining({
      anchor_game_id: oldMain.id,
      proposed_parent_game_id: newMain.id,
    }));

    trimModalSlots();
    tree = nodes(await renderWithEffects(() => AssociationsPage()));
    expect(tree.find((node) => node.props["data-assoc-group"] === newMain.id)).toBeDefined();
    expect(tree.find((node) => node.props["data-assoc-group-toggle"] === newMain.id)!.props["aria-expanded"]).toBe(true);
    expect(tree.some((node) => node.props["data-assoc-member-row"] === oldMain.id)).toBe(true);
    expect(tree.some((node) => node.props["data-assoc-group"] === oldMain.id)).toBe(false);
  });

  it("makes Tracking rules default and mode explanation cards focusable so controller D-pad scrolls to the bottom", async () => {
    const tree = nodes(await renderWithEffects(() => TrackingStatusPage()));
    const defaultCard = tree.find((node) => node.type === "Field" && (
      node.props.label === "playtimeScreens.trackingAllGames" || node.props.label === "playtimeScreens.trackingOtherGames"
    ));
    expect(defaultCard?.props.focusable).toBe(true);
    const modeCards = tree.filter((node) => node.type === "Field" && typeof node.props["data-tracking-mode-info"] === "string");
    expect(modeCards.map((node) => node.props["data-tracking-mode-info"])).toEqual(["pause", "hidden", "ignore"]);
    for (const card of modeCards) {
      expect(card.props.focusable).toBe(true);
    }
  });

  it("shows which sync device recorded each link picker candidate and hides the line for a single device", async () => {
    const localCopy = { id: "shortcut-local", name: "Retro Game" };
    const remoteCopy = { id: "shortcut-remote", name: "Retro Game" };
    const syncStatusBase = {
      device_name: "Deck",
      mode: "folder",
      folder: { folder_id: "folder-1", path: "/sync", default_path: "/sync", exists: true, peer_file_count: 1 },
      r2: { configured: false, bucket: null, endpoint_host: null },
      last_publish_at: null,
      last_sync_at: null,
      last_error: null,
    };
    state.api.getAllGameAssociations.mockResolvedValue([]);
    state.api.getAssociationCandidates.mockResolvedValue([
      { game: localCopy, duration: 3600, devices: ["local-device-id"] },
      { game: remoteCopy, duration: 1200, devices: ["peer-1"] },
    ]);
    state.api.syncStatus.mockResolvedValue({
      ...syncStatusBase,
      device_id: "local-device-id",
      peers: [{ device_id: "peer-1", imported_at: 1, mtime: 1, device_name: "Living Room PC" }],
    });
    resetHooks();
    const pageTree = nodes(await renderWithEffects(() => AssociationsPage()));
    press(pageTree.find((node) => node.type === "ButtonItem" && node.props["data-assoc-create"] !== undefined)!);
    const openEditor = async (): Promise<TestElement[]> => {
      resetHooks();
      const modal = lastModal();
      const renderEditor = () => (modal.type as React.FunctionComponent<Record<string, unknown>>)({
        ...modal.props,
        closeModal: vi.fn(),
      }) as React.ReactNode;
      return nodes(await renderWithEffects(renderEditor));
    };
    let editorTree = await openEditor();
    expect(editorTree.find((node) => node.props["data-assoc-device-source"] === localCopy.id)!.props.children)
      .toBe("playtimeScreens.thisDeviceNamed");
    expect(editorTree.find((node) => node.props["data-assoc-device-source"] === remoteCopy.id)!.props.children)
      .toBe("Living Room PC");

    // A configured sync with only the local device still shows no device line.
    state.api.getAssociationCandidates.mockResolvedValue([
      { game: localCopy, duration: 3600, devices: ["local-device-id"] },
      { game: remoteCopy, duration: 1200, devices: ["local-device-id"] },
    ]);
    state.api.syncStatus.mockResolvedValue({
      ...syncStatusBase,
      device_id: "local-device-id",
      peers: [],
    });
    resetHooks();
    const singleDeviceTree = nodes(await renderWithEffects(() => AssociationsPage()));
    press(singleDeviceTree.find((node) => node.type === "ButtonItem" && node.props["data-assoc-create"] !== undefined)!);
    editorTree = await openEditor();
    expect(editorTree.some((node) => node.props["data-assoc-device-source"] !== undefined)).toBe(false);
  });

  it("adds only unlinked candidates and never duplicates a group's existing members", async () => {
    state.api.getAllGameAssociations.mockResolvedValue([
      { parentGameId: "p1", parentGameName: "Parent One", childGameId: "c1", childGameName: "Child One", createdAt: null },
    ]);
    state.api.getAssociationCandidates.mockResolvedValue([
      { game: { id: "p1", name: "Parent One" }, duration: 5400, devices: [] },
      { game: { id: "c1", name: "Child One" }, duration: 1800, devices: [] },
      { game: { id: "n1", name: "Newcomer" }, duration: 3600, devices: [] },
    ]);
    state.api.getGameAssociationComponent.mockResolvedValue({
      success: true,
      data: {
        anchorGameId: "p1",
        expectedParentGameId: "p1",
        existingMembers: [
          { gameId: "p1", gameName: "Parent One" },
          { gameId: "c1", gameName: "Child One" },
        ],
        fingerprint: "fingerprint",
        status: "associated",
        aliases: [],
      },
    });
    state.api.resolveCovers.mockResolvedValue({
      covers: { n1: "https://cdn.example/newcomer.jpg" },
    });
    const tree = nodes(await renderWithEffects(() => AssociationsPage()));
    press(tree.find((node) => node.props["data-assoc-manage"] === "p1")!);
    const groupMenu = nodes(lastCall(state.ui.showContextMenu.mock.calls)[0] as React.ReactElement);
    (groupMenu.find((node) => node.type === "MenuItem" && node.props["data-assoc-group-action"] === "add")!.props.onSelected as () => void)();
    const modal = lastModal();

    state.hookCursor = 0;
    state.states = [];
    state.memoValues = [];
    state.memoDeps = [];
    state.effectDeps = [];
    state.effectCleanup = [];
    state.pendingEffects = [];
    const closeModal = vi.fn();
    const renderEditor = () => (modal.type as React.FunctionComponent<Record<string, unknown>>)({ ...modal.props, closeModal }) as React.ReactNode;
    const modalTree = nodes(await renderWithEffects(renderEditor));
    expect(state.api.getGameAssociationComponent).toHaveBeenCalledWith("p1");
    expect(state.api.resolveCovers).toHaveBeenCalled();
    const checkboxes = modalTree
      .filter((node) => node.props.role === "checkbox" && typeof node.props["data-assoc-member"] === "string")
      .map((node) => node.props["data-assoc-member"]);
    // Parent and child are already members of this group, so they get no add checkbox even though candidates include them.
    expect(checkboxes).toEqual(["n1"]);
    expect(modalTree.some((node) => node.props["data-assoc-existing"] === "p1")).toBe(true);
    expect(modalTree.some((node) => node.props["data-assoc-existing"] === "c1")).toBe(true);
    expect(modalTree.find((node) => node.props["data-assoc-combined"] !== undefined)!.props.children).toBe("2 h");
    // Unselected newcomers show only their duration; a share of the selected total would mislead.
    expect(modalTree.find((node) => node.props["data-assoc-member-meta"] === "n1")!.props.children).toBe("1 h");

    // Confirming with only the existing members linked would save nothing, so Add stays disabled.
    expect(modalTree.find((node) => node.props["data-assoc-confirm"] !== undefined)!.props.disabled).toBe(true);

    press(modalTree.find((node) => node.props["data-assoc-member"] === "n1")!);
    const updated = nodes(renderOnce(renderEditor));
    expect(updated.find((node) => node.props["data-assoc-combined"] !== undefined)!.props.children).toBe("3 h");
    expect(updated.find((node) => node.props["data-assoc-member-meta"] === "n1")!.props.children).toBe("1 h · 33%");
    expect(updated.find((node) => node.props["data-assoc-confirm"] !== undefined)!.props.disabled).toBe(false);

    // Confirming saves the original members plus the newcomer against the loaded fingerprint.
    await (updated.find((node) => node.props["data-assoc-confirm"] !== undefined)!.props.onClick as () => Promise<void>)();
    expect(state.api.confirmGameAssociationComponent).toHaveBeenCalledWith({
      anchor_game_id: "p1",
      proposed_parent_game_id: "p1",
      proposed_parent_game_name: "Parent One",
      expected_parent_game_id: "p1",
      expected_fingerprint: "fingerprint",
      selected_members: [
        { game_id: "p1", game_name: "Parent One" },
        { game_id: "c1", game_name: "Child One" },
        { game_id: "n1", game_name: "Newcomer" },
      ],
    });
    expect(closeModal).toHaveBeenCalled();
  });

  it("supports two-step group creation with Filter modal, back navigation, and Change parent radio selection", async () => {
    state.api.getAllGameAssociations.mockResolvedValue([]);
    state.api.getAssociationCandidates.mockResolvedValue([
      { game: { id: "502500", name: "Ace Combat 7" }, duration: 5400, devices: [] },
      { game: { id: "nonsteam-1", name: "Ace Combat Zero" }, duration: 1800, devices: [] },
      { game: { id: "48190", name: "Assassin's Creed" }, duration: 3600, devices: [] },
    ]);
    state.api.getGameAssociationComponent.mockResolvedValue({
      success: true,
      data: {
        anchorGameId: "502500",
        expectedParentGameId: null,
        existingMembers: [{ gameId: "502500", gameName: "Ace Combat 7" }],
        fingerprint: "fp-create",
        status: "unassociated",
        aliases: [],
      },
    });
    const pageTree = nodes(await renderWithEffects(() => AssociationsPage()));
    const createBtn = pageTree.find((node) => node.type === "ButtonItem" && node.props["data-assoc-create"] !== undefined)!;
    (createBtn.props.onClick as () => void)();
    const modal = lastModal();

    state.hookCursor = 0;
    state.states = [];
    state.memoValues = [];
    state.memoDeps = [];
    state.effectDeps = [];
    state.effectCleanup = [];
    state.pendingEffects = [];
    const closeModal = vi.fn();
    const renderEditor = () => (modal.type as React.FunctionComponent<Record<string, unknown>>)({ ...modal.props, closeModal }) as React.ReactNode;
    let modalTree = nodes(await renderWithEffects(renderEditor));

    // Step 1: open shared Filter modal to narrow to Steam games matching "ace".
    const savedStates = state.states;
    const savedMemos = state.memoValues;
    const savedMemoDeps = state.memoDeps;
    const savedEffectDeps = state.effectDeps;
    const savedEffectCleanup = state.effectCleanup;
    press(modalTree.find((node) => node.props["data-assoc-action"] === "filter")!);
    const filterModal = lastModal();
    state.hookCursor = 0;
    state.states = [];
    state.memoValues = [];
    state.memoDeps = [];
    state.effectDeps = [];
    const renderFilter = () => (filterModal.type as (props: Record<string, unknown>) => React.ReactNode)({
      ...filterModal.props,
      closeModal: vi.fn(),
    });
    let filterTree = nodes(renderFilter());
    (filterTree.find((node) => node.type === "DropdownItem")!.props.onChange as (option: SelectEvent) => void)({ data: "steam" });
    (filterTree.find((node) => node.type === "TextField")!.props.onChange as (event: { currentTarget: { value: string } }) => void)({ currentTarget: { value: "ace" } });
    state.hookCursor = 0;
    filterTree = nodes(renderFilter());
    const filterConfirm = filterTree.find((node) => node.type === "ConfirmModal")!;
    state.states = savedStates;
    state.memoValues = savedMemos;
    state.memoDeps = savedMemoDeps;
    state.effectDeps = savedEffectDeps;
    state.effectCleanup = savedEffectCleanup;
    (filterConfirm.props.onOK as () => void)();
    modalTree = nodes(renderOnce(renderEditor));
    expect(modalTree.filter((node) => typeof node.props["data-assoc-pick"] === "string").map((node) => node.props["data-assoc-pick"])).toEqual(["502500"]);

    // Pick Ace Combat 7 as main game -> advances to Step 2 and clears Step 1 filters.
    press(modalTree.find((node) => node.props["data-assoc-pick"] === "502500")!);
    modalTree = nodes(await renderWithEffects(renderEditor));
    expect(state.api.getGameAssociationComponent).toHaveBeenCalledWith("502500");
    expect(modalTree.find((node) => node.props["data-assoc-confirm"] !== undefined)!.props.disabled).toBe(true);
    expect(modalTree.filter((node) => typeof node.props["data-assoc-member"] === "string").map((node) => node.props["data-assoc-member"])).toEqual(["nonsteam-1", "48190"]);

    // Select a second game -> enables Create and updates Combined time.
    press(modalTree.find((node) => node.props["data-assoc-member"] === "nonsteam-1")!);
    modalTree = nodes(renderOnce(renderEditor));
    expect(modalTree.find((node) => node.props["data-assoc-combined"] !== undefined)!.props.children).toBe("2 h");
    expect(modalTree.find((node) => node.props["data-assoc-confirm"] !== undefined)!.props.disabled).toBe(false);

    // Pressing B / Cancel on ModalRoot in Step 2 returns to Step 1 without closing the modal.
    (modalTree.find((node) => node.type === "ModalRoot")!.props.onCancel as () => void)();
    modalTree = nodes(renderOnce(renderEditor));
    expect(closeModal).not.toHaveBeenCalled();
    expect(modalTree.some((node) => node.props["data-assoc-pick"] === "502500")).toBe(true);
  });

  it("toggles finished state from Game Activity header (single button, no duplicate mini-cover badge) and Reports Options menu", async () => {
    state.finishedIds.clear();
    state.finishedRevision = 0;
    state.finishedController.toggleGameFinished.mockClear();
    const removedSnes = { id: "snes_super_metroid", name: "Super Metroid (SNES)" };
    state.api.perGameOverallStatistics.mockResolvedValue([
      { game: removedSnes, totalTime: 7200, totalSessions: 3, lastSession: session },
    ]);
    state.api.dailyStatisticsForPeriod.mockResolvedValue({
      data: [{ date: "2026-01-02", games: [{ game: removedSnes, totalTime: 3600, sessions: [session], lastSession: session }], total: 3600 }],
      hasPrev: false,
      hasNext: false,
    });
    state.api.gameSessions.mockResolvedValue({ sessions: [session], total: 1, hasMore: false });

    // 1. Game Activity header has one clean finished toggle button and NO overlay on the 82x38 mini-cover.
    const activityRender = () => GameActivityPage({ gameId: removedSnes.id });
    let activityTree = nodes(await renderWithEffects(activityRender));
    expect(activityTree.some((node) => Boolean(node.props["data-playtime-finished-style"]))).toBe(false);
    const finBtn = activityTree.find((node) => node.props["data-activity-action"] === "toggle-finished")!;
    expect(finBtn).toBeDefined();
    expect(String(finBtn.props.className)).not.toContain("is-finished");

    press(finBtn);
    await settleAsync();
    expect(state.finishedController.toggleGameFinished).toHaveBeenCalledWith(removedSnes.id, removedSnes.name);
    activityTree = nodes(renderOnce(activityRender));
    const finishedBtn = activityTree.find((node) => node.props["data-activity-action"] === "toggle-finished")!;
    expect(String(finishedBtn.props.className)).toContain("is-finished");
    expect((finishedBtn.props.style as Record<string, string>)["--dm-pt-fin-accent"]).toBe("#5ba32b");
    expect((finishedBtn.props.style as Record<string, string>)["--dm-pt-fin-fg"]).toBe("#ffffff");
    expect(playtimeReportsCss).toContain("__activity-fin-btn.DialogButton");
    expect(playtimeReportsCss).toContain("width: auto !important;");
    expect(playtimeReportsCss).toContain("background: var(--dm-pt-fin-accent, #59bf40) !important;");
    expect(playtimeReportsCss).toContain("border-radius: 999px;");

    // 2. Reports row renders the cover banner for the finished removed SNES game and opens Options (☰) menu to unmark it.
    resetHooks();
    state.ui.showContextMenu.mockClear();
    const reportsRender = () => ReportsPage();
    const reportsTree = nodes(await renderWithEffects(reportsRender));
    expect(reportsTree.some((node) => node.props["data-playtime-finished-style"] === "banner")).toBe(true);
    const row = reportGameRows(reportsTree)[0]!;
    (row.props.onMenuButton as (event: { currentTarget: null }) => void)({ currentTarget: null });
    expect(state.ui.showContextMenu).toHaveBeenCalledTimes(1);
    const menuItems = nodes(state.ui.showContextMenu.mock.calls[0]![0] as React.ReactNode).filter(
      (node) => node.type === "MenuItem",
    );
    (menuItems[0]!.props.onSelected as () => void)();
    await settleAsync();
    expect(state.finishedIds.has(removedSnes.id)).toBe(false);
  });

  it("keeps removed non-Steam cover artwork across Reports -> Game Activity -> Back without blinking or dropping in-flight lookups", async () => {
    const deadpool = { id: "3497159354", name: "Deadpool" };
    const coverDataUrl = "data:image/png;base64,DEADPOOL";
    state.api.perGameOverallStatistics.mockResolvedValue([
      { game: deadpool, totalTime: 7200, totalSessions: 3, lastSession: session },
    ]);
    state.api.dailyStatisticsForPeriod.mockResolvedValue({
      data: [{ date: "2026-01-02", games: [{ game: deadpool, totalTime: 3600, sessions: [session], lastSession: session }], total: 3600 }],
      hasPrev: false,
      hasNext: false,
    });
    state.api.gameSessions.mockResolvedValue({ sessions: [session], total: 1, hasMore: false });

    // 1. Cold open of GameActivityPage: first resolveCovers resolves after overall updates gameName from gameId -> "Deadpool".
    const pendingCover = Promise.withResolvers<{ covers: Record<string, string> }>();
    state.api.resolveCovers.mockImplementationOnce(() => pendingCover.promise);
    const activityRender = () => GameActivityPage({ gameId: deadpool.id });
    let activityTree = nodes(renderOnce(activityRender));
    runPendingEffects(); // fires resolveCovers with name="3497159354" while overall is still resolving
    await settleAsync(); // overall resolves -> gameName becomes "Deadpool"
    activityTree = nodes(renderOnce(activityRender));
    runPendingEffects();
    // Now the first in-flight cover resolves: must NOT be discarded by effect cleanup!
    pendingCover.resolve({ covers: { [deadpool.id]: coverDataUrl } });
    await settleAsync();
    activityTree = nodes(renderOnce(activityRender));
    const activityImgs = activityTree.filter((node) => node.type === "img" && node.props.src === coverDataUrl);
    expect(activityImgs.length).toBeGreaterThanOrEqual(2); // mini-cover + hero wash
    expect(activityImgs.every((node) => node.props.decoding === "sync")).toBe(true);

    // 2. Navigating back to ReportsPage renders the cached data: cover immediately with zero extra resolveCovers RPCs.
    resetHooks();
    state.api.resolveCovers.mockClear();
    const reportsTree = nodes(await renderWithEffects(() => ReportsPage()));
    expect(state.api.resolveCovers).not.toHaveBeenCalled();
    const reportImg = reportsTree.find((node) => node.type === "img" && node.props.src === coverDataUrl);
    expect(reportImg).toBeDefined();
    expect(reportImg?.props.loading).toBeUndefined();
    expect(reportImg?.props.decoding).toBe("sync");
  });
});
