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

});
