import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as ReactModule from "react";

type TestElement = React.ReactElement<Record<string, unknown>>;
type ButtonDownEvent = { detail: { button: number }; preventDefault: () => void };

const mocks = vi.hoisted(() => ({
  gamepadButton: { TRIGGER_LEFT: 7, TRIGGER_RIGHT: 8 },
  navigateBack: vi.fn(),
}));

vi.mock("@decky/ui", () => ({
  DialogBody: "DialogBody",
  DialogButton: "DialogButton",
  DialogHeader: "DialogHeader",
  Field: "Field",
  Focusable: "Focusable",
  GamepadButton: mocks.gamepadButton,
  Navigation: { NavigateBack: mocks.navigateBack },
  ScrollPanel: "ScrollPanel",
  ScrollPanelGroup: "ScrollPanelGroup",
  SteamSpinner: "SteamSpinner",
  gamepadDialogClasses: { GamepadDialogContent: "GamepadDialogContent" },
}));
vi.mock("../../steam/steamGlyph", () => ({
  SteamActionButton: { LeftBumper: 12, RightBumper: 13, LeftTrigger: 14, RightTrigger: 15 },
  SteamActionGlyph: "SteamActionGlyph",
}));
vi.mock("../../i18n", async (importOriginal) => {
  const original = await importOriginal<typeof ReactModule>();
  return { ...original, useT: () => (key: string) => key };
});

import { PlayTimeBarRow } from "./PlayTimeBarRow";
import { PeriodPager } from "./PeriodPager";
import { PlayTimeEmptyFocus, PlayTimeLoadingState, PlayTimePageShell } from "./PlayTimePageShell";

afterEach(() => {
  delete (globalThis as Record<string, unknown>).appStore;
  vi.clearAllMocks();
});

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

describe("PlayTime display components", () => {
  it("scales a selectable game bar to the largest row and uses its Steam cover", () => {
    const activate = vi.fn();
    const tree = nodes(PlayTimeBarRow({
      title: "Game",
      gameId: "12345",
      seconds: 25,
      maxSeconds: 100,
      displayTime: { showTimeInHours: true, showSeconds: false },
      onActivate: activate,
    }));
    const field = tree.find((node) => node.type === "Field")!;
    expect(field.props.focusable).toBe(true);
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
    const style = {} as Record<string, string>;
    (image.props.onError as (event: { currentTarget: { style: Record<string, string> } }) => void)({ currentTarget: { style } });
    expect(style.display).toBe("none");
  });

  it("reads local Steam vertical capsule artwork for non-Steam shortcuts when available", () => {
    const overview = { appid: 2147483648 };
    (globalThis as Record<string, unknown>).appStore = {
      GetAppOverviewByAppID: vi.fn((id: number) => (id === 2147483648 ? overview : null)),
      GetCustomVerticalCapsuleURLs: vi.fn(() => ["/customimages/2147483648p.png"]),
      GetVerticalCapsuleURLForApp: vi.fn(() => "/assets/2147483648_fallback.jpg"),
    };
    const customTree = nodes(PlayTimeBarRow({
      title: "Shortcut",
      gameId: "2147483648",
      seconds: 60,
      maxSeconds: 120,
      displayTime: { showTimeInHours: true, showSeconds: false },
    }));
    const customImg = nodes(customTree.find((node) => node.type === "Field")!.props.icon as React.ReactNode)
      .find((node) => node.type === "img");
    expect(customImg?.props.src).toBe("/customimages/2147483648p.png");

    ((globalThis as Record<string, unknown>).appStore as { GetCustomVerticalCapsuleURLs: () => string[] }).GetCustomVerticalCapsuleURLs = () => [];
    const nativeTree = nodes(PlayTimeBarRow({
      title: "Shortcut",
      gameId: "2147483648",
      seconds: 60,
      maxSeconds: 120,
      displayTime: { showTimeInHours: true, showSeconds: false },
    }));
    const nativeImg = nodes(nativeTree.find((node) => node.type === "Field")!.props.icon as React.ReactNode)
      .find((node) => node.type === "img");
    expect(nativeImg?.props.src).toBe("/assets/2147483648_fallback.jpg");
  });

  it("uses a scaled placeholder for non-Steam ids without Steam artwork and a supplied empty label", () => {
    const nonSteam = nodes(PlayTimeBarRow({
      title: "Shortcut",
      gameId: "2147483648",
      coverScale: 1.5,
      seconds: 1,
      maxSeconds: 1000,
      displayTime: { showTimeInHours: true, showSeconds: true },
    }));
    const field = nonSteam.find((node) => node.type === "Field")!;
    const iconTree = nodes(field.props.icon as React.ReactNode);
    expect(iconTree.some((node) => node.type === "img")).toBe(false);
    const placeholder = iconTree.find((node) => node.type === "span" && node.props["aria-hidden"] === "true")!;
    expect(placeholder.props.style).toMatchObject({ width: 54, height: 81 });
    expect(nonSteam.some((node) => hasWidth(node, "4%"))).toBe(true);
    const empty = nodes(PlayTimeBarRow({ title: "Empty", seconds: 0, maxSeconds: 0, emptyLabel: "—", displayTime: { showTimeInHours: true, showSeconds: false } }));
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
    const glyphs = tree.filter((node) => node.type === "SteamActionGlyph");
    expect(glyphs.map((g) => g.props.button)).toEqual([14, 15]);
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

  it("renders PlayTimePageShell with Steam safe-area insets, GamepadDialogContent, and optional ScrollPanel", () => {
    const scrollableTree = nodes(PlayTimePageShell({ title: "Activity", children: <div /> }));
    const root = scrollableTree.find((node) => node.type === "Focusable")!;
    expect(root.props.className).toBe("GamepadDialogContent DialogContent");
    expect(root.props.style).toMatchObject({
      position: "absolute",
      top: "var(--basicui-header-height, 40px)",
      bottom: "var(--gamepadui-current-footer-height, 40px)",
      display: "flex",
      flexDirection: "column",
      padding: 0,
    });
    expect(scrollableTree.some((node) => node.type === "ScrollPanel")).toBe(true);
    expect(scrollableTree.some((node) => node.type === "ScrollPanelGroup")).toBe(false);
    expect(scrollableTree.some((node) => node.type === "DialogBody")).toBe(true);

    const tabbedTree = nodes(PlayTimePageShell({ title: "Reports", scrollable: false, children: <div data-tabs /> }));
    expect(tabbedTree.some((node) => node.type === "ScrollPanel")).toBe(false);
    expect(tabbedTree.some((node) => node.type === "ScrollPanelGroup")).toBe(false);
    expect(tabbedTree.some((node) => {
      const style = node.props.style as Record<string, unknown> | undefined;
      return node.type === "div" && style?.flex === 1 && style?.minHeight === 0 && style?.position === "relative";
    })).toBe(true);

    const loadingTree = nodes(PlayTimeLoadingState());
    expect(loadingTree.some((node) => node.type === "SteamSpinner")).toBe(true);
    expect(loadingTree.some((node) => node.type === "Focusable" && node.props.noFocusRing === true)).toBe(true);

    const emptyTree = nodes(PlayTimeEmptyFocus({ children: <span /> }));
    expect(emptyTree.some((node) => node.type === "Focusable" && node.props.noFocusRing === true)).toBe(true);
  });
});
