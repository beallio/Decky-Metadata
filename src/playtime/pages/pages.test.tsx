import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as ReactModule from "react";

type TestSnapshot = {
  settingsLoaded: boolean;
  settings: { enabled: boolean; scope: "device" | "all"; weekStartsOn: number; displayTime: { showTimeInHours: boolean; showSeconds: boolean } };
  conflict: { pluginName: string | null; detectionAvailable: boolean };
  currentUser: string;
  scope: "device" | "all";
  lastError: string;
  busy: boolean;
};
type TestElement = React.ReactElement<Record<string, unknown>>;
type ConfirmProps = { onOK: () => void; bDestructiveWarning?: boolean };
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
    settingsLoaded: true,
    settings: { enabled: true, scope: "device", weekStartsOn: 1, displayTime: { showTimeInHours: true, showSeconds: false } },
    conflict: { pluginName: null, detectionAvailable: true },
    currentUser: "user",
    scope: "device",
    lastError: "",
    busy: false,
  } as TestSnapshot,
  api: {
    dailyStatisticsForPeriod: vi.fn(),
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
    refreshOverview: vi.fn(async () => undefined),
  },
  gamepadButton: { BUMPER_LEFT: 5, BUMPER_RIGHT: 6 },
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
vi.mock("../../steam/steamGlyph", () => ({
  SteamActionButton: { LeftBumper: 12, RightBumper: 13 },
  SteamActionGlyph: "SteamActionGlyph",
}));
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
  hasPrev: false,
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
function weeklyReportPanel(view: React.ReactNode): TestElement[] {
  const rendered = nodes(view);
  const tabsElement = rendered.find((node) => node.type === "Tabs");
  if (!tabsElement) throw new Error(`Tabs missing from ${rendered.map((node) => String(node.type)).join(", ")}`);
  const tabs = tabsElement.props.tabs;
  if (!Array.isArray(tabs)) throw new Error(`Tabs prop missing: ${Object.keys(tabsElement.props).join(", ")}`);
  const weekly = (tabs as unknown[]).find((item) => typeof item === "object" && item !== null && "id" in item && item.id === "weekly");
  if (!weekly || typeof weekly !== "object" || !("content" in weekly)) throw new Error("Weekly tab content missing.");
  return nodes(weekly.content as React.ReactNode);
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
  state.snapshot = {
    settingsLoaded: true,
    settings: { enabled: true, scope: "device", weekStartsOn: 1, displayTime: { showTimeInHours: true, showSeconds: false } },
    conflict: { pluginName: null, detectionAvailable: true },
    currentUser: "user",
    scope: "device",
    lastError: "",
    busy: false,
  };
  vi.clearAllMocks();
  state.api.dailyStatisticsForPeriod.mockImplementation(async ({ start_date }: { start_date: string }) => daily(start_date));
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


  it("changes the report period when the controller pager moves back", async () => {
    let tree = weeklyReportPanel(await renderWithEffects(() => ReportsPage()));
    const initialDate = lastCall(state.api.dailyStatisticsForPeriod.mock.calls)[0].start_date;
    const pager = tree.find((node) => node.type === "Focusable" && node.props.onButtonDown)!;
    (pager.props.onButtonDown as (event: ButtonDownEvent) => void)({ detail: { button: state.gamepadButton.BUMPER_LEFT }, preventDefault: vi.fn() });
    tree = weeklyReportPanel(await renderWithEffects(() => ReportsPage()));
    const previousDate = lastCall(state.api.dailyStatisticsForPeriod.mock.calls)[0].start_date;
    expect(previousDate).not.toBe(initialDate);
  });

  it("paginates game sessions and shows the device short id and manual tag", async () => {
    let tree = nodes(await renderWithEffects(() => GameActivityPage({ gameId: game.id })));
    expect(state.api.gameSessions).toHaveBeenCalledWith(game.id, expect.any(String), expect.any(String), "device", 0, 50);
    expect(tree.some((node) => node.type === "Field" && typeof node.props.description === "string" && node.props.description.includes("12345678") && node.props.description.includes("playtimeScreens.manual"))).toBe(true);
    const next = tree.find((node) => node.type === "DialogButton" && node.props.children === "playtimeScreens.next")!;
    (next.props.onClick as () => void)();
    tree = nodes(await renderWithEffects(() => GameActivityPage({ gameId: game.id })));
    expect(state.api.gameSessions).toHaveBeenLastCalledWith(game.id, expect.any(String), expect.any(String), "device", 50, 50);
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
    const review = tree.find((node) => node.type === "ButtonItem" && node.props.label === "playtimeScreens.reviewApply")!;
    (review.props.onClick as () => void)();
    const modal = lastCall(state.ui.showModal.mock.calls)[0] as React.ReactElement<ConfirmProps>;
    expect(state.api.applyManualTimeCorrection).not.toHaveBeenCalled();
    modal.props.onOK();
    await Promise.resolve();
    await Promise.resolve();
    expect(state.api.applyManualTimeCorrection).toHaveBeenCalledWith([{ game, time: 5400 }]);
    expect(state.controller.refreshOverview).toHaveBeenCalledOnce();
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
    const dissolve = tree.find((node) => node.type === "ButtonItem" && node.props.label === "playtimeScreens.dissolve")!;
    (dissolve.props.onClick as () => void)();
    const modal = lastCall(state.ui.showModal.mock.calls)[0] as React.ReactElement<ConfirmProps>;
    expect(state.api.dissolveGameAssociationComponent).not.toHaveBeenCalled();
    expect(modal.props.bDestructiveWarning).toBe(true);
    modal.props.onOK();
    await Promise.resolve();
    expect(state.api.dissolveGameAssociationComponent).toHaveBeenCalledWith({ anchor_game_id: "parent" });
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
