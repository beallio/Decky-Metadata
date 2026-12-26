import * as ReactModule from "react";
import { describe, expect, it, vi } from "vitest";
import { afterPatch } from "@decky/ui/dist/utils/patcher";

const { createElement, Fragment } = ReactModule;
const callFunctionComponent = (element: unknown) => {
  if (!ReactModule.isValidElement(element) || typeof element.type !== "function") return null;
  return (element.type as (props: unknown) => unknown)(element.props);
};
const renderCompatibilitySlot = (slot: any) => {
  let rendered = callFunctionComponent(slot);
  for (let depth = 0; depth < 3 && ReactModule.isValidElement(rendered) && typeof rendered.type === "function"; depth += 1) {
    rendered = callFunctionComponent(rendered);
  }
  return rendered;
};

const reactHooks = vi.hoisted(() => ({
  effects: [] as Array<() => void | (() => void)>,
  effectDependencies: [] as Array<readonly unknown[] | undefined>,
  setRevision: vi.fn(),
  useEffect: vi.fn((
    effect: () => void | (() => void),
    dependencies?: readonly unknown[],
  ) => {
    reactHooks.effects.push(effect);
    reactHooks.effectDependencies.push(dependencies);
  }),
  useState: vi.fn((initial: number | (() => number)) => [
    typeof initial === "function" ? initial() : initial,
    reactHooks.setRevision,
  ] as const),
}));

vi.mock("react", async (importOriginal) => ({
  ...await importOriginal<typeof ReactModule>(),
  useEffect: reactHooks.useEffect,
  useState: reactHooks.useState,
}));
vi.mock("./compatDisplay", () => {
  const fieldForDisplay = (display: number) => ({
    1: "steam_deck_compat_category",
    2: "steam_os_compat_category",
    3: "steam_machine_compat_category",
    4: "steam_frame_compat_category",
    5: "steam_os_compat_category",
  }[display] ?? null);
  return {
    findSteamCompatDisplayHook: vi.fn(() => null),
    makeOwnedCompatIndicator: (
      native: any,
      hook: (() => [boolean, number]) | null,
      fallback: number | null,
      options?: { fallbackToDeck?: boolean },
    ) =>
      function OwnedCompatibilityIndicator(props: any) {
        const [show, hookDisplay] = hook ? hook() : [fallback !== null, fallback ?? 0];
        let display = props.forcedDisplay ?? hookDisplay;
        let field = fieldForDisplay(display);
        let category = Number(props.overview?.[field] ?? Number.NaN);
        if (
          options?.fallbackToDeck &&
          props.forcedDisplay === undefined &&
          (!field || !Number.isFinite(category) || category <= 0) &&
          display !== 1
        ) {
          const deck = Number(props.overview?.steam_deck_compat_category);
          if (Number.isFinite(deck) && deck > 0) {
            display = 1;
            field = "steam_deck_compat_category";
            category = deck;
          }
        }
        if (!show || !field || !Number.isFinite(category) || category <= 0) {
          return null;
        }
        return {
          type: native,
          props: {
            display,
            overview: props.overview,
            className: props.className,
          },
        };
      },
  };
});

vi.mock("@decky/api", () => ({
  callable: vi.fn(() => vi.fn()),
  routerHook: { addPatch: vi.fn(), removePatch: vi.fn() },
}));
vi.mock("@decky/ui", () => ({
  createReactTreePatcher: vi.fn(),
  findInReactTree: vi.fn(),
  findModuleChild: vi.fn(),
}));

import {
  decorateCarouselCompatibility,
  decorateGridCompatibility,
  installLibraryCompatibilityIndicators,
  installNativeGridCompatibilityDispatcher,
  type LibraryCompatibilityIndicatorDependencies,
  resolveLibraryCompatibilityIndicator,
} from "./libraryCompatibilityIndicators";
import { metadataState, notifyCompatibilityRevision } from "./core";
import { setNativeCssClasses } from "./nativeCssClasses";

const nativeShortcut = {
  appid: 2155012430,
  app_type: 1073741824,
  steam_deck_compat_category: 2,
  steam_os_compat_category: 2,
  steam_machine_compat_category: 2,
  steam_frame_compat_category: 2,
  BIsShortcut: () => true,
};
const officialGame = { appid: 55150, app_type: 0, BIsShortcut: () => false };

describe("resolveLibraryCompatibilityIndicator", () => {
  const input = (overrides: Record<string, unknown> = {}) => ({
      renderedAppId: 2155012430,
      overview: nativeShortcut,
      metadata: { deck_compat_override: 3 },
      isNativeNonSteamShortcut: (overview: unknown) => overview === nativeShortcut,
      ...overrides,
    }) as Parameters<typeof resolveLibraryCompatibilityIndicator>[0];

  it.each([1, 2, 3] as const)("uses effective positive category %i for an exact native shortcut", (category) => {
    expect(resolveLibraryCompatibilityIndicator(input({ metadata: { deck_compat_override: category } }))).toBe(category);
  });

  it("uses the fetched category for Automatic", () => {
    expect(resolveLibraryCompatibilityIndicator(input({ metadata: { deck_compat_override: null, deck_compat_category: 2 } }))).toBe(2);
  });

  it("uses the global default for the all scope and lets Follow Valve bypass it", () => {
    expect(resolveLibraryCompatibilityIndicator(input({ metadata: undefined, globalDefault: 3, globalScope: "all" }))).toBe(3);
    expect(resolveLibraryCompatibilityIndicator(input({
      metadata: { deck_compat_override: "valve", deck_compat_category: 2 },
      globalDefault: 3,
    }))).toBe(2);
    expect(resolveLibraryCompatibilityIndicator(input({
      metadata: { deck_compat_override: "valve", deck_compat_category: null },
      globalDefault: 3,
    }))).toBeNull();
  });

  it("uses Steam-ID scope metadata for mounted Home and grid cards", () => {
    expect(resolveLibraryCompatibilityIndicator(input({
      metadata: { deck_compat_override: null, deck_compat_category: 2, steam_appid: "55150", source: "IGN" },
      globalDefault: 3,
      globalScope: "steam",
    }))).toBe(3);
    expect(resolveLibraryCompatibilityIndicator(input({
      metadata: { deck_compat_override: null, deck_compat_category: 2 },
      globalDefault: 3,
      globalScope: "steam",
    }))).toBe(2);
    expect(resolveLibraryCompatibilityIndicator(input({
      metadata: { deck_compat_override: null, deck_compat_category: 2 },
      globalDefault: 3,
      globalScope: "no-steam",
    }))).toBe(3);
    expect(resolveLibraryCompatibilityIndicator(input({
      metadata: undefined,
      globalDefault: 3,
      globalScope: "metadata",
    }))).toBeNull();
  });

  it("keeps explicit Unknown and unresolved Automatic as Steam's normal no-status state", () => {
    expect(resolveLibraryCompatibilityIndicator(input({ metadata: { deck_compat_override: 0 } }))).toBeNull();
    expect(resolveLibraryCompatibilityIndicator(input({ metadata: { deck_compat_override: null } }))).toBeNull();
  });

  it("fails closed for a mismatched App ID or an official game", () => {
    expect(resolveLibraryCompatibilityIndicator(input({ renderedAppId: 55150 }))).toBeNull();
    expect(resolveLibraryCompatibilityIndicator(input({
      overview: officialGame,
      renderedAppId: 55150,
      isNativeNonSteamShortcut: () => false,
    }))).toBeNull();
  });
});

describe("Library card compatibility decoration", () => {
  type CompatibilityProps = { overview?: unknown; className?: string; display?: number; forcedDisplay?: number };
  const CompatibilityIndicator = (_props: CompatibilityProps) => null;
  const OwnedCompatibilityIndicator = (props: CompatibilityProps) =>
    createElement(CompatibilityIndicator, { overview: props.overview, className: props.className, display: 1 });

  it("removes cached owned indicators when a distinct native indicator exists", () => {
    const ReactiveIndicator = () => null;
    const native = createElement(CompatibilityIndicator, { display: 1 });
    const owned = createElement(ReactiveIndicator, { key: "decky-metadata-compatibility-grid" });
    const output = createElement("div", { className: "grid-icons" }, "controller", native, owned);
    const decorated = decorateGridCompatibility(output, CompatibilityIndicator, ReactiveIndicator, "grid-icons", "grid-compat");
    expect(decorated.props.children).toEqual(["controller", native]);
    expect(decorateGridCompatibility(decorated, CompatibilityIndicator, ReactiveIndicator, "grid-icons", "grid-compat")).toBe(decorated);
  });

  it("finds native marks in fragments and removes nested owned marks without changing controller children", () => {
    const ReactiveIndicator = () => null;
    const native = createElement(CompatibilityIndicator, { display: 1 });
    const controller = createElement("i", { key: "controller" });
    const output = createElement("div", { className: "grid-icons" },
      createElement(Fragment, {}, native, controller,
        createElement(Fragment, {}, createElement(ReactiveIndicator, { key: "decky-metadata-compatibility-grid" }), false)));
    const decorated = decorateGridCompatibility(output, CompatibilityIndicator, ReactiveIndicator, "grid-icons", "grid-compat");
    const fragment = (decorated.props.children as any[])[0];
    expect(fragment.type).toBe(Fragment);
    expect(fragment.props.children.slice(0, 2)).toEqual([native, controller]);
    expect(fragment.props.children[2].props.children).toEqual([false]);
    expect(decorateGridCompatibility(decorated, CompatibilityIndicator, ReactiveIndicator, "grid-icons", "grid-compat")).toBe(decorated);
  });

  it("keeps the native Home slot and removes only cached owned marks", () => {
    const ReactiveIndicator = () => null;
    const native = createElement(CompatibilityIndicator, { display: 1 });
    const controller = createElement("i", { key: "controller" });
    const output = createElement("div", {}, "art", "in-library", native,
      createElement(ReactiveIndicator, { key: "decky-metadata-compatibility-home" }), controller);
    const decorated = decorateCarouselCompatibility(output, CompatibilityIndicator, ReactiveIndicator, "home-compat");
    expect(decorated.props.children).toEqual(["art", "in-library", native, controller]);
  });

  it("replaces retired wrappers and keeps exactly one current owned mark across repeated renders", () => {
    const ReactiveIndicator = () => null;
    const RetiredIndicator = () => null;
    const output = createElement("div", { className: "grid-icons" },
      createElement(Fragment, {}, "controller"), false, null,
      createElement(RetiredIndicator, { key: "decky-metadata-compatibility-grid" }));
    const decorated = decorateGridCompatibility(output, CompatibilityIndicator, ReactiveIndicator, "grid-icons", "grid-compat", nativeShortcut);
    expect(decorated.props.children).toHaveLength(4);
    expect(decorated.props.children[3].type).toBe(ReactiveIndicator);
    expect(decorateGridCompatibility(decorated, CompatibilityIndicator, ReactiveIndicator, "grid-icons", "grid-compat", nativeShortcut)).toBe(decorated);
    const native = createElement(CompatibilityIndicator, { display: 1 });
    const cached = createElement("div", { className: "grid-icons" }, ...(decorated.props.children as any[]), native);
    const nativeOnly = decorateGridCompatibility(cached, CompatibilityIndicator, ReactiveIndicator, "grid-icons", "grid-compat");
    expect(nativeOnly.props.children).toEqual([...(decorated.props.children as any[]).slice(0, 3), native]);
    const nextGeneration = () => null;
    const backToOwned = createElement("div", { className: "grid-icons" }, ...(nativeOnly.props.children as any[]).slice(0, 3));
    expect(decorateGridCompatibility(backToOwned, CompatibilityIndicator, nextGeneration, "grid-icons", "grid-compat").props.children[3].type).toBe(nextGeneration);
  });

  it("adds Steam's native indicator to the Home carousel at its native slot", () => {
    const output = createElement("div", {}, "art", "in-library", false, "footer");
    const decorated = decorateCarouselCompatibility(output, CompatibilityIndicator, OwnedCompatibilityIndicator, "home-compat");
    const children = decorated.props.children as unknown[];

    expect(children).toHaveLength(4);
    expect(children[2]).toMatchObject({
      type: OwnedCompatibilityIndicator,
      props: { className: "home-compat" },
    });
    expect(callFunctionComponent(children[2])).toMatchObject({
      type: CompatibilityIndicator,
      props: { display: 1, className: "home-compat" },
    });
    expect((children[2] as any).key).toBe("decky-metadata-compatibility-home");
  });

  it("keeps a non-placeholder Home child when Steam changes the card shape", () => {
    const output = createElement("div", {}, "art", "in-library", "new-native-child", "footer");
    const decorated = decorateCarouselCompatibility(output, CompatibilityIndicator, OwnedCompatibilityIndicator, "home-compat");
    const children = decorated.props.children as unknown[];

    expect(children).toMatchObject([
      "art",
      "in-library",
      { type: OwnedCompatibilityIndicator, props: { className: "home-compat" } },
      "new-native-child",
      "footer",
    ]);
    expect(callFunctionComponent(children[2])).toMatchObject({
      type: CompatibilityIndicator,
      props: { display: 1, className: "home-compat" },
    });
  });

  it("adds Steam's native indicator only inside the Library grid icon row", () => {
    const output = createElement(
      "div",
      {},
      createElement("div", { className: "outside" }, "outside"),
      createElement("div", { className: "grid-icons" }, "existing"),
    );
    const decorated = decorateGridCompatibility(output, CompatibilityIndicator, OwnedCompatibilityIndicator, "grid-icons", "grid-compat");
    const gridIcons = (decorated.props.children as any[])[1];
    const children = gridIcons.props.children as unknown[];

    expect(children).toHaveLength(2);
    expect(children[1]).toMatchObject({
      type: OwnedCompatibilityIndicator,
      props: { className: "grid-compat" },
    });
    expect(callFunctionComponent(children[1])).toMatchObject({
      type: CompatibilityIndicator,
      props: { display: 1, className: "grid-compat" },
    });
    expect((children[1] as any).key).toBe("decky-metadata-compatibility-grid");
  });

  it("keeps native indicators and unrelated children while replacing retired owned elements", () => {
    const output = createElement(
      "div",
      {},
      "art",
      "in-library",
      createElement(CompatibilityIndicator, { display: 1 }),
      false,
      null,
      createElement(Fragment, {}, "footer"),
    );
    const pluginKey = createElement("span", { key: "decky-metadata-compatibility-grid" });
    const gridOutput = createElement(
      "div",
      {},
      createElement("div", { className: "grid-icons" }, false, null, pluginKey),
      createElement("div", { className: "outside" }, "keep"),
    );

    expect(decorateCarouselCompatibility(output, CompatibilityIndicator, CompatibilityIndicator, "home-compat")).toBe(output);
    expect((decorateGridCompatibility(gridOutput, CompatibilityIndicator, CompatibilityIndicator, "grid-icons", "grid-compat").props.children as any[])[0].props.children).toHaveLength(3);
  });
});

describe("installLibraryCompatibilityIndicators", () => {
  const alternateShortcut = {
    appid: 2155012431,
    app_type: 1073741824,
    steam_deck_compat_category: 2,
    steam_os_compat_category: 2,
    steam_machine_compat_category: 2,
    steam_frame_compat_category: 2,
    BIsShortcut: () => true,
  };

  const makeHarness = (options: {
    candidates?: any[];
    findModuleChild?: (predicate: (module: any) => any) => any;
    findModuleBySource?: (fragments: string[]) => any;
    findModulesBySource?: (fragments: string[]) => any[];
    findSteamVar?: (filter: (value: unknown) => boolean) => unknown;
    enableSourceFallbacks?: boolean;
    useLiveChildRendererTargets?: boolean;
    useDefaultRevisionHook?: boolean;
    useMemoGridTarget?: boolean;
    patchHomeRenderer?: (component: any, handler: (args: any[], output: any) => any) => () => void;
    patchGridRenderer?: (component: any, handler: (args: any[], output: any) => any) => () => void;
    patchGridContainer?: (container: any, handler: (args: any[], output: any) => any) => () => void;
    refreshCompatibilitySurfaces?: () => void;
    metadataForApp?: (appId: number) => any;
    useCompatibilityRevision?: LibraryCompatibilityIndicatorDependencies["useCompatibilityRevision"];
    getOverview?: (appId: number) => any;
    isNativeNonSteamShortcut?: (overview: any) => boolean;
    homeResolution?: () => "valid" | "missing" | "ambiguous";
    throwSourceLookups?: number;
    retryIntervalMs?: number;
    maxResolutionAttempts?: number;
    homeDiscoveryIntervalMs?: number;
    maxHomeDiscoveryAttempts?: number;
    maxGridDiscoveryAttempts?: number;
    getCardDocument?: () => any;
    getSteamUiDocuments?: LibraryCompatibilityIndicatorDependencies["getSteamUiDocuments"];
    getCurrentRoute?: () => string;
    findCompatDisplayHook?: () => (() => [boolean, number]) | null;
  } = {}) => {
    const carousel = function carousel() {
      /* GameCapsule unable to render #LibraryHome_GameCarousel_ContextMenu gamepadgamecapsule */
      return createElement("div", {}, "art", "in-library", false, "footer");
    };
    const gridRenderer = function gridRenderer() {
      /* eForceHWCompatDisplay bHideCompatIcons LibraryItemBox BIsModOrShortcut */
      return null;
    };
    const home = {
      render: function homeRenderer() {
        /* VBC_ */
        return null;
      },
    };
    const grid = options.useMemoGridTarget
      ? { type: gridRenderer }
      : Object.assign(function grid() { return null; }, { type: gridRenderer });
    const indicator = () => null;
    const useCompatibilityRevision = options.useCompatibilityRevision ?? vi.fn();
    const refreshCompatibilitySurfaces =
      options.refreshCompatibilitySurfaces ?? vi.fn();
    let homeHandler: ((args: any[], output: any) => any) | undefined;
    let gridHandler: ((args: any[], output: any) => any) | undefined;
    const unpatchHomeRenderer = vi.fn(() => { homeHandler = undefined; });
    const unpatchGridRenderer = vi.fn(() => { gridHandler = undefined; });
    const scheduledRetries: Array<{ id: number; callback: () => void }> = [];
    const pendingRetries = new Map<number, () => void>();
    let nextRetryId = 1;
    const scheduleRetry = vi.fn((callback: () => void, _delayMs: number) => {
      const id = nextRetryId++;
      scheduledRetries.push({ id, callback });
      pendingRetries.set(id, callback);
      return id;
    });
    const cancelRetry = vi.fn((id: number) => {
      pendingRetries.delete(id);
    });
    const patchHomeRenderer = vi.fn((_component, handler) => {
      homeHandler = handler;
      return unpatchHomeRenderer;
    });
    const patchGridRenderer = vi.fn((_component, handler) => {
      gridHandler = handler;
      return unpatchGridRenderer;
    });
    const candidates = options.candidates ?? [
      { _: carousel, g: indicator },
      { DeckCompat: "home-compat", GameCapsule: "capsule" },
      { LibraryItemIcons: "grid-icons", SteamDeckCompatIcon: "grid-compat" },
      ...(options.useLiveChildRendererTargets ? [
        { Xd: home },
        {
          TK: grid,
          hF: () => undefined,
          Mf: () => undefined,
          eL: () => undefined,
          Kt: () => undefined,
          aT: 0,
          dC: 0,
          UT: 0,
          lS: 0,
          oG: 0,
        },
      ] : []),
    ];
    const unpatchers: Array<() => void> = [];
    let remainingSourceLookupFailures = options.throwSourceLookups ?? 0;
    const defaultFindModuleBySource = (fragments: string[]) => {
      if (remainingSourceLookupFailures > 0) {
        remainingSourceLookupFailures -= 1;
        throw new Error("lazy module factory is initializing");
      }
      const resolution = options.homeResolution?.() ?? "valid";
      if (options.enableSourceFallbacks && fragments[0] === "GameCapsule unable to render") {
        return { _: carousel, g: indicator };
      }
      if (fragments[0] === "VBC_") {
        if (resolution === "missing") return undefined;
        if (resolution === "ambiguous") return [{ Xd: home }, { Xd: home }];
        return { Xd: home };
      }
      return { TK: grid };
    };
    const defaultFindModulesBySource = (fragments: string[]) => {
      if (!options.enableSourceFallbacks) return [];
      if (fragments[0] === "DeckCompat") return [{ DeckCompat: "home-compat", GameCapsule: "capsule" }];
      if (fragments[0] === "LibraryItemIcons") {
        return [{ LibraryItemIcons: "grid-icons", SteamDeckCompatIcon: "grid-compat" }];
      }
      return [];
    };

    installLibraryCompatibilityIndicators(unpatchers, {
      findModuleChild: options.findModuleChild ?? ((predicate) => candidates.map(predicate).find(Boolean)),
      findModuleBySource: options.findModuleBySource ?? defaultFindModuleBySource,
      findModulesBySource: options.findModulesBySource ?? defaultFindModulesBySource,
      ...(options.findSteamVar ? { findSteamVar: options.findSteamVar } : {}),
      getSteamUiDocuments: options.getSteamUiDocuments ?? (() => []),
      patchHomeRenderer: options.patchHomeRenderer ?? patchHomeRenderer,
      patchGridRenderer: options.patchGridRenderer ?? patchGridRenderer,
      ...(options.patchGridContainer ? { patchGridContainer: options.patchGridContainer } : {}),
      refreshCompatibilitySurfaces,
      scheduleRetry,
      cancelRetry,
      retryIntervalMs: options.retryIntervalMs ?? 500,
      maxResolutionAttempts: options.maxResolutionAttempts ?? 3,
      homeDiscoveryIntervalMs: options.homeDiscoveryIntervalMs ?? 0,
      maxHomeDiscoveryAttempts: options.maxHomeDiscoveryAttempts ?? 0,
      maxGridDiscoveryAttempts: options.maxGridDiscoveryAttempts ?? 2,
      getCardDocument: options.getCardDocument ?? (() => {
        const host = globalThis as any;
        for (const context of [host, host.parent, host.top]) {
          const store = context?.SteamUIStore?.m_WindowStore;
          const documents = [
            store?.MainWindowInstance?.m_BrowserWindow?.document,
            store?.GamepadUIMainWindowInstance?.m_BrowserWindow?.document,
          ];
          for (const document of documents) {
            if (typeof document?.querySelector === "function" && document.querySelector("[data-id]")) return document;
          }
        }
        return undefined;
      }),
      getCurrentRoute: options.getCurrentRoute ?? (() => ""),
      getOverview: options.getOverview ?? ((appId) => appId === nativeShortcut.appid ? nativeShortcut : alternateShortcut),
      metadataForApp: options.metadataForApp ?? (() => ({ deck_compat_override: 3 } as any)),
      isNativeNonSteamShortcut: options.isNativeNonSteamShortcut ?? ((overview) => overview === nativeShortcut || overview === alternateShortcut),
      ...(options.useDefaultRevisionHook ? {} : { useCompatibilityRevision }),
      ...(options.findCompatDisplayHook ? { findCompatDisplayHook: options.findCompatDisplayHook } : {}),
    });

    return {
      carousel,
      grid,
      home,
      indicator,
      useCompatibilityRevision,
      refreshCompatibilitySurfaces,
      unpatchers,
      get homeHandler() { return homeHandler; },
      get gridHandler() { return gridHandler; },
      patchHomeRenderer,
      patchGridRenderer,
      unpatchHomeRenderer,
      unpatchGridRenderer,
      scheduleRetry,
      cancelRetry,
      pendingRetries,
      runNextRetry() {
        const next = pendingRetries.entries().next().value;
        if (!next) throw new Error("No pending retry");
        const [id, callback] = next;
        pendingRetries.delete(id);
        callback();
      },
      runScheduledRetry(id: number) {
        const retry = scheduledRetries.find((item) => item.id === id);
        if (!retry) throw new Error(`No scheduled retry ${id}`);
        retry.callback();
      },
    };
  };
  const makeViteFixture = (options: {
    missingGridFingerprint?: boolean;
    nonWritableHome?: boolean;
    nonWritableGrid?: boolean;
    nonWritableCarousel?: boolean;
    aggregateModule?: boolean;
    gridTarget?: any;
    carouselGridTarget?: any;
  } = {}) => {
    const carousel = function viteCarousel() {
      /* GameCapsule unable to render #LibraryHome_GameCarousel_ContextMenu */
      return createElement("div", {}, "art", "in-library", false, "footer");
    };
    const indicator = function viteCompatibilityIndicator() {
      /* display overview platforms className steam_deck_compat_category steam_os_compat_category steam_machine_compat_category steam_frame_compat_category */
      return null;
    };
    const home = {
      render: function viteHomeRenderer() {
        /* VBC_ */
        return null;
      },
    };
    const gridRenderer = options.missingGridFingerprint
      ? function viteGridRenderer() {
        /* eForceHWCompatDisplay bHideCompatIcons */
        return null;
      }
      : function viteGridRenderer() {
        /* eForceHWCompatDisplay bHideCompatIcons LibraryItemBox */
        return null;
      };
    const grid = options.gridTarget ?? { type: gridRenderer };
    if (options.nonWritableHome) {
      Object.defineProperty(home, "render", { value: home.render, writable: false });
    }
    if (options.nonWritableGrid) {
      Object.defineProperty(grid, "type", { value: grid.type, writable: false });
    }
    const carouselExports: Record<string, object> = {
      MZr: indicator,
      ...(options.carouselGridTarget ? { l7: options.carouselGridTarget } : {}),
    };
    let carouselExport: unknown = carousel;
    Object.defineProperty(carouselExports, "AQ", {
      enumerable: true,
      configurable: true,
      get: () => carouselExport,
      set: options.nonWritableCarousel ? undefined : (value: unknown) => { carouselExport = value; },
    });
    const modules: Record<string, object> = options.aggregateModule
      ? (() => {
        // Beta's Vite build: one merged export object holds the home and grid renderers.
        const aggregate = { Qx: home, cP: grid };
        return { "GameCapsule unable to render": carouselExports, "VBC_": aggregate, "eForceHWCompatDisplay": aggregate };
      })()
      : {
        "GameCapsule unable to render": carouselExports,
        "VBC_": { Qx: home },
        "eForceHWCompatDisplay": { cP: grid },
      };
    return { modules, carousel, indicator, home, grid };
  };

  const makeViteHarness = (options: Parameters<typeof makeViteFixture>[0] & {
    getCardDocument?: () => any;
    getSteamUiDocuments?: LibraryCompatibilityIndicatorDependencies["getSteamUiDocuments"];
    getCurrentRoute?: () => string;
    findModulesBySource?: (fragments: string[]) => any[];
    findCompatDisplayHook?: () => (() => [boolean, number]) | null;
    maxResolutionAttempts?: number;
    maxGridDiscoveryAttempts?: number;
  } = {}) => {
    const fixture = makeViteFixture(options);
    const harness = makeHarness({
      candidates: [],
      enableSourceFallbacks: true,
      findModuleBySource: (fragments) => fixture.modules[fragments[0]],
      maxResolutionAttempts: options.maxResolutionAttempts,
      maxGridDiscoveryAttempts: options.maxGridDiscoveryAttempts,
      getSteamUiDocuments: options.getSteamUiDocuments,
      getCardDocument: options.getCardDocument,
      getCurrentRoute: options.getCurrentRoute,
      findModulesBySource: options.findModulesBySource ?? ((fragments) => {
        if (fragments.length === 0) return Object.values(fixture.modules);
        if (fragments[0] === "DeckCompat") return [{ DeckCompat: "home-compat", GameCapsule: "capsule" }];
        if (fragments[0] === "LibraryItemIcons") {
          return [{ LibraryItemIcons: "grid-icons", SteamDeckCompatIcon: "grid-compat" }];
        }
        return [];
      }),
      findCompatDisplayHook: options.findCompatDisplayHook,
    });
    return Object.assign(harness, fixture);
  };

  const renderHomeCapsule = (handler: (args: any[], output: any) => any, carousel: any, appid: number) => {
    const homeOutput = createElement("div", {
      fnItemRenderer: (item: any) => createElement(
        "section",
        {},
        createElement(carousel, { appid: item.appid }),
      ),
    });
    const patchedHome = handler([], homeOutput);
    const tree = patchedHome.props.fnItemRenderer({ appid });
    const capsule = tree.props.children;
    return { capsule, output: capsule.type(capsule.props) };
  };

  it("normalizes a cached native plus owned grid pair through the installed renderer", () => {
    const h = makeHarness();
    const blank = createElement("div", { className: "grid-icons" }, "controller");
    const owned = h.gridHandler!([{ app: nativeShortcut }], blank);
    const native = createElement(h.indicator, { display: 1 });
    const cached = createElement("div", { className: "grid-icons" }, ...owned.props.children, native);
    const rendered = h.gridHandler!([{ app: nativeShortcut }], cached);
    expect(rendered.props.children).toEqual(["controller", native]);
    expect(h.gridHandler!([{ app: nativeShortcut }], rendered)).toBe(rendered);
    h.unpatchers.forEach((cleanup) => cleanup());
  });

  const mountedHomeCard = (harness: any, cellRenderer: any) => {
    const recomputeGridSize = vi.fn();
    const grid = { props: { cellRenderer }, recomputeGridSize };
    const fiber = {
      stateNode: { m_refGrid: grid },
      return: { type: harness.home, elementType: harness.home, return: null },
    };
    return {
      card: { "__reactFiber$test": fiber },
      grid,
      recomputeGridSize,
    };
  };

  const browserDocument = (cards: () => any[]) => ({
    querySelector: vi.fn(() => cards()[0] ?? null),
    querySelectorAll: vi.fn(() => cards()),
  });

  const installBrowserBridge = (document: any) => {
    const host = globalThis as any;
    const previousDocument = host.document;
    const previousParent = host.parent;
    const previousTop = host.top;
    const previousSteamUiStore = host.SteamUIStore;
    const emptyDocument = browserDocument(() => []);
    host.document = emptyDocument;
    host.parent = { document: emptyDocument };
    host.top = { document: emptyDocument };
    host.SteamUIStore = {
      m_WindowStore: {
        MainWindowInstance: { m_BrowserWindow: { document } },
        GamepadUIMainWindowInstance: { m_BrowserWindow: { document: emptyDocument } },
      },
    };
    return () => {
      host.document = previousDocument;
      host.parent = previousParent;
      host.top = previousTop;
      host.SteamUIStore = previousSteamUiStore;
    };
  };

  const expectPlayableCachedHomeCard = (harness: any, grid: any) => {
    const visibleItem: any = grid.props.cellRenderer({});
    const capsule = visibleItem.props.children;
    const slot = capsule.type(capsule.props).props.children[2];
    expect(renderCompatibilitySlot(slot)).toMatchObject({
      type: harness.indicator,
      props: { display: 1, overview: nativeShortcut, className: "home-compat" },
    });
  };

  it("uses a faithful two-phase Home wrapper, prevents App-ID bleed and duplicate badges, and makes cached cards inert on cleanup", () => {
    const harness = makeHarness({
      metadataForApp: (appId) => ({ deck_compat_override: appId === nativeShortcut.appid ? 3 : 2 } as any),
    });

    expect(harness.patchHomeRenderer).toHaveBeenCalledWith(harness.home, expect.any(Function));
    expect(harness.patchGridRenderer).toHaveBeenCalledWith(harness.grid, expect.any(Function));
    expect(harness.scheduleRetry).not.toHaveBeenCalled();
    expect(harness.refreshCompatibilitySurfaces).toHaveBeenCalledOnce();

    const first = renderHomeCapsule(harness.homeHandler!, harness.carousel, nativeShortcut.appid);
    const second = renderHomeCapsule(harness.homeHandler!, harness.carousel, alternateShortcut.appid);
    const repeat = first.capsule.type(first.capsule.props);

    const firstSlot = first.output.props.children[2];
    const secondSlot = second.output.props.children[2];
    expect(renderCompatibilitySlot(firstSlot)).toMatchObject({
      type: harness.indicator,
      props: { display: 1, overview: nativeShortcut, className: "home-compat" },
    });
    expect(renderCompatibilitySlot(secondSlot)).toMatchObject({
      type: harness.indicator,
      props: { display: 1, overview: alternateShortcut, className: "home-compat" },
    });
    expect(repeat.props.children[2].type).toBe(firstSlot.type);

    harness.unpatchers[0]();
    expect(harness.unpatchHomeRenderer).toHaveBeenCalledOnce();
    expect(harness.unpatchGridRenderer).toHaveBeenCalledOnce();
    expect(first.capsule.type(first.capsule.props).props.children[2]).toBe(false);
  });

  it("refreshes a Home card cached before patch installation without replacing the current route", () => {
    const replace = vi.fn();
    (globalThis as any).Router = {
      WindowStore: {
        GamepadUIMainWindowInstance: {
          m_history: {
            location: { pathname: "/routes/library/home" },
            replace,
          },
        },
      },
    };
    const harness = makeHarness();
    const cachedCapsule = createElement(harness.carousel, { appid: nativeShortcut.appid });
    let cachedItem: any = createElement("section", {}, cachedCapsule);
    const recomputeGridSize = vi.fn(() => {
      cachedItem = undefined;
    });
    const homeOutput = createElement("div", {
      fnItemRenderer: (item: any) => createElement(
        "section",
        {},
        createElement(harness.carousel, { appid: item.appid }),
      ),
    });
    const patchedHome = harness.homeHandler!([], homeOutput) as any;
    const mountedCarouselRef = patchedHome.ref;

    // This is the current, already-mounted VBC instance. Its item output was
    // cached before the plugin patched the Home renderer.
    if (typeof mountedCarouselRef === "function") {
      mountedCarouselRef({ m_refGrid: { recomputeGridSize } });
    }
    const visibleItem = cachedItem ?? patchedHome.props.fnItemRenderer({ appid: nativeShortcut.appid });
    const visibleCapsule = visibleItem.props.children;
    const visibleOutput = visibleCapsule.type(visibleCapsule.props);
    const visibleSlot = visibleOutput.props.children[2];

    expect(visibleSlot).toMatchObject({
      type: expect.any(Function),
    });
    expect(renderCompatibilitySlot(visibleSlot)).toMatchObject({
      type: harness.indicator,
      props: { display: 1, overview: nativeShortcut, className: "home-compat" },
    });
    expect(replace).not.toHaveBeenCalled();

    notifyCompatibilityRevision();
    notifyCompatibilityRevision();
    expect(recomputeGridSize).toHaveBeenCalledTimes(3);

    mountedCarouselRef?.(null);
    harness.unpatchers[0]();
    notifyCompatibilityRevision();
    expect(recomputeGridSize).toHaveBeenCalledTimes(3);
    delete (globalThis as any).Router;
  });

  it("bypasses the Big Picture cache through SteamUI's mounted browser document", () => {
    const harness = makeHarness();
    let cacheInvalidated = false;
    const staleItem = createElement(
      "section",
      {},
      createElement(harness.carousel, { appid: nativeShortcut.appid }),
    );
    const freshItem = () => createElement(
      "section",
      {},
      createElement(harness.carousel, { appid: nativeShortcut.appid }),
    );
    const originalCellRenderer = vi.fn((_args: any) => cacheInvalidated ? freshItem() : staleItem);
    const recomputeGridSize = vi.fn(() => {
      cacheInvalidated = true;
    });
    const grid = { props: { cellRenderer: originalCellRenderer }, recomputeGridSize };
    const fiber = {
      stateNode: { m_refGrid: grid },
      return: { type: harness.home, elementType: harness.home, return: null },
    };
    const card = { "__reactFiber$test": fiber };
    const host = globalThis as any;
    const previousDocument = host.document;
    const previousParent = host.parent;
    const previousTop = host.top;
    const previousSteamUiStore = host.SteamUIStore;
    const sharedContextDocument = {
      querySelector: vi.fn(() => null),
      querySelectorAll: vi.fn(() => []),
    };
    const bigPictureDocument = {
      querySelector: vi.fn(() => card),
      querySelectorAll: vi.fn(() => [card]),
    };
    const fallbackDocument = {
      querySelector: vi.fn(() => null),
      querySelectorAll: vi.fn(() => []),
    };
    host.document = sharedContextDocument;
    host.parent = { document: sharedContextDocument };
    host.top = { document: sharedContextDocument };
    host.SteamUIStore = {
      m_WindowStore: {
        MainWindowInstance: { m_BrowserWindow: { document: bigPictureDocument } },
        GamepadUIMainWindowInstance: { m_BrowserWindow: { document: fallbackDocument } },
      },
    };

    try {
      notifyCompatibilityRevision();

      expect(recomputeGridSize).toHaveBeenCalledOnce();
      expect(grid.props.cellRenderer).not.toBe(originalCellRenderer);
      expect(sharedContextDocument.querySelector).not.toHaveBeenCalled();
      expect(fallbackDocument.querySelector).not.toHaveBeenCalled();
      expect(bigPictureDocument.querySelector).toHaveBeenCalledWith("[data-id]");
      const visibleItem: any = (grid.props.cellRenderer as any)({});
      const visibleCapsule = visibleItem.props.children;
      const visibleOutput = visibleCapsule.type(visibleCapsule.props);
      const visibleSlot = visibleOutput.props.children[2];
      expect(renderCompatibilitySlot(visibleSlot)).toMatchObject({
        type: harness.indicator,
        props: { display: 1, overview: nativeShortcut, className: "home-compat" },
      });

      // React can replace this prop after the initial cached-card wrapper was
      // installed. A later compatibility revision must wrap the newest native
      // renderer, and teardown must restore that newest renderer.
      const replacementNativeRenderer = vi.fn(() => freshItem());
      grid.props.cellRenderer = replacementNativeRenderer;
      notifyCompatibilityRevision();

      expect(grid.props.cellRenderer).not.toBe(replacementNativeRenderer);
      const replacementVisibleItem: any = grid.props.cellRenderer({});
      const replacementVisibleCapsule = replacementVisibleItem.props.children;
      const replacementVisibleOutput = replacementVisibleCapsule.type(replacementVisibleCapsule.props);
      const replacementVisibleSlot = replacementVisibleOutput.props.children[2];
      expect(renderCompatibilitySlot(replacementVisibleSlot)).toMatchObject({
        type: harness.indicator,
        props: { display: 1, overview: nativeShortcut, className: "home-compat" },
      });

      harness.unpatchers[0]();
      expect(grid.props.cellRenderer).toBe(replacementNativeRenderer);
      const callsAfterCleanup = recomputeGridSize.mock.calls.length;
      notifyCompatibilityRevision();
      expect(recomputeGridSize).toHaveBeenCalledTimes(callsAfterCleanup);
    } finally {
      host.document = previousDocument;
      host.parent = previousParent;
      host.top = previousTop;
      host.SteamUIStore = previousSteamUiStore;
    }
  });

  it("uses SteamUI's webpack bridge when the plugin global has no window store", () => {
    const nativeRenderer = vi.fn(() => createElement("section", {}));
    const mounted = mountedHomeCard({
      home: {
        render: function mountedHomeRenderer() {
          /* VBC_ fnOnFocusedColumnChange */
          return null;
        },
      },
    }, nativeRenderer);
    const host = globalThis as any;
    const previousDocument = host.document;
    const previousParent = host.parent;
    const previousTop = host.top;
    const previousSteamUiStore = host.SteamUIStore;
    const emptyDocument = browserDocument(() => []);
    const mainDocument = browserDocument(() => [mounted.card]);
    host.document = emptyDocument;
    host.parent = {
      webpackChunksteamui: [],
      document: emptyDocument,
      SteamUIStore: {
        m_WindowStore: {
          MainWindowInstance: { m_BrowserWindow: { document: mainDocument } },
        },
      },
    };
    host.top = { document: emptyDocument };
    host.SteamUIStore = undefined;

    const harness = makeHarness({ maxHomeDiscoveryAttempts: 2 });
    try {
      expect(mainDocument.querySelectorAll).toHaveBeenCalledOnce();
      expect(mounted.grid.props.cellRenderer).not.toBe(nativeRenderer);
      expect(harness.scheduleRetry).toHaveBeenCalledOnce();
    } finally {
      harness.unpatchers[0]();
      host.document = previousDocument;
      host.parent = previousParent;
      host.top = previousTop;
      host.SteamUIStore = previousSteamUiStore;
    }
  });

  it("retries mounted Home discovery when cards appear after startup patch installation", () => {
    let cards: any[] = [];
    const document = browserDocument(() => cards);
    const restoreBridge = installBrowserBridge(document);
    const metadataForApp = vi.fn(() => ({ deck_compat_override: 3 } as any));
    const harness = makeHarness({
      metadataForApp,
      homeDiscoveryIntervalMs: 7,
      maxHomeDiscoveryAttempts: 2,
    });
    const nativeRenderer = vi.fn(() => createElement(
      "section",
      {},
      createElement(harness.carousel, { appid: nativeShortcut.appid }),
    ));
    const mounted = mountedHomeCard(harness, nativeRenderer);

    try {
      expect(document.querySelector).toHaveBeenCalledOnce();
      expect(harness.scheduleRetry).toHaveBeenCalledOnce();
      expect(harness.scheduleRetry).toHaveBeenCalledWith(expect.any(Function), 7);
      expect(mounted.grid.props.cellRenderer).toBe(nativeRenderer);

      cards = [mounted.card];
      harness.runNextRetry();

      expect(mounted.grid.props.cellRenderer).not.toBe(nativeRenderer);
      expect(mounted.recomputeGridSize).toHaveBeenCalledOnce();
      expect(harness.pendingRetries.size).toBe(1);
      expect(harness.scheduleRetry).toHaveBeenCalledTimes(2);
      expectPlayableCachedHomeCard(harness, mounted.grid);
      expect(metadataForApp).toHaveBeenCalledOnce();
    } finally {
      harness.unpatchers[0]();
      restoreBridge();
    }
  });

  it("discovers a current Home grid from its focused renderer signature", () => {
    let cards: any[] = [];
    const document = browserDocument(() => cards);
    const restoreBridge = installBrowserBridge(document);
    const harness = makeHarness({ maxHomeDiscoveryAttempts: 2 });
    const nativeRenderer = vi.fn(() => createElement(
      "section",
      {},
      createElement(harness.carousel, { appid: nativeShortcut.appid }),
    ));
    const grid = { props: { cellRenderer: nativeRenderer }, recomputeGridSize: vi.fn() };
    const currentHomeGrid = {
      render: function currentHomeGridRenderer() {
        /* fnOnFocusedColumnChange */
        return null;
      },
    };
    const currentFiberType = function currentFiberType() {
      return null;
    };
    const gridFiber = {
      type: currentFiberType,
      elementType: currentHomeGrid,
      stateNode: { m_refGrid: grid },
      return: null,
    };
    const card = { "__reactFiber$test": { stateNode: {}, return: gridFiber } };

    try {
      cards = [card];
      harness.runNextRetry();

      expect(grid.props.cellRenderer).not.toBe(nativeRenderer);
      expect(grid.recomputeGridSize).toHaveBeenCalledOnce();
      expectPlayableCachedHomeCard(harness, grid);
    } finally {
      harness.unpatchers[0]();
      restoreBridge();
    }
  });

  it("uses the mounted Home carousel type when its module target differs", () => {
    let cards: any[] = [];
    const document = browserDocument(() => cards);
    const restoreBridge = installBrowserBridge(document);
    const harness = makeHarness({ maxHomeDiscoveryAttempts: 2 });
    const mountedCarousel = function mountedCarousel() {
      /* gamepadgamecapsule */
      return createElement("div", {}, "art", "in-library", false, "footer");
    };
    const currentFiberType = function currentFiberType() {
      return null;
    };
    const nativeRenderer = vi.fn(() => createElement(
      "section",
      {},
      createElement(mountedCarousel, { app: nativeShortcut }),
    ));
    const grid = { props: { cellRenderer: nativeRenderer }, recomputeGridSize: vi.fn() };
    const gridFiber = {
      type: currentFiberType,
      elementType: mountedCarousel,
      memoizedProps: { app: nativeShortcut },
      stateNode: { m_refGrid: grid },
      return: { type: harness.home, elementType: harness.home, return: null },
    };
    const card = { "__reactFiber$test": { stateNode: {}, return: gridFiber } };

    try {
      cards = [card];
      harness.runNextRetry();

      expectPlayableCachedHomeCard(harness, grid);
    } finally {
      harness.unpatchers[0]();
      restoreBridge();
    }
  });

  it("wraps a memo-wrapped Home card component from a mounted grid", () => {
    let cards: any[] = [];
    const document = browserDocument(() => cards);
    const restoreBridge = installBrowserBridge(document);
    const harness = makeHarness({ maxHomeDiscoveryAttempts: 2 });
    const mountedCarousel = function mountedMemoCard(_props: { app?: unknown }) {
      /* gamepadgamecapsule */
      return createElement("div", {}, "art", "in-library", false, "footer");
    };
    const innerMemo = ReactModule.memo(mountedCarousel);
    const memoCarousel = {
      $$typeof: innerMemo.$$typeof,
      type: innerMemo,
      compare: null,
    } as unknown as ReactModule.MemoExoticComponent<typeof mountedCarousel>;
    const nativeRenderer = vi.fn(() => createElement(
      "section",
      {},
      createElement(memoCarousel, { app: nativeShortcut }),
    ));
    const grid = { props: { cellRenderer: nativeRenderer }, recomputeGridSize: vi.fn() };
    const gridFiber = {
      type: function currentGridType() { return null; },
      elementType: memoCarousel,
      memoizedProps: { app: nativeShortcut },
      stateNode: { m_refGrid: grid },
      return: { type: harness.home, elementType: harness.home, return: null },
    };
    const card = { "__reactFiber$test": { stateNode: {}, return: gridFiber } };

    try {
      cards = [card];
      harness.runNextRetry();
      // A plain wrapper would drop Steam's memo and render every card again on each Home update.
      const item = grid.props.cellRenderer() as unknown as ReactModule.ReactElement<{ children: ReactModule.ReactElement<{ app: unknown }> }>;
      const wrapped = item.props.children;
      const wrapper = wrapped.type as unknown as { $$typeof: symbol; type: (props: unknown) => ReactModule.ReactElement<{ children: unknown[] }> };
      expect(wrapper.$$typeof).toBe(innerMemo.$$typeof);
      expect(renderCompatibilitySlot(wrapper.type(wrapped.props).props.children[2])).toMatchObject({ type: harness.indicator });
    } finally {
      harness.unpatchers[0]();
      restoreBridge();
    }
  });

  it("uses the mounted card data ID to find its nested live carousel fiber", () => {
    let cards: any[] = [];
    const document = browserDocument(() => cards);
    const restoreBridge = installBrowserBridge(document);
    const harness = makeHarness({ maxHomeDiscoveryAttempts: 2 });
    const mountedCarousel = function mountedCarousel() {
      /* gamepadgamecapsule */
      return createElement("div", {}, "art", "in-library", false, "footer");
    };
    const currentHomeGrid = {
      render: function currentHomeGridRenderer() {
        /* fnOnFocusedColumnChange */
        return null;
      },
    };
    const nativeRenderer = vi.fn(() => createElement(
      "section",
      {},
      createElement(mountedCarousel, { app: nativeShortcut }),
    ));
    const grid = { props: { cellRenderer: nativeRenderer }, recomputeGridSize: vi.fn() };
    const gridFiber = {
      type: function currentGridFiberType() { return null; },
      elementType: currentHomeGrid,
      memoizedProps: {},
      stateNode: { m_refGrid: grid },
      return: { type: harness.home, elementType: harness.home, return: null },
    };
    const card = {
      "__reactFiber$test": {
        stateNode: {},
        child: {
          type: mountedCarousel,
          elementType: mountedCarousel,
          memoizedProps: { appid: nativeShortcut.appid },
          return: null,
        },
        return: {
          type: function outerCardFiberType() { return null; },
          elementType: function outerCardElementType() { return null; },
          memoizedProps: {},
          return: gridFiber,
        },
      },
      getAttribute: vi.fn((name: string) => name === "data-id" ? String(nativeShortcut.appid) : null),
    };

    try {
      cards = [card];
      harness.runNextRetry();

      expectPlayableCachedHomeCard(harness, grid);
    } finally {
      harness.unpatchers[0]();
      restoreBridge();
    }
  });

  it("does not wrap object component markers retained from a mounted Home card", () => {
    let cards: any[] = [];
    const document = browserDocument(() => cards);
    const restoreBridge = installBrowserBridge(document);
    const harness = makeHarness({ maxHomeDiscoveryAttempts: 2 });
    const objectMarker = ReactModule.memo((_props: { app?: unknown }) => null);
    const nativeRenderer = vi.fn(() => createElement(
      "section",
      {},
      createElement(objectMarker, { app: nativeShortcut }),
      createElement(harness.carousel, { appid: nativeShortcut.appid }),
    ));
    const grid = { props: { cellRenderer: nativeRenderer }, recomputeGridSize: vi.fn() };
    const card = {
      "__reactFiber$test": {
        stateNode: { m_refGrid: grid },
        child: {
          type: objectMarker,
          elementType: objectMarker,
          memoizedProps: { app: nativeShortcut },
          sibling: {
            type: harness.carousel,
            elementType: harness.carousel,
            memoizedProps: { appid: nativeShortcut.appid },
            return: null,
          },
          return: null,
        },
        return: { type: harness.home, elementType: harness.home, return: null },
      },
      getAttribute: vi.fn((name: string) => name === "data-id" ? String(nativeShortcut.appid) : null),
    };

    try {
      cards = [card];
      harness.runNextRetry();

      const visibleItem: any = (grid.props.cellRenderer as any)({});
      const [objectElement, capsule]: any[] = visibleItem.props.children;
      expect(objectElement.type).toBe(objectMarker);
      const slot = (capsule.type as any)(capsule.props).props.children[2];
      expect(renderCompatibilitySlot(slot)).toMatchObject({
        type: harness.indicator,
        props: { display: 1, overview: nativeShortcut, className: "home-compat" },
      });
    } finally {
      harness.unpatchers[0]();
      restoreBridge();
    }
  });

  it("keeps mounted Home discovery live after synchronous card discovery installs a wrapper", () => {
    const nativeRenderer = vi.fn(() => createElement("section", {}));
    const mounted = mountedHomeCard({
      home: {
        render: function mountedHomeRenderer() {
          /* VBC_ fnOnFocusedColumnChange */
          return null;
        },
      },
    }, nativeRenderer);
    const document = browserDocument(() => [mounted.card]);
    const restoreBridge = installBrowserBridge(document);
    const harness = makeHarness({ maxHomeDiscoveryAttempts: 2 });

    try {
      expect(mounted.grid.props.cellRenderer).not.toBe(nativeRenderer);
      expect(mounted.recomputeGridSize).toHaveBeenCalledOnce();
      expect(harness.scheduleRetry).toHaveBeenCalledOnce();
      expect(harness.pendingRetries.size).toBe(1);
    } finally {
      harness.unpatchers[0]();
      restoreBridge();
    }
  });

  it("leaves an intact mounted Home wrapper alone during a later liveness observation", () => {
    const nativeRenderer = vi.fn(() => createElement("section", {}));
    const mounted = mountedHomeCard({
      home: {
        render: function mountedHomeRenderer() {
          /* VBC_ fnOnFocusedColumnChange */
          return null;
        },
      },
    }, nativeRenderer);
    const document = browserDocument(() => [mounted.card]);
    const restoreBridge = installBrowserBridge(document);
    const harness = makeHarness({ maxHomeDiscoveryAttempts: 2 });

    try {
      const installedWrapper = mounted.grid.props.cellRenderer;
      expect(mounted.recomputeGridSize).toHaveBeenCalledOnce();

      harness.runNextRetry();

      expect(mounted.grid.props.cellRenderer).toBe(installedWrapper);
      expect(mounted.recomputeGridSize).toHaveBeenCalledOnce();
      expect(harness.pendingRetries.size).toBe(1);
    } finally {
      harness.unpatchers[0]();
      restoreBridge();
    }
  });

  it("keeps an active mounted Home wrapper through discovery exhaustion and restores it on cleanup", () => {
    const nativeRenderer = vi.fn(() => createElement("section", {}));
    const mounted = mountedHomeCard({
      home: {
        render: function mountedHomeRenderer() {
          /* VBC_ fnOnFocusedColumnChange */
          return null;
        },
      },
    }, nativeRenderer);
    const document = browserDocument(() => [mounted.card]);
    const restoreBridge = installBrowserBridge(document);
    const harness = makeHarness({ maxHomeDiscoveryAttempts: 1 });

    try {
      const installedWrapper = mounted.grid.props.cellRenderer;
      harness.runNextRetry();

      expect(harness.pendingRetries.size).toBe(0);
      expect(mounted.grid.props.cellRenderer).toBe(installedWrapper);
      harness.unpatchers[0]();
      expect(mounted.grid.props.cellRenderer).toBe(nativeRenderer);
    } finally {
      restoreBridge();
    }
  });

  it("retains a grid props replacement after discovery exhaustion and restores its newest renderer", () => {
    const originalRenderer = vi.fn(() => createElement("section", {}));
    const mounted = mountedHomeCard({
      home: {
        render: function mountedHomeRenderer() {
          /* VBC_ fnOnFocusedColumnChange */
          return null;
        },
      },
    }, originalRenderer);
    const document = browserDocument(() => [mounted.card]);
    const restoreBridge = installBrowserBridge(document);
    const harness = makeHarness({ maxHomeDiscoveryAttempts: 1 });
    const replacementRenderer = vi.fn(() => createElement(
      "section",
      {},
      createElement(harness.carousel, { appid: nativeShortcut.appid }),
    ));

    try {
      harness.runNextRetry();
      expect(harness.pendingRetries.size).toBe(0);

      mounted.grid.props = { cellRenderer: replacementRenderer };

      expect(mounted.grid.props.cellRenderer).not.toBe(replacementRenderer);
      expectPlayableCachedHomeCard(harness, mounted.grid);
      harness.unpatchers[0]();
      expect(mounted.grid.props.cellRenderer).toBe(replacementRenderer);
    } finally {
      restoreBridge();
    }
  });

  it("wraps a React replacement from the retry window and restores its newest native renderer", () => {
    let cards: any[] = [];
    const document = browserDocument(() => cards);
    const restoreBridge = installBrowserBridge(document);
    const harness = makeHarness({ maxHomeDiscoveryAttempts: 2 });
    const originalRenderer = vi.fn(() => createElement("section", {}));
    const replacementRenderer = vi.fn(() => createElement(
      "section",
      {},
      createElement(harness.carousel, { appid: nativeShortcut.appid }),
    ));
    const mounted = mountedHomeCard(harness, originalRenderer);

    try {
      mounted.grid.props.cellRenderer = replacementRenderer;
      cards = [mounted.card];
      harness.runNextRetry();

      expect(mounted.grid.props.cellRenderer).not.toBe(replacementRenderer);
      expectPlayableCachedHomeCard(harness, mounted.grid);
      harness.unpatchers[0]();
      expect(mounted.grid.props.cellRenderer).toBe(replacementRenderer);
    } finally {
      restoreBridge();
    }
  });

  it("observes a new grid props object after an early mounted-card wrapper", () => {
    const originalRenderer = vi.fn(() => createElement("section", {}));
    const mounted = mountedHomeCard({
      home: {
        render: function mountedHomeRenderer() {
          /* VBC_ fnOnFocusedColumnChange */
          return null;
        },
      },
    }, originalRenderer);
    const document = browserDocument(() => [mounted.card]);
    const restoreBridge = installBrowserBridge(document);
    const harness = makeHarness({ maxHomeDiscoveryAttempts: 2 });
    const replacementRenderer = vi.fn(() => createElement(
      "section",
      {},
      createElement(harness.carousel, { appid: nativeShortcut.appid }),
    ));

    try {
      expect(harness.pendingRetries.size).toBe(1);
      mounted.grid.props = { cellRenderer: replacementRenderer };
      harness.runNextRetry();

      expect(mounted.grid.props.cellRenderer).not.toBe(replacementRenderer);
      expect(harness.pendingRetries.size).toBe(1);
      expectPlayableCachedHomeCard(harness, mounted.grid);
      harness.unpatchers[0]();
      expect(mounted.grid.props.cellRenderer).toBe(replacementRenderer);
    } finally {
      restoreBridge();
    }
  });

  it("rewraps a React replacement after mounted-card discovery and restores it on cleanup", () => {
    let cards: any[] = [];
    const document = browserDocument(() => cards);
    const restoreBridge = installBrowserBridge(document);
    const harness = makeHarness({ maxHomeDiscoveryAttempts: 2 });
    const originalRenderer = vi.fn(() => createElement("section", {}));
    const replacementRenderer = vi.fn(() => createElement(
      "section",
      {},
      createElement(harness.carousel, { appid: nativeShortcut.appid }),
    ));
    const mounted = mountedHomeCard(harness, originalRenderer);

    try {
      cards = [mounted.card];
      harness.runNextRetry();
      mounted.grid.props.cellRenderer = replacementRenderer;

      expect(mounted.grid.props.cellRenderer).not.toBe(replacementRenderer);
      expectPlayableCachedHomeCard(harness, mounted.grid);
      harness.unpatchers[0]();
      expect(mounted.grid.props.cellRenderer).toBe(replacementRenderer);
    } finally {
      restoreBridge();
    }
  });

  it("owns an inherited Home cell renderer when React replaces it after discovery", () => {
    let cards: any[] = [];
    const document = browserDocument(() => cards);
    const restoreBridge = installBrowserBridge(document);
    const harness = makeHarness({ maxHomeDiscoveryAttempts: 2 });
    const originalRenderer = vi.fn(() => createElement("section", {}));
    const replacementRenderer = vi.fn(() => createElement(
      "section",
      {},
      createElement(harness.carousel, { appid: nativeShortcut.appid }),
    ));
    const props = Object.create({ cellRenderer: originalRenderer });
    const grid = { props, recomputeGridSize: vi.fn() };
    const card = {
      "__reactFiber$test": {
        stateNode: { m_refGrid: grid },
        return: { type: harness.home, elementType: harness.home, return: null },
      },
    };

    try {
      cards = [card];
      harness.runNextRetry();
      grid.props.cellRenderer = replacementRenderer;

      expect(grid.props.cellRenderer).not.toBe(replacementRenderer);
      expectPlayableCachedHomeCard(harness, grid);
      harness.unpatchers[0]();
      expect(grid.props.cellRenderer).toBe(replacementRenderer);
    } finally {
      restoreBridge();
    }
  });

  it("wraps the newest renderer when recompute publishes a replacement renderer", () => {
    let cards: any[] = [];
    const document = browserDocument(() => cards);
    const restoreBridge = installBrowserBridge(document);
    const harness = makeHarness({ maxHomeDiscoveryAttempts: 2 });
    const originalRenderer = vi.fn(() => createElement("section", {}));
    const replacementRenderer = vi.fn(() => createElement(
      "section",
      {},
      createElement(harness.carousel, { appid: nativeShortcut.appid }),
    ));
    let replaceOnRecompute = true;
    const recomputeGridSize = vi.fn(() => {
      if (replaceOnRecompute) {
        replaceOnRecompute = false;
        grid.props.cellRenderer = replacementRenderer;
      }
    });
    const grid = { props: { cellRenderer: originalRenderer }, recomputeGridSize };
    const card = {
      "__reactFiber$test": {
        stateNode: { m_refGrid: grid },
        return: { type: harness.home, elementType: harness.home, return: null },
      },
    };

    try {
      cards = [card];
      harness.runNextRetry();
      expect(grid.props.cellRenderer).not.toBe(replacementRenderer);
      expect(harness.pendingRetries.size).toBe(1);
      expect(harness.scheduleRetry).toHaveBeenCalledTimes(2);
      expectPlayableCachedHomeCard(harness, grid);
      harness.unpatchers[0]();
      expect(grid.props.cellRenderer).toBe(replacementRenderer);
    } finally {
      restoreBridge();
    }
  });

  it("keeps mounted-card discovery active when an adopted Home ref wraps a non-card grid", () => {
    let cards: any[] = [];
    const document = browserDocument(() => cards);
    const restoreBridge = installBrowserBridge(document);
    const harness = makeHarness({ maxHomeDiscoveryAttempts: 2 });
    const refRenderer = vi.fn(() => createElement("section", {}));
    const refGrid = { props: { cellRenderer: refRenderer }, recomputeGridSize: vi.fn() };
    const homeOutput = createElement("div", {
      fnItemRenderer: (item: any) => createElement(
        "section",
        {},
        createElement(harness.carousel, { appid: item.appid }),
      ),
    });
    const adoptedHome = harness.homeHandler!([], homeOutput) as any;
    const cardRenderer = vi.fn(() => createElement(
      "section",
      {},
      createElement(harness.carousel, { appid: nativeShortcut.appid }),
    ));
    const mounted = mountedHomeCard(harness, cardRenderer);

    try {
      adoptedHome.props.ref({ m_refGrid: refGrid });
      expect(refGrid.props.cellRenderer).not.toBe(refRenderer);
      expect(harness.pendingRetries.size).toBe(1);
      expect(harness.cancelRetry).not.toHaveBeenCalledWith(1);

      cards = [mounted.card];
      harness.runNextRetry();
      expect(mounted.grid.props.cellRenderer).not.toBe(cardRenderer);
      expect(harness.pendingRetries.size).toBe(1);
      expectPlayableCachedHomeCard(harness, mounted.grid);
    } finally {
      harness.unpatchers[0]();
      restoreBridge();
    }
  });

  it("cancels mounted Home discovery and keeps its raced callback inert after cleanup", () => {
    const document = browserDocument(() => []);
    const restoreBridge = installBrowserBridge(document);
    const harness = makeHarness({ maxHomeDiscoveryAttempts: 2 });
    const queryCallsAfterInstall = document.querySelector.mock.calls.length;

    try {
      harness.unpatchers[0]();
      expect(harness.cancelRetry).toHaveBeenCalledWith(1);
      expect(harness.pendingRetries.size).toBe(0);
      harness.runScheduledRetry(1);
      expect(document.querySelector.mock.calls).toHaveLength(queryCallsAfterInstall);
      expect(harness.scheduleRetry).toHaveBeenCalledOnce();
    } finally {
      restoreBridge();
    }
  });

  it("stops unresolved mounted Home discovery at its configured attempt limit", () => {
    const document = browserDocument(() => []);
    const restoreBridge = installBrowserBridge(document);
    const harness = makeHarness({ maxHomeDiscoveryAttempts: 2 });

    try {
      expect(harness.scheduleRetry).toHaveBeenCalledOnce();
      harness.runNextRetry();
      expect(harness.scheduleRetry).toHaveBeenCalledTimes(2);
      harness.runNextRetry();
      expect(harness.pendingRetries.size).toBe(0);
      expect(harness.scheduleRetry).toHaveBeenCalledTimes(2);
      expect(harness.patchHomeRenderer).toHaveBeenCalledOnce();
      expect(harness.patchGridRenderer).toHaveBeenCalledOnce();
    } finally {
      harness.unpatchers[0]();
      restoreBridge();
    }
  });

  it("uses SteamUI's Gamepad browser document when the main browser has no cards", () => {
    const harness = makeHarness();
    const originalCellRenderer = vi.fn((_args: any) => createElement(
      "section",
      {},
      createElement(harness.carousel, { appid: nativeShortcut.appid }),
    ));
    const recomputeGridSize = vi.fn();
    const grid = { props: { cellRenderer: originalCellRenderer }, recomputeGridSize };
    const fiber = {
      stateNode: { m_refGrid: grid },
      return: { type: harness.home, elementType: harness.home, return: null },
    };
    const card = { "__reactFiber$test": fiber };
    const host = globalThis as any;
    const previousDocument = host.document;
    const previousParent = host.parent;
    const previousTop = host.top;
    const previousSteamUiStore = host.SteamUIStore;
    const emptyDocument = {
      querySelector: vi.fn(() => null),
      querySelectorAll: vi.fn(() => []),
    };
    const gamepadDocument = {
      querySelector: vi.fn(() => card),
      querySelectorAll: vi.fn(() => [card]),
    };
    host.document = emptyDocument;
    host.parent = { document: emptyDocument };
    host.top = { document: emptyDocument };
    host.SteamUIStore = {
      m_WindowStore: {
        MainWindowInstance: { m_BrowserWindow: { document: emptyDocument } },
        GamepadUIMainWindowInstance: { m_BrowserWindow: { document: gamepadDocument } },
      },
    };

    try {
      notifyCompatibilityRevision();

      expect(emptyDocument.querySelector).toHaveBeenCalledWith("[data-id]");
      expect(gamepadDocument.querySelector).toHaveBeenCalledWith("[data-id]");
      expect(recomputeGridSize).toHaveBeenCalledOnce();
      const visibleItem: any = grid.props.cellRenderer({});
      const visibleCapsule: any = visibleItem.props.children;
      const visibleSlot = visibleCapsule.type(visibleCapsule.props).props.children[2];
      expect(renderCompatibilitySlot(visibleSlot)).toMatchObject({
        type: harness.indicator,
        props: { display: 1, overview: nativeShortcut, className: "home-compat" },
      });

      harness.unpatchers[0]();
      expect(grid.props.cellRenderer).toBe(originalCellRenderer);
    } finally {
      host.document = previousDocument;
      host.parent = previousParent;
      host.top = previousTop;
      host.SteamUIStore = previousSteamUiStore;
    }
  });

  it("hides the installed cover indicator while compatibility status is hidden and shows it again", () => {
    const harness = makeHarness({
      metadataForApp: () => ({ deck_compat_override: 3 }),
    });
    const home = renderHomeCapsule(harness.homeHandler!, harness.carousel, nativeShortcut.appid);
    const homeSlot = home.output.props.children[2];
    expect(renderCompatibilitySlot(homeSlot)).toMatchObject({
      type: harness.indicator,
      props: { display: 1, className: "home-compat" },
    });

    metadataState.compatibilityStatusShown = false;
    try {
      expect(renderCompatibilitySlot(homeSlot)).toBeNull();
    } finally {
      metadataState.compatibilityStatusShown = true;
    }
    expect(renderCompatibilitySlot(homeSlot)).toMatchObject({
      type: harness.indicator,
      props: { display: 1, className: "home-compat" },
    });
    harness.unpatchers[0]();
  });

  it("keeps mounted Home and grid badges reactive when Follow Valve data appears or disappears", () => {
    let metadata: Parameters<typeof resolveLibraryCompatibilityIndicator>[0]["metadata"] = {
      deck_compat_override: "valve",
      deck_compat_category: null,
    };
    const useCompatibilityRevision = vi.fn();
    const harness = makeHarness({
      metadataForApp: () => metadata,
      useCompatibilityRevision,
    });

    const home = renderHomeCapsule(harness.homeHandler!, harness.carousel, nativeShortcut.appid);
    const homeSlot = home.output.props.children[2];
    expect(homeSlot.type).not.toBe(harness.indicator);
    expect(renderCompatibilitySlot(homeSlot)).toBeNull();

    const gridOutput = createElement(
      "div",
      {},
      createElement("div", { className: "grid-icons" }, "existing"),
    );
    const decoratedGrid = harness.gridHandler!([{ app: nativeShortcut }], gridOutput);
    const gridIcons = decoratedGrid.props.children;
    const gridSlot = gridIcons.props.children[1];
    expect(gridSlot.type).toBe(homeSlot.type);
    expect(renderCompatibilitySlot(gridSlot)).toBeNull();

    metadata = { deck_compat_override: "valve", deck_compat_category: 2 };
    expect(renderCompatibilitySlot(homeSlot)).toMatchObject({
      type: harness.indicator,
      props: { display: 1, overview: nativeShortcut, className: "home-compat" },
    });
    expect(renderCompatibilitySlot(gridSlot)).toMatchObject({
      type: harness.indicator,
      props: { display: 1, overview: nativeShortcut, className: "grid-compat" },
    });
    expect(useCompatibilityRevision).toHaveBeenCalledTimes(4);

    metadata = { deck_compat_override: "valve", deck_compat_category: null };
    expect(renderCompatibilitySlot(homeSlot)).toBeNull();
    expect(renderCompatibilitySlot(gridSlot)).toBeNull();

    harness.unpatchers[0]();
  });
  it("uses the selected device status when the effective Deck category is Unknown", () => {
    const machineShortcut = {
      ...nativeShortcut,
      steam_deck_compat_category: 0,
      steam_machine_compat_category: 3,
    };
    const hook = vi.fn((): [boolean, number] => [true, 3]);
    const harness = makeHarness({
      findCompatDisplayHook: () => hook,
      getOverview: () => machineShortcut,
      metadataForApp: () => ({ deck_compat_override: "valve", deck_compat_category: 0 }),
      isNativeNonSteamShortcut: (overview) => overview === machineShortcut,
    });
    const home = renderHomeCapsule(harness.homeHandler!, harness.carousel, nativeShortcut.appid);
    const slot = home.output.props.children[2];

    expect(renderCompatibilitySlot(slot)).toMatchObject({
      type: harness.indicator,
      props: { display: 3, overview: machineShortcut, className: "home-compat" },
    });

    hook.mockReturnValue([true, 1]);
    expect(renderCompatibilitySlot(slot)).toBeNull();
    harness.unpatchers[0]();
  });

  it("disconnects mounted badge subscribers when the Steam patch is removed", () => {
    const listener = vi.fn();
    let unsubscribe: (() => void) | undefined;
    const harness = makeHarness({
      useCompatibilityRevision: (subscribe) => {
        unsubscribe ??= subscribe(listener);
      },
    });
    const home = renderHomeCapsule(harness.homeHandler!, harness.carousel, nativeShortcut.appid);
    const homeSlot = home.output.props.children[2];
    renderCompatibilitySlot(homeSlot);

    notifyCompatibilityRevision();
    expect(listener).toHaveBeenCalledOnce();

    harness.unpatchers[0]();
    notifyCompatibilityRevision();
    expect(listener).toHaveBeenCalledOnce();
    unsubscribe?.();
  });

  it("wires the production revision hook through subscribe, update, and unmount", () => {
    reactHooks.effects.length = 0;
    reactHooks.effectDependencies.length = 0;
    reactHooks.setRevision.mockClear();
    reactHooks.useEffect.mockClear();
    reactHooks.useState.mockClear();
    const harness = makeHarness({ useDefaultRevisionHook: true });
    const home = renderHomeCapsule(harness.homeHandler!, harness.carousel, nativeShortcut.appid);
    const homeSlot = home.output.props.children[2];

    renderCompatibilitySlot(homeSlot);
    renderCompatibilitySlot(homeSlot);
    expect(reactHooks.useState).toHaveBeenCalledTimes(2);
    expect(reactHooks.useEffect).toHaveBeenCalledTimes(2);
    const firstDependencies = reactHooks.effectDependencies[0];
    const secondDependencies = reactHooks.effectDependencies[1];
    expect(firstDependencies).toHaveLength(1);
    expect(secondDependencies).toHaveLength(1);
    expect(firstDependencies?.[0]).toBe(secondDependencies?.[0]);
    const cleanup = reactHooks.effects[0]();
    expect(cleanup).toEqual(expect.any(Function));
    expect(reactHooks.setRevision).toHaveBeenCalledOnce();

    notifyCompatibilityRevision();
    expect(reactHooks.setRevision).toHaveBeenCalledTimes(2);

    if (typeof cleanup === "function") cleanup();
    notifyCompatibilityRevision();
    expect(reactHooks.setRevision).toHaveBeenCalledTimes(2);
    harness.unpatchers[0]();
  });

  it("uses the live carousel app prop when the renderer does not provide a top-level App ID", () => {
    const harness = makeHarness();
    const homeOutput = createElement("div", {
      fnItemRenderer: (item: any) => createElement(
        "section",
        {},
        createElement(harness.carousel, { app: item.app }),
      ),
    });

    const patchedHome = harness.homeHandler!([], homeOutput);
    const capsule = patchedHome.props.fnItemRenderer({ app: nativeShortcut }).props.children;
    const output = capsule.type(capsule.props);

    const slot = output.props.children[2];
    expect(renderCompatibilitySlot(slot)).toMatchObject({
      type: harness.indicator,
      props: { display: 1, overview: nativeShortcut, className: "home-compat" },
    });

    harness.unpatchers[0]();
  });

  it("uses strict source-factory fallbacks for lazy carousel and style exports", () => {
    const harness = makeHarness({ candidates: [], enableSourceFallbacks: true });

    expect(harness.patchHomeRenderer).toHaveBeenCalledWith(harness.home, expect.any(Function));
    expect(harness.patchGridRenderer).toHaveBeenCalledWith(harness.grid, expect.any(Function));
    expect(harness.scheduleRetry).not.toHaveBeenCalled();
    harness.unpatchers[0]();
  });

  it("resolves renamed Vite exports by their component fingerprints", () => {
    const harness = makeViteHarness();
    expect(harness.patchHomeRenderer).toHaveBeenCalledWith(harness.home, expect.any(Function));
    expect(harness.patchGridRenderer).toHaveBeenCalledWith(harness.grid, expect.any(Function));

    const homeOutput = createElement("div", {
      fnItemRenderer: (item: { app: typeof nativeShortcut }) => createElement(
        "section",
        {},
        createElement(harness.carousel, { app: item.app }),
      ),
    });
    const patchedHome = harness.homeHandler!([], homeOutput);
    const capsule = patchedHome.props.fnItemRenderer({ app: nativeShortcut }).props.children;
    const output = capsule.type(capsule.props);
    const slot = output.props.children[2];
    expect(renderCompatibilitySlot(slot)).toMatchObject({
      type: harness.indicator,
      props: { display: 1, overview: nativeShortcut, className: "home-compat" },
    });
    harness.unpatchers[0]();
  });

  it("resolves home and grid renderers exported from one aggregate Vite module", () => {
    const harness = makeViteHarness({ aggregateModule: true });
    expect(harness.patchHomeRenderer).toHaveBeenCalledWith(harness.home, expect.any(Function));
    expect(harness.patchGridRenderer).toHaveBeenCalledWith(harness.grid, expect.any(Function));
    harness.unpatchers[0]();
  });

  it("installs Home when the Vite grid fingerprint is missing", () => {
    const harness = makeViteHarness({ missingGridFingerprint: true });

    expect(harness.patchHomeRenderer).toHaveBeenCalledWith(harness.home, expect.any(Function));
    expect(harness.patchGridRenderer).not.toHaveBeenCalled();
    harness.unpatchers[0]();
  });

  it("fails closed for Vite render slots that are not writable", () => {
    const harness = makeViteHarness({ nonWritableHome: true, nonWritableGrid: true });

    expect(harness.patchHomeRenderer).not.toHaveBeenCalled();
    expect(harness.patchGridRenderer).not.toHaveBeenCalled();
    harness.unpatchers[0]();
  });

  it("resolves a Vite carousel export even when its slot is not writable", () => {
    const harness = makeViteHarness({ nonWritableCarousel: true });

    expect(harness.patchHomeRenderer).toHaveBeenCalledWith(harness.home, expect.any(Function));
    expect(harness.patchGridRenderer).toHaveBeenCalledWith(harness.grid, expect.any(Function));
    harness.unpatchers[0]();
  });
  const makeRolldownFixture = () => {
    const carousel = function rolldownCarousel() {
      /* GameCapsule unable to render #LibraryHome_GameCarousel_ContextMenu gamepadgamecapsule */
      return createElement("div", {}, "art", "in-library", false, "footer");
    };
    const indicator = function rolldownIndicator() {
      /* display overview platforms className steam_deck_compat_category steam_os_compat_category steam_machine_compat_category steam_frame_compat_category */
      return null;
    };
    const gridStyles = { LibraryItemIcons: "Hlk3M-NVptM-", SteamDeckCompatIcon: "j4kcKP5ri18-" };
    return { carousel, indicator, gridStyles };
  };

  it("resolves Rolldown findSteamVar values and mounted Home and grid fibers", () => {
    const { carousel, indicator, gridStyles } = makeRolldownFixture();
    const unknownShortcut = {
      ...nativeShortcut,
      appid: 2155012432,
      steam_deck_compat_category: 0,
      steam_os_compat_category: 0,
      steam_machine_compat_category: 0,
      steam_frame_compat_category: 0,
    };
    const homeForwardRef = {
      render: function rolldownHomeRenderer() {
        /* fnOnFocusedColumnChange */
        return null;
      },
    };
    const gridRenderer = function rolldownGridRenderer() {
      /* eForceHWCompatDisplay bHideCompatIcons LibraryItemBox */
      return null;
    };
    const gridMemo = { type: gridRenderer };
    const homeGrid = { props: { cellRenderer: vi.fn(() => createElement("section", {})) }, recomputeGridSize: vi.fn() };
    const homeFiber: Record<string, unknown> = {
      type: homeForwardRef,
      elementType: homeForwardRef,
      memoizedProps: { fnItemRenderer: () => null },
      return: null,
    };
    const gridStateFiber = { stateNode: { m_refGrid: homeGrid }, memoizedProps: {}, return: homeFiber };
    homeFiber.child = gridStateFiber;
    const gridCardFiber = {
      type: gridRenderer,
      elementType: gridMemo,
      memoizedProps: { app: nativeShortcut, eForceHWCompatDisplay: undefined },
      return: gridStateFiber,
    };
    const card = { "__reactFiber$test": { return: gridCardFiber } };
    const document = browserDocument(() => [card]);
    let route = "/routes/library/home";
    setNativeCssClasses({ deckCompat: "lE9kaWx3VJU-", gameCapsule: "NrGnZkQ0oug-" });
    try {
      const harness = makeHarness({
        candidates: [],
        findModuleChild: () => undefined,
        findModuleBySource: () => undefined,
        findModulesBySource: () => [],
        findSteamVar: (filter) => [carousel, indicator, gridStyles].find(filter),
        getCardDocument: () => document,
        getCurrentRoute: () => route,
        getOverview: (appId) => appId === unknownShortcut.appid ? unknownShortcut : nativeShortcut,
        isNativeNonSteamShortcut: (overview) => overview === nativeShortcut || overview === unknownShortcut,
        findCompatDisplayHook: () => () => [true, 2],
        maxResolutionAttempts: 2,
        maxHomeDiscoveryAttempts: 0,
        maxGridDiscoveryAttempts: 2,
      });

      expect(harness.patchHomeRenderer).toHaveBeenCalledWith(homeForwardRef, expect.any(Function));
      expect(harness.patchGridRenderer).not.toHaveBeenCalled();

      const homeOutput = createElement("div", {
        fnItemRenderer: (item: { app: typeof nativeShortcut }) => createElement(
          "section",
          {},
          createElement(carousel, { app: item.app }),
        ),
      });
      const patchedHome = harness.homeHandler!([], homeOutput);
      const playableCapsule = patchedHome.props.fnItemRenderer({ app: nativeShortcut }).props.children;
      const playableSlot = playableCapsule.type(playableCapsule.props).props.children[2];
      expect(playableSlot.props.className).toBe("lE9kaWx3VJU-");
      expect(renderCompatibilitySlot(playableSlot)).toMatchObject({
        type: indicator,
        props: { display: 2, overview: nativeShortcut, className: "lE9kaWx3VJU-" },
      });
      const unknownCapsule = patchedHome.props.fnItemRenderer({ app: unknownShortcut }).props.children;
      const unknownSlot = unknownCapsule.type(unknownCapsule.props).props.children[2];
      expect(renderCompatibilitySlot(unknownSlot)).toBeNull();

      route = "/routes/library/app/55150";
      harness.runNextRetry();

      expect(harness.patchGridRenderer).toHaveBeenCalledWith(gridMemo, expect.any(Function));
      const gridOutput = createElement("div", {}, createElement("div", { className: "Hlk3M-NVptM-" }, "controller"));
      const decorated = harness.gridHandler!([{ app: nativeShortcut, eForceHWCompatDisplay: 2 }], gridOutput);
      const gridSlot = decorated.props.children.props.children[1];
      expect(renderCompatibilitySlot(gridSlot)).toMatchObject({
        type: indicator,
        props: { display: 2, overview: nativeShortcut, className: "j4kcKP5ri18-" },
      });
      harness.unpatchers[0]();
    } finally {
      setNativeCssClasses(null);
    }
  });

  it("combines module carousel, Home, and grid targets with a standalone indicator", () => {
    const carousel = function mixedCarousel() {
      /* GameCapsule unable to render #LibraryHome_GameCarousel_ContextMenu gamepadgamecapsule */
      return null;
    };
    const indicator = function mixedIndicator() {
      /* display overview platforms className steam_deck_compat_category steam_os_compat_category steam_machine_compat_category steam_frame_compat_category */
      return null;
    };
    const home = {
      render: function mixedHome() {
        /* VBC_ */
        return null;
      },
    };
    const grid = Object.assign(function mixedGrid() { return null; }, {
      type: function mixedGridRenderer() {
        /* eForceHWCompatDisplay bHideCompatIcons LibraryItemBox */
        return null;
      },
    });
    const harness = makeHarness({
      candidates: [
        { _: carousel },
        { Xd: home },
        { TK: grid, hF: () => null, Mf: () => null, eL: () => null, Kt: () => null, aT: 0, dC: 0, UT: 0, lS: 0, oG: 0 },
        { DeckCompat: "home-compat", GameCapsule: "capsule" },
        { LibraryItemIcons: "grid-icons", SteamDeckCompatIcon: "grid-compat" },
      ],
      findModuleBySource: () => undefined,
      findModulesBySource: () => [],
      findSteamVar: (filter) => [carousel, indicator].find(filter),
    });

    expect(harness.patchHomeRenderer).toHaveBeenCalledWith(home, expect.any(Function));
    expect(harness.patchGridRenderer).toHaveBeenCalledWith(grid, expect.any(Function));
    harness.unpatchers[0]();
  });

  it("re-resolves Home after native CSS hydration and still requires GameCapsule", () => {
    setNativeCssClasses(null);
    const harness = makeViteHarness({
      findModulesBySource: (fragments) => {
        if (fragments[0] === "DeckCompat") return [];
        if (fragments[0] === "LibraryItemIcons") {
          return [{ LibraryItemIcons: "grid-icons", SteamDeckCompatIcon: "grid-compat" }];
        }
        return [];
      },
      maxResolutionAttempts: 4,
    });
    try {
      expect(harness.patchHomeRenderer).not.toHaveBeenCalled();
      expect(harness.patchGridRenderer).toHaveBeenCalledWith(harness.grid, expect.any(Function));
      setNativeCssClasses({ deckCompat: "lE9kaWx3VJU-" });
      harness.runNextRetry();
      expect(harness.patchHomeRenderer).not.toHaveBeenCalled();
      setNativeCssClasses({ deckCompat: "lE9kaWx3VJU-", gameCapsule: "NrGnZkQ0oug-" });
      harness.runNextRetry();
      expect(harness.patchHomeRenderer).toHaveBeenCalledWith(harness.home, expect.any(Function));
      const home = renderHomeCapsule(harness.homeHandler!, harness.carousel, nativeShortcut.appid);
      expect(renderCompatibilitySlot(home.output.props.children[2])).toMatchObject({
        type: harness.indicator,
        props: { className: "lE9kaWx3VJU-", display: 1 },
      });
    } finally {
      harness.unpatchers[0]();
      setNativeCssClasses(null);
    }
  });

  it("rejects mounted Home forwardRef objects with a non-writable render", () => {
    const { carousel, indicator, gridStyles } = makeRolldownFixture();
    setNativeCssClasses({ deckCompat: "lE9kaWx3VJU-", gameCapsule: "NrGnZkQ0oug-" });
    const homeForwardRef = {
      render: function lockedHomeRenderer() {
        /* fnOnFocusedColumnChange */
        return null;
      },
    };
    Object.defineProperty(homeForwardRef, "render", { value: homeForwardRef.render, writable: false });
    const grid = { props: { cellRenderer: () => null }, recomputeGridSize: vi.fn() };
    const homeFiber: Record<string, unknown> = {
      type: homeForwardRef,
      elementType: homeForwardRef,
      memoizedProps: { fnItemRenderer: () => null },
      return: null,
    };
    homeFiber.child = { stateNode: { m_refGrid: grid }, return: homeFiber };
    const document = browserDocument(() => [{ "__reactFiber$test": { return: homeFiber } }]);
    const harness = makeHarness({
      candidates: [],
      findModuleChild: () => undefined,
      findModuleBySource: () => undefined,
      findModulesBySource: () => [],
      findSteamVar: (filter) => [carousel, indicator, gridStyles].find(filter),
      getCardDocument: () => document,
      maxResolutionAttempts: 1,
      maxHomeDiscoveryAttempts: 0,
    });
    try {
      expect(harness.patchHomeRenderer).not.toHaveBeenCalled();
      expect(harness.patchGridRenderer).not.toHaveBeenCalled();
    } finally {
      harness.unpatchers[0]();
      setNativeCssClasses(null);
    }
  });

  it("requires eForceHWCompatDisplay and a writable memo type on mounted grid fibers", () => {
    const { carousel, indicator, gridStyles } = makeRolldownFixture();
    setNativeCssClasses({ deckCompat: "lE9kaWx3VJU-", gameCapsule: "NrGnZkQ0oug-" });
    const lockedMemo = {
      type: function lockedGridRenderer() {
        /* eForceHWCompatDisplay bHideCompatIcons LibraryItemBox */
        return null;
      },
    };
    Object.defineProperty(lockedMemo, "type", { value: lockedMemo.type, writable: false });
    const missingPropFiber = {
      memoizedProps: { app: nativeShortcut },
      elementType: { type: function tileRenderer() { return null; } },
      type: function tileWrapper() { return null; },
      return: null,
    };
    const lockedFiber = {
      memoizedProps: { app: nativeShortcut, eForceHWCompatDisplay: undefined },
      elementType: lockedMemo,
      type: function lockedWrapper() { return null; },
      return: null,
    };
    const document = browserDocument(() => [
      { "__reactFiber$one": missingPropFiber },
      { "__reactFiber$two": lockedFiber },
    ]);
    const harness = makeHarness({
      candidates: [],
      findModuleChild: () => undefined,
      findModuleBySource: () => undefined,
      findModulesBySource: () => [],
      findSteamVar: (filter) => [carousel, indicator, gridStyles].find(filter),
      getCardDocument: () => document,
      getCurrentRoute: () => "/routes/library/app/55150",
      maxResolutionAttempts: 1,
      maxGridDiscoveryAttempts: 1,
    });
    try {
      expect(harness.patchGridRenderer).not.toHaveBeenCalled();
      expect(harness.patchHomeRenderer).not.toHaveBeenCalled();
    } finally {
      harness.unpatchers[0]();
      setNativeCssClasses(null);
    }
  });

  it("re-arms beta grid discovery on a later route and decorates Home Recent cards", () => {
    const mountedMemo = { type: function mountedTile() { return null; } };
    const fiber = {
      type: mountedMemo,
      elementType: mountedMemo,
      memoizedProps: { app: nativeShortcut, eForceHWCompatDisplay: undefined },
      return: null,
    };
    const document = browserDocument(() => [{ "__reactFiber$tile": fiber }]);
    let route = "/routes/library/home";
    const harness = makeViteHarness({
      missingGridFingerprint: true,
      gridTarget: mountedMemo,
      maxResolutionAttempts: 1,
      getCardDocument: () => document,
      getCurrentRoute: () => route,
      findCompatDisplayHook: () => () => [true, 3],
    });

    expect(harness.patchHomeRenderer).toHaveBeenCalledOnce();
    expect(harness.patchGridRenderer).not.toHaveBeenCalled();
    expect(harness.pendingRetries.size).toBe(1);
    route = "/routes/library/app/55150";
    harness.runNextRetry();

    expect(harness.patchGridRenderer).toHaveBeenCalledWith(mountedMemo, expect.any(Function));
    const home = renderHomeCapsule(harness.homeHandler!, harness.carousel, nativeShortcut.appid);
    expect(renderCompatibilitySlot(home.output.props.children[2])).toMatchObject({
      type: harness.indicator,
      props: { display: 3 },
    });
    const output = createElement("div", {}, createElement("div", { className: "grid-icons" }, "controller"));
    const homeRecent = harness.gridHandler!([{ app: nativeShortcut }], output);
    const homeRecentSlot = homeRecent.props.children.props.children[1];
    expect(renderCompatibilitySlot(homeRecentSlot)).toMatchObject({
      type: harness.indicator,
      props: { display: 3, overview: nativeShortcut, className: "grid-compat" },
    });

    const decorated = harness.gridHandler!([
      { app: nativeShortcut, eForceHWCompatDisplay: 2 },
    ], output);
    const slot = decorated.props.children.props.children[1];
    expect(renderCompatibilitySlot(slot)).toMatchObject({
      type: harness.indicator,
      props: { display: 2, overview: nativeShortcut, className: "grid-compat" },
    });
    harness.unpatchers[0]();
  });

  it("arms grid discovery after a blank startup route and stops polling once the grid installs", () => {
    const mountedMemo = { type: function mountedTile() { return null; } };
    const fiber = {
      type: mountedMemo,
      elementType: mountedMemo,
      memoizedProps: { app: nativeShortcut, eForceHWCompatDisplay: undefined },
      return: null,
    };
    const document = browserDocument(() => [{ "__reactFiber$tile": fiber }]);
    let route = "";
    const harness = makeViteHarness({
      missingGridFingerprint: true,
      gridTarget: mountedMemo,
      maxResolutionAttempts: 1,
      getCardDocument: () => document,
      getCurrentRoute: () => route,
      findCompatDisplayHook: () => () => [true, 3],
    });

    expect(harness.patchGridRenderer).not.toHaveBeenCalled();
    expect(harness.pendingRetries.size).toBe(1);
    route = "/routes/library/collection/deck-desktop-apps";
    harness.runNextRetry();

    expect(harness.patchGridRenderer).toHaveBeenCalledWith(mountedMemo, expect.any(Function));
    expect(harness.pendingRetries.size).toBe(0);
    harness.unpatchers[0]();
  });



  it("re-arms Home discovery after starting on a grid route and later returning Home", () => {
    const { carousel, indicator, gridStyles } = makeRolldownFixture();
    let cards: any[] = [];
    const document = browserDocument(() => cards);
    const restoreBridge = installBrowserBridge(document);
    const homeForwardRef = {
      render: function rolldownHomeRenderer() {
        /* fnOnFocusedColumnChange */
        return null;
      },
    };
    const gridRenderer = function rolldownGridRenderer() {
      /* eForceHWCompatDisplay bHideCompatIcons LibraryItemBox */
      return null;
    };
    const gridMemo = { type: gridRenderer };
    const homeGrid = {
      props: { cellRenderer: vi.fn(() => createElement("section", {})) },
      recomputeGridSize: vi.fn(),
    };
    const homeFiber: any = {
      type: homeForwardRef,
      elementType: homeForwardRef,
      memoizedProps: { fnItemRenderer: () => null },
      return: null,
    };
    const gridNode = { stateNode: { m_refGrid: homeGrid }, memoizedProps: {}, return: homeFiber };
    homeFiber.child = gridNode;
    const gridCardFiber = {
      type: gridRenderer,
      elementType: gridMemo,
      memoizedProps: { app: nativeShortcut, eForceHWCompatDisplay: undefined },
      return: gridNode,
    };
    const gridCard = { "__reactFiber$test": gridCardFiber };
    const homeCard = { "__reactFiber$test": { memoizedProps: {}, stateNode: {}, return: homeFiber } };
    let route = "/routes/library/tab/DesktopApps";
    setNativeCssClasses({ deckCompat: "lE9kaWx3VJU-", gameCapsule: "NrGnZkQ0oug-" });
    let stopHarness: (() => void) | undefined;
    try {
      cards = [gridCard];
      const harness = makeHarness({
        candidates: [],
        findModuleChild: () => undefined,
        findModuleBySource: () => undefined,
        findModulesBySource: () => [],
        findSteamVar: (filter) => [carousel, indicator, gridStyles].find(filter),
        getCardDocument: () => document,
        getCurrentRoute: () => route,
        findCompatDisplayHook: () => () => [true, 1],
        maxResolutionAttempts: 1,
        maxGridDiscoveryAttempts: 1,
      });
      stopHarness = harness.unpatchers[0];

      expect(harness.patchGridRenderer).toHaveBeenCalledWith(gridMemo, expect.any(Function));
      expect(harness.patchHomeRenderer).not.toHaveBeenCalled();
      expect(harness.pendingRetries.size).toBe(1);

      route = "/routes/library/home";
      cards = [homeCard];
      harness.runNextRetry();

      expect(harness.patchHomeRenderer).toHaveBeenCalledWith(homeForwardRef, expect.any(Function));
      expect(harness.pendingRetries.size).toBe(0);
    } finally {
      stopHarness?.();
      restoreBridge();
      setNativeCssClasses(null);
    }
  });

  it("prepares first-mount grid cards from the grid container renderer", () => {
    const { carousel, indicator, gridStyles } = makeRolldownFixture();
    class GridContainer {
      m_elGrid = {};
      render() {
        /* renderOutsideRows */
        return null;
      }
    }
    const gridMemo = ReactModule.memo(function gridCardRenderer(_props: { app?: unknown; eForceHWCompatDisplay?: number }) {
      return null;
    });
    let containerHandler: ((args: any[], output: any) => any) | undefined;
    const containerCleanup = vi.fn();
    const patchGridContainer = vi.fn((_container: unknown, handler: (args: any[], output: any) => any) => {
      containerHandler = handler;
      return containerCleanup;
    });
    let hook: (() => [boolean, number]) | null = null;
    const harness = makeHarness({
      candidates: [],
      findModuleChild: () => undefined,
      findModuleBySource: () => undefined,
      findModulesBySource: () => [],
      findSteamVar: (filter) => [carousel, indicator, gridStyles, GridContainer].find(filter),
      findCompatDisplayHook: () => hook,
      patchGridContainer,
      maxResolutionAttempts: 2,
      maxGridDiscoveryAttempts: 2,
    });

    try {
      expect(patchGridContainer).not.toHaveBeenCalled();
      expect(harness.patchGridRenderer).not.toHaveBeenCalled();
      hook = () => [true, 1];
      harness.runNextRetry();
      expect(patchGridContainer).toHaveBeenCalledWith(GridContainer, expect.any(Function));
      const card = createElement(gridMemo, { app: nativeShortcut, eForceHWCompatDisplay: 2 });
      const output = createElement("div", {}, createElement("div", {}, card));
      expect(containerHandler!([], output)).toBe(output);
      expect(harness.patchGridRenderer).toHaveBeenCalledWith(gridMemo, expect.any(Function));
    } finally {
      harness.unpatchers[0]();
      expect(containerCleanup).toHaveBeenCalledOnce();
    }
  });

  it("discovers and decorates the shared Home Recent memo renderer", () => {
    const memo = { type: function sharedTile() { return null; } };
    const fiber = {
      elementType: memo,
      memoizedProps: { app: nativeShortcut, bShortLayout: false },
      return: null,
    };
    const document = browserDocument(() => [{ "__reactFiber$home": fiber }]);
    const harness = makeViteHarness({
      missingGridFingerprint: true,
      carouselGridTarget: memo,
      maxResolutionAttempts: 1,
      getCardDocument: () => document,
      getCurrentRoute: () => "/routes/library/home",
      findCompatDisplayHook: () => () => [true, 3],
    });

    expect(harness.patchGridRenderer).toHaveBeenCalledWith(memo, expect.any(Function));
    const output = createElement("div", {}, createElement("div", { className: "grid-icons" }, "controller"));
    const homeRecent = harness.gridHandler!([{ app: nativeShortcut }], output);
    const homeSlot = homeRecent.props.children.props.children[1];
    expect(renderCompatibilitySlot(homeSlot)).toMatchObject({
      type: harness.indicator,
      props: { display: 3, overview: nativeShortcut, className: "grid-compat" },
    });

    const grid = harness.gridHandler!([
      { app: nativeShortcut, eForceHWCompatDisplay: 2 },
    ], output);
    const gridSlot = grid.props.children.props.children[1];
    expect(renderCompatibilitySlot(gridSlot)).toMatchObject({
      type: harness.indicator,
      props: { display: 2, overview: nativeShortcut, className: "grid-compat" },
    });
    harness.unpatchers[0]();
  });

  it("does not patch a Home memo exported only by an unrelated module", () => {
    const memo = { type: function unrelatedTile() { return null; } };
    const fiber = {
      elementType: memo,
      memoizedProps: { app: nativeShortcut, bShortLayout: false },
      return: null,
    };
    const document = browserDocument(() => [{ "__reactFiber$home": fiber }]);
    const harness = makeViteHarness({
      missingGridFingerprint: true,
      maxResolutionAttempts: 1,
      getCardDocument: () => document,
      getCurrentRoute: () => "/routes/library/home",
      findModulesBySource: (fragments) => {
        if (fragments[0] === "DeckCompat") return [{ DeckCompat: "home-compat", GameCapsule: "capsule" }];
        if (fragments[0] === "LibraryItemIcons") {
          return [{ LibraryItemIcons: "grid-icons", SteamDeckCompatIcon: "grid-compat" }];
        }
        return fragments.length === 0 ? [{ l7: memo }] : [];
      },
      findCompatDisplayHook: () => null,
    });

    expect(harness.patchGridRenderer).not.toHaveBeenCalled();
    harness.unpatchers[0]();
  });

  it("discovers a later grid render from the React root when the document has no Home cells", () => {
    const memo = { type: function sharedTile() { return null; } };
    const tileFiber = {
      elementType: memo,
      memoizedProps: { app: nativeShortcut, eForceHWCompatDisplay: undefined },
      return: undefined as unknown,
    };
    const rootFiber = { child: tileFiber, return: null };
    tileFiber.return = rootFiber;
    const element = { "__reactFiber$tile": tileFiber };
    const document = {
      querySelector: vi.fn(() => null),
      querySelectorAll: vi.fn((selector: string) => selector === "*" ? [element] : []),
    };
    const getCardDocument = vi.fn(() => undefined);
    const getSteamUiDocuments = vi.fn(() => [document as any]);
    const harness = makeViteHarness({
      missingGridFingerprint: true,
      carouselGridTarget: memo,
      maxResolutionAttempts: 1,
      maxGridDiscoveryAttempts: 1,
      getCardDocument,
      getSteamUiDocuments,
      getCurrentRoute: () => "/routes/library/app/55150",
      findCompatDisplayHook: () => () => [true, 3],
    });

    expect(document.querySelectorAll).toHaveBeenCalledWith("*");
    expect(document.querySelectorAll).not.toHaveBeenCalledWith("[data-id]");
    expect(getCardDocument).toHaveBeenCalled();
    expect(getSteamUiDocuments).toHaveBeenCalled();
    expect(harness.patchGridRenderer).toHaveBeenCalledWith(memo, expect.any(Function));

    const laterTileOutput = createElement("div", {}, createElement("div", { className: "grid-icons" }, "controller"));
    const rendered = harness.gridHandler!([
      { app: nativeShortcut, eForceHWCompatDisplay: undefined },
    ], laterTileOutput);
    const slot = rendered.props.children.props.children[1];
    expect(renderCompatibilitySlot(slot)).toMatchObject({
      type: harness.indicator,
      props: { display: 3, overview: nativeShortcut, className: "grid-compat" },
    });
    harness.unpatchers[0]();
  });

  it("accepts duplicate grid style exports only when their values agree", () => {
    const common = { LibraryItemIcons: "grid-icons", SteamDeckCompatIcon: "grid-compat" };
    const harness = makeViteHarness({
      findModulesBySource: (fragments) => {
        if (fragments[0] === "DeckCompat") return [{ DeckCompat: "home-compat", GameCapsule: "capsule" }];
        if (fragments[0] === "LibraryItemIcons") return [common, { ...common }];
        return [];
      },
      findCompatDisplayHook: () => null,
    });

    expect(harness.patchGridRenderer).toHaveBeenCalledWith(harness.grid, expect.any(Function));
    harness.unpatchers[0]();
  });

  it("rejects conflicting duplicate grid style exports", () => {
    const harness = makeViteHarness({
      findModulesBySource: (fragments) => {
        if (fragments[0] === "DeckCompat") return [{ DeckCompat: "home-compat", GameCapsule: "capsule" }];
        if (fragments[0] === "LibraryItemIcons") {
          return [
            { LibraryItemIcons: "grid-icons", SteamDeckCompatIcon: "grid-compat" },
            { LibraryItemIcons: "other-grid-icons", SteamDeckCompatIcon: "grid-compat" },
          ];
        }
        return [];
      },
      findCompatDisplayHook: () => null,
    });

    expect(harness.patchGridRenderer).not.toHaveBeenCalled();
    harness.unpatchers[0]();
  });

  it("uses strict live child exports when the factory scanner is unavailable", () => {
    const harness = makeHarness({
      useLiveChildRendererTargets: true,
      findModuleBySource: () => undefined,
    });

    expect(harness.patchHomeRenderer).toHaveBeenCalledWith(harness.home, expect.any(Function));
    expect(harness.patchGridRenderer).toHaveBeenCalledWith(harness.grid, expect.any(Function));
    harness.unpatchers[0]();
  });

  it("accepts Steam's writable memo grid renderer target", () => {
    const harness = makeHarness({
      useLiveChildRendererTargets: true,
      useMemoGridTarget: true,
      findModuleBySource: () => undefined,
    });

    expect(harness.patchGridRenderer).toHaveBeenCalledWith(harness.grid, expect.any(Function));
    harness.unpatchers[0]();
  });

  it("retries when Decky's child finder races a lazy module scan", () => {
    let homeResolution: "valid" | "missing" = "missing";
    const harness = makeHarness({
      enableSourceFallbacks: true,
      findModuleChild: () => { throw new Error("lazy module changed during scan"); },
      homeResolution: () => homeResolution,
    });

    expect(harness.scheduleRetry).toHaveBeenCalledOnce();
    expect(harness.patchHomeRenderer).not.toHaveBeenCalled();

    homeResolution = "valid";
    harness.runNextRetry();

    expect(harness.patchHomeRenderer).toHaveBeenCalledOnce();
    expect(harness.patchGridRenderer).toHaveBeenCalledOnce();
    harness.unpatchers[0]();
  });

  it("reinstalls one owned Home wrapper after cleanup without retaining the old decorator", () => {
    const first = makeHarness();
    const cached = renderHomeCapsule(first.homeHandler!, first.carousel, nativeShortcut.appid).capsule;
    first.unpatchers[0]();
    const second = makeHarness();
    const rerendered = renderHomeCapsule(second.homeHandler!, second.carousel, nativeShortcut.appid);

    expect(cached.type(cached.props).props.children[2]).toBe(false);
    const reinstalledSlot = rerendered.output.props.children[2];
    expect(renderCompatibilitySlot(reinstalledSlot)).toMatchObject({ type: second.indicator });
    expect(rerendered.capsule.type).not.toBe(cached.type);
    second.unpatchers[0]();
  });

  it("mounts inert owned slots for unresolved shortcuts and leaves official games unchanged", () => {
    const unresolvedShortcut = { ...nativeShortcut, steam_deck_compat_category: 0 };
    const harness = makeHarness({
      getOverview: (appId) => appId === nativeShortcut.appid ? unresolvedShortcut : officialGame,
      metadataForApp: () => ({ deck_compat_override: 0 } as any),
      isNativeNonSteamShortcut: (overview) => overview === unresolvedShortcut,
    });

    const home = renderHomeCapsule(harness.homeHandler!, harness.carousel, nativeShortcut.appid);
    const homeSlot = home.output.props.children[2];
    expect(renderCompatibilitySlot(homeSlot)).toBeNull();

    const gridOutput = createElement("div", {}, createElement("div", { className: "grid-icons" }, "existing"));
    const decoratedGrid = harness.gridHandler!([{ app: unresolvedShortcut }], gridOutput);
    const gridSlot = decoratedGrid.props.children.props.children[1];
    expect(renderCompatibilitySlot(gridSlot)).toBeNull();
    expect(harness.gridHandler!([{ app: officialGame }], gridOutput)).toBe(gridOutput);

    harness.unpatchers[0]();
  });

  it("retries missing lazy Library targets and installs the wrappers exactly once when they resolve", () => {
    let homeResolution: "valid" | "missing" = "missing";
    const harness = makeHarness({ homeResolution: () => homeResolution });

    expect(harness.unpatchers).toHaveLength(1);
    expect(harness.patchHomeRenderer).not.toHaveBeenCalled();
    expect(harness.patchGridRenderer).toHaveBeenCalledOnce();
    expect(harness.scheduleRetry).toHaveBeenCalledOnce();
    expect(harness.scheduleRetry).toHaveBeenCalledWith(expect.any(Function), 500);

    homeResolution = "valid";
    harness.runNextRetry();

    expect(harness.patchHomeRenderer).toHaveBeenCalledOnce();
    expect(harness.patchGridRenderer).toHaveBeenCalledOnce();
    expect(harness.pendingRetries.size).toBe(0);
    expect(harness.scheduleRetry).toHaveBeenCalledOnce();
    harness.unpatchers[0]();
  });

  it("cancels a pending target retry and keeps a raced callback inert after cleanup", () => {
    const harness = makeHarness({ homeResolution: () => "missing" });

    harness.unpatchers[0]();

    expect(harness.cancelRetry).toHaveBeenCalledWith(1);
    expect(harness.pendingRetries.size).toBe(0);
    harness.runScheduledRetry(1);
    expect(harness.patchHomeRenderer).not.toHaveBeenCalled();
    expect(harness.patchGridRenderer).toHaveBeenCalledOnce();
    expect(harness.scheduleRetry).toHaveBeenCalledOnce();
  });

  it("retries an ambiguous target until one unique Library module remains", () => {
    let homeResolution: "valid" | "ambiguous" = "ambiguous";
    const harness = makeHarness({ homeResolution: () => homeResolution });

    expect(harness.patchHomeRenderer).not.toHaveBeenCalled();
    expect(harness.patchGridRenderer).toHaveBeenCalledOnce();

    homeResolution = "valid";
    harness.runNextRetry();

    expect(harness.patchHomeRenderer).toHaveBeenCalledOnce();
    expect(harness.patchGridRenderer).toHaveBeenCalledOnce();
    harness.unpatchers[0]();
  });

  it("retries when a lazy source factory throws during target resolution", () => {
    const harness = makeHarness({ throwSourceLookups: 1 });

    expect(harness.patchHomeRenderer).not.toHaveBeenCalled();
    expect(harness.patchGridRenderer).not.toHaveBeenCalled();
    // Home and grid resolution retries, plus the route monitor while the grid is unresolved.
    expect(harness.scheduleRetry).toHaveBeenCalledTimes(3);

    harness.runNextRetry();

    expect(harness.patchHomeRenderer).toHaveBeenCalledOnce();
    expect(harness.patchGridRenderer).toHaveBeenCalledOnce();
    harness.unpatchers[0]();
  });

  it("stops target retries at the attempt limit while keeping route monitoring armed", () => {
    const harness = makeHarness({
      homeResolution: () => "missing",
      maxResolutionAttempts: 2,
    });

    expect(harness.scheduleRetry).toHaveBeenCalledOnce();
    harness.runNextRetry();

    expect(harness.patchHomeRenderer).not.toHaveBeenCalled();
    expect(harness.patchGridRenderer).toHaveBeenCalledOnce();
    expect(harness.pendingRetries.size).toBe(1);
    expect(harness.scheduleRetry).toHaveBeenCalledTimes(2);
    harness.unpatchers[0]();
  });

  it.each([
    ["missing", () => undefined],
    ["renamed", (_home: any, grid: any) => ({ Yd: _home, TK: grid })],
    ["swapped", (_home: any, grid: any) => ({ TK: grid })],
    ["ambiguous", (home: any) => [{ Xd: home }, { Xd: home }]],
  ])("keeps Grid independent when Home target resolution is %s", (_label, homeModule) => {
    const harness = makeHarness({
      findModuleBySource: (fragments) => fragments[0] === "VBC_"
        ? homeModule({ render: () => null }, Object.assign(() => null, { type: () => null }))
        : { TK: Object.assign(() => null, { type: () => null }) },
    });

    expect(harness.patchHomeRenderer).not.toHaveBeenCalled();
    expect(harness.patchGridRenderer).toHaveBeenCalledOnce();
    expect(harness.unpatchers).toHaveLength(1);
  });

  it("fails closed when the grid target is missing", () => {
    const harness = makeHarness({
      findModuleBySource: (fragments) => fragments[0] === "VBC_"
        ? { Xd: { render: () => null } }
        : undefined,
    });

    expect(harness.patchHomeRenderer).not.toHaveBeenCalled();
    expect(harness.patchGridRenderer).not.toHaveBeenCalled();
    expect(harness.unpatchers).toHaveLength(1);
  });

  it.each([
    ["a non-callable Home render", { render: "not a function" }, Object.assign(() => null, { type: () => null })],
    ["a non-callable grid type", { render: () => null }, Object.assign(() => null, { type: "not a function" })],
  ])("fails closed for %s", (_label, home, grid) => {
    const harness = makeHarness({
      findModuleBySource: (fragments) => fragments[0] === "VBC_" ? { Xd: home } : { TK: grid },
    });

    expect(harness.patchGridRenderer).toHaveBeenCalledTimes(typeof grid.type === "function" ? 1 : 0);
  });

  it("fails closed for an invalid indicator export", () => {
    const carousel = function carousel() {
      /* GameCapsule unable to render #LibraryHome_GameCarousel_ContextMenu gamepadgamecapsule */
      return null;
    };
    const harness = makeHarness({
      candidates: [
        { _: carousel, g: "not a component" },
        { DeckCompat: "home-compat", GameCapsule: "capsule" },
        { LibraryItemIcons: "grid-icons", SteamDeckCompatIcon: "grid-compat" },
      ],
    });

    expect(harness.patchHomeRenderer).not.toHaveBeenCalled();
    expect(harness.patchGridRenderer).not.toHaveBeenCalled();
  });

  it("keeps Home installed when grid installation fails", () => {
    const gridInstallFailure = vi.fn(() => { throw new Error("grid target changed"); });
    const harness = makeHarness({ patchGridRenderer: gridInstallFailure });

    expect(gridInstallFailure).toHaveBeenCalledOnce();
    expect(harness.patchHomeRenderer).toHaveBeenCalledOnce();
    expect(harness.unpatchHomeRenderer).not.toHaveBeenCalled();
    expect(harness.unpatchers).toHaveLength(1);
    harness.unpatchers[0]();
    expect(harness.unpatchHomeRenderer).toHaveBeenCalledOnce();

  });
  it("discovers a standalone Rolldown Home Recent grid cell renderer", () => {
    const { carousel, indicator, gridStyles } = makeRolldownFixture();
    const homeRecentMemo = { type: function sharedTile() { return null; } };
    const fiber = {
      type: homeRecentMemo,
      elementType: homeRecentMemo,
      memoizedProps: { app: nativeShortcut, bShortLayout: false },
      return: null,
    };
    const document = browserDocument(() => [{ "__reactFiber$test": fiber }]);
    setNativeCssClasses({ deckCompat: "lE9kaWx3VJU-", gameCapsule: "NrGnZkQ0oug-" });
    const harness = makeHarness({
      candidates: [],
      findModuleChild: () => undefined,
      findModuleBySource: () => undefined,
      findModulesBySource: () => [],
      findSteamVar: (filter) => [carousel, indicator, gridStyles].find(filter),
      getCardDocument: () => document,
      getCurrentRoute: () => "/routes/library/home",
      getOverview: () => nativeShortcut,
      isNativeNonSteamShortcut: () => true,
      findCompatDisplayHook: () => () => [true, 2],
      maxResolutionAttempts: 2,
      maxHomeDiscoveryAttempts: 0,
      maxGridDiscoveryAttempts: 2,
    });
    try {
      expect(harness.patchGridRenderer).toHaveBeenCalledWith(homeRecentMemo, expect.any(Function));
    } finally {
      harness.unpatchers[0]();
      setNativeCssClasses(null);
    }
  });

  it.each([
    { name: "selected icon row", featured: true, hasIconRow: true, key: "decky-metadata-compatibility-grid", className: "grid-compat" },
    { name: "unselected icon row", featured: false, hasIconRow: true, key: "decky-metadata-compatibility-grid", className: "grid-compat" },
    { name: "missing icon row fallback", featured: true, hasIconRow: false, key: "decky-metadata-compatibility-home", className: "home-compat" },
    { name: "existing native badge", featured: true, hasIconRow: true, nativeBadge: true, key: undefined, className: undefined },
  ])("places a Home Recent shortcut badge: $name", ({ featured, hasIconRow, nativeBadge, key, className }) => {
    const shortcut = {
      ...nativeShortcut,
      appid: 2155012499,
      steam_deck_compat_category: 2,
      steam_os_compat_category: 0,
      steam_machine_compat_category: 0,
      steam_frame_compat_category: 0,
    };
    const indicator = () => null;
    const cardMemo = ReactModule.memo(function FixtureHomeCardContent() {
      return createElement(
        "div",
        { className: "card-cover" },
        hasIconRow
          ? createElement(
            "div",
            { className: "grid-icons" },
            ...(nativeBadge
              ? [createElement("span", {}, "controller"), createElement(indicator, { overview: shortcut })]
              : [createElement("span", {}, "controller")]),
          )
          : createElement("span", {}, "fallback content"),
      );
    });
    const carousel = function fixtureHomeCarousel(props: { app: typeof shortcut }) {
      /* GameCapsule unable to render #LibraryHome_GameCarousel_ContextMenu gamepadgamecapsule */
      return createElement(
        "div",
        { className: "home-card-root" },
        createElement(cardMemo as any, { app: props.app, bFeatured: featured, bShortLayout: false }),
      );
    };
    setNativeCssClasses({ deckCompat: "home-compat", gameCapsule: "capsule" });
    let harness: ReturnType<typeof makeHarness> | undefined;
    try {
      harness = makeHarness({
        candidates: [
          { _: carousel, g: indicator },
          { DeckCompat: "home-compat", GameCapsule: "capsule" },
          { LibraryItemIcons: "grid-icons", SteamDeckCompatIcon: "grid-compat" },
        ],
        getOverview: (appId) => appId === shortcut.appid ? shortcut : nativeShortcut,
        isNativeNonSteamShortcut: (overview) => overview === shortcut,
        metadataForApp: () => ({ deck_compat_override: 2 } as any),
        findCompatDisplayHook: () => () => [true, 2],
      });
      const homeOutput = createElement("div", {
        fnItemRenderer: (item: { app: typeof shortcut }) =>
          createElement(carousel as any, { app: item.app, bFeatured: featured, bShortLayout: false }),
      });
      const patchedHome = harness.homeHandler!([], homeOutput);
      const wrappedCarousel = patchedHome.props.fnItemRenderer({ app: shortcut });
      const cardRoot = wrappedCarousel.type(wrappedCarousel.props);
      expect(cardRoot.props.children.type.$$typeof).toBe(Symbol.for("react.memo"));
      const renderedCard = cardRoot.props.children.type.type(cardRoot.props.children.props);
      const slot = hasIconRow ? renderedCard.props.children : renderedCard;
      if (hasIconRow) {
        expect(slot.props.className).toBe("grid-icons");
        expect(slot.props.children[0]).toMatchObject({ type: "span", props: { children: "controller" } });
      } else {
        expect(renderedCard.props.className).toBe("card-cover");
      }
      if (nativeBadge) {
        expect(slot.props.children).toHaveLength(2);
        expect(slot.props.children[1]).toMatchObject({ type: indicator });
        expect(renderedCard.props.children).toBe(slot);
        return;
      }
      const indicatorIndex = hasIconRow ? 1 : slot.props.children.length - 1;
      expect(slot.props.children[indicatorIndex]).toMatchObject({
        key,
        props: {
          overview: shortcut,
          className,
        },
      });
    } finally {
      harness?.unpatchers[0]();
      setNativeCssClasses(null);
    }
  });

  it("requires writable renderer descriptors before patching", () => {
    const home = {
      render: function homeRenderer() {
        /* VBC_ */
        return undefined;
      },
    };
    Object.defineProperty(home, "render", { value: home.render, writable: false });
    const grid = { type: () => undefined };
    Object.defineProperty(grid, "type", { value: grid.type, writable: false });
    const harness = makeHarness({
      findModuleBySource: (fragments) => fragments[0] === "VBC_" ? { Xd: home } : { TK: grid },
    });

    expect(harness.patchHomeRenderer).not.toHaveBeenCalled();
    expect(harness.patchGridRenderer).not.toHaveBeenCalled();
  });
});


describe("native memo grid dispatcher reload ownership", () => {
  const Native = (props: any) => createElement("span", {}, props.category);
  const makeTarget = (): { type: (...args: any[]) => any } => ({ type: () => createElement("div", { className: "grid-icons" }, "controller") });
  const patch = (target: any, handler: (args: any[], output: any) => any) => {
    const original = target.type;
    let active = true;
    const wrapper = (...args: any[]) => {
      const output = original(...args);
      return active ? handler(args, output) : output;
    };
    target.type = wrapper;
    return () => { active = false; if (target.type === wrapper) target.type = original; };
  };
  const install = (target: any, category: number) => installNativeGridCompatibilityDispatcher(target, {
    patch,
    decorate: (_args, output, Owned) => decorateGridCompatibility(output, Native, Owned, "grid-icons", "grid-compat"),
    render: () => createElement(Native, { category }),
    subscribeRevision: () => () => {},
  });
  const renderedCategory = (output: any) => {
    const icon = [output.props.children].flat().find((child: any) => child?.key === "decky-metadata-compatibility-grid");
    const native = icon?.type(icon.props);
    return native?.type(native.props).props.children ?? null;
  };
  it("catches metadata published between a null render and passive subscription", () => {
    const target = makeTarget();
    const listeners = new Set<() => void>();
    let category: number | null = null;
    const cleanup = installNativeGridCompatibilityDispatcher(target, {
      patch,
      decorate: (_args, output, Owned) => decorateGridCompatibility(output, Native, Owned, "grid-icons", "grid-compat"),
      render: () => category === null ? null : createElement(Native, { category }),
      subscribeRevision: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    });
    reactHooks.effects.length = 0;
    const cachedCard = target.type();
    expect(renderedCategory(cachedCard)).toBeNull();
    category = 3;
    listeners.forEach((listener) => listener());
    reactHooks.setRevision.mockClear();
    const unmount = reactHooks.effects[0]();
    expect(reactHooks.setRevision).toHaveBeenCalledOnce();
    expect(renderedCategory(cachedCard)).toBe(3);
    if (typeof unmount === "function") unmount();
    cleanup();
  });
  it("redraws a mounted icon only when something was published after its render", () => {
    const target = makeTarget();
    const listeners = new Set<() => void>();
    const cleanup = installNativeGridCompatibilityDispatcher(target, {
      patch,
      decorate: (_args, output, Owned) => decorateGridCompatibility(output, Native, Owned, "grid-icons", "grid-compat"),
      render: () => createElement(Native, { category: 3 }),
      subscribeRevision: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    });
    const mount = (publishBeforeEffect: boolean) => {
      reactHooks.effects.length = 0;
      reactHooks.useState.mockClear();
      renderedCategory(target.type());
      const rendered = reactHooks.useState.mock.results[0].value[0];
      if (publishBeforeEffect) listeners.forEach((listener) => listener());
      reactHooks.setRevision.mockClear();
      const unmount = reactHooks.effects[0]();
      const caughtUp = reactHooks.setRevision.mock.calls[0][0];
      if (typeof unmount === "function") unmount();
      return { rendered, caughtUp };
    };
    // React skips a state update that equals the rendered value.
    const quiet = mount(false);
    expect(quiet.caughtUp).toBe(quiet.rendered);
    const changed = mount(true);
    expect(changed.caughtUp).not.toBe(changed.rendered);
    cleanup();
  });
  it("does not restore a removed Decky predecessor on unload or reload", () => {
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {});
    try {
      const target = makeTarget();
      const original = target.type;
      const append = (label: string) => (_args: any[], output: any) =>
        createElement("div", { ...output.props }, ...[output.props.children].flat(), label);
      const retained = afterPatch(target, "type", append("retained-controller"));
      const retiredHandler = vi.fn(append("retired-controller"));
      const retired = afterPatch(target, "type", retiredHandler);
      const options = {
        patch: (component: any, handler: (args: any[], output: any) => any) =>
          afterPatch(component, "type", handler).unpatch,
        decorate: (_args: any[], output: any, Owned: any) =>
          decorateGridCompatibility(output, Native, Owned, "grid-icons", "grid-compat"),
        render: () => createElement(Native, { category: 3 }),
        subscribeRevision: () => () => {},
      };
      const firstCleanup = installNativeGridCompatibilityDispatcher(target, options);
      const mountedMemo = target.type;
      retired.unpatch();
      expect(renderedCategory(mountedMemo())).toBe(3);
      firstCleanup();
      expect(target.type().props.children).toEqual(["controller", "retained-controller"]);
      const cleanup = installNativeGridCompatibilityDispatcher(target, options);
      expect(renderedCategory(target.type())).toBe(3);
      expect(target.type().props.children.slice(0, 2)).toEqual(["controller", "retained-controller"]);
      expect(retiredHandler).not.toHaveBeenCalled();
      cleanup();
      retained.unpatch();
      expect(target.type).toBe(original);
    } finally { debug.mockRestore(); }
  });
  it("keeps a mounted memo closure live across repeated plugin reloads and inert on unload", () => {
    const target = makeTarget();
    const original = target.type;
    let cleanup = install(target, 3);
    const mountedMemo = target.type;
    const cachedCard = mountedMemo();
    expect(renderedCategory(cachedCard)).toBe(3);
    for (const category of [2, 1, 3]) {
      cleanup();
      expect(target.type).toBe(original);
      expect(renderedCategory(mountedMemo())).toBeNull();
      expect(renderedCategory(cachedCard)).toBeNull();
      cleanup = install(target, category);
      expect(renderedCategory(cachedCard)).toBe(category);
      expect(renderedCategory(mountedMemo())).toBe(category);
      expect(mountedMemo().props.children).toHaveLength(2);
    }
    cleanup();
    expect(target.type).toBe(original);
  });
  it("publishes activation to mounted leaves and disconnects Steam updates while unloaded", () => {
    const target = makeTarget();
    const steamListeners = new Set<() => void>();
    const subscribeRevision = (listener: () => void) => {
      steamListeners.add(listener);
      return () => { steamListeners.delete(listener); };
    };
    const options = {
      patch,
      decorate: (_args: any[], output: any, Owned: any) => decorateGridCompatibility(output, Native, Owned, "grid-icons", "grid-compat"),
      render: () => createElement(Native, { category: 2 }),
      subscribeRevision,
    };
    const cleanup = installNativeGridCompatibilityDispatcher(target, options);
    reactHooks.effects.length = 0;
    const cachedCard = target.type();
    expect(renderedCategory(cachedCard)).toBe(2);
    const unmount = reactHooks.effects[0]();
    reactHooks.setRevision.mockClear();
    steamListeners.forEach((listener) => listener());
    expect(reactHooks.setRevision).toHaveBeenCalledOnce();
    cleanup();
    expect(steamListeners.size).toBe(0);
    expect(renderedCategory(cachedCard)).toBeNull();
    reactHooks.setRevision.mockClear();
    steamListeners.forEach((listener) => listener());
    expect(reactHooks.setRevision).not.toHaveBeenCalled();
    const nextCleanup = installNativeGridCompatibilityDispatcher(target, options);
    expect(reactHooks.setRevision).toHaveBeenCalledOnce();
    expect(renderedCategory(cachedCard)).toBe(2);
    if (typeof unmount === "function") unmount();
    nextCleanup();
  });
  it("preserves a peer renderer installed after Metadata and normalizes one owned icon", () => {
    const target = makeTarget();
    const firstCleanup = install(target, 3);
    const oldMemo = target.type;
    const peer = (...args: any[]) => {
      const output = oldMemo(...args);
      return createElement("div", { ...output.props }, ...[output.props.children].flat(), "peer-controller");
    };
    target.type = peer;
    firstCleanup();
    expect(target.type).toBe(peer);
    const cleanup = install(target, 2);
    const rendered = target.type();
    expect(renderedCategory(rendered)).toBe(2);
    expect(rendered.props.children).toHaveLength(3);
    expect(rendered.props.children[2]).toBe("peer-controller");
    cleanup();
    expect(target.type).toBe(peer);
    expect(renderedCategory(oldMemo())).toBeNull();
  });
});
