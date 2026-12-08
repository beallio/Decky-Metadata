import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as ReactModule from "react";

type TestElement = React.ReactElement<Record<string, unknown>>;

const mocks = vi.hoisted(() => ({
  hookCursor: 0,
  states: [] as unknown[],
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof ReactModule>();
  return {
    ...actual,
    useState: <T,>(initial: T | (() => T)): [T, (next: T | ((previous: T) => T)) => void] => {
      const index = mocks.hookCursor++;
      if (!(index in mocks.states)) {
        mocks.states[index] = typeof initial === "function" ? (initial as () => T)() : initial;
      }
      return [
        mocks.states[index] as T,
        (next) => {
          mocks.states[index] = typeof next === "function"
            ? (next as (previous: T) => T)(mocks.states[index] as T)
            : next;
        },
      ];
    },
    useRef: <T,>(initial: T): { current: T } => {
      const index = mocks.hookCursor++;
      if (!(index in mocks.states)) mocks.states[index] = { current: initial };
      return mocks.states[index] as { current: T };
    },
  };
});

vi.mock("@decky/ui", () => ({
  DialogButton: "DialogButton",
  DialogControlsSection: "DialogControlsSection",
  DialogControlsSectionHeader: "DialogControlsSectionHeader",
  Field: "Field",
  Focusable: "Focusable",
  ModalRoot: "ModalRoot",
  TextField: "TextField",
}));
vi.mock("../../i18n", async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return { ...original, useT: () => (key: string) => key };
});

import {
  applyReportFilters,
  countActiveReportFilters,
  DEFAULT_REPORTS_FILTER,
  ReportsFilterModal,
  type ReportsFilterState,
} from "./ReportsFilterModal";

function nodes(node: React.ReactNode): TestElement[] {
  if (Array.isArray(node)) return node.flatMap(nodes);
  if (!React.isValidElement<Record<string, unknown>>(node)) return [];
  if (typeof node.type === "function") {
    return nodes((node.type as (props: Record<string, unknown>) => React.ReactNode)(node.props));
  }
  return [node, ...nodes(node.props.children as React.ReactNode)];
}

beforeEach(() => {
  mocks.hookCursor = 0;
  mocks.states = [];
  vi.clearAllMocks();
});

describe("ReportsFilterModal and filter helpers", () => {
  const sampleGames = [
    { game: { id: "1145350", name: "Hades II" }, totalTime: 7200, sessions: 5, lastSession: "2026-12-07T10:00:00", firstSession: "2026-01-01T10:00:00" },
    { game: { id: "2147483649", name: "Super Mario Odyssey" }, totalTime: 2400, sessions: 1, lastSession: "2026-12-06T10:00:00", firstSession: "2026-05-01T10:00:00" },
    { game: { id: "367520", name: "Hollow Knight" }, totalTime: 900, sessions: 3, lastSession: "2026-10-01T10:00:00", firstSession: "2024-01-01T10:00:00" },
  ];
  const recentIds = new Set(["1145350", "2147483649"]);

  it("counts active filters and filters games by search, Steam vs Non-Steam, activity, and minimum playtime", () => {
    expect(countActiveReportFilters(DEFAULT_REPORTS_FILTER)).toBe(0);

    const filter: ReportsFilterState = {
      search: "  hades ",
      source: "steam",
      activity: "recent",
      minSeconds: 3600,
    };
    expect(countActiveReportFilters(filter)).toBe(4);
    expect(applyReportFilters(sampleGames, filter, recentIds).map((item) => item.game.name)).toEqual(["Hades II"]);

    expect(
      applyReportFilters(sampleGames, { ...DEFAULT_REPORTS_FILTER, source: "nonSteam" }, recentIds).map((item) => item.game.name),
    ).toEqual(["Super Mario Odyssey"]);

    expect(
      applyReportFilters(sampleGames, { ...DEFAULT_REPORTS_FILTER, source: "steam" }, recentIds).map((item) => item.game.name),
    ).toEqual(["Hades II", "Hollow Knight"]);

    expect(
      applyReportFilters(sampleGames, { ...DEFAULT_REPORTS_FILTER, activity: "multi" }, recentIds).map((item) => item.game.name),
    ).toEqual(["Hades II", "Hollow Knight"]);

    expect(
      applyReportFilters(sampleGames, { ...DEFAULT_REPORTS_FILTER, minSeconds: 1800 }, recentIds).map((item) => item.game.name),
    ).toEqual(["Hades II", "Super Mario Odyssey"]);
  });

  it("updates draft filter options including Steam vs Non-Steam and applies them on submit", () => {
    const onApply = vi.fn();
    const closeModal = vi.fn();
    const renderModal = () => {
      mocks.hookCursor = 0;
      return nodes(ReportsFilterModal({
        initialFilter: DEFAULT_REPORTS_FILTER,
        initialScope: "all",
        onApply,
        closeModal,
      }));
    };

    let tree = renderModal();
    const searchField = tree.find((node) => node.type === "TextField")!;
    (searchField.props.onChange as (event: React.ChangeEvent<HTMLInputElement>) => void)({
      currentTarget: { value: "mario" },
    } as unknown as React.ChangeEvent<HTMLInputElement>);

    tree = renderModal();
    const nonSteamField = tree.find((node) => node.type === "Field" && node.props.label === "playtimeScreens.filterSourceNonSteam")!;
    (nonSteamField.props.onActivate as () => void)();

    tree = renderModal();
    const thisDeviceField = tree.find((node) => node.type === "Field" && node.props.label === "playtimeScreens.thisDevice")!;
    (thisDeviceField.props.onActivate as () => void)();

    tree = renderModal();
    const min30mField = tree.find((node) => node.type === "Field" && node.props.label === "playtimeScreens.filterMinTime30m")!;
    (min30mField.props.onActivate as () => void)();

    tree = renderModal();
    const applyButton = tree.find((node) => node.type === "DialogButton" && node.props.children === "editor.artwork.applyFilters")!;
    (applyButton.props.onClick as () => void)();

    expect(onApply).toHaveBeenCalledWith(
      { search: "mario", source: "nonSteam", activity: "any", minSeconds: 1800 },
      "device",
    );
    expect(closeModal).toHaveBeenCalledOnce();
  });
});
