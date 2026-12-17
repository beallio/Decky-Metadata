import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as ReactModule from "react";

type TestElement = React.ReactElement<Record<string, unknown>>;
type ButtonDownEvent = { detail: { button: number }; preventDefault: () => void };

const mocks = vi.hoisted(() => ({
  gamepadButton: { TRIGGER_LEFT: 7, TRIGGER_RIGHT: 8 },
  navigateBack: vi.fn(),
  hookCursor: 0,
  states: [] as unknown[],
  settings: { libraryBackground: false },
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof ReactModule>();
  return {
    ...actual,
    useSyncExternalStore: (_subscribe: unknown, getSnapshot: () => unknown) => getSnapshot(),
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
  };
});

vi.mock("@decky/ui", () => ({
  DialogBody: "DialogBody",
  DialogButton: "DialogButton",
  DialogHeader: "DialogHeader",
  Field: "Field",
  Focusable: "Focusable",
  GamepadButton: mocks.gamepadButton,
  NavEntryPositionPreferences: { PREFERRED_CHILD: 4 },
  Navigation: { NavigateBack: mocks.navigateBack },
  ScrollPanel: "ScrollPanel",
  ScrollPanelGroup: "ScrollPanelGroup",
  SteamSpinner: "SteamSpinner",
  TextField: "TextField",
  gamepadDialogClasses: { GamepadDialogContent: "GamepadDialogContent" },
}));
vi.mock("../controller", () => ({
  playtimeController: { subscribe: () => () => {}, getSnapshot: () => ({ settings: mocks.settings }) },
}));
vi.mock("../../steam/steamGlyph", () => ({
  SteamActionButton: { LeftBumper: 12, RightBumper: 13, LeftTrigger: 14, RightTrigger: 15 },
  SteamActionGlyph: "SteamActionGlyph",
}));
vi.mock("../../i18n", async (importOriginal) => {
  const original = await importOriginal<typeof ReactModule>();
  return { ...original, useT: () => (key: string) => key };
});

import { DurationControls, type DurationControlsProps } from "./DurationControls";
import { PlayTimeBarRow } from "./PlayTimeBarRow";
import { PeriodPager } from "./PeriodPager";
import { PlayTimeEmptyFocus, PlayTimeLoadingState, PlayTimePageShell } from "./PlayTimePageShell";

afterEach(() => {
  delete (globalThis as Record<string, unknown>).appStore;
  mocks.hookCursor = 0;
  mocks.states = [];
  vi.clearAllMocks();
});

function renderRow(props: React.ComponentProps<typeof PlayTimeBarRow>): TestElement[] {
  mocks.hookCursor = 0;
  return nodes(PlayTimeBarRow(props));
}

function nodes(node: React.ReactNode): TestElement[] {
  if (Array.isArray(node)) return node.flatMap(nodes);
  if (!React.isValidElement<Record<string, unknown>>(node)) return [];
  if (typeof node.type === "function") {
    return nodes((node.type as (props: Record<string, unknown>) => React.ReactNode)(node.props));
  }
  return [node, ...nodes(node.props.children as React.ReactNode)];
}

function hasWidth(node: TestElement, width: string): boolean {
  const style = node.props.style;
  return typeof style === "object" && style !== null && "width" in style && style.width === width;
}

function renderDuration(initialSeconds: number, overrides: Partial<DurationControlsProps> = {}) {
  let seconds = initialSeconds;
  const onChange = vi.fn((next: number | ((current: number) => number)) => {
    seconds = typeof next === "function" ? next(seconds) : next;
  });
  return {
    get seconds() { return seconds; },
    draw: () => nodes(DurationControls({
      seconds,
      onChange,
      nudgeAttribute: "data-adjust-nudge",
      ...overrides,
    })),
  };
}

describe("PlayTime duration controls", () => {
  it("uses native buttons for six nudges and unit steppers, carrying between units", () => {
    let harness = renderDuration(3599, { minSeconds: 1 });
    let tree = harness.draw();
    const nudges = tree.filter((node) => node.type === "DialogButton" && node.props["data-adjust-nudge"] !== undefined);
    expect(nudges.map((node) => node.props["data-adjust-nudge"])).toEqual([-60, -15, -5, 5, 15, 60]);
    expect(nudges.find((node) => node.props["data-adjust-nudge"] === 5)?.props.preferredFocus).toBe(true);
    expect(nudges.find((node) => node.props["data-adjust-nudge"] === -60)?.props.preferredFocus).toBe(false);
    expect(nudges.every((node) => node.props.disabled === false && node.props.onActivate === undefined)).toBe(true);

    (nudges.find((node) => node.props["data-adjust-nudge"] === 5)!.props.onClick as () => void)();
    expect(harness.seconds).toBe(3899);

    (tree.find((node) => node.props["aria-label"] === "playtimeScreens.minutes +")!.props.onClick as () => void)();
    expect(harness.seconds).toBe(3959);
    tree = harness.draw();
    expect(tree.filter((node) => String(node.props.className ?? "").includes("__stepper-value")).map((node) => node.props.children))
      .toEqual([1, 5, 59]);

    (tree.find((node) => node.props["aria-label"] === "playtimeScreens.hours −")!.props.onClick as () => void)();
    expect(harness.seconds).toBe(359);

    harness = renderDuration(30, { minSeconds: 1 });
    (harness.draw().find((node) => node.props["aria-label"] === "playtimeScreens.hours −")!.props.onClick as () => void)();
    expect(harness.seconds).toBe(1);

    tree = harness.draw();
    expect(tree.filter((node) => node.type === "DialogButton").every((node) => node.props.disabled === false)).toBe(true);
  });

  it("switches to exact hour, minute and second entry and disables every control while busy", () => {
    const harness = renderDuration(3661, { exact: true, disabled: true, minSeconds: 1 });
    const tree = harness.draw();
    const fields = tree.filter((node) => node.type === "TextField");
    expect(fields.map((node) => node.props.label))
      .toEqual(["playtimeScreens.hours", "playtimeScreens.minutes", "playtimeScreens.seconds"]);
    expect(fields.map((node) => node.props.value)).toEqual(["1", "1", "1"]);
    expect(fields.every((node) => node.props.disabled === true)).toBe(true);

    (fields[0]!.props.onChange as (event: { currentTarget: { value: string } }) => void)({ currentTarget: { value: "2" } });
    expect(harness.seconds).toBe(7261);
  });

  it("parses exact hour, minute and second fields independently", () => {
    const harness = renderDuration(300, { exact: true, minSeconds: 1 });
    const fields = () => harness.draw().filter((node) => node.type === "TextField");
    const setField = (index: number, value: string) => {
      (fields()[index]!.props.onChange as (event: { currentTarget: { value: string } }) => void)({ currentTarget: { value } });
    };

    setField(1, "");
    expect(harness.seconds).toBe(0);
    expect(fields().map((node) => node.props.value)).toEqual(["0", "0", "0"]);
    setField(1, "5");
    expect(harness.seconds).toBe(300);
    expect(fields().map((node) => node.props.value)).toEqual(["0", "5", "0"]);

    setField(0, "1");
    setField(2, "30");
    expect(harness.seconds).toBe(3930);
    setField(1, "");
    expect(harness.seconds).toBe(3630);
    expect(fields().map((node) => node.props.value)).toEqual(["1", "0", "30"]);
  });
});

describe("PlayTime display components", () => {
  it("scales a selectable game bar to the largest row and uses its Steam cover", () => {
    const activate = vi.fn();
    const tree = renderRow({
      title: "Game",
      gameId: "12345",
      seconds: 25,
      maxSeconds: 100,
      displayTime: { showTimeInHours: true, showSeconds: false },
      focusKey: "playtime-game-12345",
      onActivate: activate,
    });
    const field = tree.find((node) => node.type === "Field")!;
    expect(field.props.focusable).toBe(true);
    expect(field.props.navKey).toBe("playtime-game-12345");
    expect(field.props["data-playtime-focus-key"]).toBe("playtime-game-12345");
    const iconTree = nodes(field.props.icon as React.ReactNode);
    const image = iconTree.find((node) => node.type === "img")!;
    expect(image.props.src).toBe("https://cdn.cloudflare.steamstatic.com/steam/apps/12345/library_600x900.jpg");
    expect(tree.some((node) => hasWidth(node, "25%"))).toBe(true);
    const barContainer = tree.find((node) => {
      const style = node.props.style as Record<string, unknown> | undefined;
      return node.type === "div" && style?.display === "flex" && style?.flexDirection === "row";
    });
    expect(barContainer).toBeDefined();
    (field.props.onActivate as () => void)();
    expect(activate).toHaveBeenCalledOnce();
    (image.props.onError as () => void)();
    const afterErrorTree = renderRow({
      title: "Game",
      gameId: "12345",
      seconds: 25,
      maxSeconds: 100,
      displayTime: { showTimeInHours: true, showSeconds: false },
      onActivate: activate,
    });
    const afterErrorIcon = nodes(afterErrorTree.find((node) => node.type === "Field")!.props.icon as React.ReactNode);
    expect(afterErrorIcon.some((node) => node.type === "img")).toBe(false);
  });

  it("steps through deduplicated custom, native, and Steam CDN cover URLs on error and resets when gameId changes", () => {
    const overview = { appid: 2147483648 };
    (globalThis as Record<string, unknown>).appStore = {
      GetAppOverviewByAppID: vi.fn((id: number) => (id === 2147483648 ? overview : null)),
      GetCustomVerticalCapsuleURLs: vi.fn(() => [
        "/customimages/2147483648p.jpg",
        "/customimages/2147483648p.png",
        "/customimages/2147483648p.jpg",
      ]),
      GetVerticalCapsuleURLForApp: vi.fn(() => "/assets/2147483648_fallback.jpg"),
    };
    const renderShortcut = () => renderRow({
      title: "Shortcut",
      gameId: "2147483648",
      seconds: 60,
      maxSeconds: 120,
      displayTime: { showTimeInHours: true, showSeconds: false },
    });
    const imgOf = (tree: TestElement[]) =>
      nodes(tree.find((node) => node.type === "Field")!.props.icon as React.ReactNode)
        .find((node) => node.type === "img");

    let img = imgOf(renderShortcut());
    expect(img?.props.src).toBe("/customimages/2147483648p.jpg");

    (img!.props.onError as () => void)();
    img = imgOf(renderShortcut());
    expect(img?.props.src).toBe("/customimages/2147483648p.png");

    (img!.props.onError as () => void)();
    img = imgOf(renderShortcut());
    expect(img?.props.src).toBe("/assets/2147483648_fallback.jpg");

    (img!.props.onError as () => void)();
    expect(imgOf(renderShortcut())).toBeUndefined();

    // Switching to another game resets the fallback index instead of staying hidden.
    const nextGameImg = imgOf(renderRow({
      title: "Steam Game",
      gameId: "12345",
      seconds: 60,
      maxSeconds: 120,
      displayTime: { showTimeInHours: true, showSeconds: false },
    }));
    expect(nextGameImg?.props.src).toBe("https://cdn.cloudflare.steamstatic.com/steam/apps/12345/library_600x900.jpg");
  });

  it("uses a scaled placeholder for non-Steam ids without Steam artwork and a supplied empty label", () => {
    const nonSteam = renderRow({
      title: "Shortcut",
      gameId: "2147483648",
      coverScale: 1.5,
      seconds: 1,
      maxSeconds: 1000,
      displayTime: { showTimeInHours: true, showSeconds: true },
    });
    const field = nonSteam.find((node) => node.type === "Field")!;
    const iconTree = nodes(field.props.icon as React.ReactNode);
    expect(iconTree.some((node) => node.type === "img")).toBe(false);
    const placeholder = iconTree.find((node) => node.type === "span" && node.props["aria-hidden"] === "true")!;
    expect(placeholder.props.style).toMatchObject({ width: 54, height: 81 });
    expect(nonSteam.some((node) => hasWidth(node, "4%"))).toBe(true);
    const empty = renderRow({ title: "Empty", seconds: 0, maxSeconds: 0, emptyLabel: "—", displayTime: { showTimeInHours: true, showSeconds: false } });
    expect(empty.some((node) => node.type === "span" && node.props.children === "—")).toBe(true);
  });

  it("lays out PeriodPager horizontally with Steam trigger glyphs and supports button-only mode", () => {
    const onPrevious = vi.fn();
    const onNext = vi.fn();
    const tree = nodes(PeriodPager({ label: "Period", hasPrevious: false, hasNext: true, onPrevious, onNext }));
    const pager = tree.find((node) => node.type === "Focusable")!;
    expect(pager.props.style).toMatchObject({ display: "flex", flexDirection: "row", alignItems: "center" });
    const preventDefault = vi.fn();
    (pager.props.onButtonDown as (event: ButtonDownEvent) => void)({ detail: { button: mocks.gamepadButton.TRIGGER_LEFT }, preventDefault });
    (pager.props.onButtonDown as (event: ButtonDownEvent) => void)({ detail: { button: mocks.gamepadButton.TRIGGER_RIGHT }, preventDefault });
    expect(onPrevious).not.toHaveBeenCalled();
    expect(onNext).toHaveBeenCalledOnce();
    expect(preventDefault).toHaveBeenCalledOnce();
    const buttons = tree.filter((node) => node.type === "DialogButton");
    expect(buttons[0]?.props.disabled).toBe(true);
    expect(buttons[0]?.props.focusable).toBe(false);
    expect(buttons[1]?.props.disabled).toBe(false);
    expect(buttons[1]?.props.focusable).toBe(true);
    expect(buttons.map((button) => button.props.onOKActionDescription)).toEqual([
      "playtimeScreens.previous",
      "playtimeScreens.next",
    ]);
    const glyphs = tree.filter((node) => node.type === "SteamActionGlyph");
    expect(glyphs.map((g) => g.props.button)).toEqual([14, 15]);
    expect(tree.some((node) => node.type === "div" && node.props.children === "Period" && (node.props.style as Record<string, unknown> | undefined)?.textAlign === "center")).toBe(true);
    expect(tree.some((node) => node.type === "Field")).toBe(false);
    expect(JSON.stringify(tree)).not.toContain("leftTrigger");
    expect(JSON.stringify(tree)).not.toContain("rightTrigger");

    const buttonOnly = nodes(PeriodPager({
      label: "1–50 / 120",
      hasPrevious: true,
      hasNext: true,
      onPrevious,
      onNext,
      bindTriggers: false,
      showTriggerGlyphs: false,
    }));
    const buttonOnlyPager = buttonOnly.find((node) => node.type === "Focusable")!;
    expect(buttonOnlyPager.props.onButtonDown).toBeUndefined();
    expect(buttonOnly.some((node) => node.type === "SteamActionGlyph")).toBe(false);
  });

  it("renders PlayTimePageShell with Steam safe-area insets, GamepadDialogContent, entry focus props, and optional ScrollPanel", () => {
    const scrollableTree = nodes(PlayTimePageShell({ title: "Activity", children: <div /> }));
    const root = scrollableTree.find((node) => node.type === "Focusable")!;
    expect(root.props.className).toBe("GamepadDialogContent DialogContent");
    expect(root.props.autoFocus).toBe(true);
    expect(root.props.focusableIfEmpty).toBe(true);
    expect(root.props.noFocusRing).toBe(true);
    expect(root.props.style).toMatchObject({
      position: "absolute",
      top: 0,
      padding: "var(--basicui-header-height, 40px) 0 0",
      bottom: "var(--gamepadui-current-footer-height, 40px)",
      display: "flex",
      flexDirection: "column",
      background: "#1a1c21",
    });
    mocks.settings.libraryBackground = true;
    const libraryRoot = nodes(PlayTimePageShell({ title: "Activity", children: <div /> })).find((node) => node.type === "Focusable")!;
    mocks.settings.libraryBackground = false;
    expect(libraryRoot.props.className).toBe("GamepadDialogContent DialogContent decky-metadata-playtime-reports--library");
    expect(libraryRoot.props.style).toMatchObject({ top: "var(--basicui-header-height, 40px)", padding: 0 });
    expect((libraryRoot.props.style as Record<string, unknown>).background).toBeUndefined();
    (root.props.onCancelButton as () => void)();
    expect(mocks.navigateBack).toHaveBeenCalledOnce();
    expect(scrollableTree.some((node) => node.type === "ScrollPanel")).toBe(true);
    expect(scrollableTree.some((node) => node.type === "ScrollPanelGroup")).toBe(false);
    expect(scrollableTree.some((node) => node.type === "DialogBody")).toBe(true);

    const customCancel = vi.fn();
    const shellRef = { current: null as HTMLDivElement | null };
    const tabbedTree = nodes(PlayTimePageShell({
      title: "Reports",
      scrollable: false,
      shellRef,
      onCancel: customCancel,
      children: <div data-tabs />,
    }));
    const tabbedRoot = tabbedTree.find((node) => node.type === "Focusable")!;
    expect(tabbedRoot.props.ref).toBe(shellRef);
    (tabbedRoot.props.onCancelButton as () => void)();
    expect(customCancel).toHaveBeenCalledOnce();
    expect(tabbedRoot.props.autoFocus).toBe(false);
    expect(tabbedRoot.props.focusableIfEmpty).toBe(true);
    expect(tabbedRoot.props.noFocusRing).toBe(true);
    expect(tabbedTree.some((node) => node.type === "ScrollPanel")).toBe(false);
    expect(tabbedTree.some((node) => node.type === "ScrollPanelGroup")).toBe(false);
    expect(tabbedTree.some((node) => {
      const style = node.props.style as Record<string, unknown> | undefined;
      return node.type === "div" && style?.flex === 1 && style?.minHeight === 0 && style?.position === "relative";
    })).toBe(true);

    const headerlessTree = nodes(PlayTimePageShell({
      title: "Reports",
      scrollable: true,
      hideHeader: true,
      topBar: <div data-pinned-top-bar />,
      onSecondaryActionDescription: "Filter",
      children: <div data-custom-body />,
    }));
    const headerlessRoot = headerlessTree.find((node) => node.type === "Focusable")!;
    expect(headerlessRoot.props["flow-children"]).toBe("column");
    expect(headerlessRoot.props.onSecondaryActionDescription).toBe("Filter");
    const topBarIndex = headerlessTree.findIndex((node) => node.props["data-pinned-top-bar"] === true);
    const scrollPanelIndex = headerlessTree.findIndex((node) => node.type === "ScrollPanel");
    expect(topBarIndex).toBeGreaterThan(-1);
    expect(scrollPanelIndex).toBeGreaterThan(topBarIndex);
    expect(headerlessTree[scrollPanelIndex]?.props["flow-children"]).toBe("column");
    expect(headerlessTree[scrollPanelIndex]?.props.style).toMatchObject({ scrollPaddingTop: "16px" });
    expect(headerlessTree.some((node) => node.type === "DialogHeader")).toBe(false);

    const loadingTree = nodes(PlayTimeLoadingState());
    expect(loadingTree.some((node) => node.type === "SteamSpinner")).toBe(true);
    expect(loadingTree.some((node) => node.type === "Focusable")).toBe(false);

    const emptyTree = nodes(PlayTimeEmptyFocus({ children: <span /> }));
    expect(emptyTree.some((node) => node.type === "Focusable" && node.props.noFocusRing === true)).toBe(true);
  });
});
