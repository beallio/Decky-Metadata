import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[] = [];
vi.mock("@decky/ui", () => ({
  QuickAccessTab: { Decky: 999 },
  Navigation: {
    CloseSideMenus: () => calls.push("CloseSideMenus"),
    Navigate: (route: string) => calls.push(`Navigate ${route}`),
    NavigateBack: () => calls.push("NavigateBack"),
    OpenQuickAccessMenu: (tab?: number) => calls.push(`OpenQuickAccessMenu ${tab}`),
  },
}));

import {
  closeDeckyActivePlugin,
  consumeSettingsLaunchState,
  exitSettings,
  openSettings,
  openSettingsSubpage,
  refreshOpenSettingsRoute,
  rememberSettingsTabForReload,
  setActiveSettingsState,
  SETTINGS_ROUTE,
} from "./settingsRoute";

const store = (
  pathname: string,
  replace?: ReturnType<typeof vi.fn>,
  state?: unknown,
  key?: string,
) => ({
  GamepadUIMainWindowInstance: {
    m_history: { location: { key, pathname, search: "", hash: "", state }, replace },
  },
});
const setRoute = (
  pathname: string,
  replace?: ReturnType<typeof vi.fn>,
  state?: unknown,
  key?: string,
) => vi.stubGlobal("SteamUIStore", { WindowStore: store(pathname, replace, state, key) });

describe("openSettings", () => {
  beforeEach(() => {
    calls.length = 0;
    consumeSettingsLaunchState();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("closes the QAM before it opens the Settings route and records launch options", () => {
    setRoute("/library/home");
    openSettings(undefined, { returnToQam: true });

    expect(calls).toEqual(["CloseSideMenus", `Navigate ${SETTINGS_ROUTE}`]);
    expect(consumeSettingsLaunchState()).toEqual({ tab: null, returnToQam: true });
  });

  it("records a requested tab with returnToQam false when opened from Edit Metadata", () => {
    setRoute("/decky-metadata/12345");
    openSettings("artwork");

    expect(calls).toEqual(["CloseSideMenus", `Navigate ${SETTINGS_ROUTE}`]);
    expect(consumeSettingsLaunchState()).toEqual({ tab: "artwork", returnToQam: false });
  });

  it("only closes the QAM when Settings is already open, so one B still leaves", () => {
    setRoute(SETTINGS_ROUTE);
    openSettings();

    expect(calls).toEqual(["CloseSideMenus"]);
    expect(consumeSettingsLaunchState()).toEqual({ tab: null, returnToQam: false });
  });

  it.each([
    ["SteamUIStore.m_WindowStore", () => vi.stubGlobal("SteamUIStore", { m_WindowStore: store(SETTINGS_ROUTE) })],
    ["Router.WindowStore", () => vi.stubGlobal("Router", { WindowStore: store(SETTINGS_ROUTE) })],
    ["a /routes/ prefix", () => setRoute(`/routes${SETTINGS_ROUTE}`)],
  ])("recognizes open Settings through %s", (_name, stub) => {
    stub();
    openSettings();

    expect(calls).toEqual(["CloseSideMenus"]);
  });

  it("still opens Settings when no window store is found", () => {
    openSettings();

    expect(calls).toEqual(["CloseSideMenus", `Navigate ${SETTINGS_ROUTE}`]);
  });

  it("still opens Settings when a Steam window store getter throws", () => {
    vi.stubGlobal("SteamUIStore", {
      get WindowStore(): never {
        throw new Error("restricted");
      },
    });

    openSettings();

    expect(calls).toEqual(["CloseSideMenus", `Navigate ${SETTINGS_ROUTE}`]);
  });
});

describe("exitSettings and closeDeckyActivePlugin", () => {
  beforeEach(() => {
    calls.length = 0;
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("navigates back and opens the Decky QAM plugin list when returnToQam is true", () => {
    exitSettings(true);
    expect(calls).toEqual(["NavigateBack"]);

    vi.advanceTimersByTime(50);
    expect(calls).toEqual(["NavigateBack", "OpenQuickAccessMenu 999"]);
  });

  it("only navigates back when returnToQam is false", () => {
    exitSettings(false);
    vi.runAllTimers();

    expect(calls).toEqual(["NavigateBack"]);
  });

  it("clears Decky Loader's active plugin when available and returns false otherwise", () => {
    expect(closeDeckyActivePlugin()).toBe(false);

    const closeActivePlugin = vi.fn();
    vi.stubGlobal("DeckyPluginLoader", { deckyState: { closeActivePlugin } });
    expect(closeDeckyActivePlugin()).toBe(true);
    expect(closeActivePlugin).toHaveBeenCalledOnce();
  });
});

describe("refreshOpenSettingsRoute", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setActiveSettingsState(null, false);
    consumeSettingsLaunchState();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("rebuilds routes and replaces the open Settings location without pushing a duplicate entry", () => {
    const replace = vi.fn();
    const state = { FocusNavHistoryID: "State_1" };
    setRoute(SETTINGS_ROUTE, replace, state);
    const routes = { addRoute: vi.fn(), removeRoute: vi.fn() };

    refreshOpenSettingsRoute(routes);

    expect(routes.addRoute).toHaveBeenCalledOnce();
    const sentinel = routes.addRoute.mock.calls[0][0] as string;
    expect(sentinel).toMatch(/^\/decky-metadata-settings-reload-/);
    expect(replace).not.toHaveBeenCalled();

    vi.advanceTimersByTime(50);
    expect(replace).toHaveBeenCalledWith({ pathname: SETTINGS_ROUTE, search: "", hash: "", state });
    expect(routes.removeRoute).not.toHaveBeenCalled();

    vi.advanceTimersByTime(50);
    expect(routes.removeRoute).toHaveBeenCalledWith(sentinel);
  });

  it("does nothing when another route is active", () => {
    const replace = vi.fn();
    setRoute("/library/home", replace);
    const routes = { addRoute: vi.fn(), removeRoute: vi.fn() };

    refreshOpenSettingsRoute(routes);
    vi.runAllTimers();

    expect(routes.addRoute).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  });

  it("cancels pending replacement and cleans up the sentinel on dismount", () => {
    const replace = vi.fn();
    setRoute(SETTINGS_ROUTE, replace);
    const routes = { addRoute: vi.fn(), removeRoute: vi.fn() };

    const cancel = refreshOpenSettingsRoute(routes);
    const sentinel = routes.addRoute.mock.calls[0][0] as string;
    cancel();
    vi.runAllTimers();

    expect(replace).not.toHaveBeenCalled();
    expect(routes.removeRoute).toHaveBeenCalledTimes(1);
    expect(routes.removeRoute).toHaveBeenCalledWith(sentinel);
  });

  it("remembers the active Settings tab and returnToQam across an in-place reload and consumes them once", () => {
    setRoute(SETTINGS_ROUTE);
    setActiveSettingsState("updates", true);
    rememberSettingsTabForReload();

    expect(consumeSettingsLaunchState()).toEqual({ tab: "updates", returnToQam: true });
    expect(consumeSettingsLaunchState()).toEqual({ tab: null, returnToQam: false });
  });

  it("drops a stale saved tab after the reload window expires", () => {
    setRoute(SETTINGS_ROUTE);
    setActiveSettingsState("testing", true);
    rememberSettingsTabForReload();

    vi.advanceTimersByTime(20_000);
    expect(consumeSettingsLaunchState()).toEqual({ tab: null, returnToQam: false });
  });
});

describe("openSettingsSubpage and back-navigation persistence", () => {
  beforeEach(() => {
    calls.length = 0;
    vi.useFakeTimers();
    setActiveSettingsState(null, false);
    consumeSettingsLaunchState();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("restores the active tab, returnToQam, and opener focusKey when returning to the same Settings history entry", () => {
    setRoute(SETTINGS_ROUTE, undefined, { FocusNavHistoryID: "State_settings1" }, "settings1");
    setActiveSettingsState("playtime", true);
    openSettingsSubpage("/decky-metadata-playtime/tracking", "playtime-tool-tracking", "playtime");
    // Unmounting SettingsPage clears only the live active tab, not the saved return target.
    setActiveSettingsState(null, false);

    expect(calls).toEqual(["Navigate /decky-metadata-playtime/tracking"]);

    // Returning after > 15s (longer than the reload TTL) still restores the tab and opener focusKey once.
    vi.advanceTimersByTime(60_000);
    setRoute(SETTINGS_ROUTE, undefined, { FocusNavHistoryID: "State_settings1" }, "settings1");
    expect(consumeSettingsLaunchState()).toEqual({
      tab: "playtime",
      returnToQam: true,
      focusKey: "playtime-tool-tracking",
    });

    // focusKey is consumed once while the history entry still remembers the active tab.
    expect(consumeSettingsLaunchState()).toEqual({
      tab: "playtime",
      returnToQam: true,
    });
  });

  it("starts fresh on a new Settings history entry instead of reusing an older visit's tab", () => {
    setRoute(SETTINGS_ROUTE, undefined, { FocusNavHistoryID: "State_old" }, "old");
    setActiveSettingsState("playtime", false);
    openSettingsSubpage("/decky-metadata-playtime/reports", "playtime-tool-reports", "playtime");
    setActiveSettingsState(null, false);

    setRoute(SETTINGS_ROUTE, undefined, { FocusNavHistoryID: "State_new" }, "new");
    expect(consumeSettingsLaunchState()).toEqual({ tab: null, returnToQam: false });
  });

  it("clears the saved history entry when exiting Settings", () => {
    setRoute(SETTINGS_ROUTE, undefined, { FocusNavHistoryID: "State_exit" }, "exit");
    setActiveSettingsState("playtime", false);
    openSettingsSubpage("/decky-metadata-playtime/adjust", "playtime-tool-adjust", "playtime");
    exitSettings(false);

    expect(consumeSettingsLaunchState()).toEqual({ tab: null, returnToQam: false });
  });
});
