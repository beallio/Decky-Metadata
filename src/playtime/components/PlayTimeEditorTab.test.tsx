import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as ReactModule from "react";

type TestElement = React.ReactElement<Record<string, unknown>>;

const state = vi.hoisted(() => ({
  hookCursor: 0,
  states: [] as unknown[],
  effectDeps: [] as Array<readonly unknown[] | undefined>,
  effectCleanup: [] as Array<(() => void) | undefined>,
  pendingEffects: [] as Array<{ index: number; effect: () => void | (() => void) }>,
  snapshot: {
    settingsLoaded: true,
    settings: { enabled: true, scope: "all" as "device" | "all", displayTime: { showTimeInHours: true, showSeconds: false } },
    conflict: { pluginName: null as string | null, detectionAvailable: true },
    currentUser: "user",
    scope: "all" as "device" | "all",
  },
  api: {
    perGameOverallStatistics: vi.fn(),
    allTimeSummary: vi.fn(),
    getGameTrackingStatus: vi.fn(),
    setGameTrackingStatus: vi.fn(),
    removeGameTrackingStatus: vi.fn(),
  },
  controller: {
    subscribe: vi.fn(() => () => undefined),
    getSnapshot: vi.fn(() => state.snapshot),
    refreshOverview: vi.fn(async () => undefined),
  },
  ui: {
    navigate: vi.fn(),
    showModal: vi.fn(),
  },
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
  DialogControlsSection: "DialogControlsSection",
  DialogControlsSectionHeader: "DialogControlsSectionHeader",
  DropdownItem: "DropdownItem",
  Field: "Field",
  Navigation: { Navigate: state.ui.navigate },
  showModal: state.ui.showModal,
}));

vi.mock("../../i18n", async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return { ...original, useT: () => (key: string) => key };
});

vi.mock("../api", () => state.api);
vi.mock("../controller", () => ({ playtimeController: state.controller }));

import { PlayTimeEditorTab, usePlaytimeEditorAvailability } from "./PlayTimeEditorTab";
import { PLAYTIME_ROUTES } from "../routes";

function nodes(node: React.ReactNode): TestElement[] {
  const descend = (value: unknown): TestElement[] => {
    if (Array.isArray(value)) return value.flatMap(descend);
    const element = value as React.ReactNode;
    if (!React.isValidElement<Record<string, unknown>>(element)) return [];
    const valid = element as TestElement;
    if (typeof valid.type === "function") {
      return descend((valid.type as (props: Record<string, unknown>) => React.ReactNode)(valid.props));
    }
    return [valid, ...Object.values(valid.props).flatMap(descend)];
  };
  return descend(node);
}

function findAction(tree: TestElement[], label: string): TestElement {
  const match = tree.find((node) =>
    typeof node.props.onClick === "function"
    && (node.props.label === label
      || node.props.children === label
      || (Array.isArray(node.props.children) && node.props.children.includes(label))));
  if (!match) throw new Error(`No action labelled ${label}`);
  return match;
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
  state.effectDeps = [];
  state.effectCleanup = [];
  state.pendingEffects = [];
  state.snapshot = {
    settingsLoaded: true,
    settings: { enabled: true, scope: "all", displayTime: { showTimeInHours: true, showSeconds: false } },
    conflict: { pluginName: null, detectionAvailable: true },
    currentUser: "user",
    scope: "all",
  };
  vi.clearAllMocks();
  state.ui.showModal.mockImplementation(() => ({ Close: vi.fn() }));
  state.api.perGameOverallStatistics.mockResolvedValue([
    {
      game: { id: "1145350", name: "Hades II" },
      totalTime: 7200,
      totalSessions: 4,
      lastSession: { date: "2026-12-07T20:00:00", duration: 1800, migrated: null, checksum: null },
    },
  ]);
  state.api.allTimeSummary.mockResolvedValue({
    active_days: 4,
    first_sessions: { "1145350": "2026-01-14T10:00:00" },
  });
  state.api.getGameTrackingStatus.mockResolvedValue("default");
  state.api.setGameTrackingStatus.mockResolvedValue(true);
  state.api.removeGameTrackingStatus.mockResolvedValue(true);
});

describe("PlayTimeEditorTab", () => {
  it("reports editor tab availability from PlayTime settings, conflict, and active user", () => {
    state.hookCursor = 0;
    expect(usePlaytimeEditorAvailability()).toBe(true);

    state.snapshot.settings.enabled = false;
    state.hookCursor = 0;
    expect(usePlaytimeEditorAvailability()).toBe(false);

    state.snapshot.settings.enabled = true;
    state.snapshot.conflict.pluginName = "SDH-PlayTime";
    state.hookCursor = 0;
    expect(usePlaytimeEditorAvailability()).toBe(false);

    state.snapshot.conflict.pluginName = null;
    state.snapshot.currentUser = "";
    state.hookCursor = 0;
    expect(usePlaytimeEditorAvailability()).toBe(false);

    state.snapshot.currentUser = "user";
    state.snapshot.settingsLoaded = false;
    state.hookCursor = 0;
    expect(usePlaytimeEditorAvailability()).toBe(false);
  });

  it("renders summary stats for a linked shortcut via its matched Steam ID and navigates to Game Activity and Manual Adjust", async () => {
    const onOpenSettings = vi.fn();
    const tree = nodes(await renderWithEffects(() =>
      PlayTimeEditorTab({
        appId: 3430092508,
        steamAppId: 1145350,
        onOpenPlaytimeSettings: onOpenSettings,
      }),
    ));

    expect(tree.some((node) => node.type === "span" && node.props.children === "2 h")).toBe(true);
    expect(tree.some((node) => node.type === "span" && node.props.children === "4")).toBe(true);

    const openActivity = tree.find((node) => node.type === "ButtonItem" && node.props.children === "playtimeScreens.editorOpenActivityAction")!;
    (openActivity.props.onClick as () => void)();
    expect(state.ui.navigate).toHaveBeenCalledWith("/decky-metadata-playtime/game/1145350");

    const openAdjust = tree.find((node) => node.type === "ButtonItem" && node.props.children === "playtimeScreens.editorAdjustAction")!;
    (openAdjust.props.onClick as () => void)();
    expect(state.ui.navigate).toHaveBeenCalledWith("/decky-metadata-playtime/adjust/1145350");

    const openSettingsBtn = tree.find((node) => node.type === "ButtonItem" && node.props.children === "editor.artwork.openSettingsAction")!;
    (openSettingsBtn.props.onClick as () => void)();
    expect(onOpenSettings).toHaveBeenCalledOnce();
  });

  it("updates per-game tracking status directly and confirms before removing a rule back to Default", async () => {
    let tree = nodes(await renderWithEffects(() =>
      PlayTimeEditorTab({
        appId: 1145350,
        steamAppId: 1145350,
        onOpenPlaytimeSettings: vi.fn(),
      }),
    ));

    const dropdown = tree.find((node) => node.type === "DropdownItem" && node.props.label === "playtimeScreens.trackingStatus")!;
    (dropdown.props.onChange as (opt: { data: string }) => void)({ data: "pause" });
    await Promise.resolve();
    await Promise.resolve();
    expect(state.api.setGameTrackingStatus).toHaveBeenCalledWith({ game_id: "1145350", status: "pause" });
    expect(state.controller.refreshOverview).toHaveBeenCalledOnce();

    tree = nodes(renderOnce(() =>
      PlayTimeEditorTab({
        appId: 1145350,
        steamAppId: 1145350,
        onOpenPlaytimeSettings: vi.fn(),
      }),
    ));
    const dropdownAfter = tree.find((node) => node.type === "DropdownItem" && node.props.label === "playtimeScreens.trackingStatus")!;
    expect(dropdownAfter.props.selectedOption).toBe("pause");

    (dropdownAfter.props.onChange as (opt: { data: string }) => void)({ data: "default" });
    expect(state.ui.showModal).toHaveBeenCalledOnce();
    expect(state.api.removeGameTrackingStatus).not.toHaveBeenCalled();
    const wrapper = state.ui.showModal.mock.calls[0]![0] as TestElement;
    const confirm = wrapper.props.modal as React.ReactElement<{ onOK: () => void }>;
    confirm.props.onOK();
    await Promise.resolve();
    await Promise.resolve();
    expect(state.api.removeGameTrackingStatus).toHaveBeenCalledWith("1145350");
  });

  it("closes the remove-rule confirmation when the editor tab unmounts", async () => {
    const handle = { Close: vi.fn() };
    state.ui.showModal.mockReturnValue(handle);
    const props = { appId: 1145350, steamAppId: 1145350, onOpenPlaytimeSettings: vi.fn() };
    let tree = nodes(await renderWithEffects(() => PlayTimeEditorTab(props)));
    const change = (data: string) =>
      (tree.find((node) => node.type === "DropdownItem" && node.props.label === "playtimeScreens.trackingStatus")!.props.onChange as (option: { data: string }) => void)({ data });
    change("pause");
    await Promise.resolve();
    await Promise.resolve();
    tree = nodes(renderOnce(() => PlayTimeEditorTab(props)));
    change("default");
    expect(state.ui.showModal).toHaveBeenCalledOnce();
    for (const cleanup of state.effectCleanup) cleanup?.();
    expect(handle.Close).toHaveBeenCalledOnce();
  });

  it("opens the linked-games screen through its registered route from the editor", async () => {
    const tree = nodes(await renderWithEffects(() =>
      PlayTimeEditorTab({
        appId: 1145350,
        steamAppId: 1145350,
        onOpenPlaytimeSettings: vi.fn(),
      }),
    ));

    (findAction(tree, "playtimeSetup.linkedGames").props.onClick as () => void)();
    expect(state.ui.navigate).toHaveBeenCalledWith(PLAYTIME_ROUTES.associations);
  });

  it("reloads the summary for the active account after a Steam user switch", async () => {
    const props = { appId: 1145350, steamAppId: 1145350, onOpenPlaytimeSettings: vi.fn() };
    await renderWithEffects(() => PlayTimeEditorTab(props));
    expect(state.api.perGameOverallStatistics).toHaveBeenCalledTimes(1);

    state.snapshot.currentUser = "other-user";
    state.api.perGameOverallStatistics.mockResolvedValue([
      {
        game: { id: "1145350", name: "Hades II" },
        totalTime: 3600,
        totalSessions: 2,
        lastSession: null,
      },
    ]);
    const tree = nodes(await renderWithEffects(() => PlayTimeEditorTab(props)));

    expect(state.api.perGameOverallStatistics).toHaveBeenCalledTimes(2);
    expect(tree.some((node) => node.type === "span" && node.props.children === "1 h")).toBe(true);
  });

  it("ignores stale tracking rule saves after the selected game changes", async () => {
    const firstProps = { appId: 1145350, steamAppId: 1145350, onOpenPlaytimeSettings: vi.fn() };
    const secondProps = { appId: 2222222, steamAppId: null, onOpenPlaytimeSettings: vi.fn() };
    const thirdProps = { appId: 3333333, steamAppId: null, onOpenPlaytimeSettings: vi.fn() };
    const findDropdown = (tree: TestElement[]) =>
      tree.find((node) => node.type === "DropdownItem" && node.props.label === "playtimeScreens.trackingStatus")!;
    const change = (tree: TestElement[], data: string) =>
      (findDropdown(tree).props.onChange as (option: { data: string }) => void)({ data });

    let tree = nodes(await renderWithEffects(() => PlayTimeEditorTab(firstProps)));
    const staleSave = Promise.withResolvers<boolean>();
    state.api.setGameTrackingStatus.mockReturnValueOnce(staleSave.promise);
    change(tree, "pause");
    tree = nodes(renderOnce(() => PlayTimeEditorTab(firstProps)));
    expect(findDropdown(tree).props.disabled).toBe(true);

    state.api.getGameTrackingStatus.mockResolvedValue("hidden");
    tree = nodes(await renderWithEffects(() => PlayTimeEditorTab(secondProps)));
    expect(findDropdown(tree).props.selectedOption).toBe("hidden");
    expect(findDropdown(tree).props.disabled).toBe(false);

    const currentSave = Promise.withResolvers<boolean>();
    state.api.setGameTrackingStatus.mockReturnValueOnce(currentSave.promise);
    change(tree, "ignore");
    tree = nodes(renderOnce(() => PlayTimeEditorTab(secondProps)));
    expect(findDropdown(tree).props.disabled).toBe(true);
    expect(state.api.setGameTrackingStatus).toHaveBeenLastCalledWith({ game_id: "2222222", status: "ignore" });

    staleSave.resolve(true);
    await Promise.resolve();
    await Promise.resolve();
    tree = nodes(renderOnce(() => PlayTimeEditorTab(secondProps)));
    expect(findDropdown(tree).props.selectedOption).toBe("hidden");
    expect(findDropdown(tree).props.disabled).toBe(true);
    expect(state.controller.refreshOverview).not.toHaveBeenCalled();

    currentSave.resolve(true);
    await Promise.resolve();
    await Promise.resolve();
    tree = nodes(renderOnce(() => PlayTimeEditorTab(secondProps)));
    expect(findDropdown(tree).props.selectedOption).toBe("ignore");
    expect(findDropdown(tree).props.disabled).toBe(false);
    expect(state.controller.refreshOverview).toHaveBeenCalledOnce();

    const staleError = Promise.withResolvers<boolean>();
    state.api.setGameTrackingStatus.mockReturnValueOnce(staleError.promise);
    change(tree, "pause");
    tree = nodes(renderOnce(() => PlayTimeEditorTab(secondProps)));
    expect(findDropdown(tree).props.disabled).toBe(true);

    state.api.getGameTrackingStatus.mockResolvedValue("default");
    tree = nodes(await renderWithEffects(() => PlayTimeEditorTab(thirdProps)));
    expect(findDropdown(tree).props.selectedOption).toBe("default");
    expect(findDropdown(tree).props.disabled).toBe(false);

    staleError.reject(new Error("stale failure"));
    await Promise.resolve();
    await Promise.resolve();
    tree = nodes(renderOnce(() => PlayTimeEditorTab(thirdProps)));
    expect(findDropdown(tree).props.selectedOption).toBe("default");
    expect(findDropdown(tree).props.disabled).toBe(false);
    expect(tree.some((node) => node.props.children === "stale failure")).toBe(false);
  });

  it("renders empty-state summary copy cleanly when no playtime is recorded yet", async () => {
    state.api.perGameOverallStatistics.mockResolvedValue([]);
    state.api.allTimeSummary.mockResolvedValue({ active_days: 0, first_sessions: {} });
    const tree = nodes(await renderWithEffects(() =>
      PlayTimeEditorTab({
        appId: 999999,
        steamAppId: null,
        onOpenPlaytimeSettings: vi.fn(),
      }),
    ));
    expect(tree.some((node) => node.type === "span" && node.props.children === "playtimeScreens.editorNoPlaytimeYet")).toBe(true);
    expect(tree.some((node) => node.type === "span" && node.props.children === "playtimeScreens.editorLaunchToTrack")).toBe(true);
    expect(tree.some((node) => node.type === "span" && node.props.children === "playtimeScreens.editorNoSessionsRecorded")).toBe(true);
  });
});
