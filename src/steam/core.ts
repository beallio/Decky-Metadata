import { afterPatch, findInReactTree } from "@decky/ui";
import { isNativeSteamAppId } from "./appId";
import { CompatibilityDefaultScope, DeckCompatibilityCategory, MetadataData, NativePartnerEvent, SteamInternals, SteamOverview } from "../types";

declare const appStore: SteamInternals["appStore"];
declare const appDetailsStore: SteamInternals["appDetailsStore"];

export type Unpatch = () => void;

export type DeferredCompatibilityUpdate = {
  appId: number;
  /** Packed compatibility bits 0-9 currently visible in Game Info. */
  heldPacked: number;
};

type CompatibilityInFlightRequest = {
  lifecycleGeneration: number;
};

export const patchInstallStatus = {
  activity: "pending",
  partnerEvents: "pending",
  contextMenu: "pending",
  router: "pending"
};

/** Typed accessor for the Steam internals exposed on `globalThis`. */
export const steamInternals = () => globalThis as unknown as SteamInternals;

export const hasSteamInternals = () => !!steamInternals().SteamClient && typeof appStore !== "undefined" && !!appStore && typeof appDetailsStore !== "undefined" && !!appDetailsStore;
export const steamPatchTargetsReady = () => {
  try {
    return hasSteamInternals() && !!(appStore as any)?.allApps?.[0]?.__proto__ && !!(appDetailsStore as any)?.__proto__;
  } catch (_error) {
    return false;
  }
};
export const hasActivityStore = () => !!steamInternals().appActivityStore;

export const NON_STEAM_APP_TYPE = 1073741824;
/** EAppType bitmask for playable Steam titles (Game, Demo, Beta); excludes Tools/Proton, Videos, Music, Apps. */
const NATIVE_STEAM_GAME_APP_TYPE_MASK = 1 | 8 | 65536;
export const GAME_DETAIL_ROUTES = [
  "/library/app/:appid",
  "/library/details/:appid",
  "/library/:collection/app/:appid",
];
export const GAME_ACTIVITY_ROUTES = [
  "/library/app/:appid/activity",
  "/library/app/:appid/activity/:rest",
  "/library/details/:appid/activity",
  "/library/details/:appid/activity/:rest",
  "/library/:collection/app/:appid/activity",
  "/library/:collection/app/:appid/activity/:rest",
];

type CompatibilityMetadataState = {
  bypassCounter: number;
  metadataLoaded: boolean;
  metadataLoadPromise: Promise<void> | null;
  /** Current ownership for per-app work; legacy Sets remain for retiring bundles. */
  metadataRequestOwners: Map<number, CompatibilityInFlightRequest>;
  screenshotRequestOwners: Map<number, CompatibilityInFlightRequest>;
  loadingMetadata: Set<number>;
  loadingScreenshots: Set<number>;
  appliedMetadataRef: Record<string, MetadataData>;
  /** Original packed compatibility bits 0-9 for shortcuts changed by this plugin. */
  compatibilityBaselines: Record<string, number>;
  /**
   * 10 when this runtime creates 10-bit entries; absent from older bundles.
   * Legacy entries stay correct through compatibilityPendingLegacyBits.
   */
  compatibilityBaselineBits?: number;
  /** Apps whose baseline/held value a marker-less runtime stored in 4 bits. */
  compatibilityPendingLegacyBits: Set<number>;
  /** Held Game Info work and editor publication both survive an in-place reload. */
  deferredCompatibilityUpdates: Map<number, DeferredCompatibilityUpdate>;
  deferredEditorCompatibilityPublications: Set<number>;
  /** Confirmed global policy. Null is Automatic. */
  compatibilityDefault: DeckCompatibilityCategory | null;
  compatibilityDefaultLoaded: boolean;
  /** Which native non-Steam shortcuts inherit the numeric global default. */
  compatibilityDefaultScope: CompatibilityDefaultScope;
  compatibilityStatusShown: boolean;
  /** Invalidates stale backend loads after a confirmed save or dismount. */
  compatibilityDefaultGeneration: number;
  /** Distinguishes one plugin mount from async work left by an older mount. */
  compatibilityLifecycleGeneration: number;
  compatibilityDefaultLoadPromise: Promise<DeckCompatibilityCategory | null> | null;
  /** Bumps when a compatibility choice needs Steam's current route to render again. */
  compatibilityRevision: number;
  /** Changes when a saved Steam AppID mapping changes independently of compatibility. */
  metadataMatchRevision: number;
  lastObservedGameDetailAppId: number;
  routeShield: {
    appId: number;
    path: string;
    trigger: string;
    armedAt: number;
    remaining: number;
    seqId: number;
  } | null;
};

type CompatibilityRuntime = {
  metadataCache: Record<string, MetadataData>;
  metadataState: CompatibilityMetadataState;
  revisionListeners: Set<() => void>;
  matchRevisionListeners: Set<(appId: number, revision: number) => void>;
  finishedRevisionListeners: Set<(appId: number) => void>;
};

const COMPATIBILITY_RUNTIME_KEY = "__deckyMetadataCompatibilityRuntime";

const newCompatibilityMetadataState = (): CompatibilityMetadataState => ({
  bypassCounter: 0,
  metadataLoaded: false,
  metadataLoadPromise: null,
  metadataRequestOwners: new Map<number, CompatibilityInFlightRequest>(),
  screenshotRequestOwners: new Map<number, CompatibilityInFlightRequest>(),
  loadingMetadata: new Set<number>(),
  loadingScreenshots: new Set<number>(),
  appliedMetadataRef: {},
  compatibilityBaselines: {},
  compatibilityBaselineBits: 10,
  compatibilityPendingLegacyBits: new Set<number>(),
  deferredCompatibilityUpdates: new Map<number, DeferredCompatibilityUpdate>(),
  deferredEditorCompatibilityPublications: new Set<number>(),
  compatibilityDefault: null,
  compatibilityDefaultLoaded: false,
  compatibilityDefaultScope: "all",
  compatibilityStatusShown: true,
  compatibilityDefaultGeneration: 0,
  compatibilityLifecycleGeneration: 0,
  compatibilityDefaultLoadPromise: null,
  compatibilityRevision: 0,
  metadataMatchRevision: 0,
  lastObservedGameDetailAppId: 0,
  routeShield: null,
});

/**
 * Decky loads a new module bundle during an in-place plugin import, while a
 * mounted route can still hold callbacks from the retiring bundle. Keep the
 * mutable compatibility runtime on SteamUI's global host for that handoff.
 * A lifecycle change makes old asynchronous work inert; the shared object
 * ensures a surviving editor observes the current cache, policy, and revision.
 */
const compatibilityRuntime = (): CompatibilityRuntime => {
  const host = globalThis as Record<string, unknown>;
  const existing = host[COMPATIBILITY_RUNTIME_KEY] as Partial<CompatibilityRuntime> | undefined;
  if (
    existing &&
    typeof existing === "object" &&
    existing.metadataCache &&
    existing.metadataState &&
    existing.revisionListeners instanceof Set
  ) {
    const state = existing.metadataState as CompatibilityMetadataState;
    // Older bundles do not have the reload-owned maps. Keep their public Set
    // fields for callbacks that still hold the retiring import, but make this
    // import's authoritative guards and compatibility queues shared.
    if (!(state.metadataRequestOwners instanceof Map)) {
      state.metadataRequestOwners = new Map<number, CompatibilityInFlightRequest>();
    }
    if (!(state.screenshotRequestOwners instanceof Map)) {
      state.screenshotRequestOwners = new Map<number, CompatibilityInFlightRequest>();
    }
    if (!(state.deferredCompatibilityUpdates instanceof Map)) {
      state.deferredCompatibilityUpdates = new Map<number, DeferredCompatibilityUpdate>();
    }
    if (!(state.deferredEditorCompatibilityPublications instanceof Set)) {
      state.deferredEditorCompatibilityPublications = new Set<number>();
    }
    if (!(state.compatibilityPendingLegacyBits instanceof Set)) {
      state.compatibilityPendingLegacyBits = new Set<number>();
    }
    if (typeof state.metadataMatchRevision !== "number") state.metadataMatchRevision = 0;
    if (typeof state.compatibilityStatusShown !== "boolean") state.compatibilityStatusShown = true;
    if (!(existing.matchRevisionListeners instanceof Set)) {
      existing.matchRevisionListeners = new Set();
    }
    if (!(existing.finishedRevisionListeners instanceof Set)) {
      existing.finishedRevisionListeners = new Set();
    }
    return existing as CompatibilityRuntime;
  }
  const runtime: CompatibilityRuntime = {
    metadataCache: {},
    metadataState: newCompatibilityMetadataState(),
    revisionListeners: new Set<() => void>(),
    matchRevisionListeners: new Set<(appId: number, revision: number) => void>(),
    finishedRevisionListeners: new Set<(appId: number) => void>(),
  };
  host[COMPATIBILITY_RUNTIME_KEY] = runtime;
  return runtime;
};

const runtime = compatibilityRuntime();

export const metadataCache = runtime.metadataCache;

export const metadataState = runtime.metadataState;

export const metadataMatchRevisionSnapshot = () => metadataState.metadataMatchRevision;

export const subscribeMetadataMatchChanges = (
  listener: (appId: number, revision: number) => void,
): Unpatch => {
  metadataMatchRevisionListeners.add(listener);
  return () => metadataMatchRevisionListeners.delete(listener);
};

export const subscribeMetadataFinishedChanges = (
  listener: (appId: number) => void,
): Unpatch => {
  metadataFinishedRevisionListeners.add(listener);
  return () => metadataFinishedRevisionListeners.delete(listener);
};

export const notifyMetadataFinishedChanged = (appId: number) => {
  metadataFinishedRevisionListeners.forEach((listener) => {
    try { listener(appId); } catch { /* A finished-badge update cannot block metadata. */ }
  });
};

const normalizedSavedSteamAppId = (value: unknown): number | null => {
  if (typeof value !== "number" && !(typeof value === "string" && /^\d{1,10}$/.test(value))) return null;
  const appId = Number(value);
  return Number.isSafeInteger(appId) && appId > 0 && appId < 0x80000000 ? appId : null;
};

export const notifyMetadataMatchChanged = (appId: number) => {
  const revision = ++metadataState.metadataMatchRevision;
  metadataMatchRevisionListeners.forEach((listener) => {
    try { listener(appId, revision); } catch { /* A trailer update cannot block metadata. */ }
  });
  return revision;
};

export const setMetadataCacheEntry = (appId: number, value: MetadataData) => {
  const key = String(appId);
  const previousMatch = normalizedSavedSteamAppId(metadataCache[key]?.steam_appid);
  const previousFinished = metadataCache[key]?.finished === true;
  metadataCache[key] = value;
  const nextMatch = normalizedSavedSteamAppId(value?.steam_appid);
  const nextFinished = value?.finished === true;
  if (previousMatch !== nextMatch) notifyMetadataMatchChanged(appId);
  if (previousFinished !== nextFinished) notifyMetadataFinishedChanged(appId);
};

// Plugin replies can arrive out of commit order, so a background result taken before a removal
// checks this per-app count before it writes the cache.
const metadataRemovals = new Map<string, number>();

export const metadataRemovalSnapshot = (appId: number) => metadataRemovals.get(String(appId)) ?? 0;

const countRemoval = (key: string) => metadataRemovals.set(key, (metadataRemovals.get(key) ?? 0) + 1);

export const removeMetadataCacheEntry = (appId: number) => {
  const key = String(appId);
  const previousMatch = normalizedSavedSteamAppId(metadataCache[key]?.steam_appid);
  const previousFinished = metadataCache[key]?.finished === true;
  delete metadataCache[key];
  countRemoval(key);
  if (previousMatch !== null) notifyMetadataMatchChanged(appId);
  if (previousFinished) notifyMetadataFinishedChanged(appId);
};

export const replaceMetadataCacheEntries = (records: Record<string, MetadataData>) => {
  const nextRecords = records || {};
  const previous = new Map(
    Object.entries(metadataCache).map(([key, value]) => [
      key,
      { match: normalizedSavedSteamAppId(value?.steam_appid), finished: value?.finished === true },
    ]),
  );
  Object.keys(metadataCache).forEach((key) => {
    if (!(key in nextRecords)) countRemoval(key);
    delete metadataCache[key];
  });
  Object.assign(metadataCache, nextRecords);
  const appIds = new Set([...previous.keys(), ...Object.keys(nextRecords)]);
  for (const key of appIds) {
    const prev = previous.get(key);
    const previousMatch = prev?.match ?? null;
    const previousFinished = prev?.finished ?? false;
    const nextMatch = normalizedSavedSteamAppId(metadataCache[key]?.steam_appid);
    const nextFinished = metadataCache[key]?.finished === true;
    const appId = Number(key);
    if (Number.isInteger(appId) && appId > 0) {
      if (previousMatch !== nextMatch) notifyMetadataMatchChanged(appId);
      if (previousFinished !== nextFinished) notifyMetadataFinishedChanged(appId);
    }
  }
};

const compatibilityRevisionListeners = runtime.revisionListeners;
const metadataMatchRevisionListeners = runtime.matchRevisionListeners;
const metadataFinishedRevisionListeners = runtime.finishedRevisionListeners;

export const compatibilityRevisionSnapshot = () =>
  metadataState.compatibilityRevision;

export const compatibilityDefaultSnapshot = () => metadataState.compatibilityDefault;

export const compatibilityDefaultLoadedSnapshot = () => metadataState.compatibilityDefaultLoaded;

export const compatibilityDefaultScopeSnapshot = () => metadataState.compatibilityDefaultScope;

export const compatibilityStatusShownSnapshot = () => metadataState.compatibilityStatusShown;

export const compatibilityLifecycleSnapshot = () =>
  metadataState.compatibilityLifecycleGeneration;

export const isCompatibilityLifecycleCurrent = (generation: number) =>
  generation === metadataState.compatibilityLifecycleGeneration;

export const subscribeCompatibilityRevision = (listener: () => void): Unpatch => {
  compatibilityRevisionListeners.add(listener);
  return () => {
    compatibilityRevisionListeners.delete(listener);
  };
};

export const notifyCompatibilityRevision = () => {
  const revision = ++metadataState.compatibilityRevision;
  compatibilityRevisionListeners.forEach((listener) => {
    try {
      listener();
    } catch {
      // One failed card update must not block other compatibility indicators.
    }
  });
  return revision;
};

/**
 * Trademark, registered, and copyright marks appear in official Steam store
 * names but not in persisted metadata titles, which are already stripped.
 * Every title comparison must erase them, so `cleanTitle` and
 * `normalizedTabText` share this one definition instead of drifting apart.
 */
const TRADEMARK_MARKS = /[\u2122\u00ae\u00a9]/g;

export const cleanTitle = (value: string) =>
  String(value || "")
    .replace(TRADEMARK_MARKS, "")
    .replace(/\s+/g, " ")
    .trim();

export const isNonSteamAppWithoutPatchedMethod = (overview: any): boolean => {
  if (!overview) return false;
  if (Number(overview?.app_type) === NON_STEAM_APP_TYPE) return true;
  try {
    if (overview?.BIsShortcut?.()) return true;
  } catch (_error) {
    return false;
  }
  const appId = Number(overview?.appid);
  return Number.isFinite(appId) && !!metadataCache[String(appId)];
};

let cachedRouteParts: Array<string | undefined> | null = null;
let cachedRouteString = "";

export const currentRoutePath = () => {
  const internals = steamInternals() as SteamInternals & { DFL?: { Router?: SteamInternals["Router"] } };
  const steamRouter = internals.Router ?? internals.DFL?.Router;
  const location = steamRouter?.WindowStore?.GamepadUIMainWindowInstance?.m_history?.location;
  const windowLocation = steamInternals().window as {
    pathname?: string;
    search?: string;
    hash?: string;
    href?: string;
    location?: { pathname?: string; search?: string; hash?: string; href?: string };
  } | undefined;
  const browserLocation = windowLocation?.location;
  const p0 = location?.pathname;
  const p1 = location?.search;
  const p2 = location?.hash;
  const p3 = windowLocation?.pathname;
  const p4 = windowLocation?.search;
  const p5 = windowLocation?.hash;
  const p6 = windowLocation?.href;
  const p7 = browserLocation?.pathname;
  const p8 = browserLocation?.search;
  const p9 = browserLocation?.hash;
  const p10 = browserLocation?.href;
  if (
    cachedRouteParts &&
    cachedRouteParts[0] === p0 &&
    cachedRouteParts[1] === p1 &&
    cachedRouteParts[2] === p2 &&
    cachedRouteParts[3] === p3 &&
    cachedRouteParts[4] === p4 &&
    cachedRouteParts[5] === p5 &&
    cachedRouteParts[6] === p6 &&
    cachedRouteParts[7] === p7 &&
    cachedRouteParts[8] === p8 &&
    cachedRouteParts[9] === p9 &&
    cachedRouteParts[10] === p10
  ) {
    return cachedRouteString;
  }
  cachedRouteParts = [p0, p1, p2, p3, p4, p5, p6, p7, p8, p9, p10];
  let joined = "";
  for (let i = 0; i < 11; i += 1) {
    const part = cachedRouteParts[i];
    if (part) joined = joined ? `${joined} ${part}` : part;
  }
  cachedRouteString = joined;
  return joined;
};

export const isNonSteamApp = (overview: any): boolean => {
  if (isNonSteamAppWithoutPatchedMethod(overview)) return true;
  try {
    if (overview?.BIsModOrShortcut?.()) return true;
  } catch (_error) {
    return false;
  }
  return false;
};

/**
 * Require Steam's native shortcut identity for operations that write back to
 * an overview. Cached metadata alone must never make an official app eligible.
 */
export const isNativeNonSteamShortcut = (overview: any): boolean => {
  if (!isNonSteamApp(overview)) return false;
  if (Number(overview?.app_type) === NON_STEAM_APP_TYPE) return true;
  try {
    return overview?.BIsShortcut?.() === true;
  } catch (_error) {
    return false;
  }
};

/**
 * True for native Steam games (Game, Demo, Beta) — never shortcuts, Tools/Proton,
 * Soundtracks, Videos, or Applications.
 */
export const isNativeSteamGame = (overview: any): boolean => {
  if (!overview || isNativeNonSteamShortcut(overview)) return false;
  const appId = Number(overview?.appid);
  if (!isNativeSteamAppId(appId)) return false;
  const appType = Number(overview?.app_type);
  return Number.isInteger(appType) && (appType & NATIVE_STEAM_GAME_APP_TYPE_MASK) !== 0;
};

export const getOverview = (appId: number): SteamOverview | null => {
  try {
    return appStore?.GetAppOverviewByAppID?.(appId) ?? null;
  } catch (_error) {
    return null;
  }
};

/** Steam's own icon URL for an app; null until a shortcut's icon data has loaded. */
export const getAppIconUrl = (appId: number): string | null => {
  try {
    const overview = getOverview(appId);
    return (overview && appStore?.GetIconURLForApp?.(overview)) || null;
  } catch {
    return null;
  }
};

/**
 * Resolve an overview by its own AppID without passing through plugin patches.
 * This is required for writes: GetAppOverviewByAppID intentionally aliases a
 * matched Steam AppID to its shortcut on the rich-details path.
 */
export const getNativeOverview = (appId: number): SteamOverview | null => {
  const nativeAppId = Number(appId);
  if (!Number.isFinite(nativeAppId) || nativeAppId <= 0) return null;
  try {
    const store = appStore as SteamInternals["appStore"] & { m_mapApps?: Map<number, SteamOverview> };
    if (typeof store?.m_mapApps?.get === "function") {
      return store.m_mapApps.get(nativeAppId) ?? null;
    }
    const allApps = store?.allApps;
    const entries = Array.isArray(allApps)
      ? allApps
      : allApps && typeof allApps === "object"
        ? Object.values(allApps)
        : [];
    return entries.find((overview) => Number(overview?.appid) === nativeAppId) ?? null;
  } catch (_error) {
    return null;
  }
};

export const steamAppIdForApp = (appId: number): number =>
  Number(metadataCache[String(appId)]?.steam_appid) || 0;


type SteamLinkTarget = {
  kind: "store" | "community";
  appId: number;
  replace: (mappedAppId: number) => string;
};

type SteamLinkRewrite = {
  url: string;
  rewrote: boolean;
  fromAppId?: number;
  toAppId?: number;
};

export const safeDecodeURIComponent = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch (_error) {
    return value;
  }
};

const steamWebLinkTarget = (url: string): SteamLinkTarget | null => {
  const match =
    url.match(/(?:https?:\/\/)?store\.steampowered\.com\/app\/(\d+)/i) ||
    url.match(/(?:https?:\/\/)?steamcommunity\.com\/app\/(\d+)/i);
  const queryMatch =
    match ||
    url.match(/(?:https?:\/\/)?(?:store\.steampowered\.com|steamcommunity\.com)\/[^?#]*\?(?:[^#&]*&)*appid=(\d+)/i);
  if (!queryMatch?.[1]) return null;
  const appId = Number(queryMatch[1]);
  if (!Number.isFinite(appId) || appId <= 0) return null;
  const kind = /steamcommunity\.com/i.test(queryMatch[0]) ? "community" : "store";
  const idIndex = queryMatch.index === undefined ? -1 : queryMatch.index + queryMatch[0].lastIndexOf(queryMatch[1]);
  if (idIndex < 0) return null;
  return {
    kind,
    appId,
    replace: (mappedAppId: number) =>
      `${url.slice(0, idIndex)}${mappedAppId}${url.slice(idIndex + queryMatch[1].length)}`,
  };
};

const steamProtocolLinkTarget = (url: string): SteamLinkTarget | null => {
  const storeMatch =
    url.match(/^steam:\/\/store\/(\d+)/i) ||
    url.match(/^steam:\/\/url\/StoreAppPage\/(\d+)/i);
  if (storeMatch?.[1]) {
    const appId = Number(storeMatch[1]);
    const idIndex = storeMatch.index === undefined ? -1 : storeMatch.index + storeMatch[0].lastIndexOf(storeMatch[1]);
    if (Number.isFinite(appId) && appId > 0 && idIndex >= 0) {
      return {
        kind: "store",
        appId,
        replace: (mappedAppId: number) =>
          `${url.slice(0, idIndex)}${mappedAppId}${url.slice(idIndex + storeMatch[1].length)}`,
      };
    }
  }

  const openUrlMatch = url.match(/^steam:\/\/openurl\/(.+)$/i);
  if (!openUrlMatch?.[1]) return null;
  const rawTarget = openUrlMatch[1];
  const decodedTarget = safeDecodeURIComponent(rawTarget);
  const nested = steamWebLinkTarget(decodedTarget) || steamWebLinkTarget(rawTarget);
  if (!nested) return null;
  return {
    kind: nested.kind,
    appId: nested.appId,
    replace: (mappedAppId: number) => `steam://openurl/${nested.replace(mappedAppId)}`,
  };
};

export const steamLinkTarget = (url: string): SteamLinkTarget | null => {
  try {
    const rawUrl = String(url || "");
    return steamProtocolLinkTarget(rawUrl) || steamWebLinkTarget(rawUrl);
  } catch (_error) {
    return null;
  }
};

export const rewriteSteamLinkToMatchedApp = (url: string): SteamLinkRewrite => {
  try {
    const rawUrl = String(url || "");
    const target = steamLinkTarget(rawUrl);
    if (!target) return { url: rawUrl, rewrote: false };
    const mapped = steamAppIdForApp(target.appId);
    if (mapped > 0 && mapped !== target.appId) {
      return {
        url: target.replace(mapped),
        rewrote: true,
        fromAppId: target.appId,
        toAppId: mapped,
      };
    }
    return { url: rawUrl, rewrote: false };
  } catch (_error) {
    return { url: String(url || ""), rewrote: false };
  }
};

export const rewriteSteamwebNavState = (state: any): { state: any; rewrote: boolean } => {
  try {
    if (!state || typeof state !== "object") return { state, rewrote: false };

    let clone: any;
    try {
      clone = structuredClone(state);
    } catch (_error) {
      return { state, rewrote: false };
    }

    let rewrote = false;
    const seen = new WeakSet<object>();
    const walk = (value: any, depth: number) => {
      if (!value || typeof value !== "object" || depth < 0) return;
      if (seen.has(value)) return;
      seen.add(value);

      const keys: Iterable<any> = Array.isArray(value) ? value.keys() : Object.keys(value);
      for (const key of keys) {
        const item = value[key];
        if (typeof item === "string") {
          const rewritten = rewriteSteamLinkToMatchedApp(item);
          if (rewritten.rewrote) {
            value[key] = rewritten.url;
            rewrote = true;
          }
          continue;
        }
        if (item && typeof item === "object") {
          walk(item, depth - 1);
        }
      }
    };

    walk(clone, 6);
    return { state: clone, rewrote };
  } catch (_error) {
    return { state, rewrote: false };
  }
};

export const appName = (appId: number): string => {
  const overview = getOverview(appId);
  return cleanTitle(
    overview?.display_name ||
      overview?.localized_name ||
      overview?.name ||
      `App ${appId}`
  );
};

export const DECKY_NATIVE_ACTIVITY_WINDOW_KEY = "__deckyNativeActivityCache";
export const DECKY_NATIVE_PARTNER_EVENTS_WINDOW_KEY = "__deckyNativePartnerEvents";
export const DECKY_NATIVE_PARTNER_STORE_WINDOW_KEY = "__deckyNativePartnerEventStore";

export const deckyNativeActivityCache = () => {
  const host = steamInternals();
  if (!host[DECKY_NATIVE_ACTIVITY_WINDOW_KEY]) host[DECKY_NATIVE_ACTIVITY_WINDOW_KEY] = new Map<number, unknown>();
  return host[DECKY_NATIVE_ACTIVITY_WINDOW_KEY] as Map<number, unknown>;
};

export const deckyNativePartnerEventCache = () => {
  const host = steamInternals();
  if (!host[DECKY_NATIVE_PARTNER_EVENTS_WINDOW_KEY]) host[DECKY_NATIVE_PARTNER_EVENTS_WINDOW_KEY] = new Map<string, NativePartnerEvent>();
  return host[DECKY_NATIVE_PARTNER_EVENTS_WINDOW_KEY] as Map<string, NativePartnerEvent>;
};

export const deckyNativePartnerEventStore = () => steamInternals()[DECKY_NATIVE_PARTNER_STORE_WINDOW_KEY] || null;

export const activityAppIdFromUrl = (url: string) => {
  const decoded = safeDecodeURIComponent(String(url || ""));
  const patterns = [
    /library\/(?:appactivityfeed|appactivity|activityfeed|activity|appnews|appupdates)\/(\d+)/i,
    /(?:appactivityfeed|appactivity|activityfeed|activity|appnews|appupdates)[^?]*[?&](?:appid|app_id|appId)=(\d+)/i,
    /(?:appid|app_id|appId)=(\d+).*?(?:appactivity|activity|appnews|appupdates)/i,
  ];
  for (const pattern of patterns) {
    const match = decoded.match(pattern);
    if (match) return Number(match[1]);
  }
  return 0;
};


export const gameDetailAppIdFromPath = (path: string) => {
  const decoded = safeDecodeURIComponent(String(path || ""));
  const patterns = [
    /\/library\/(?:app|details|[^/]+\/app)\/(\d+)(?:[/?#\s].*)?/i,
    /(?:^|[?#&\s])appid=(\d+)/i,
    /(?:^|[?#&\s])app_id=(\d+)/i,
    /\bapp\/(\d+)\b/i,
  ];
  for (const pattern of patterns) {
    const match = decoded.match(pattern);
    if (match) return Number(match[1] || 0);
  }
  return 0;
};

/**
 * True only when a joined Steam route context identifies this exact app's
 * Library detail page.  `currentRoutePath` joins pathname, search, hash, and
 * href tokens, while `gameDetailAppIdFromPath` deliberately accepts broader
 * discovery hints.  Identity spoofing needs this stricter boundary: a query,
 * a sidebar item, or a different app must not turn a shortcut into a native
 * app for unrelated Steam consumers.
 */
export const isCurrentGameDetailRoute = (routeContext: string, appId: number): boolean => {
  if (!Number.isSafeInteger(appId) || appId <= 0) return false;
  const tokens = String(routeContext || "").trim().split(/\s+/);

  // `currentRoutePath` currently contributes at most eleven values. Keep this
  // hot-path parser bounded even if a malformed host object appends noise.
  // Every authoritative route token must agree. A stale detail path must not
  // override a current Home, controller, or other-app path during navigation.
  let foundCurrentDetail = false;
  for (let index = 0; index < Math.min(tokens.length, 12); index += 1) {
    const token = tokens[index];
    if (!token) continue;
    let pathname = token;
    try {
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(token)) pathname = new URL(token).pathname;
      else if (!token.startsWith("/")) continue;
      pathname = decodeURIComponent(pathname).split(/[?#]/, 1)[0];
    } catch (_error) {
      continue;
    }

    if (
      /^\/(?:routes\/)?(?:library\/home|controllerconfig)(?:\/|$)/i.test(pathname) ||
      /^\/(?:routes\/)?library\/collections(?:\/|$)/i.test(pathname) ||
      /^\/(?:routes\/)?app\/\d+\/controllerconfigurator(?:\/|$)/i.test(pathname)
    ) {
      return false;
    }

    const match = pathname.match(
      /^\/(?:routes\/)?library\/(?:(?:app|details)\/(\d+)|[^/?#\s]+\/app\/(\d+))(?:\/[^?#\s]*)?$/i
    );
    if (!match) return false;
    const routeAppId = Number(match[1] || match[2]);
    if (!Number.isSafeInteger(routeAppId) || routeAppId !== appId) return false;
    foundCurrentDetail = true;
  }
  return foundCurrentDetail;
};

/**
 * The metadata editor is a separate route, but Steam keeps the selected
 * game's Game Info tree mounted beneath it. For that exact app only, render
 * identity must stay matched while the editor saves a changed packed value.
 * This is intentionally separate from Game Info deferral: entering the editor
 * still releases any held compatibility update.
 */
export const isCurrentMetadataEditorRoute = (routeContext: string, appId: number): boolean => {
  if (!Number.isSafeInteger(appId) || appId <= 0) return false;
  const tokens = String(routeContext || "").trim().split(/\s+/);
  let foundCurrentEditor = false;
  for (let index = 0; index < Math.min(tokens.length, 12); index += 1) {
    const token = tokens[index];
    if (!token) continue;
    let pathname = token;
    try {
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(token)) pathname = new URL(token).pathname;
      else if (!token.startsWith("/")) continue;
      pathname = decodeURIComponent(pathname).split(/[?#]/, 1)[0];
    } catch (_error) {
      continue;
    }

    const match = pathname.match(/^\/(?:routes\/)?decky-metadata\/(\d+)\/?$/i);
    if (!match) return false;
    const routeAppId = Number(match[1]);
    if (!Number.isSafeInteger(routeAppId) || routeAppId !== appId) return false;
    foundCurrentEditor = true;
  }
  return foundCurrentEditor;
};

/**
 * Render identity has one more valid route than compatibility deferral. The
 * exact plugin editor is part of its selected app's still-mounted detail tree;
 * ordinary Game Info protection remains limited to `isCurrentGameInfoRoute`.
 */
export const isCurrentMatchedRenderRoute = (routeContext: string, appId: number): boolean => {
  // One page render asks this many times for the same app and route.
  if (matchedRenderRoute?.routeContext !== routeContext || matchedRenderRoute.appId !== appId) {
    matchedRenderRoute = {
      routeContext,
      appId,
      matched: isCurrentGameDetailRoute(routeContext, appId) || isCurrentMetadataEditorRoute(routeContext, appId),
    };
  }
  return matchedRenderRoute.matched;
};
let matchedRenderRoute: { routeContext: string; appId: number; matched: boolean } | undefined;

/**
 * True only for the exact Game Info tab of this app. Other detail tabs share
 * the app route, but leaving Game Info must release a held compatibility
 * update instead of treating the whole app page as protected.
 */
export const isCurrentGameInfoRoute = (routeContext: string, appId: number): boolean => {
  if (!isCurrentGameDetailRoute(routeContext, appId)) return false;
  return String(routeContext || "").split(/\s+/).some((token) =>
    /(?:\/tab\/|[?&#](?:tab|section)=)gameinfo(?:[/?#&\s]|$)/i.test(token)
  );
};

/**
 * A history listener can confirm an exact Game Info return before Steam's
 * window and browser route tokens leave the metadata editor.  Let that short
 * re-entry shield cover only this app and only when the current tokens contain
 * no explicit destination that conflicts with it.  Generic route templates
 * and a shield for another app cannot recover a stale route.
 */
export const canRecoverStaleGameDetailRoute = (routeContext: string, appId: number): boolean => {
  const shield = metadataState.routeShield;
  if (!shield || shield.appId !== appId) return false;
  if (!isCurrentGameDetailRoute(shield.path, appId)) return false;

  for (const token of String(routeContext || "").trim().split(/\s+/)) {
    if (!token) continue;
    let pathname = token;
    try {
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(token)) pathname = new URL(token).pathname;
      else if (!token.startsWith("/")) continue;
      pathname = decodeURIComponent(pathname).split(/[?#]/, 1)[0];
    } catch (_error) {
      continue;
    }

    if (
      /^\/(?:routes\/)?(?:library\/home|controllerconfig)(?:\/|$)/i.test(pathname) ||
      /^\/(?:routes\/)?library\/collections(?:\/|$)/i.test(pathname) ||
      /^\/(?:routes\/)?app\/\d+\/controllerconfigurator(?:\/|$)/i.test(pathname)
    ) {
      return false;
    }

    const routeAppId = gameDetailAppIdFromPath(pathname);
    if (routeAppId && routeAppId !== appId) return false;
  }
  return true;
};

const appIdFromDom = () => {
  const attributes = ["href", "data-appid", "data-app-id", "data-appid64", "data-ds-appid", "aria-label", "title"];
  const candidates = deepQuerySelectorAll("a, button, [role='button'], [role='tab'], [data-appid], [data-app-id], [data-ds-appid]");
  for (const element of candidates) {
    if (!visibleElement(element)) continue;
    for (const attribute of attributes) {
      const value = (element as HTMLElement).getAttribute(attribute) || "";
      const appId = gameDetailAppIdFromPath(value);
      if (appId) return appId;
    }
  }
  return 0;
};


const appIdFromVisibleMetadataTitle = () => {
  try {
    const pageText = normalizedTabText(document.body?.textContent || "");
    if (!pageText || !metadataCache) return 0;
    const candidates = Object.entries(metadataCache)
      .map(([key, metadata]) => {
        const appId = Number(key);
        const title = normalizedTabText(metadata?.title || appName(appId));
        return { appId, title };
      })
      .filter((candidate) => candidate.appId && candidate.title && candidate.title.length >= 3)
      .sort((a, b) => b.title.length - a.title.length);
    for (const candidate of candidates) {
      if (pageText.includes(candidate.title)) return candidate.appId;
    }
  } catch (_error) {
    // Best-effort fallback only.
  }
  return 0;
};

export const currentGameDetailAppId = () => {
  const routeAppId = gameDetailAppIdFromPath(currentRoutePath());
  if (routeAppId) return routeAppId;
  if (metadataState.lastObservedGameDetailAppId) return metadataState.lastObservedGameDetailAppId;
  const titleAppId = appIdFromVisibleMetadataTitle();
  if (titleAppId) return titleAppId;
  const domAppId = appIdFromDom();
  if (domAppId && (metadataCache[String(domAppId)] || isNonSteamAppWithoutPatchedMethod(getOverview(domAppId)))) return domAppId;
  return domAppId || 0;
};

export const visibleElement = (element: Element | null): element is HTMLElement => {
  if (!(element instanceof HTMLElement)) return false;
  const rect = element.getBoundingClientRect();
  if (rect.width < 2 || rect.height < 2) return false;
  const style = window.getComputedStyle(element);
  return style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity || 1) > 0;
};

export const deepQuerySelectorAll = (selector: string, root: Document | ShadowRoot | Element = document): Element[] => {
  const results: Element[] = [];
  const seen = new Set<Element>();
  const visit = (scope: Document | ShadowRoot | Element) => {
    let elements: Element[] = [];
    try {
      elements = Array.from((scope as any).querySelectorAll?.(selector) || []);
    } catch (_error) {
      elements = [];
    }
    elements.forEach((element) => {
      if (!seen.has(element)) {
        seen.add(element);
        results.push(element);
      }
      const shadowRoot = (element as HTMLElement).shadowRoot;
      if (shadowRoot) visit(shadowRoot);
    });
  };
  visit(root);
  return results;
};

export const normalizedTabText = (value: string) =>
  String(value || "")
    .replace(TRADEMARK_MARKS, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLocaleLowerCase();

export const patchMethod = (
  target: any,
  methodName: string,
  replacement: (thisValue: any, original: (...args: any[]) => any, args: any[]) => any
): Unpatch => {
  if (typeof target?.[methodName] !== "function") return () => undefined;
  const original = target[methodName];
  let active = true;
  const patched = function patchedMethod(...args: any[]) {
    const boundOriginal = original.bind(this);
    if (!active) return boundOriginal(...args);
    try {
      return replacement(this, boundOriginal, args);
    } catch {
      // A patch replacement must never break the Steam method it wraps.
      try {
        return boundOriginal(...args);
      } catch {
        return undefined;
      }
    }
  };
  target[methodName] = patched;
  return () => {
    if (target[methodName] === patched) target[methodName] = original;
    else active = false;
  };
};

export const safeAfterPatch = (
  target: any,
  methodName: string,
  handler: (args: any[], ret: any) => any
) => {
  let active = true;
  const patch = afterPatch(target, methodName, function patchedAfter(this: any, args: any[], ret: any) {
    if (!active) return ret;
    try {
      return handler.call(this, args, ret);
    } catch (_error) {
      // An afterPatch handler must never break the Steam method it augments.
      return ret;
    }
  });
  const unpatch = patch.unpatch;
  patch.unpatch = () => {
    active = false;
    try {
      unpatch();
    } catch (_error) {
      // Another plugin's wrapper hides Decky's patch chain; the handler is already off.
    }
  };
  return patch;
};

type RouteRenderTarget = { renderFunc?: unknown };
type RouteRenderPatch = { object: unknown; original: unknown; patchedFunction: unknown; unpatch: Unpatch };

const routeRenderPatchInChain = (renderFunc: unknown, targetPatch: unknown) => {
  try {
    let current = renderFunc;
    while (typeof current === "function") {
      if (current === targetPatch) return true;
      const patch = Reflect.get(current, "__deckyPatch");
      if (!patch || typeof patch !== "object") return false;
      current = Reflect.get(patch, "original");
    }
  } catch {
    return false;
  }
  return false;
};

export const createRouteRenderPatcher = <Args extends unknown[], Rendered>(
  handler: (args: Args, rendered: Rendered) => Rendered,
) => {
  let renderTarget: RouteRenderTarget | undefined;
  let renderPatch: RouteRenderPatch | undefined;

  const release = () => {
    const patch = renderPatch;
    renderPatch = undefined;
    renderTarget = undefined;
    try {
      patch?.unpatch();
    } catch {
      // A foreign non-Decky wrapper does not expose the inner patch chain.
    }
  };

  return {
    patch: (target?: RouteRenderTarget | null) => {
      if (typeof target?.renderFunc !== "function") {
        release();
        return;
      }
      if (target === renderTarget) return;
      if (renderPatch && routeRenderPatchInChain(target.renderFunc, renderPatch.patchedFunction)) {
        renderPatch.object = target;
        renderTarget = target;
        return;
      }
      if (renderPatch && target.renderFunc === renderPatch.original) {
        renderPatch.object = target;
        target.renderFunc = renderPatch.patchedFunction;
        renderTarget = target;
        return;
      }
      release();
      let installed: RouteRenderPatch;
      installed = safeAfterPatch(target, "renderFunc", (args: Args, rendered: Rendered) =>
        installed === renderPatch ? handler(args, rendered) : rendered,
      );
      renderPatch = installed;
      renderTarget = target;
    },
    release,
  };
};

export const overviewFromReactTree = (tree: any): any | null => {
  try {
    const holder = findInReactTree(tree, (node: any) => {
      const overview = node?.props?.overview || node?.overview;
      return overview?.appid ? true : undefined;
    });
    return holder?.props?.overview || holder?.overview || null;
  } catch (_error) {
    return null;
  }
};

export const appIdFromReactTree = (tree: any) => {
  const overview = overviewFromReactTree(tree);
  const appId = Number(overview?.appid || 0);
  return Number.isFinite(appId) ? appId : 0;
};


export const historyPathFromArgs = (args: any[]) => {
  const first = args?.[0];
  if (typeof first === "string") return first;
  if (first && typeof first === "object") {
    return String(first.pathname || first.path || first.href || first.url || "");
  }
  return "";
};

export const historyStateFromArgs = (args: any[]) => {
  const first = args?.[0];
  const second = args?.[1];
  // React Router / Steam history may call push(path, { state }), push(path, state),
  // push({ pathname, state }), replace(location, state), or the raw browser
  // history API with the state as first argument. The previous build only handled
  // the direct state shapes, so Steam's Navigator.App(appid, { gidPartnerEvent })
  // slipped through as args[1].state and kept polluting the back stack.
  if (first && typeof first === "object") {
    if (first.state?.event_to_show) return first.state;
    if (first.event_to_show) return first;
    if ("state" in first && first.state) return first.state;
  }
  if (second && typeof second === "object") {
    if (second.state?.event_to_show) return second.state;
    if (second.event_to_show) return second;
    if ("state" in second && second.state) return second.state;
  }
  return second;
};

// The hit budget is only a runaway backstop; the 2000 ms TTL is the real expiry required by launch flows.
const ROUTE_SHIELD_MAX_HITS = 64;
const ROUTE_SHIELD_TTL_MS = 2000;

let shieldSeq = 0;
export const armRouteShield = (appId: number, path: string, trigger: string) => {
  if (appId <= 0) return;
  shieldSeq += 1;
  metadataState.routeShield = {
    appId,
    path,
    trigger,
    armedAt: Date.now(),
    remaining: ROUTE_SHIELD_MAX_HITS,
    seqId: shieldSeq,
  };
};

export const consumeRouteShield = (appId: number): boolean => {
  const shield = metadataState.routeShield;
  if (!shield) return false;
  if (shield.appId !== appId) return false;
  const age = Date.now() - shield.armedAt;
  if (age > ROUTE_SHIELD_TTL_MS || shield.remaining <= 0) {
    metadataState.routeShield = null; // Stale or exhausted
    return false;
  }
  shield.remaining -= 1;
  return true;
};

export const clearRouteShield = () => {
  metadataState.routeShield = null;
};
