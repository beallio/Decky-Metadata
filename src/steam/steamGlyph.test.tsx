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
  return { ...actual, useEffect: finder.effect, useState: () => [0, finder.setState] };
});
vi.mock("./steamUiModules", () => ({
  findSteamModuleBySource: finder.module,
  findSteamVar: finder.variable,
}));
vi.mock("./steamUiHost", () => ({ steamUiWindow: () => globalThis }));

import { findSteamModuleBySource, findSteamVar } from "./steamUiModules";
import { resetSteamGlyphCacheForTests, SteamActionButton, SteamActionGlyph } from "./steamGlyph";

type ElementNode = { type?: unknown; props?: Record<string, unknown> };
const mapper = (button: number) => ({ eControllerSource: button + 100, eControllerModeInput: button + 200, RearRightLower: 1 });
const lookup = (source: number, input: number, controllerType: number, eControllerStyle: number, bKnockout: boolean) => ({
  strPath: `/glyph/${source}-${input}-${controllerType}-${eControllerStyle}-${bKnockout}.svg`,
  bPillShapedIcon: false,
});
const helpers = { mapper, lookup };
const setControllerInfo = (
  GetValue: () => { nControllerType: number; nControllerStyle: number },
  Subscribe: (callback: () => void) => { Unsubscribe: () => void } = vi.fn(() => ({ Unsubscribe: vi.fn() })),
) => {
  (globalThis as Record<string, any>).FocusNavController = {
    NavigationSourceGlyphInfo: { GetValue, Subscribe },
  };
  return Subscribe;
};

afterEach(() => {
  resetSteamGlyphCacheForTests();
  vi.clearAllMocks();
  vi.useRealTimers();
  delete (globalThis as Record<string, unknown>).FocusNavController;
  delete (globalThis as Record<string, unknown>).SteamUIStore;
  delete (globalThis as Record<string, unknown>).ControllerStore;
  delete (globalThis as Record<string, unknown>).controllerStore;
});

describe("SteamActionGlyph", () => {
  it.each([
    [SteamActionButton.LeftBumper, 112, 212],
    [SteamActionButton.RightBumper, 113, 213],
    [SteamActionButton.LeftTrigger, 114, 214],
    [SteamActionButton.RightTrigger, 115, 215],
  ] as const)("uses the looked-up glyph for button %i with current controller info", (button, source, input) => {
    const controller = { nControllerType: 31, nControllerStyle: 2 };
    setControllerInfo(() => controller);
    vi.mocked(findSteamModuleBySource).mockReturnValue(helpers);
    const image = SteamActionGlyph({ button, className: "test-glyph" }) as unknown as ElementNode;
    expect(image.type).toBe("img");
    expect(image.props).toMatchObject({
      src: `/glyph/${source}-${input}-31-2-false.svg`,
      className: "test-glyph",
      alt: "",
      "aria-hidden": true,
    });
  });

  it.each([
    [SteamActionButton.LeftBumper, "/steaminputglyphs/sd_l1.svg"],
    [SteamActionButton.RightBumper, "/steaminputglyphs/sd_r1.svg"],
    [SteamActionButton.LeftTrigger, "/steaminputglyphs/sd_l2.svg"],
    [SteamActionButton.RightTrigger, "/steaminputglyphs/sd_r2.svg"],
  ] as const)("uses Deck fallback for button %i when helpers and controller info are unavailable", (button, src) => {
    vi.mocked(findSteamModuleBySource).mockReturnValue(undefined);
    vi.mocked(findSteamVar).mockReturnValue(undefined);
    expect(SteamActionGlyph({ button }).props).toMatchObject({ src });
  });

  it.each([
    [31, SteamActionButton.LeftBumper, "/steaminputglyphs/xbox_lb.svg"],
    [31, SteamActionButton.RightBumper, "/steaminputglyphs/xbox_rb.svg"],
    [31, SteamActionButton.LeftTrigger, "/steaminputglyphs/xbox_lt.svg"],
    [31, SteamActionButton.RightTrigger, "/steaminputglyphs/xbox_rt.svg"],
    [32, SteamActionButton.LeftTrigger, "/steaminputglyphs/xbox_lt.svg"],
    [34, SteamActionButton.LeftBumper, "/steaminputglyphs/ps4_l1.svg"],
    [34, SteamActionButton.RightTrigger, "/steaminputglyphs/ps4_r2.svg"],
    [45, SteamActionButton.LeftBumper, "/steaminputglyphs/ps5_l1.svg"],
    [45, SteamActionButton.RightTrigger, "/steaminputglyphs/ps5_r2.svg"],
    [38, SteamActionButton.LeftBumper, "/steaminputglyphs/switch_l.svg"],
    [38, SteamActionButton.RightBumper, "/steaminputglyphs/switch_r.svg"],
    [38, SteamActionButton.LeftTrigger, "/steaminputglyphs/switch_zl.svg"],
    [38, SteamActionButton.RightTrigger, "/steaminputglyphs/switch_zr.svg"],
    [4, SteamActionButton.LeftTrigger, "/steaminputglyphs/sd_l2.svg"],
    [999, SteamActionButton.RightTrigger, "/steaminputglyphs/sd_r2.svg"],
  ] as const)(
    "maps controller type %i button %i from GamepadUIMainWindowInstance when Steam helpers are unexported",
    (nControllerType, button, src) => {
      const Unsubscribe = vi.fn();
      const Subscribe = vi.fn((_callback: () => void) => ({ Unsubscribe }));
      (globalThis as Record<string, unknown>).SteamUIStore = {
        m_WindowStore: {
          GamepadUIMainWindowInstance: {
            m_BrowserWindow: {
              FocusNavController: {
                NavigationSourceGlyphInfo: {
                  GetValue: () => ({ nControllerType, nControllerStyle: 0 }),
                  Subscribe,
                },
              },
            },
          },
        },
      };
      vi.mocked(findSteamModuleBySource).mockReturnValue(undefined);
      vi.mocked(findSteamVar).mockReturnValue(undefined);

      expect(SteamActionGlyph({ button }).props).toMatchObject({ src });
      const subscribeEffect = finder.effect.mock.calls[0]![0] as () => (() => void) | undefined;
      const cleanup = subscribeEffect() as () => void;
      expect(Subscribe).toHaveBeenCalledOnce();
      cleanup();
      expect(Unsubscribe).toHaveBeenCalledOnce();
    },
  );

  it("never throws and falls back to Deck glyphs when SteamUIStore internals throw or have missing fields", () => {
    vi.mocked(findSteamModuleBySource).mockReturnValue(undefined);
    vi.mocked(findSteamVar).mockReturnValue(undefined);
    Object.defineProperty(globalThis, "SteamUIStore", {
      configurable: true,
      get() { throw new Error("restricted"); },
    });
    expect(SteamActionGlyph({ button: SteamActionButton.LeftTrigger }).props).toMatchObject({
      src: "/steaminputglyphs/sd_l2.svg",
    });
    delete (globalThis as Record<string, unknown>).SteamUIStore;
    (globalThis as Record<string, unknown>).SteamUIStore = {
      m_WindowStore: {
        GamepadUIMainWindowInstance: {
          m_BrowserWindow: {
            FocusNavController: {
              NavigationSourceGlyphInfo: {
                GetValue: () => { throw new Error("disconnected"); },
              },
            },
          },
        },
      },
    };
    expect(SteamActionGlyph({ button: SteamActionButton.RightTrigger }).props).toMatchObject({
      src: "/steaminputglyphs/sd_r2.svg",
    });
  });

  it("uses controller-type fallback and then Deck fallback when lookup has no glyph", () => {
    let lookupCalls = 0;
    setControllerInfo(() => ({ nControllerType: 999, nControllerStyle: 2 }));
    vi.mocked(findSteamModuleBySource).mockReturnValue({
      mapper,
      lookup: (source: number, input: number, controllerType: number, eControllerStyle: number, bKnockout: boolean) => {
        void source; void input; void controllerType; void eControllerStyle; void bKnockout;
        lookupCalls += 1;
        return undefined;
      },
    });
    expect(SteamActionGlyph({ button: SteamActionButton.LeftBumper }).props).toMatchObject({
      src: "/steaminputglyphs/sd_l1.svg",
    });
    setControllerInfo(() => ({ nControllerType: 31, nControllerStyle: 2 }));
    expect(SteamActionGlyph({ button: SteamActionButton.LeftBumper }).props).toMatchObject({
      src: "/steaminputglyphs/xbox_lb.svg",
    });
    expect(findSteamModuleBySource).toHaveBeenCalledOnce();
    expect(lookupCalls).toBe(2);
  });

  it("uses the variable finder when webpack search finds no glyph helpers", () => {
    setControllerInfo(() => ({ nControllerType: 31, nControllerStyle: 2 }));
    vi.mocked(findSteamModuleBySource).mockReturnValue(undefined);
    vi.mocked(findSteamVar).mockReturnValueOnce(mapper).mockReturnValueOnce(lookup);
    expect(SteamActionGlyph({ button: SteamActionButton.LeftBumper }).props).toMatchObject({
      src: "/glyph/112-212-31-2-false.svg",
    });
    expect(findSteamVar).toHaveBeenCalledTimes(2);
  });

  it("shares helper scans between mounted glyph retry timers", () => {
    vi.useFakeTimers();
    setControllerInfo(() => ({ nControllerType: 31, nControllerStyle: 2 }));
    vi.mocked(findSteamModuleBySource).mockReturnValue(undefined);
    vi.mocked(findSteamVar).mockReturnValue(undefined);
    SteamActionGlyph({ button: SteamActionButton.LeftBumper });
    SteamActionGlyph({ button: SteamActionButton.RightBumper });
    const effects = finder.effect.mock.calls.map(([effect]) => effect as () => (() => void) | undefined);
    const cleanups = [effects[1]!(), effects[3]!()];
    expect(findSteamModuleBySource).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(2000);
    expect(findSteamModuleBySource).toHaveBeenCalledTimes(2);
    cleanups.forEach((cleanup) => cleanup?.());
  });

  it("re-renders on controller changes and unsubscribes on unmount", () => {
    const controller = { nControllerType: 31, nControllerStyle: 2 };
    const GetValue = vi.fn(() => controller);
    const Unsubscribe = vi.fn();
    const Subscribe = vi.fn((_callback: () => void) => ({ Unsubscribe }));
    setControllerInfo(GetValue, Subscribe);
    vi.mocked(findSteamModuleBySource).mockReturnValue(helpers);
    const first = SteamActionGlyph({ button: SteamActionButton.LeftBumper }) as unknown as ElementNode;
    const effect = finder.effect.mock.calls[0]![0] as () => (() => void) | undefined;
    const cleanup = effect() as () => void;
    controller.nControllerType = 32;
    Subscribe.mock.calls[0]![0]();
    expect(finder.setState).toHaveBeenCalledWith(expect.any(Function));
    const second = SteamActionGlyph({ button: SteamActionButton.LeftBumper }) as unknown as ElementNode;
    expect(first.props?.src).not.toBe(second.props?.src);
    cleanup();
    expect(Unsubscribe).toHaveBeenCalledOnce();
  });

  it("finds helpers loaded during the bounded retry effect", () => {
    vi.useFakeTimers();
    setControllerInfo(() => ({ nControllerType: 31, nControllerStyle: 2 }));
    vi.mocked(findSteamModuleBySource).mockReturnValue(undefined);
    vi.mocked(findSteamVar).mockReturnValue(undefined);
    const first = SteamActionGlyph({ button: SteamActionButton.LeftBumper });
    expect(first.props).toMatchObject({ src: "/steaminputglyphs/xbox_lb.svg" });
    const retryEffect = finder.effect.mock.calls[1]![0] as () => (() => void) | undefined;
    const cleanup = retryEffect() as () => void;
    vi.mocked(findSteamModuleBySource).mockReturnValue(helpers);
    vi.advanceTimersByTime(2000);
    expect(finder.setState).toHaveBeenCalledWith(expect.any(Function));
    expect(SteamActionGlyph({ button: SteamActionButton.LeftBumper }).props).toMatchObject({
      src: "/glyph/112-212-31-2-false.svg",
    });
    cleanup();
  });

  it("re-renders on controller changes and unsubscribes on unmount", () => {
    const controller = { nControllerType: 31, nControllerStyle: 2 };
    const GetValue = vi.fn(() => controller);
    const Unsubscribe = vi.fn();
    const Subscribe = vi.fn((_callback: () => void) => ({ Unsubscribe }));
    setControllerInfo(GetValue, Subscribe);
    vi.mocked(findSteamModuleBySource).mockReturnValue(helpers);
    const first = SteamActionGlyph({ button: SteamActionButton.LeftBumper }) as unknown as ElementNode;
    const effect = finder.effect.mock.calls[0]![0] as () => (() => void) | undefined;
    const cleanup = effect() as () => void;
    controller.nControllerType = 32;
    Subscribe.mock.calls[0]![0]();
    expect(finder.setState).toHaveBeenCalledWith(expect.any(Function));
    const second = SteamActionGlyph({ button: SteamActionButton.LeftBumper }) as unknown as ElementNode;
    expect(first.props?.src).not.toBe(second.props?.src);
    cleanup();
    expect(Unsubscribe).toHaveBeenCalledOnce();
  });

  it("prefers Steam's active controller over stale Deck NavigationSourceGlyphInfo", () => {
    // Steam initializes NavigationSourceGlyphInfo to Deck (4, 100) even with an Xbox controller connected.
    setControllerInfo(() => ({ nControllerType: 4, nControllerStyle: 100 }));
    (globalThis as Record<string, unknown>).SteamUIStore = {
      MostRecentlyActiveController: { nControllerIndex: 0, eControllerType: 31, eControllerStyle: 2 },
    };
    vi.mocked(findSteamModuleBySource).mockReturnValue(undefined);
    vi.mocked(findSteamVar).mockReturnValue(undefined);

    expect(SteamActionGlyph({ button: SteamActionButton.LeftTrigger }).props).toMatchObject({
      src: "/steaminputglyphs/xbox_lt.svg",
    });
    expect(SteamActionGlyph({ button: SteamActionButton.RightTrigger }).props).toMatchObject({
      src: "/steaminputglyphs/xbox_rt.svg",
    });

    // Also passes the active controller to Steam's helper lookup when helpers are present.
    resetSteamGlyphCacheForTests();
    vi.mocked(findSteamModuleBySource).mockReturnValue(helpers);
    expect(SteamActionGlyph({ button: SteamActionButton.LeftTrigger }).props).toMatchObject({
      src: "/glyph/114-214-31-2-false.svg",
    });
  });

  it("uses ControllerStore at ActiveControllerIndex or [0] before falling back to NavigationSourceGlyphInfo", () => {
    setControllerInfo(() => ({ nControllerType: 4, nControllerStyle: 100 }));
    (globalThis as Record<string, unknown>).SteamUIStore = { ActiveControllerIndex: 1 };
    (globalThis as Record<string, unknown>).ControllerStore = {
      GetControllers: () => [
        { nControllerIndex: 0, eControllerType: 4 },
        { nControllerIndex: 1, eControllerType: 31 },
      ],
    };
    vi.mocked(findSteamModuleBySource).mockReturnValue(undefined);
    vi.mocked(findSteamVar).mockReturnValue(undefined);

    expect(SteamActionGlyph({ button: SteamActionButton.LeftTrigger }).props).toMatchObject({
      src: "/steaminputglyphs/xbox_lt.svg",
    });

    // Falls back to controllers[0] when ActiveControllerIndex is unset/negative.
    (globalThis as Record<string, unknown>).SteamUIStore = { ActiveControllerIndex: -1 };
    (globalThis as Record<string, unknown>).ControllerStore = {
      GetControllers: () => [{ nControllerIndex: 0, eControllerType: 45 }],
    };
    expect(SteamActionGlyph({ button: SteamActionButton.LeftTrigger }).props).toMatchObject({
      src: "/steaminputglyphs/ps5_l2.svg",
    });

    // Falls back to NavigationSourceGlyphInfo when no controllers are reported.
    (globalThis as Record<string, unknown>).ControllerStore = { GetControllers: () => [] };
    setControllerInfo(() => ({ nControllerType: 34, nControllerStyle: 0 }));
    expect(SteamActionGlyph({ button: SteamActionButton.LeftTrigger }).props).toMatchObject({
      src: "/steaminputglyphs/ps4_l2.svg",
    });
  });

  it.each([
    [30, SteamActionButton.LeftTrigger, "/steaminputglyphs/xbox_lt.svg"],
    [30, SteamActionButton.RightTrigger, "/steaminputglyphs/xbox_rt.svg"],
    [43, SteamActionButton.LeftBumper, "/steaminputglyphs/xbox_lb.svg"],
    [43, SteamActionButton.RightTrigger, "/steaminputglyphs/xbox_rt.svg"],
    [46, SteamActionButton.LeftTrigger, "/steaminputglyphs/xbox_lt.svg"],
    [46, SteamActionButton.RightBumper, "/steaminputglyphs/xbox_rb.svg"],
  ] as const)("maps Xbox-layout controller type %i button %i to %s", (eControllerType, button, src) => {
    (globalThis as Record<string, unknown>).ControllerStore = {
      GetControllers: () => [{ nControllerIndex: 0, eControllerType }],
    };
    vi.mocked(findSteamModuleBySource).mockReturnValue(undefined);
    vi.mocked(findSteamVar).mockReturnValue(undefined);

    expect(SteamActionGlyph({ button }).props).toMatchObject({ src });
  });

  it("never throws when ControllerStore or SteamUIStore active controller getters throw", () => {
    vi.mocked(findSteamModuleBySource).mockReturnValue(undefined);
    vi.mocked(findSteamVar).mockReturnValue(undefined);
    setControllerInfo(() => ({ nControllerType: 31, nControllerStyle: 0 }));
    Object.defineProperty(globalThis, "ControllerStore", {
      configurable: true,
      get() { throw new Error("controller store restricted"); },
    });
    expect(SteamActionGlyph({ button: SteamActionButton.LeftTrigger }).props).toMatchObject({
      src: "/steaminputglyphs/xbox_lt.svg",
    });
  });

  it("enforces one global retry budget across mounts instead of restarting polling per mount", () => {
    vi.useFakeTimers();
    setControllerInfo(() => ({ nControllerType: 31, nControllerStyle: 2 }));
    vi.mocked(findSteamModuleBySource).mockReturnValue(undefined);
    vi.mocked(findSteamVar).mockReturnValue(undefined);

    // Mount 1 runs initial attempt (1) + 3 timer ticks (4 total), then unmounts.
    SteamActionGlyph({ button: SteamActionButton.LeftTrigger });
    const firstRetryEffect = finder.effect.mock.calls[1]![0] as () => (() => void) | undefined;
    const firstCleanup = firstRetryEffect();
    expect(firstCleanup).toBeTypeOf("function");
    vi.advanceTimersByTime(6000);
    firstCleanup?.();
    expect(findSteamModuleBySource).toHaveBeenCalledTimes(4);

    // Mount 2 consumes only the remaining 6 global attempts (total capped at 10), then stops its timer.
    finder.effect.mockClear();
    SteamActionGlyph({ button: SteamActionButton.RightTrigger });
    const secondRetryEffect = finder.effect.mock.calls[1]![0] as () => (() => void) | undefined;
    const secondCleanup = secondRetryEffect();
    expect(secondCleanup).toBeTypeOf("function");
    vi.advanceTimersByTime(30000);
    expect(findSteamModuleBySource).toHaveBeenCalledTimes(10);
    expect(vi.getTimerCount()).toBe(0);
    secondCleanup?.();

    // Mount 3 after budget exhaustion performs no scans and schedules no retry timer.
    finder.effect.mockClear();
    vi.mocked(findSteamModuleBySource).mockClear();
    vi.mocked(findSteamVar).mockClear();
    expect(SteamActionGlyph({ button: SteamActionButton.LeftTrigger }).props).toMatchObject({
      src: "/steaminputglyphs/xbox_lt.svg",
    });
    const thirdRetryEffect = finder.effect.mock.calls[1]![0] as () => (() => void) | undefined;
    expect(thirdRetryEffect()).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(30000);
    expect(findSteamModuleBySource).not.toHaveBeenCalled();
    expect(findSteamVar).not.toHaveBeenCalled();
  });

});
