import React from "react";
import { describe, expect, it, vi } from "vitest";
import type * as ReactModule from "react";

type TestElement = React.ReactElement<Record<string, unknown>>;
type ButtonDownEvent = { detail: { button: number }; preventDefault: () => void };

const mocks = vi.hoisted(() => ({
  gamepadButton: { BUMPER_LEFT: 5, BUMPER_RIGHT: 6 },
}));

vi.mock("@decky/ui", () => ({
  DialogButton: "DialogButton",
  Field: "Field",
  Focusable: "Focusable",
  GamepadButton: mocks.gamepadButton,
}));
vi.mock("../../i18n", async (importOriginal) => {
  const original = await importOriginal<typeof ReactModule>();
  return { ...original, useT: () => (key: string) => key };
});
vi.mock("../../steam/steamGlyph", () => ({
  SteamActionButton: { LeftBumper: 12, RightBumper: 13 },
  SteamActionGlyph: "SteamActionGlyph",
}));

import { PlayTimeBarRow } from "./PlayTimeBarRow";
import { PeriodPager } from "./PeriodPager";

function nodes(node: React.ReactNode): TestElement[] {
  if (Array.isArray(node)) return node.flatMap(nodes);
  if (!React.isValidElement<Record<string, unknown>>(node)) return [];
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
    const icon = field.props.icon as React.ReactNode;
    if (!React.isValidElement<{ src?: string }>(icon)) throw new Error("Expected a Steam cover image.");
    expect(icon.props.src).toBe("https://cdn.cloudflare.steamstatic.com/steam/apps/12345/library_600x900.jpg");
    expect(tree.some((node) => hasWidth(node, "25%"))).toBe(true);
    (field.props.onActivate as () => void)();
    expect(activate).toHaveBeenCalledOnce();
  });

  it("uses a readable minimum fill for tiny nonzero bars and a supplied empty label", () => {
    const tiny = nodes(PlayTimeBarRow({ title: "Day", seconds: 1, maxSeconds: 1000, displayTime: { showTimeInHours: true, showSeconds: true } }));
    expect(tiny.some((node) => hasWidth(node, "4%"))).toBe(true);
    const empty = nodes(PlayTimeBarRow({ title: "Empty", seconds: 0, maxSeconds: 0, emptyLabel: "—", displayTime: { showTimeInHours: true, showSeconds: false } }));
    expect(empty.some((node) => node.type === "span" && node.props.children === "—")).toBe(true);
  });

  it("moves periods with L1/R1 controller input", () => {
    const onPrevious = vi.fn();
    const onNext = vi.fn();
    const tree = nodes(PeriodPager({ label: "Period", hasPrevious: true, hasNext: true, onPrevious, onNext }));
    const pager = tree.find((node) => node.type === "Focusable")!;
    const preventDefault = vi.fn();
    (pager.props.onButtonDown as (event: ButtonDownEvent) => void)({ detail: { button: mocks.gamepadButton.BUMPER_LEFT }, preventDefault });
    (pager.props.onButtonDown as (event: ButtonDownEvent) => void)({ detail: { button: mocks.gamepadButton.BUMPER_RIGHT }, preventDefault });
    expect(onPrevious).toHaveBeenCalledOnce();
    expect(onNext).toHaveBeenCalledOnce();
    expect(preventDefault).toHaveBeenCalledTimes(2);
  });
});
