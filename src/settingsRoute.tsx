import { Navigation, QuickAccessTab } from "@decky/ui";

// Not "/decky-metadata/settings": that matches the editor route "/decky-metadata/:appid".
export const SETTINGS_ROUTE = "/decky-metadata-settings";

const RELOAD_TAB_GLOBAL_KEY = "__DECKY_METADATA_SETTINGS_RELOAD_TAB__";
const RELOAD_TAB_MAX_AGE_MS = 15_000;
const MAX_HISTORY_TAB_ENTRIES = 16;
const RETURN_TO_QAM_DELAY_MS = 50;

type HistoryLocation = { key?: string; pathname?: string; search?: string; hash?: string; state?: unknown };
type SteamHistory = {
  location?: HistoryLocation;
  replace?: (location: HistoryLocation) => void;
};
type WindowStore = { GamepadUIMainWindowInstance?: { m_history?: SteamHistory } };
type RouteRegistry = {
  addRoute(path: string, component: () => JSX.Element | null, props?: { exact?: boolean }): void;
  removeRoute(path: string): void;
};

type SavedLaunchState = {
  tab: string | null;
  returnToQam: boolean;
  savedAt: number;
};

type SavedReturnState = {
  tab: string;
  returnToQam: boolean;
  focusKey: string | null;
  historyKey: string | null;
};

export type SettingsLaunchState = {
  tab: string | null;
  returnToQam: boolean;
  focusKey?: string;
};

let activeSettingsTab: string | null = null;
let activeSettingsReturnToQam = false;
const historyTabStates = new Map<string, SavedReturnState>();
let pendingSubpageReturn: SavedReturnState | null = null;

const saveHistoryTabState = (historyKey: string, state: SavedReturnState) => {
  if (historyTabStates.has(historyKey)) historyTabStates.delete(historyKey);
  historyTabStates.set(historyKey, state);
  while (historyTabStates.size > MAX_HISTORY_TAB_ENTRIES) {
    const oldest = historyTabStates.keys().next().value;
    if (oldest !== undefined) historyTabStates.delete(oldest);
  }
};

export const setActiveSettingsState = (tab: string | null, returnToQam = false) => {
  activeSettingsTab = tab;
  activeSettingsReturnToQam = returnToQam;
  if (!tab) return;
  const historyKey = currentRouteHistoryKey(SETTINGS_ROUTE);
  if (!historyKey) return;
  const existing = historyTabStates.get(historyKey);
  saveHistoryTabState(historyKey, {
    tab,
    returnToQam,
    focusKey: existing && existing.tab === tab ? existing.focusKey : null,
    historyKey,
  });
};

export const openSettingsSubpage = (route: string, focusKey?: string, fallbackTab?: string) => {
  const historyKey = currentRouteHistoryKey(SETTINGS_ROUTE);
  const existing = historyKey ? historyTabStates.get(historyKey) : undefined;
  const tab = activeSettingsTab ?? existing?.tab ?? fallbackTab ?? null;
  if (tab) {
    const saved: SavedReturnState = {
      tab,
      returnToQam: activeSettingsTab ? activeSettingsReturnToQam : (existing?.returnToQam ?? false),
      focusKey: focusKey ?? null,
      historyKey,
    };
    pendingSubpageReturn = saved;
    if (historyKey) saveHistoryTabState(historyKey, saved);
  }
  Navigation.Navigate(route);
};

export const rememberSettingsTabForReload = () => {
  if (!isSettingsRouteOpen()) return;
  if (!activeSettingsTab && !activeSettingsReturnToQam) return;
  const host = globalThis as Record<string, unknown>;
  host[RELOAD_TAB_GLOBAL_KEY] = {
    tab: activeSettingsTab,
    returnToQam: activeSettingsReturnToQam,
    savedAt: Date.now(),
  } satisfies SavedLaunchState;
};

export const consumeSettingsLaunchState = (): SettingsLaunchState => {
  const host = globalThis as Record<string, unknown>;
  const saved = host[RELOAD_TAB_GLOBAL_KEY] as Partial<SavedLaunchState> | undefined;
  delete host[RELOAD_TAB_GLOBAL_KEY];
  if (saved && typeof saved.savedAt === "number" && Date.now() - saved.savedAt <= RELOAD_TAB_MAX_AGE_MS) {
    pendingSubpageReturn = null;
    return {
      tab: typeof saved.tab === "string" ? saved.tab : null,
      returnToQam: saved.returnToQam === true,
    };
  }

  const historyKey = currentRouteHistoryKey(SETTINGS_ROUTE);
  if (historyKey) {
    const fromHistory = historyTabStates.get(historyKey);
    const matchingPending = pendingSubpageReturn
      && (pendingSubpageReturn.historyKey === null || pendingSubpageReturn.historyKey === historyKey)
      ? pendingSubpageReturn
      : null;
    if (matchingPending) pendingSubpageReturn = null;
    const restored = matchingPending ?? fromHistory;
    if (restored) {
      const focusKey = matchingPending?.focusKey ?? fromHistory?.focusKey ?? null;
      saveHistoryTabState(historyKey, {
        tab: restored.tab,
        returnToQam: restored.returnToQam,
        focusKey: null,
        historyKey,
      });
      return focusKey
        ? { tab: restored.tab, returnToQam: restored.returnToQam, focusKey }
        : { tab: restored.tab, returnToQam: restored.returnToQam };
    }
    pendingSubpageReturn = null;
    return { tab: null, returnToQam: false };
  }

  if (pendingSubpageReturn) {
    const restored = pendingSubpageReturn;
    pendingSubpageReturn = null;
    return restored.focusKey
      ? { tab: restored.tab, returnToQam: restored.returnToQam, focusKey: restored.focusKey }
      : { tab: restored.tab, returnToQam: restored.returnToQam };
  }

  return { tab: null, returnToQam: false };
};

const getSteamHistory = (): SteamHistory | undefined => {
  // Current Steam has SteamUIStore and no Router global; older builds have Router.
  const host = globalThis as {
    SteamUIStore?: { WindowStore?: WindowStore; m_WindowStore?: WindowStore };
    Router?: { WindowStore?: WindowStore };
  };
  try {
    const windowStore =
      host.SteamUIStore?.WindowStore ?? host.SteamUIStore?.m_WindowStore ?? host.Router?.WindowStore;
    return windowStore?.GamepadUIMainWindowInstance?.m_history;
  } catch {
    // A throwing Steam getter must not block B navigation; callers treat this as no history.
    return undefined;
  }
};

// Some route contexts report Steam's "/routes" prefix; both forms are the open Settings page.
const normalizeRoutePath = (pathname?: string): string | undefined =>
  pathname?.replace(/^\/routes(?=\/)/, "");

export const currentRouteHistoryKey = (route: string): string | null => {
  const loc = getSteamHistory()?.location;
  if (normalizeRoutePath(loc?.pathname) !== route) return null;
  if (typeof loc?.key === "string" && loc.key) return loc.key;
  const state = loc?.state as { FocusNavHistoryID?: unknown } | undefined;
  if (typeof state?.FocusNavHistoryID === "string" && state.FocusNavHistoryID) {
    return state.FocusNavHistoryID;
  }
  return null;
};

export const isSettingsRouteOpen = (): boolean =>
  normalizeRoutePath(getSteamHistory()?.location?.pathname) === SETTINGS_ROUTE;

/**
 * Clears Decky Loader's active QAM plugin so reopening the Decky QAM tab lands on the plugin
 * list instead of re-mounting our direct-to-settings launcher in a loop.
 */
export const closeDeckyActivePlugin = (): boolean => {
  const state = (
    globalThis as {
      DeckyPluginLoader?: { deckyState?: { closeActivePlugin?: () => void } };
    }
  ).DeckyPluginLoader?.deckyState;
  if (typeof state?.closeActivePlugin !== "function") return false;
  state.closeActivePlugin();
  return true;
};

/**
 * Decky's router wrapper only rebuilds its route list when `routes.size` changes and returns
 * the same Switch element reference, so an in-place plugin reload while Settings is open leaves
 * the old SettingsPage mounted. Briefly adding a sentinel route forces the route list rebuild,
 * and `history.replace` on the same path makes React Router swap in the new SettingsPage without
 * adding a duplicate history entry.
 */
export const refreshOpenSettingsRoute = (routes: RouteRegistry): (() => void) => {
  const history = getSteamHistory();
  const loc = history?.location;
  if (
    normalizeRoutePath(loc?.pathname) !== SETTINGS_ROUTE ||
    typeof history?.replace !== "function"
  ) {
    return () => undefined;
  }

  const sentinel = `${SETTINGS_ROUTE}-reload-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  let sentinelRegistered = true;
  let replaceTimer: ReturnType<typeof setTimeout> | undefined;
  let cleanupTimer: ReturnType<typeof setTimeout> | undefined;

  const removeSentinel = () => {
    if (!sentinelRegistered) return;
    sentinelRegistered = false;
    try {
      routes.removeRoute(sentinel);
    } catch {
      // Ignore cleanup errors during dismount.
    }
  };

  routes.addRoute(sentinel, () => null, { exact: true });
  replaceTimer = setTimeout(() => {
    replaceTimer = undefined;
    const latestHistory = getSteamHistory();
    const latestLoc = latestHistory?.location;
    if (
      normalizeRoutePath(latestLoc?.pathname) === SETTINGS_ROUTE &&
      typeof latestHistory?.replace === "function"
    ) {
      latestHistory.replace({
        pathname: latestLoc?.pathname ?? SETTINGS_ROUTE,
        search: latestLoc?.search ?? "",
        hash: latestLoc?.hash ?? "",
        state: latestLoc?.state,
      });
    }
    cleanupTimer = setTimeout(() => {
      cleanupTimer = undefined;
      removeSentinel();
    }, 50);
  }, 50);

  return () => {
    if (replaceTimer !== undefined) clearTimeout(replaceTimer);
    if (cleanupTimer !== undefined) clearTimeout(cleanupTimer);
    removeSentinel();
  };
};

export const openSettings = (tab?: string, options?: { returnToQam?: boolean }) => {
  const alreadyOpen = isSettingsRouteOpen();
  if (!alreadyOpen || tab !== undefined) {
    pendingSubpageReturn = null;
    const host = globalThis as Record<string, unknown>;
    host[RELOAD_TAB_GLOBAL_KEY] = {
      tab: tab ?? null,
      returnToQam: Boolean(options?.returnToQam),
      savedAt: Date.now(),
    } satisfies SavedLaunchState;
  }
  Navigation.CloseSideMenus();
  // A second Navigate to the open route pushes a duplicate history entry, and one B would not leave.
  if (!alreadyOpen) Navigation.Navigate(SETTINGS_ROUTE);
};

export const exitSettings = (returnToQam: boolean) => {
  const historyKey = currentRouteHistoryKey(SETTINGS_ROUTE);
  if (historyKey) historyTabStates.delete(historyKey);
  pendingSubpageReturn = null;
  Navigation.NavigateBack();
  if (returnToQam) {
    // Let Steam finish leaving the Settings route before opening the Decky QAM plugin list.
    setTimeout(() => {
      Navigation.OpenQuickAccessMenu(QuickAccessTab.Decky);
    }, RETURN_TO_QAM_DELAY_MS);
  }
};
