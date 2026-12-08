import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as ReactModule from "react";

type TestSnapshot = {
  settingsLoaded: boolean;
  settings: { enabled: boolean; scope: "device" | "all"; weekStartsOn: number; displayTime: { showTimeInHours: boolean; showSeconds: boolean }; coverScale: number; selectedSortByOption: string };
  conflict: { pluginName: string | null; detectionAvailable: boolean };
  currentUser: string;
  scope: "device" | "all";
  lastError: string;
  busy: boolean;
};
type TestElement = React.ReactElement<Record<string, unknown>>;
type ConfirmProps = { onOK: () => void; bDestructiveWarning?: boolean; closeModal?: () => void };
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
    statisticsForLastTwoWeeks: vi.fn(),
    gameSessions: vi.fn(),
    applyManualTimeCorrection: vi.fn(),
    getGamesDictionary: vi.fn(),
    getAllTrackingConfigs: vi.fn(),
    removeGameTrackingStatus: vi.fn(),
    setGameTrackingStatus: vi.fn(),
    getAllGameAssociations: vi.fn(),
    getAssociationCandidates: vi.fn(),
    getGameAssociationComponent: vi.fn(),
    confirmGameAssociationComponent: vi.fn(),
    detachGameAssociationMember: vi.fn(),
    dissolveGameAssociationComponent: vi.fn(),
  },
  ui: { showModal: vi.fn(), navigate: vi.fn(), navigateBack: vi.fn() },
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
  gamepadButton: { TRIGGER_LEFT: 7, TRIGGER_RIGHT: 8 },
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
  DialogButton: "DialogButton",
  DialogControlsSection: "DialogControlsSection",
  DialogControlsSectionHeader: "DialogControlsSectionHeader",
  DialogHeader: "DialogHeader",
  DropdownItem: "DropdownItem",
  Field: "Field",
  Focusable: "Focusable",
  GamepadButton: state.gamepadButton,
  Navigation: { Navigate: state.ui.navigate, NavigateBack: state.ui.navigateBack },
  ScrollPanelGroup: "ScrollPanelGroup",
  Spinner: "Spinner",
  Tabs: "Tabs",
  TextField: "TextField",
  ToggleField: "ToggleField",
  showModal: state.ui.showModal,
}));
vi.mock("../../i18n", async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return { ...original, useT: () => (key: string) => key };
});
vi.mock("../api", () => state.api);
vi.mock("../controller", () => ({ playtimeController: state.controller }));

import { AssociationsPage } from "./AssociationsPage";
import { GameActivityPage } from "./GameActivityPage";
import { ManualAdjustPage } from "./ManualAdjustPage";
import { ReportsPage } from "./ReportsPage";
import { TrackingStatusPage } from "./TrackingStatusPage";

const session = { date: "2026-01-02T10:00:00", duration: 1800, migrated: "manually-changed", checksum: null, deviceId: "12345678abcdef" };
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

function lastCall<T>(calls: readonly T[]): T {
  return calls[calls.length - 1]!;
}
function reportPanel(view: React.ReactNode, id: string): TestElement[] {
  const rendered = nodes(view);
  const tabsElement = rendered.find((node) => node.type === "Tabs");
  if (!tabsElement) throw new Error(`Tabs missing from ${rendered.map((node) => String(node.type)).join(", ")}`);
  const tabs = tabsElement.props.tabs;
  if (!Array.isArray(tabs)) throw new Error(`Tabs prop missing: ${Object.keys(tabsElement.props).join(", ")}`);
  const panel = (tabs as unknown[]).find((item) => typeof item === "object" && item !== null && "id" in item && item.id === id);
  if (!panel || typeof panel !== "object" || !("content" in panel)) throw new Error(`${id} tab content missing.`);
  return nodes(panel.content as React.ReactNode);
}
const weeklyReportPanel = (view: React.ReactNode): TestElement[] => reportPanel(view, "weekly");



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
  state.api.dailyStatisticsForPeriod.mockImplementation(async ({ start_date }: { start_date: string }) => daily(start_date));
  state.api.allTimeSummary.mockResolvedValue({ active_days: 3, first_sessions: { "42": session.date } });
  state.api.perGameOverallStatistics.mockResolvedValue(overall);
  state.api.statisticsForLastTwoWeeks.mockResolvedValue([{ game, totalTime: 3600, lastPlayedDate: session.date, aliasesId: null }]);
  state.api.gameSessions.mockResolvedValue({ sessions: [session], offset: 0, limit: 50, hasPrev: false, hasNext: true });
  state.api.applyManualTimeCorrection.mockResolvedValue(null);
  state.api.getGamesDictionary.mockResolvedValue([{ game, files: [] }]);
  state.api.getAllTrackingConfigs.mockResolvedValue([{ gameId: game.id, gameName: game.name, status: "pause" }]);
  state.api.removeGameTrackingStatus.mockResolvedValue(true);
  state.api.setGameTrackingStatus.mockResolvedValue(true);
  state.api.getAllGameAssociations.mockResolvedValue([{ parentGameId: "parent", parentGameName: "Parent Game", childGameId: "child", childGameName: "Child Game", createdAt: null }]);
  state.api.getAssociationCandidates.mockResolvedValue([{ game, duration: 3600 }]);
  state.api.getGameAssociationComponent.mockResolvedValue({ success: true, data: { anchorGameId: game.id, expectedParentGameId: null, existingMembers: [{ gameId: game.id, gameName: game.name }], fingerprint: "fingerprint", status: "unassociated", aliases: [] } });
  state.api.confirmGameAssociationComponent.mockResolvedValue({ success: true, data: {} });
  state.api.detachGameAssociationMember.mockResolvedValue({ success: true });
  state.api.dissolveGameAssociationComponent.mockResolvedValue({ success: true });
});

describe("PlayTime screens", () => {
  it("renders report day and game bars from scoped APIs and follows scope changes", async () => {
    const tree = weeklyReportPanel(await renderWithEffects(() => ReportsPage()));
    expect(state.api.dailyStatisticsForPeriod).toHaveBeenCalledWith(expect.objectContaining({ start_date: expect.any(String), end_date: expect.any(String) }), "device");
    expect(state.api.perGameOverallStatistics).toHaveBeenCalledWith("device");
    expect(state.api.statisticsForLastTwoWeeks).toHaveBeenCalledWith("device");
    expect(tree.some((node) => node.type === "Field" && node.props.label === game.name)).toBe(true);
    expect(tree.some((node) => hasWidth(node, "100%"))).toBe(true);
    const scope = tree.find((node) => node.type === "DropdownItem" && node.props.label === "playtimeScreens.scope")!;
    (scope.props.onChange as (option: SelectEvent) => void)({ data: "all" });
    expect(state.controller.setScope).toHaveBeenCalledWith("all");
    state.snapshot.scope = "all";
    await renderWithEffects(() => ReportsPage());
    expect(state.api.dailyStatisticsForPeriod).toHaveBeenLastCalledWith(expect.objectContaining({ start_date: expect.any(String), end_date: expect.any(String) }), "all");
    expect(state.api.perGameOverallStatistics).toHaveBeenLastCalledWith("all");
    expect(state.api.statisticsForLastTwoWeeks).toHaveBeenLastCalledWith("all");
  });
  it("loads All Time summary without requesting daily buckets", async () => {
    const tree = nodes(await renderWithEffects(() => ReportsPage()));
    const dailyCalls = state.api.dailyStatisticsForPeriod.mock.calls.length;
    const tabs = tree.find((node) => node.type === "Tabs")!;
    (tabs.props.onShowTab as (tab: string) => void)("allTime");
    await renderWithEffects(() => ReportsPage());
    expect(state.api.allTimeSummary).toHaveBeenCalledWith("device");
    expect(state.api.dailyStatisticsForPeriod).toHaveBeenCalledTimes(dailyCalls);
  });

  it("pages the per-game list 50 games at a time", async () => {
    state.api.perGameOverallStatistics.mockResolvedValue(Array.from({ length: 120 }, (_, index) => ({
      game: { id: String(1000 + index), name: `Game ${index}` },
      totalTime: 1000 - index,
      totalSessions: 1,
      lastSession: session,
    })));
    const gameRows = (tree: TestElement[]) =>
      tree.filter((node) => node.type === "Field" && String(node.props.label).startsWith("Game "));
    const root = nodes(await renderWithEffects(() => ReportsPage()));
    (root.find((node) => node.type === "Tabs")!.props.onShowTab as (tab: string) => void)("allTime");
    let tree = reportPanel(await renderWithEffects(() => ReportsPage()), "allTime");
    expect(gameRows(tree)).toHaveLength(50);
    expect(gameRows(tree)[0]!.props.label).toBe("Game 0");
    const pager = tree.find((node) => node.type === "Focusable" && node.props.onButtonDown)!;
    (pager.props.onButtonDown as (event: ButtonDownEvent) => void)({ detail: { button: state.gamepadButton.TRIGGER_RIGHT }, preventDefault: vi.fn() });
    tree = reportPanel(await renderWithEffects(() => ReportsPage()), "allTime");
    expect(gameRows(tree)).toHaveLength(50);
    expect(gameRows(tree)[0]!.props.label).toBe("Game 50");
  });

  it("does not load page data without a current user and reloads when the user changes", async () => {
    state.snapshot.currentUser = null;
    await renderWithEffects(() => ReportsPage());
    expect(state.api.dailyStatisticsForPeriod).not.toHaveBeenCalled();
    state.snapshot.currentUser = "other-user";
    await renderWithEffects(() => ReportsPage());
    expect(state.api.dailyStatisticsForPeriod).toHaveBeenCalledOnce();
  });


  it("changes the report period when the controller pager moves back", async () => {
    let tree = weeklyReportPanel(await renderWithEffects(() => ReportsPage()));
    const initialDate = lastCall(state.api.dailyStatisticsForPeriod.mock.calls)[0].start_date;
    const pager = tree.find((node) => node.type === "Focusable" && node.props.onButtonDown)!;
    (pager.props.onButtonDown as (event: ButtonDownEvent) => void)({ detail: { button: state.gamepadButton.TRIGGER_LEFT }, preventDefault: vi.fn() });
    tree = weeklyReportPanel(await renderWithEffects(() => ReportsPage()));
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
    (root.find((node) => node.type === "Tabs")!.props.onShowTab as (tab: string) => void)("allTime");
    let tree = reportPanel(await renderWithEffects(() => ReportsPage()), "allTime");
    for (let page = 0; page < 2; page += 1) {
      (tree.find((node) => node.type === "Focusable" && node.props.onButtonDown)!.props.onButtonDown as (event: ButtonDownEvent) => void)({
        detail: { button: state.gamepadButton.TRIGGER_RIGHT }, preventDefault: vi.fn(),
      });
      tree = reportPanel(await renderWithEffects(() => ReportsPage()), "allTime");
    }
    (root.find((node) => node.type === "Tabs")!.props.onShowTab as (tab: string) => void)("weekly");
    tree = reportPanel(renderOnce(() => ReportsPage()), "weekly");
    expect(tree.some((node) => node.type === "Field" && String(node.props.label).includes("101–"))).toBe(false);
    switched = true;
    state.snapshot.currentUser = "other-user";
    state.api.perGameOverallStatistics.mockResolvedValue([{ ...overall[0]!, game: newAccountGame }]);
    tree = reportPanel(await renderWithEffects(() => ReportsPage()), "weekly");
    expect(tree.some((node) => node.type === "Field" && node.props.label === "New account game")).toBe(true);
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

  it("clears manual adjustment input when the active account changes", async () => {
    let tree = nodes(await renderWithEffects(() => ManualAdjustPage()));
    (tree.find((node) => node.type === "DropdownItem" && node.props.label === "playtimeScreens.selectGame")!.props.onChange as (option: SelectEvent) => void)({ data: game.id });
    tree = nodes(renderOnce(() => ManualAdjustPage()));
    (tree.find((node) => node.type === "TextField" && node.props.label === "playtimeScreens.hours")!.props.onChange as (event: React.ChangeEvent<HTMLInputElement>) => void)({ currentTarget: { value: "3" } } as unknown as React.ChangeEvent<HTMLInputElement>);
    state.snapshot.currentUser = "other-user";
    tree = nodes(await renderWithEffects(() => ManualAdjustPage()));
    expect(tree.find((node) => node.type === "DropdownItem" && node.props.label === "playtimeScreens.selectGame")?.props.selectedOption).toBe("");
    expect(tree.find((node) => node.type === "TextField" && node.props.label === "playtimeScreens.hours")?.props.value).toBe("");
  });

  it("paginates game sessions and shows the device short id and manual tag", async () => {
    let tree = nodes(await renderWithEffects(() => GameActivityPage({ gameId: game.id })));
    expect(state.api.gameSessions).toHaveBeenCalledWith(game.id, expect.any(String), expect.any(String), "device", 0, 50);
    expect(tree.some((node) => node.type === "Field" && typeof node.props.description === "string" && node.props.description.includes("12345678") && node.props.description.includes("playtimeScreens.manual"))).toBe(true);
    const next = tree.find((node) => node.type === "DialogButton" && node.props.children === "playtimeScreens.next")!;
    (next.props.onClick as () => void)();
    tree = nodes(await renderWithEffects(() => GameActivityPage({ gameId: game.id })));
    expect(state.api.gameSessions).toHaveBeenLastCalledWith(game.id, expect.any(String), expect.any(String), "device", 50, 50);
    expect(state.api.dailyStatisticsForPeriod).toHaveBeenCalledOnce();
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
    const rows = tree.filter((node) => node.type === "Field");
    expect(rows.some((node) => String(node.props.description).includes("−"))).toBe(true);
    expect(rows.some((node) => node.props.label === "invalid-date")).toBe(true);
    const next = tree.find((node) => node.type === "DropdownItem" && node.props.label === "playtimeScreens.scope")!;
    (next.props.onChange as (option: SelectEvent) => void)({ data: "all" });
    state.snapshot.scope = "all";
    tree = nodes(await renderWithEffects(() => GameActivityPage({ gameId: game.id })));
    expect(state.api.gameSessions).toHaveBeenLastCalledWith(game.id, expect.any(String), expect.any(String), "all", 0, 50);
  });

  it("applies a manual correction only after review with the absolute total", async () => {
    let tree = nodes(await renderWithEffects(() => ManualAdjustPage()));
    const select = tree.find((node) => node.type === "DropdownItem" && node.props.label === "playtimeScreens.selectGame")!;
    (select.props.onChange as (option: SelectEvent) => void)({ data: game.id });
    tree = nodes(renderOnce(() => ManualAdjustPage()));
    const hours = tree.find((node) => node.type === "TextField" && node.props.label === "playtimeScreens.hours")!;
    (hours.props.onChange as (event: React.ChangeEvent<HTMLInputElement>) => void)({ currentTarget: { value: "1" } } as unknown as React.ChangeEvent<HTMLInputElement>);
    tree = nodes(renderOnce(() => ManualAdjustPage()));
    const minutes = tree.find((node) => node.type === "TextField" && node.props.label === "playtimeScreens.minutes")!;
    (minutes.props.onChange as (event: React.ChangeEvent<HTMLInputElement>) => void)({ currentTarget: { value: "30" } } as unknown as React.ChangeEvent<HTMLInputElement>);
    tree = nodes(renderOnce(() => ManualAdjustPage()));
    const review = tree.find((node) => node.type === "ButtonItem" && node.props.children === "playtimeScreens.reviewApply")!;
    (review.props.onClick as () => void)();
    const modal = lastCall(state.ui.showModal.mock.calls)[0] as React.ReactElement<ConfirmProps>;
    expect(state.api.applyManualTimeCorrection).not.toHaveBeenCalled();
    modal.props.onOK();
    await Promise.resolve();
    await Promise.resolve();
    expect(state.api.applyManualTimeCorrection).toHaveBeenCalledWith([{ game, time: 5400 }]);
    expect(state.controller.refreshOverview).toHaveBeenCalledOnce();
    expect(state.api.perGameOverallStatistics).toHaveBeenCalledWith("all");
    state.api.perGameOverallStatistics.mockResolvedValue([{ ...overall[0]!, totalTime: 5400 }]);
    await renderWithEffects(() => ManualAdjustPage());
    expect(state.api.perGameOverallStatistics).toHaveBeenCalledTimes(2);
    tree = nodes(renderOnce(() => ManualAdjustPage()));
    expect(tree.some((node) => node.type === "div" && node.props.children === "playtimeScreens.adjustmentSaved")).toBe(true);
    expect(tree.some((node) => node.type === "Field" && node.props.label === "playtimeScreens.currentTotal" && node.props.description === "1 h 30 min")).toBe(true);
  });

  it("requires confirmation before removing a tracking rule with Default", async () => {
    const tree = nodes(await renderWithEffects(() => TrackingStatusPage()));
    const rule = tree.find((node) => node.type === "DropdownItem" && node.props.label === game.name)!;
    (rule.props.onChange as (option: SelectEvent) => void)({ data: "default" });
    const modal = lastCall(state.ui.showModal.mock.calls)[0] as React.ReactElement<ConfirmProps>;
    expect(state.api.removeGameTrackingStatus).not.toHaveBeenCalled();
    modal.props.onOK();
    await Promise.resolve();
    expect(state.api.removeGameTrackingStatus).toHaveBeenCalledWith(game.id);
  });

  it("requires confirmation before dissolving an association", async () => {
    const tree = nodes(await renderWithEffects(() => AssociationsPage()));
    const dissolve = tree.find((node) => node.type === "ButtonItem" && node.props.children === "playtimeScreens.dissolve")!;
    (dissolve.props.onClick as () => void)();
    const modal = lastCall(state.ui.showModal.mock.calls)[0] as React.ReactElement<ConfirmProps>;
    expect(state.api.dissolveGameAssociationComponent).not.toHaveBeenCalled();
    expect(modal.props.bDestructiveWarning).toBe(true);
    modal.props.onOK();
    await Promise.resolve();
    expect(state.api.dissolveGameAssociationComponent).toHaveBeenCalledWith("parent");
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
    let tree = weeklyReportPanel(await renderWithEffects(() => ReportsPage()));
    const gameNames = () => tree.filter((node) => node.type === "Field" && ["Alpha", "Beta"].includes(String(node.props.label))).map((node) => node.props.label);
    expect(gameNames()).toEqual(["Beta", "Alpha"]);
    const sort = tree.find((node) => node.type === "DropdownItem" && node.props.label === "playtimeSetup.sortBy")!;
    (sort.props.onChange as (option: SelectEvent) => void)({ data: "mostPlayed" });
    expect(state.controller.setSettings).toHaveBeenCalledWith(expect.objectContaining({ selectedSortByOption: "mostPlayed" }));
    tree = weeklyReportPanel(await renderWithEffects(() => ReportsPage()));
    expect(gameNames()).toEqual(["Alpha", "Beta"]);
  });

  it("honors the backend previous-page bound", async () => {
    state.api.dailyStatisticsForPeriod.mockResolvedValue({ data: [], hasPrev: false, hasNext: false });
    let tree = weeklyReportPanel(await renderWithEffects(() => ReportsPage()));
    const initialDate = lastCall(state.api.dailyStatisticsForPeriod.mock.calls)[0].start_date;
    const pager = tree.find((node) => node.type === "Focusable" && node.props.onButtonDown)!;
    const buttons = tree.filter((node) => node.type === "DialogButton");
    expect(buttons[0]?.props.disabled).toBe(true);
    const preventDefault = vi.fn();
    (pager.props.onButtonDown as (event: ButtonDownEvent) => void)({ detail: { button: state.gamepadButton.TRIGGER_LEFT }, preventDefault });
    tree = weeklyReportPanel(await renderWithEffects(() => ReportsPage()));
    expect(lastCall(state.api.dailyStatisticsForPeriod.mock.calls)[0].start_date).toBe(initialDate);
    expect(preventDefault).not.toHaveBeenCalled();
  });

  it("shows the empty-week state and this-device scope hint", async () => {
    state.api.dailyStatisticsForPeriod.mockResolvedValue({ data: [], hasPrev: false, hasNext: false });
    const tree = weeklyReportPanel(await renderWithEffects(() => ReportsPage()));
    expect(tree.some((node) => node.type === "Field"
      && node.props.label === "playtimeScreens.noPeriodActivity"
      && node.props.description === "playtimeScreens.scope: playtimeScreens.thisDevice")).toBe(true);
  });
  it("offers a retry after report loading fails", async () => {
    state.api.dailyStatisticsForPeriod.mockRejectedValueOnce(new Error("temporary read failure"));
    const tree = weeklyReportPanel(await renderWithEffects(() => ReportsPage()));
    const retry = tree.find((node) => node.type === "ButtonItem" && node.props.children === "settings.action.refresh")!;
    const callsBeforeRetry = state.api.dailyStatisticsForPeriod.mock.calls.length;
    (retry.props.onClick as () => void)();
    await renderWithEffects(() => ReportsPage());
    expect(state.api.dailyStatisticsForPeriod).toHaveBeenCalledTimes(callsBeforeRetry + 1);
  });

  it("shows a missing-game error without requesting game data", async () => {
    const tree = nodes(await renderWithEffects(() => GameActivityPage({ gameId: "" })));
    expect(tree.some((node) => node.type === "div" && node.props.children === "playtimeScreens.missingGameId")).toBe(true);
    expect(tree.some((node) => node.type === "DialogButton" && node.props.children === "playtimeScreens.back")).toBe(true);
    expect(state.api.gameSessions).not.toHaveBeenCalled();
  });

  it("does not show a 1–0 range when no sessions are available", async () => {
    state.api.gameSessions.mockResolvedValue({ sessions: [], offset: 0, limit: 50, hasPrev: false, hasNext: false });
    const tree = nodes(await renderWithEffects(() => GameActivityPage({ gameId: game.id })));
    expect(tree.some((node) => node.type === "Field" && String(node.props.label).includes("1–0"))).toBe(false);
    expect(tree.some((node) => node.type === "Field" && node.props.label === "playtimeScreens.noSessions")).toBe(true);
  });

  it("disables manual adjustment when the new total equals the current total", async () => {
    const tree = nodes(await renderWithEffects(() => ManualAdjustPage()));
    const apply = tree.find((node) => node.type === "ButtonItem" && node.props.children === "playtimeScreens.reviewApply")!;
    expect(apply.props.disabled).toBe(true);
    expect(state.ui.showModal).not.toHaveBeenCalled();
  });

  it("forwards close handlers to tracking and association editor modals", async () => {
    state.api.getAllTrackingConfigs.mockResolvedValue([]);
    const tracking = nodes(await renderWithEffects(() => TrackingStatusPage()));
    const addRule = tracking.find((node) => node.type === "ButtonItem" && node.props.children === "playtimeScreens.addGameRule")!;
    (addRule.props.onClick as () => void)();
    const closeTracking = vi.fn();
    const trackingModal = lastCall(state.ui.showModal.mock.calls)[0] as React.ReactElement<Record<string, unknown>>;
    state.hookCursor = 0;
    state.states = [];
    const trackingTree = nodes(React.cloneElement(trackingModal, { closeModal: closeTracking }));
    const trackingConfirm = trackingTree.find((node) => node.type === "ConfirmModal")!;
    expect(trackingConfirm.props.closeModal).toBe(closeTracking);
    const ruleStatus = trackingTree.find((node) => node.type === "DropdownItem" && node.props.label === "playtimeScreens.ruleStatus")!;
    expect((ruleStatus.props.rgOptions as Array<{ data: string }>).map((option) => option.data)).not.toContain("default");

    const associations = nodes(await renderWithEffects(() => AssociationsPage()));
    const create = associations.find((node) => node.type === "ButtonItem" && node.props.children === "playtimeScreens.createGroup")!;
    (create.props.onClick as () => void)();
    await Promise.resolve();
    await Promise.resolve();
    const closeAssociations = vi.fn();
    const associationModal = lastCall(state.ui.showModal.mock.calls)[0] as React.ReactElement<Record<string, unknown>>;
    state.hookCursor = 0;
    state.states = [];
    const associationConfirm = nodes(React.cloneElement(associationModal, { closeModal: closeAssociations })).find((node) => node.type === "ConfirmModal")!;
    expect(associationConfirm.props.closeModal).toBe(closeAssociations);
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
});
