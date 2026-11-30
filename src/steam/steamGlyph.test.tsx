import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const finder = vi.hoisted(() => ({
  module: vi.fn(),
  variable: vi.fn(),
  effect: vi.fn(),
  setState: vi.fn(),
}));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useEffect: finder.effect,
    useState: () => [0, finder.setState],
  };
});
vi.mock("./steamUiModules", () => ({
  findSteamModuleBySource: finder.module,
  findSteamVar: finder.variable,
}));
vi.mock("./steamUiHost", () => ({ steamUiWindow: () => globalThis }));

import { findSteamModuleBySource, findSteamVar } from "./steamUiModules";
import { resetSteamGlyphCacheForTests, SteamActionButton, SteamActionGlyph } from "./steamGlyph";

type ElementNode = { type?: any; props?: Record<string, any> };
const fallbackImage = (node: unknown): ElementNode | undefined => {
  if (node == null || typeof node !== "object") return undefined;
  const element = node as ElementNode;
  if (typeof element.type === "function") {
    try {
      return fallbackImage(element.type(element.props));
    } catch {
      return undefined;
    }
  }
  if (element.type === "img") return element;
  const children = element.props?.children;
  return Array.isArray(children)
    ? children.map(fallbackImage).find(Boolean)
    : fallbackImage(children);
};

const makeNative = (render: (props: { actionButton: number; className?: string }) => React.ReactNode) => {
  const Native = (props: { actionButton: number; className?: string }) => {
    const marker = "Couldn't generate controller glyph";
    return render({ ...props, className: props.className ?? marker });
  };
  return Native;
};

afterEach(() => {
  resetSteamGlyphCacheForTests();
  vi.clearAllMocks();
  vi.useRealTimers();
  delete (globalThis as Record<string, unknown>).FocusNavController;
});

describe("SteamActionGlyph", () => {
  it.each([
    [SteamActionButton.LeftBumper],
    [SteamActionButton.RightBumper],
  ] as const)("renders native action button %i", (button) => {
    const Native = makeNative((props) => React.createElement("span", props));
    vi.mocked(findSteamModuleBySource).mockReturnValue({ Glyph: Native });
    const element = SteamActionGlyph({ button, className: "test-glyph" }) as unknown as ElementNode;
    const native = element.props?.children as ElementNode;
    expect(native.type).toBe(Native);
    expect(native.props).toMatchObject({ actionButton: button, className: "test-glyph" });
    expect(element.type).not.toBe(Native);
    expect(element.props).toHaveProperty("fallback");
  });

  it.each([
    [SteamActionButton.LeftBumper, "/steaminputglyphs/sd_l1.svg"],
    [SteamActionButton.RightBumper, "/steaminputglyphs/sd_r1.svg"],
  ] as const)("uses fallback for button %i when unavailable", (button, src) => {
    vi.mocked(findSteamModuleBySource).mockReturnValue(undefined);
    vi.mocked(findSteamVar).mockReturnValue(undefined);
    const node = SteamActionGlyph({ button, className: "test-glyph" });
    expect(fallbackImage(node)).toMatchObject({ type: "img", props: { src, className: "test-glyph", alt: "", "aria-hidden": true } });
  });

  it("renders the fallback from its error boundary when native rendering throws", () => {
    const Native = makeNative(() => { throw new Error("render failed"); });
    vi.mocked(findSteamModuleBySource).mockReturnValue({ Glyph: Native });
    const boundary = SteamActionGlyph({ button: SteamActionButton.LeftBumper }) as unknown as ElementNode;
    const native = boundary.props?.children as ElementNode;
    expect(native.type).toBe(Native);
    expect(() => native.type(native.props)).toThrow("render failed");
    const errorState = boundary.type.getDerivedStateFromError(new Error("render failed"));
    const instance = new boundary.type(boundary.props);
    instance.state = errorState;
    expect(fallbackImage(instance.render())).toMatchObject({
      props: { src: "/steaminputglyphs/sd_l1.svg", alt: "", "aria-hidden": true },
    });
  });

  it("refreshes on controller changes and unsubscribes on unmount", () => {
    const Unsubscribe = vi.fn();
    const Subscribe = vi.fn((_callback: () => void) => ({ Unsubscribe }));
    (globalThis as Record<string, unknown>).FocusNavController = {
      NavigationSourceGlyphInfo: { Subscribe },
    };
    vi.mocked(findSteamModuleBySource).mockReturnValue({ Glyph: makeNative(() => null) });
    const first = SteamActionGlyph({ button: SteamActionButton.LeftBumper }) as unknown as ElementNode;
    const effect = finder.effect.mock.calls[0][0] as () => (() => void) | undefined;
    const cleanup = effect() as () => void;
    const notify = Subscribe.mock.calls[0]![0];
    const firstNative = first.props?.children as ElementNode;
    notify();
    expect(finder.setState).toHaveBeenCalledWith(expect.any(Function));
    const second = SteamActionGlyph({ button: SteamActionButton.LeftBumper }) as unknown as ElementNode;
    expect(second.type).toBe(first.type);
    expect(second.props?.children).not.toBe(firstNative);
    cleanup();
    expect(Unsubscribe).toHaveBeenCalledOnce();
  });
  it("finds a late-loaded native glyph after the retry interval", () => {
    vi.useFakeTimers();
    const Native = makeNative(() => React.createElement("span"));
    vi.mocked(findSteamModuleBySource).mockReturnValue(undefined);
    vi.mocked(findSteamVar).mockReturnValue(undefined);
    const first = SteamActionGlyph({ button: SteamActionButton.LeftBumper });
    expect(fallbackImage(first)).toBeDefined();
    const retryEffect = finder.effect.mock.calls[1][0] as () => (() => void) | undefined;
    const cleanup = retryEffect() as () => void;
    vi.mocked(findSteamModuleBySource).mockReturnValue({ Glyph: Native });
    vi.advanceTimersByTime(2000);
    expect(finder.setState).toHaveBeenCalledWith(expect.any(Function));
    const second = SteamActionGlyph({ button: SteamActionButton.LeftBumper }) as unknown as ElementNode;
    expect((second.props?.children as ElementNode).type).toBe(Native);
    cleanup();
    vi.useRealTimers();
  });
});
