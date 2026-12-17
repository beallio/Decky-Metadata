import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getNativeCssClassCandidates: vi.fn<() => Promise<Record<string, string[]>>>(),
  documents: [] as unknown[],
}));

vi.mock("../backend", () => ({
  getNativeCssClassCandidates: mocks.getNativeCssClassCandidates,
}));

vi.mock("./steamUiHost", () => ({
  steamUiDocuments: () => mocks.documents,
  steamUiWindow: () => globalThis,
}));

vi.mock("../log", () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn() }));

import {
  createSheetScanState,
  getNativeCssClass,
  isSteamCssHref,
  isValidCssIdentifier,
  resolveSteamCssClass,
  selectActiveCssClasses,
  setNativeCssClasses,
  subscribeNativeCssClasses,
  type StyleSheetLike,
} from "./nativeCssClasses";
import { startNativeCssClasses } from "./nativeCssClassesController";

describe("nativeCssClasses", () => {
  beforeEach(() => {
    mocks.documents.length = 0;
    mocks.getNativeCssClassCandidates.mockReset();
  });

  afterEach(() => {
    setNativeCssClasses(null);
    vi.useRealTimers();
  });

  it("validates CSS identifiers strictly (rejecting -1abc) and resolves primary before translated fallback", () => {
    expect(isValidCssIdentifier("aqfOaplliDM-")).toBe(true);
    expect(isValidCssIdentifier("_705czaYU-Ik-")).toBe(true);
    expect(isValidCssIdentifier("-gmqfyWnoYk-")).toBe(true);
    expect(isValidCssIdentifier("-1abc")).toBe(false);
    expect(isValidCssIdentifier("bad class")).toBe(false);
    expect(isValidCssIdentifier("123bad")).toBe(false);
    expect(isValidCssIdentifier("")).toBe(false);
    expect(isSteamCssHref("https://steamloopback.host/css/chunk~5ad53110ba.css?contenthash=abc")).toBe(true);
    expect(isSteamCssHref("/css/library.css")).toBe(true);
    expect(isSteamCssHref("https://evil.example/css/a.css")).toBe(false);
    expect(isSteamCssHref(null)).toBe(false);

    const listener = vi.fn();
    const unsubscribe = subscribeNativeCssClasses(listener);
    setNativeCssClasses({
      playSection: "XzQVNZx-stM-",
      gameDescription: "bad;injection",
      appButtons: "-1bad",
    });
    expect(listener).toHaveBeenCalledTimes(1);
    // Identical write does not re-notify listeners.
    setNativeCssClasses({ playSection: "XzQVNZx-stM-" });
    expect(listener).toHaveBeenCalledTimes(1);

    expect(getNativeCssClass("playSection")).toBe("XzQVNZx-stM-");
    expect(getNativeCssClass("gameDescription")).toBeUndefined();
    expect(getNativeCssClass("appButtons")).toBeUndefined();
    expect(resolveSteamCssClass("webpack-play", "playSection")).toBe("webpack-play");
    expect(resolveSteamCssClass(undefined, "playSection")).toBe("XzQVNZx-stM-");
    expect((globalThis as Record<string, any>).__DECKY_METADATA_NATIVE_CLASSES__?.playSection).toBe("XzQVNZx-stM-");

    unsubscribe();
    setNativeCssClasses(null);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(getNativeCssClass("playSection")).toBeUndefined();
  });

  it("selects highest-priority active class across whole sheets and nested grouping rules", () => {
    const candidates = {
      gameStatsSection: ["DX26wbzR1iU-", "_1mDAVT4sTzFRwJtlKCw2Ws"],
      playSection: ["XzQVNZx-stM-", "_3scbHORkYB7utTUGfkMCC_"],
      gameInfoContainer: ["pzBMdSbGpu7XfypZMU6PK"],
    };

    const sheets: StyleSheetLike[] = [
      // Inline/theme sheet with no href must be ignored so old theme rules cannot hijack resolution.
      { href: null, cssRules: [{ selectorText: "._3scbHORkYB7utTUGfkMCC_" }] },
      {
        href: "https://steamloopback.host/css/chunk~5ad53110ba.css",
        cssRules: [
          // Lower-priority candidate appears earlier in the sheet, higher-priority later:
          // scanning the whole sheet ensures the higher-priority candidate still wins.
          { selectorText: "._1mDAVT4sTzFRwJtlKCw2Ws" },
          {
            // Nested @media / @supports grouping rule with plain object shape (no instanceof CSSStyleRule).
            cssRules: [{ selectorText: ".XzQVNZx-stM- .DX26wbzR1iU-:hover" }],
          },
        ],
      },
    ];

    const result = selectActiveCssClasses(candidates, sheets);
    expect(result.readableSheets).toBe(1);
    expect(result.usedFallback).toBe(false);
    expect(result.classes).toEqual({
      gameStatsSection: "DX26wbzR1iU-",
      playSection: "XzQVNZx-stM-",
    });
    // Unmatched retired key stays undefined when at least one Steam sheet was read.
    expect(result.classes.gameInfoContainer).toBeUndefined();
  });

  it("retries sheets whose cssRules initially threw and falls back when zero Steam sheets are readable", () => {
    const candidates = { gameStatsSection: ["DX26wbzR1iU-", "_1mDAVT4sTzFRwJtlKCw2Ws"] };
    const state = createSheetScanState();
    let ready = false;
    const lazySheet: StyleSheetLike = {
      href: "https://steamloopback.host/css/chunk~lazy.css",
      get cssRules() {
        if (!ready) throw new Error("SecurityError: stylesheet still loading");
        return [{ selectorText: "._1mDAVT4sTzFRwJtlKCw2Ws" }];
      },
    };

    const first = selectActiveCssClasses(candidates, [lazySheet], state);
    expect(first.usedFallback).toBe(true);
    expect(first.readableSheets).toBe(0);
    expect(first.classes.gameStatsSection).toBe("DX26wbzR1iU-");
    expect(state.scannedHrefs.size).toBe(0);

    ready = true;
    const second = selectActiveCssClasses(candidates, [lazySheet], state);
    expect(second.usedFallback).toBe(false);
    expect(second.readableSheets).toBe(1);
    expect(second.classes.gameStatsSection).toBe("_1mDAVT4sTzFRwJtlKCw2Ws");
    expect(state.scannedHrefs.has(lazySheet.href!)).toBe(true);
  });

  it("startNativeCssClasses hydrates from RPC, observes new stylesheets, and cleans up on stop", async () => {
    vi.useFakeTimers();
    const observerCallbacks: Array<(mutations: unknown[]) => void> = [];
    const disconnect = vi.fn();
    class FakeObserver {
      constructor(cb: (mutations: unknown[]) => void) {
        observerCallbacks.push(cb);
      }
      observe() {}
      disconnect = disconnect;
    }

    const sheets: StyleSheetLike[] = [
      {
        href: "https://steamloopback.host/css/chunk~base.css",
        cssRules: [{ selectorText: ".XzQVNZx-stM-" }],
      },
    ];
    mocks.documents.push({
      head: {},
      styleSheets: sheets,
      defaultView: { MutationObserver: FakeObserver },
      querySelector: () => null,
      querySelectorAll: () => [],
    });

    mocks.getNativeCssClassCandidates
      .mockResolvedValueOnce({
        playSection: ["XzQVNZx-stM-"],
        gameStatsSection: ["DX26wbzR1iU-"],
      })
      .mockResolvedValueOnce({
        playSection: ["XzQVNZx-stM-"],
        gameStatsSection: ["DX26wbzR1iU-"],
      });

    const stop = startNativeCssClasses();
    await vi.waitFor(() => expect(getNativeCssClass("playSection")).toBe("XzQVNZx-stM-"));
    expect(getNativeCssClass("gameStatsSection")).toBeUndefined();

    // A lazily added Steam stylesheet defines gameStatsSection.
    sheets.push({
      href: "https://steamloopback.host/css/chunk~details.css",
      cssRules: [{ selectorText: ".DX26wbzR1iU-" }],
    });
    observerCallbacks[0]?.([{ addedNodes: [{ tagName: "LINK" }] }]);
    expect(getNativeCssClass("gameStatsSection")).toBe("DX26wbzR1iU-");

    stop();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });
});
