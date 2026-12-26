import { findModuleChild } from "@decky/ui";
import { findSteamVar } from "./steamUiModules";
import {
  autoFetchMetadata,
  fetchMetadata,
  frontendLog,
  getMetadataIfChanged,
  getCompatibilityDefault,
  getCompatibilityDefaultScope,
  getCompatibilityStatusShown,
  getMetadata,
  saveMetadataIfUnchanged,
} from "../backend";
import { clearDeckyNativeActivityForApp, fullMetadataForApp } from "./activity";
import { decideBIsModOrShortcut } from "./spoofDecision";
import { withInCallTruth } from "./inCallTruth";
import { setFieldChangeTrace, writeTraced } from "./fieldChangeTrace";
import { hasMatchedSteamAppId, matchedSteamAppId, reassertMatchedAppData } from "./detailsReassert";
import { nativeReleaseDate } from "./releaseDate";
import { refreshNativeReleaseDateView } from "./releaseDateView";
import { CompatibilityDefaultScope, DeckCompatibilityCategory, MetadataData, SteamOsCompatibilityCategory, SteamOverview } from "../types";
import * as log from "../log";
import {
  applyPlaytimeToDetails,
  applyPlaytimeToOverview,
  clearPlaytimeSnapshots,
  getPlaytimeOverviewAppIds,
  restorePlaytimeDetails,
  restorePlaytimeOverview,
} from "../playtime/overviewBridge";
import { getPlaytimeOverviewProvider, subscribePlaytimeOverview } from "../playtime/overviewProvider";
import {
  NON_STEAM_APP_TYPE,
  type DeferredCompatibilityUpdate,
  Unpatch,
  appName,
  canRecoverStaleGameDetailRoute,
  cleanTitle,
  currentRoutePath,
  gameDetailAppIdFromPath,
  getNativeOverview,
  getOverview,
  isCompatibilityLifecycleCurrent,
  isCurrentMatchedRenderRoute,
  isCurrentGameInfoRoute,
  isNonSteamApp,
  isNativeNonSteamShortcut,
  isNativeSteamGame,
  isNonSteamAppWithoutPatchedMethod,
  metadataCache,
  replaceMetadataCacheEntries,
  setMetadataCacheEntry,
  notifyCompatibilityRevision,
  patchMethod,
  safeAfterPatch,
  consumeRouteShield,
  metadataState,
} from "./core";

declare const appStore: any;
declare const appDetailsStore: any;
declare const appDetailsCache: any;

let bypassTraceEnabled = false;
const bypassArmTraceAt: Record<string, number> = {};

const bIsModTraceAt: Record<string, number> = {};
const traceBIsModDecision = (
  appId: number,
  path: string,
  originalRet: any,
  finalRet: boolean,
  reason: string,
  shieldState: any,
  bypassCounterBefore: number,
  bypassCounterAfter: number,
  hasCache: boolean,
  isCurrentMatchedRenderRoute: boolean
) => {
  if (!bypassTraceEnabled) return;
  // Steam asks this for every app in the library; each line is a backend call. Only a changed
  // answer or the open game page helps debugging (2,600 matched games otherwise flood the log, #129).
  if (finalRet === Boolean(originalRet) && gameDetailAppIdFromPath(path) !== appId) return;
  const now = Date.now();
  const key = `${appId}-${reason}`;
  if (now - (bIsModTraceAt[key] || 0) < 1000) return;
  bIsModTraceAt[key] = now;
  void frontendLog("trace", "BIsModOrShortcut decision", {
    appId,
    path,
    originalRet,
    finalRet,
    reason,
    shieldState,
    bypassCounterBefore,
    bypassCounterAfter,
    hasCache,
    isCurrentMatchedRenderRoute,
  }).catch(() => undefined);
};


const fieldChangeTraces = new Map<string, { at: number; changes: number }>();

const fieldTraceValue = (value: unknown): string =>
  Array.isArray(value) ? `[${value.length} items]`
    : value !== null && typeof value === "object" ? "[object]"
      : String(value).slice(0, 60);

/**
 * Name each field this plugin changes on the open game page. `changes` counts writes since
 * the last line for that field, so a page that redraws without end shows a high count (issue #134).
 */
const traceFieldChange = (appId: number, field: string, previous: unknown, next: unknown, result: unknown) => {
  if (gameDetailAppIdFromPath(currentRoutePath()) !== appId) return;
  const key = `${appId}-${field}`;
  const last = fieldChangeTraces.get(key) ?? { at: 0, changes: 0 };
  fieldChangeTraces.set(key, last);
  last.changes += 1;
  const now = Date.now();
  if (now - last.at < 1000) return;
  void frontendLog("trace", "steam field changed", {
    appId,
    field,
    previous: fieldTraceValue(previous),
    next: fieldTraceValue(next),
    result: fieldTraceValue(result),
    changes: last.changes,
  }).catch(() => undefined);
  last.at = now;
  last.changes = 0;
};

export const setBypassTraceEnabled = (enabled: boolean) => {
  bypassTraceEnabled = !!enabled;
  setFieldChangeTrace(bypassTraceEnabled ? traceFieldChange : null);
  if (!bypassTraceEnabled) {
    Object.keys(bypassArmTraceAt).forEach((key) => delete bypassArmTraceAt[key]);
    Object.keys(bIsModTraceAt).forEach((key) => delete bIsModTraceAt[key]);
    fieldChangeTraces.clear();
  }
};

export const isBypassTraceEnabled = () => bypassTraceEnabled;

const traceBypassArm = (source: "GetPerClientData" | "BHasRecentlyLaunched") => {
  if (!bypassTraceEnabled) return;
  const now = Date.now();
  if (now - (bypassArmTraceAt[source] || 0) < 1000) return;
  bypassArmTraceAt[source] = now;
  void frontendLog("trace", "bypass armed", { source }).catch(() => undefined);
};

const traceBypassTruthWindowHit = (appId: number, bypassCounter: number) => {
  if (!bypassTraceEnabled) return;
  if (!Number.isFinite(appId) || !metadataCache[String(appId)]) return;
  const routeAppId = gameDetailAppIdFromPath(currentRoutePath());
  if (routeAppId !== appId) return;
  void frontendLog("trace", "bypass truth window hit", { appId, bypassCounter }).catch(() => undefined);
};

const shortcutAppIdForSteamAppId = (steamAppId: number): number | null => {
  if (!Number.isFinite(steamAppId) || steamAppId <= 0) return null;
  for (const [shortcutAppIdText, metadata] of Object.entries(metadataCache)) {
    const shortcutAppId = Number(shortcutAppIdText);
    const metadataSteamAppId = matchedSteamAppId(metadata);
    if (
      Number.isFinite(shortcutAppId) &&
      shortcutAppId > 0 &&
      metadataSteamAppId === steamAppId
    ) {
      return shortcutAppId;
    }
  }
  return null;
};

const ensureDetailsOverviewSafeFields = (appId: number) => {
  try {
    const appData = appDetailsStore?.GetAppData?.(appId);
    const details = appData?.details;
    const overview = getOverview(appId);
    if (!details || !isNonSteamApp(overview)) return;

    const detailsAppId = Number(details.unAppID ?? details.appid ?? details.nAppID ?? 0);
    const detailsOverview = Number.isFinite(detailsAppId) && detailsAppId > 0 ? getOverview(detailsAppId) : null;

    // Steam's play bar calls GetAppOverviewByAppID(details.unAppID).BIsApplicationOrTool().
    // For non-Steam games that have been enriched with official Steam data, the first
    // page render can temporarily expose a details object whose unAppID points nowhere
    // in the local library. Keep it tied to the actual shortcut AppID so SteamUI never
    // dereferences a null overview during the first open.
    if (!detailsOverview) {
      writeTraced(appId, details, "unAppID", appId);
    }

    // Some SteamUI reactions iterate these arrays while details are still being
    // bootstrapped. Non-Steam shortcut details can miss them on first render.
    if (!Array.isArray(details.vecDLC)) writeTraced(appId, details, "vecDLC", []);
    if (!Array.isArray(details.vecChildConfigApps)) writeTraced(appId, details, "vecChildConfigApps", []);
    if (!Array.isArray(details.vecScreenShots)) writeTraced(appId, details, "vecScreenShots", []);

    if (details.appid == null) writeTraced(appId, details, "appid", appId);
    if (details.nAppID == null) writeTraced(appId, details, "nAppID", appId);
  } catch (_error) {
    // Best-effort guard only; never block Steam's native bootstrap.
  }
};


const isCompatibilityCategory = (value: unknown): value is DeckCompatibilityCategory =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 3;

const isSteamOsCompatibilityCategory = (value: unknown): value is SteamOsCompatibilityCategory =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 2;

type CompatibilityMetadata = Pick<
  MetadataData,
  | "deck_compat_override"
  | "deck_compat_category"
  | "steam_appid"
  | "steamos_compat_category"
  | "steam_machine_compat_category"
  | "steam_frame_compat_category"
>;

/** Whether this record inherits a numeric global default for the selected scope. */
export const isCompatibilityDefaultEligible = (
  metadata: Pick<MetadataData, "steam_appid"> | undefined,
  scope: CompatibilityDefaultScope,
): boolean =>
  scope === "all"
  || (scope === "metadata" && metadata !== undefined)
  || (scope === "steam" && hasMatchedSteamAppId(metadata))
  || (scope === "no-steam" && metadata !== undefined && !hasMatchedSteamAppId(metadata));

const resolvedUserCompatibilityCategory = (
  metadata: CompatibilityMetadata | undefined,
  globalDefault: DeckCompatibilityCategory | null,
  scope: CompatibilityDefaultScope,
): DeckCompatibilityCategory | null => {
  if (isCompatibilityCategory(metadata?.deck_compat_override)) {
    return metadata.deck_compat_override;
  }
  if (metadata?.deck_compat_override === "valve") return null;
  if (isCompatibilityCategory(globalDefault) && isCompatibilityDefaultEligible(metadata, scope)) {
    return globalDefault;
  }
  return null;
};

const resolvedCompatibilityCategory = (
  metadata: CompatibilityMetadata | undefined,
  globalDefault: DeckCompatibilityCategory | null,
  scope: CompatibilityDefaultScope,
): { category: DeckCompatibilityCategory; fromValve: boolean } | null => {
  if (!metadataState.compatibilityStatusShown) return null;
  const userChoice = resolvedUserCompatibilityCategory(metadata, globalDefault, scope);
  if (userChoice !== null) return { category: userChoice, fromValve: false };
  if (isCompatibilityCategory(metadata?.deck_compat_category)) {
    return { category: metadata.deck_compat_category, fromValve: true };
  }
  return null;
};

export const effectiveCompatibilityCategory = (
  metadata: CompatibilityMetadata | undefined,
  globalDefault: DeckCompatibilityCategory | null = metadataState.compatibilityDefault,
  scope: CompatibilityDefaultScope = metadataState.compatibilityDefaultScope,
): DeckCompatibilityCategory | null =>
  resolvedCompatibilityCategory(metadata, globalDefault, scope)?.category ?? null;

/**
 * Packed bits 0-9 for the effective policy, else null to keep Steam's value.
 * A hidden status disables the whole policy. A Valve number wins. An
 * explicit null means Valve has no rating, so Steam's own bits stay. A legacy
 * record without the SteamOS key uses the mapped Deck
 * category, but a missing Steam Machine or Frame key keeps Steam's own bits:
 * Valve can rate those devices below Deck, so inferring Deck claims a false
 * Verified. A user choice applies only to the Deck field; SteamOS, Machine and
 * Frame keep their native categories.
 */
const effectiveCompatibilityPacked = (
  metadata: CompatibilityMetadata | undefined,
  globalDefault: DeckCompatibilityCategory | null = metadataState.compatibilityDefault,
  scope: CompatibilityDefaultScope = metadataState.compatibilityDefaultScope,
  baselinePacked = 0,
): number | null => {
  if (!metadataState.compatibilityStatusShown) return null;
  const userChoice = resolvedUserCompatibilityCategory(metadata, globalDefault, scope);
  if (userChoice !== null) {
    return userChoice | (userChoice << 2) | (baselinePacked & 0x3f0);
  }
  const deckCategory = metadata?.deck_compat_category;
  const deck = isCompatibilityCategory(deckCategory) ? deckCategory : null;
  const hasDeviceCategories =
    isSteamOsCompatibilityCategory(metadata?.steamos_compat_category) ||
    isCompatibilityCategory(metadata?.steam_machine_compat_category) ||
    isCompatibilityCategory(metadata?.steam_frame_compat_category);
  if (deck === null && !hasDeviceCategories) return null;
  const deckBits = deck !== null ? deck | (deck << 2) : baselinePacked & 0x0f;
  // SteamOS has no Verified value; Valve maps Deck Playable and Verified to Compatible.
  const legacySteamos = deck !== null ? (deck >= 2 ? 2 : deck) : null;
  const valveBits = (
    value: unknown,
    shift: number,
    valid: (candidate: unknown) => boolean,
  ): number =>
    typeof value === "number" && valid(value)
      ? value << shift
      // Explicit null, an unreadable value or an absent Machine/Frame key:
      // keep Steam's own bits here.
      : baselinePacked & (3 << shift);
  const steamos = metadata?.steamos_compat_category === undefined
    ? legacySteamos === null
      ? baselinePacked & 0x30
      : legacySteamos << 4
    : valveBits(metadata.steamos_compat_category, 4, isSteamOsCompatibilityCategory);
  const machine = valveBits(metadata?.steam_machine_compat_category, 6, isCompatibilityCategory);
  const frame = valveBits(metadata?.steam_frame_compat_category, 8, isCompatibilityCategory);
  return deckBits | steamos | machine | frame;
};

/** True when the effective metadata policy has any Deck or Valve device category to show. */
export const hasEffectiveCompatibilityPolicy = (
  metadata: CompatibilityMetadata | undefined,
  globalDefault: DeckCompatibilityCategory | null = metadataState.compatibilityDefault,
  scope: CompatibilityDefaultScope = metadataState.compatibilityDefaultScope,
): boolean => effectiveCompatibilityPacked(metadata, globalDefault, scope) !== null;

/** Packed compatibility fields live in bits 0-9; Steam owns every higher bit. */
const COMPATIBILITY_BITS_MASK = 0x3ff;

const packedCompatibilityValue = (overview: any): number => {
  const packed = Number(overview?.steam_hw_compat_category_packed);
  return Number.isFinite(packed) ? packed : 0;
};

/** A retiring bundle stored the held visible bits under `heldNibble`. */
type LegacyCompatibilityUpdate = Partial<DeferredCompatibilityUpdate> & { heldNibble?: number };

/**
 * An in-place reload can adopt a retiring bundle's runtime, which kept only
 * bits 0-3. Mark every stored entry for a lazy per-app rebuild: the native
 * bits 4-9 are known only once an overview for that app exists, so a missing
 * overview must not drop the entry.
 */
const upgradeLegacyCompatibilityBits = () => {
  if (metadataState.compatibilityBaselineBits === 10) return;
  const pending = metadataState.compatibilityPendingLegacyBits;
  Object.keys(metadataState.compatibilityBaselines).forEach((key) => pending.add(Number(key)));
  metadataState.deferredCompatibilityUpdates.forEach((update) => pending.add(update.appId));
  metadataState.compatibilityBaselineBits = 10;
};

/** Rebuild one legacy entry with its app's native bits 4-9. */
const upgradeLegacyCompatibilityEntry = (appId: number, nativePacked: number) => {
  const pending = metadataState.compatibilityPendingLegacyBits;
  if (!pending.has(appId)) return;
  const key = String(appId);
  const baseline = metadataState.compatibilityBaselines[key];
  const update = metadataState.deferredCompatibilityUpdates.get(appId);
  if (baseline === undefined && !update) {
    pending.delete(appId);
    return;
  }
  const nativeBits = nativePacked & 0x3f0;
  if (Number.isInteger(baseline)) {
    metadataState.compatibilityBaselines[key] = (baseline & 0xf) | nativeBits;
  }
  if (update) {
    const legacy: LegacyCompatibilityUpdate = update;
    update.heldPacked = ((legacy.heldPacked ?? legacy.heldNibble ?? 0) & 0xf) | nativeBits;
  }
  pending.delete(appId);
};

const restoreCompatibilityBaseline = (appId: number, overview = getNativeOverview(appId)): boolean => {
  const key = String(appId);
  if (
    !isNativeNonSteamShortcut(overview) ||
    !Object.prototype.hasOwnProperty.call(metadataState.compatibilityBaselines, key)
  ) {
    return false;
  }
  upgradeLegacyCompatibilityEntry(appId, packedCompatibilityValue(overview));
  try {
    const packed = packedCompatibilityValue(overview);
    overview.steam_hw_compat_category_packed =
      (packed & ~COMPATIBILITY_BITS_MASK) | metadataState.compatibilityBaselines[key];
    delete metadataState.compatibilityBaselines[key];
    return true;
  } catch (_error) {
    return false;
  }
};

export const restoreAllCompatibilityBaselines = () => {
  upgradeLegacyCompatibilityBits();
  const overviews = new Map<number, any>();
  try {
    Array.from(appStore?.allApps || []).forEach((overview: any) => {
      if (isNativeNonSteamShortcut(overview)) overviews.set(Number(overview.appid), overview);
    });
  } catch {
    // A changed store leaves untouched baselines for a later native update.
  }
  Object.keys(metadataState.compatibilityBaselines).forEach((key) => {
    restoreCompatibilityBaseline(Number(key), overviews.get(Number(key)));
  });
};

/** Publish a compatibility revision without disturbing Steam navigation state. */
export const refreshCompatibilitySurfaces = () => {
  return notifyCompatibilityRevision();
};

const applyCompatibilityPacked = (
  appId: number,
  overview: any,
  bits: number | null
) => {
  if (bits === null) {
    return restoreCompatibilityBaseline(appId, overview);
  }
  try {
    const key = String(appId);
    const previousPacked = packedCompatibilityValue(overview);
    if (!Object.prototype.hasOwnProperty.call(metadataState.compatibilityBaselines, key)) {
      metadataState.compatibilityBaselines[key] = previousPacked & COMPATIBILITY_BITS_MASK;
    }
    // bits 0-1 = steam_deck_compat_category; bits 2-3 duplicate it (no native
    // reader found); bits 4-5 SteamOS, 6-7 Steam Machine, 8-9 Steam Frame.
    // Keep bits >= 10 from Steam's original packed state.
    const nextPacked = (previousPacked & ~COMPATIBILITY_BITS_MASK) | bits;
    if (nextPacked === previousPacked) return false;
    writeTraced(appId, overview, "steam_hw_compat_category_packed", nextPacked);
    return packedCompatibilityValue(overview) === nextPacked;
  } catch {
    // Steam objects are not always writable during early bootstrap.
    return false;
  }
};

const desiredCompatibilityPacked = (
  appId: number,
  heldPacked: number,
  packed: number | null,
) => {
  if (packed !== null) return packed;
  const baseline = metadataState.compatibilityBaselines[String(appId)];
  return Number.isInteger(baseline) && baseline >= 0 && baseline <= COMPATIBILITY_BITS_MASK
    ? baseline
    : heldPacked;
};

/**
 * Hold only the exact selected Game Info tab. QAM and context-menu overlays do
 * not change this main-window route, while another tab, page, game, or the
 * metadata editor does.
 */
const deferActiveCompatibilityUpdate = (
  appId: number,
  heldPacked: number,
  packed: number | null,
) => {
  const existing = metadataState.deferredCompatibilityUpdates.get(appId);
  const held = existing?.heldPacked ?? heldPacked;
  if (desiredCompatibilityPacked(appId, held, packed) === held) {
    // Repeated edits can return to the already visible state. There is then no
    // stale mutation to replay after the user leaves Game Info.
    metadataState.deferredCompatibilityUpdates.delete(appId);
    return false;
  }
  if (!existing) metadataState.deferredCompatibilityUpdates.set(appId, { appId, heldPacked: held });
  return true;
};

/**
 * Apply only compatibility data to an exact native overview object. Steam can
 * replace this non-observable object between callers, so the app-store getter
 * uses this same helper before it returns a replacement to SteamUI.
 */
const applyCompatibilityToOverview = (
  appId: number,
  overview: any,
  routeContext = currentRoutePath(),
) => {
  if (Number(overview?.appid) !== Number(appId) || !isNativeNonSteamShortcut(overview)) {
    return false;
  }
  upgradeLegacyCompatibilityBits();
  upgradeLegacyCompatibilityEntry(appId, packedCompatibilityValue(overview));
  // Steam's own bits 0-9, from before this plugin's first write, so an explicit
  // Valve null keeps them instead of inventing a rating.
  const packed = effectiveCompatibilityPacked(
    metadataCache[String(appId)],
    metadataState.compatibilityDefault,
    metadataState.compatibilityDefaultScope,
    metadataState.compatibilityBaselines[String(appId)]
      ?? (packedCompatibilityValue(overview) & COMPATIBILITY_BITS_MASK),
  );
  if (isCurrentGameInfoRoute(routeContext, appId)) {
    const currentPacked = packedCompatibilityValue(overview);
    const currentHeld = currentPacked & COMPATIBILITY_BITS_MASK;
    // Read the retained held value before deferring. The helper can remove a
    // pending entry when the latest policy returns to that held value, while a
    // native replacement still needs the held bits reconciled in place.
    const held = metadataState.deferredCompatibilityUpdates.get(appId)?.heldPacked ?? currentHeld;
    deferActiveCompatibilityUpdate(appId, held, packed);
    const heldPacked = (currentPacked & ~COMPATIBILITY_BITS_MASK) | held;
    if (heldPacked === currentPacked) return false;
    try {
      // Reload adoption can find a replacement native object after the old
      // hook lifetime ended. Restore only the held view state in place: the
      // pending policy still waits for Game Info to exit, and this active
      // object must not be republished under a new identity.
      writeTraced(appId, overview, "steam_hw_compat_category_packed", heldPacked);
    } catch {
      // Steam can replace this private object while the active view is held.
    }
    return false;
  }
  metadataState.deferredCompatibilityUpdates.delete(appId);
  return applyCompatibilityPacked(appId, overview, packed);
};

type CompatibilityPublication = { appId: number; overview: any; allowNativeSteamGame?: boolean };

const RETAINED_COMPATIBILITY_BASELINES_KEY = "__deckyMetadataRetainedCompatibilityBaselines";

export const retainCompatibilityBaselinesForReload = () => {
  const baselines = metadataState.compatibilityBaselines;
  if (
    Object.keys(baselines).length === 0 &&
    metadataState.deferredCompatibilityUpdates.size === 0 &&
    metadataState.deferredEditorCompatibilityPublications.size === 0
  ) return;
  (globalThis as Record<string, unknown>)[RETAINED_COMPATIBILITY_BASELINES_KEY] = {
    baselines: { ...baselines },
    deferred: Array.from(metadataState.deferredCompatibilityUpdates.values()),
    editorPublications: Array.from(metadataState.deferredEditorCompatibilityPublications),
  };
};

export const discardRetainedCompatibilityState = () => {
  delete (globalThis as Record<string, unknown>)[RETAINED_COMPATIBILITY_BASELINES_KEY];
};

const resumeRetainedCompatibilityBaselines = () => {
  const host = globalThis as Record<string, unknown>;
  const retained = host[RETAINED_COMPATIBILITY_BASELINES_KEY];
  if (!retained || typeof retained !== "object") return;
  const state = retained as {
    baselines?: Record<string, unknown>;
    deferred?: LegacyCompatibilityUpdate[];
    editorPublications?: unknown[];
  };
  // Accept the bare baseline record written by the preceding plugin version so
  // an in-place import from that version remains safe.
  const baselines = state.baselines && typeof state.baselines === "object"
    ? state.baselines
    : retained as Record<string, unknown>;
  // A marker-less runtime kept only bits 0-3, so retained values need the
  // same lazy per-app conversion as its live state.
  const legacyBits = metadataState.compatibilityBaselineBits !== 10;
  Object.entries(baselines).forEach(([appId, value]) => {
    if (Number.isInteger(value) && Number(value) >= 0 && Number(value) <= COMPATIBILITY_BITS_MASK) {
      metadataState.compatibilityBaselines[appId] = Number(value);
      if (legacyBits) metadataState.compatibilityPendingLegacyBits.add(Number(appId));
    }
  });
  if (Array.isArray(state.deferred)) {
    state.deferred.forEach((entry) => {
      const appId = entry.appId;
      // The retiring bundle stored the same visible bits under heldNibble.
      const packed = entry.heldPacked ?? entry.heldNibble;
      if (
        Number.isSafeInteger(appId) &&
        Number(appId) > 0 &&
        Number.isInteger(packed) &&
        Number(packed) >= 0 &&
        Number(packed) <= COMPATIBILITY_BITS_MASK
      ) {
        metadataState.deferredCompatibilityUpdates.set(Number(appId), {
          appId: Number(appId),
          heldPacked: Number(packed),
        });
        if (legacyBits || entry.heldNibble !== undefined) {
          metadataState.compatibilityPendingLegacyBits.add(Number(appId));
        }
      }
    });
  }
  if (Array.isArray(state.editorPublications)) {
    state.editorPublications.forEach((appId) => {
      if (Number.isSafeInteger(appId) && Number(appId) > 0) {
        metadataState.deferredEditorCompatibilityPublications.add(Number(appId));
      }
    });
  }
  discardRetainedCompatibilityState();
};

const createCompatibilityReplacement = (overview: any) => {
  const prototype = Object.getPrototypeOf(overview);
  const NativeOverview = overview?.constructor;
  if (!prototype || typeof NativeOverview !== "function") return null;
  try {
    // Publish through Steam's observable native map with a fresh native
    // instance. Constructor-owned state must stay on that instance, while
    // copied fields retain the exact shortcut identity and packed policy.
    const replacement = new NativeOverview();
    if (!replacement || Object.getPrototypeOf(replacement) !== prototype) return null;
    if (
      typeof overview.BHasObservables === "function" &&
      typeof replacement.BHasObservables === "function" &&
      overview.BHasObservables() !== replacement.BHasObservables()
    ) {
      return null;
    }
    Object.keys(overview).forEach((key) => {
      if (key !== "LOG_CHANGE") replacement[key] = overview[key];
    });
    replacement.RestorePreservedState?.(overview.GetPreservedState?.());
    return replacement;
  } catch {
    // A changed native constructor leaves the current map entry untouched.
    return null;
  }
};

/**
 * Steam's compatibility collections observe m_mapApps, not the plugin's
 * revision listeners. Publish only after a completed linear write batch, in one
 * MobX transaction: each separate write makes Steam sort its collections again,
 * which froze a 2,600-shortcut library for seconds (issue #129).
 */
const publishCompatibilityReplacements = (updates: Iterable<CompatibilityPublication>) => {
  let published = false;
  try {
    const overviews = appStore?.m_mapApps;
    if (!overviews || typeof overviews.get !== "function" || typeof overviews.set !== "function") return false;
    const replacements = new Map<number, object>();
    for (const { appId, overview, allowNativeSteamGame } of updates) {
      // Never publish a stale entry, an alias, or an ineligible Steam overview.
      if (
        overviews.get(appId) !== overview ||
        (!isNativeNonSteamShortcut(overview) && !(allowNativeSteamGame && isNativeSteamGame(overview)))
      ) continue;
      const replacement = createCompatibilityReplacement(overview);
      if (replacement) replacements.set(appId, replacement);
    }
    if (!replacements.size) return false;
    // Another plugin can decorate the observable map setter. This replacement
    // already copies every current native field, so re-entering a foreign
    // decorator can replay its side effects; a decorator that rewrites the
    // compatibility category bits then makes every publication trigger
    // another one (issue #35, Unifideck). Publish through an explicitly
    // preserved `originalSet`, else the map's own prototype setter when the
    // instance setter was replaced; both still emit the replacement Steam
    // observes.
    const prototype = Object.getPrototypeOf(overviews);
    const nativeSet = typeof overviews.originalSet === "function"
      ? overviews.originalSet
      : prototype?.set ?? overviews.set;
    const write = (replacement: object, appId: number) => {
      nativeSet.call(overviews, appId, replacement);
      replacements.delete(appId);
      published = true;
    };
    // Steam does not expose MobX's transaction. ObservableMap.merge runs one and
    // writes through its receiver, so this receiver routes each write to nativeSet.
    if (replacements.size > 1 && typeof prototype?.merge === "function") {
      try {
        prototype.merge.call({ set: (appId: number, replacement: object) => write(replacement, appId) }, replacements);
      } catch {
        // A changed merge leaves the unwritten entries for the direct writes below.
      }
    }
    replacements.forEach(write);
  } catch {
    // Steam can replace this private map during a batch. The current objects
    // remain correct, and a later policy or metadata update can publish again.
  }
  return published;
};

/**
 * Complete one editor-originated Steam collection update after its exact Game
 * Info tree has re-entered. The return shield is armed by the caller first so
 * this map replacement cannot be classified as the non-Steam placeholder.
 */
export const publishDeferredEditorCompatibility = (appId: number) => {
  if (!metadataState.deferredEditorCompatibilityPublications.has(appId)) return false;
  const overview = getNativeOverview(appId);
  if (!overview || !isNativeNonSteamShortcut(overview)) {
    // A deleted shortcut or an official alias must never be recreated.
    metadataState.deferredEditorCompatibilityPublications.delete(appId);
    return false;
  }
  if (!publishCompatibilityReplacements([{ appId, overview }])) return false;
  metadataState.deferredEditorCompatibilityPublications.delete(appId);
  return true;
};

/**
 * Recompute pending work after the main Game Info view exits. A history
 * callback supplies its new location directly, because the joined route
 * snapshot can still include the old Game Info path during navigation.
 */
export const flushDeferredCompatibilityPublications = (routeContext = currentRoutePath()) => {
  const publications: CompatibilityPublication[] = [];
  let changed = false;
  for (const { appId } of Array.from(metadataState.deferredCompatibilityUpdates.values())) {
    if (isCurrentGameInfoRoute(routeContext, appId)) continue;
    const metadata = metadataCache[String(appId)];
    // An inheriting shortcut cannot safely resolve until its persisted global
    // default has loaded. Explicit and Follow Valve choices are independent.
    if (
      !metadataState.compatibilityDefaultLoaded &&
      !isCompatibilityCategory(metadata?.deck_compat_override) &&
      metadata?.deck_compat_override !== "valve"
    ) {
      continue;
    }
    metadataState.deferredCompatibilityUpdates.delete(appId);
    const overview = getNativeOverview(appId);
    if (applyCompatibilityToOverview(appId, overview, routeContext)) {
      changed = true;
      publications.push({ appId, overview });
    }
  }
  publishCompatibilityReplacements(publications);
  if (changed) notifyCompatibilityRevision();
  return changed;
};

const nativeShortcutOverviewsById = () => {
  const overviews = new Map<number, any>();
  try {
    Array.from(appStore?.allApps || []).forEach((overview: any) => {
      const appId = Number(overview?.appid);
      if (Number.isFinite(appId) && appId > 0 && isNativeNonSteamShortcut(overview)) {
        overviews.set(appId, overview);
      }
    });
  } catch {
    // Steam can replace its app list during bootstrap. The next bounded pass retries.
  }
  return overviews;
};

/** Apply the confirmed global policy in one linear pass over native shortcuts. */
export const applyCompatibilityDefault = () => {
  let changed = false;
  const publications: CompatibilityPublication[] = [];
  let overviews: any[] = [];
  try {
    overviews = Array.from(appStore?.allApps || []);
  } catch {
    return false;
  }
  overviews.forEach((overview) => {
    const appId = Number(overview?.appid);
    if (!Number.isFinite(appId) || appId <= 0) return;
    if (applyCompatibilityToOverview(appId, overview)) {
      changed = true;
      publications.push({ appId, overview });
    }
  });
  publishCompatibilityReplacements(publications);
  return changed;
};

/** Commit only a backend-confirmed setting, and invalidate older loads first. */
export const setConfirmedCompatibilityDefault = (
  category: DeckCompatibilityCategory | null,
  lifecycleGeneration = metadataState.compatibilityLifecycleGeneration,
) => {
  if (lifecycleGeneration !== metadataState.compatibilityLifecycleGeneration) {
    return metadataState.compatibilityDefault;
  }
  const changedPolicy = metadataState.compatibilityDefault !== category || !metadataState.compatibilityDefaultLoaded;
  metadataState.compatibilityDefaultGeneration += 1;
  metadataState.compatibilityDefault = category;
  metadataState.compatibilityDefaultLoaded = true;
  const compatibilityChanged = applyCompatibilityDefault();
  if (changedPolicy || compatibilityChanged) notifyCompatibilityRevision();
  return category;
};

/** Commit only a backend-confirmed scope, using the same one-pass policy path. */
export const setConfirmedCompatibilityDefaultScope = (
  scope: CompatibilityDefaultScope,
  lifecycleGeneration = metadataState.compatibilityLifecycleGeneration,
) => {
  if (lifecycleGeneration !== metadataState.compatibilityLifecycleGeneration) {
    return metadataState.compatibilityDefaultScope;
  }
  const changedPolicy = metadataState.compatibilityDefaultScope !== scope;
  metadataState.compatibilityDefaultGeneration += 1;
  metadataState.compatibilityDefaultScope = scope;
  const compatibilityChanged = applyCompatibilityDefault();
  if (changedPolicy || compatibilityChanged) notifyCompatibilityRevision();
  return scope;
};

/** Commit only a backend-confirmed status visibility, using the same one-pass policy path. */
export const setConfirmedCompatibilityStatusShown = (
  shown: boolean,
  lifecycleGeneration = metadataState.compatibilityLifecycleGeneration,
) => {
  if (lifecycleGeneration !== metadataState.compatibilityLifecycleGeneration) {
    return metadataState.compatibilityStatusShown;
  }
  const changedPolicy = metadataState.compatibilityStatusShown !== shown;
  metadataState.compatibilityDefaultGeneration += 1;
  metadataState.compatibilityStatusShown = shown;
  const compatibilityChanged = applyCompatibilityDefault();
  if (changedPolicy || compatibilityChanged) notifyCompatibilityRevision();
  return shown;
};

/** Start a new plugin lifetime and make unfinished work from the old one inert. */
export const beginCompatibilityLifecycle = () => {
  metadataState.compatibilityLifecycleGeneration += 1;
  metadataState.compatibilityDefaultGeneration += 1;
  // This object survives an in-place import so a retained editor and new QAM
  // controls share one current runtime. Clear pending work from the retiring
  // lifetime, while retaining its current cache until the startup refresh
  // supplies an authoritative replacement.
  metadataState.metadataLoadPromise = null;
  metadataState.metadataRequestOwners.clear();
  metadataState.screenshotRequestOwners.clear();
  metadataState.loadingMetadata.clear();
  metadataState.loadingScreenshots.clear();
  metadataState.appliedMetadataRef = {};
  metadataState.compatibilityDefault = null;
  metadataState.compatibilityDefaultLoaded = false;
  metadataState.compatibilityDefaultScope = "all";
  // Keep the last confirmed value so a reload does not flash badges while the new load runs.
  metadataState.compatibilityDefaultLoadPromise = null;
  metadataState.deferredCompatibilityUpdates.clear();
  metadataState.deferredEditorCompatibilityPublications.clear();
  resumeRetainedCompatibilityBaselines();
  return metadataState.compatibilityLifecycleGeneration;
};

/** Load the shared setting once. A failed load remains an error, not Automatic. */
export const ensureCompatibilityDefault = async (): Promise<DeckCompatibilityCategory | null> => {
  if (metadataState.compatibilityDefaultLoaded) return metadataState.compatibilityDefault;
  if (!metadataState.compatibilityDefaultLoadPromise) {
    const requestGeneration = metadataState.compatibilityDefaultGeneration;
    const lifecycleGeneration = metadataState.compatibilityLifecycleGeneration;
    // Both values are one policy. Publishing the category before the scope
    // would briefly apply the wrong policy to unmatched shortcuts, so they
    // load together and only then satisfy compatibilityDefaultLoaded.
    const request = Promise.all([
      getCompatibilityDefault(),
      getCompatibilityDefaultScope(),
      getCompatibilityStatusShown(),
    ]).then(([value, scope, shown]) => {
      const category = isCompatibilityCategory(value) ? value : null;
      if (scope !== "steam" && scope !== "no-steam" && scope !== "metadata" && scope !== "all") {
        throw new Error("invalid compatibility default scope response");
      }
      if (typeof shown !== "boolean") {
        throw new Error("invalid compatibility status response");
      }
      if (
        requestGeneration !== metadataState.compatibilityDefaultGeneration ||
        lifecycleGeneration !== metadataState.compatibilityLifecycleGeneration
      ) {
        return metadataState.compatibilityDefault;
      }
      metadataState.compatibilityDefault = category;
      metadataState.compatibilityDefaultScope = scope;
      metadataState.compatibilityStatusShown = shown;
      metadataState.compatibilityDefaultLoaded = true;
      applyCompatibilityDefault();
      notifyCompatibilityRevision();
      return category;
    });
    const loadPromise = request.finally(() => {
      if (metadataState.compatibilityDefaultLoadPromise === loadPromise) {
        metadataState.compatibilityDefaultLoadPromise = null;
      }
    });
    metadataState.compatibilityDefaultLoadPromise = loadPromise;
  }
  return metadataState.compatibilityDefaultLoadPromise;
};

/** Make a late settings request inert when the plugin unloads. */
export const cancelCompatibilityDefaultLoad = () => {
  metadataState.compatibilityDefaultGeneration += 1;
  metadataState.compatibilityLifecycleGeneration += 1;
  metadataState.metadataRequestOwners.clear();
  metadataState.screenshotRequestOwners.clear();
  metadataState.loadingMetadata.clear();
  metadataState.loadingScreenshots.clear();
  metadataState.deferredCompatibilityUpdates.clear();
  metadataState.deferredEditorCompatibilityPublications.clear();
};

/**
 * Steam sends AppOverview protobufs to appInfoStore before it creates and
 * publishes a replacement native object. Patch that input, rather than a
 * getter after publication, so the native object starts with the effective
 * category even though this field is non-observable.
 */
const applyCompatibilityToIncomingOverview = (overview: any) => {
  const appId = Number(overview?.appid?.());
  if (!Number.isFinite(appId) || appId <= 0) return false;
  const current = getNativeOverview(appId);
  const isIncomingShortcut = Number(overview?.app_type?.()) === NON_STEAM_APP_TYPE;
  if (!isIncomingShortcut && !isNativeNonSteamShortcut(current)) return false;

  upgradeLegacyCompatibilityBits();
  const packed = Number(overview?.steam_hw_compat_category_packed?.());
  if (!Number.isFinite(packed) || typeof overview?.set_steam_hw_compat_category_packed !== "function") {
    return false;
  }
  // The incoming protobuf still carries Steam's native bits 4-9, so it is the
  // first trustworthy overview for a legacy entry whose app had none.
  upgradeLegacyCompatibilityEntry(appId, packed);
  const desiredPacked = effectiveCompatibilityPacked(
    metadataCache[String(appId)],
    metadataState.compatibilityDefault,
    metadataState.compatibilityDefaultScope,
    metadataState.compatibilityBaselines[String(appId)]
      ?? (current
        ? packedCompatibilityValue(current) & COMPATIBILITY_BITS_MASK
        : packed & COMPATIBILITY_BITS_MASK),
  );
  if (isCurrentGameInfoRoute(currentRoutePath(), appId)) {
    const heldPacked = current
      ? packedCompatibilityValue(current) & COMPATIBILITY_BITS_MASK
      : packed & COMPATIBILITY_BITS_MASK;
    // Keep the retained Game Info value stable even if the latest policy
    // collapses the queued update and removes its map entry.
    const held = metadataState.deferredCompatibilityUpdates.get(appId)?.heldPacked ?? heldPacked;
    deferActiveCompatibilityUpdate(appId, held, desiredPacked);
    // An unchanged effective policy does not need a deferred exit flush, but
    // Steam can still send a replacement with its native bits. Preserve the
    // currently held Game Info state on that incoming object either way.
    const nextHeldPacked = (packed & ~COMPATIBILITY_BITS_MASK) | held;
    if (nextHeldPacked === packed) return false;
    try {
      overview.set_steam_hw_compat_category_packed(nextHeldPacked);
      return Number(overview.steam_hw_compat_category_packed()) === nextHeldPacked;
    } catch {
      return false;
    }
  }
  metadataState.deferredCompatibilityUpdates.delete(appId);
  if (desiredPacked === null) return false;
  const key = String(appId);
  if (!Object.prototype.hasOwnProperty.call(metadataState.compatibilityBaselines, key)) {
    metadataState.compatibilityBaselines[key] = current
      ? packedCompatibilityValue(current) & COMPATIBILITY_BITS_MASK
      : packed & COMPATIBILITY_BITS_MASK;
  }
  const nextPacked = (packed & ~COMPATIBILITY_BITS_MASK) | desiredPacked;
  if (nextPacked === packed) return false;
  try {
    overview.set_steam_hw_compat_category_packed(nextPacked);
    return Number(overview.steam_hw_compat_category_packed()) === nextPacked;
  } catch {
    return false;
  }
};

/** Revision this module last put in the cache. A plugin reload starts at null and loads everything. */
let cachedMetadataRevision: string | null = null;

export const refreshMetadataCache = async () => {
  const lifecycleGeneration = metadataState.compatibilityLifecycleGeneration;
  const wasLoaded = metadataState.metadataLoaded;
  // A saved "off" must be known before metadata is applied; a failed settings
  // load must not block metadata, and bootstrap logs and retries it.
  const [{ revision, records: all }] = await Promise.all([
    getMetadataIfChanged(cachedMetadataRevision),
    ensureCompatibilityDefault().catch(() => undefined),
  ]);
  if (lifecycleGeneration !== metadataState.compatibilityLifecycleGeneration) return;
  if (all === null) {
    // Nothing to load, but still retry a baseline that Steam refused to restore earlier.
    const unrestored = Object.keys(metadataState.compatibilityBaselines).filter((key) => !metadataCache[key]);
    if (unrestored.length && applyMetadataBatch(unrestored)) notifyCompatibilityRevision();
    return;
  }
  const previousMetadata = { ...metadataCache };
  const affectedAppIds = new Set([
    ...Object.keys(previousMetadata),
    ...Object.keys(all || {}),
    // A restoration can fail while Steam is replacing an overview. Keep each
    // retained baseline in this one entry-based batch so a later refresh can
    // restore it without reverting to one whole-library scan per shortcut.
    ...Object.keys(metadataState.compatibilityBaselines),
  ]);
  const policyChanged = [...affectedAppIds].some((key) =>
    effectiveCompatibilityPacked(
      previousMetadata[key],
      metadataState.compatibilityDefault,
      metadataState.compatibilityDefaultScope,
    ) !==
    effectiveCompatibilityPacked(
      (all || {})[key],
      metadataState.compatibilityDefault,
      metadataState.compatibilityDefaultScope,
    )
  );
  replaceMetadataCacheEntries(all || {});
  cachedMetadataRevision = revision;
  metadataState.metadataLoaded = true;
  const compatibilityChanged = applyMetadataBatch(affectedAppIds);
  // A first successful load must wake mounted cards even if Steam has not made
  // its overview writable yet. Later no-op refreshes stay quiet.
  if (compatibilityChanged || policyChanged || !wasLoaded) notifyCompatibilityRevision();
};

export const ensureMetadataCache = async () => {
  if (metadataState.metadataLoaded) return;
  if (!metadataState.metadataLoadPromise) {
    const request = refreshMetadataCache();
    const loadPromise = request.finally(() => {
      if (metadataState.metadataLoadPromise === loadPromise) {
        metadataState.metadataLoadPromise = null;
      }
    });
    metadataState.metadataLoadPromise = loadPromise;
  }
  await metadataState.metadataLoadPromise;
};

/** Startup load that other startup work can share. A reload still replaces its retained cache. */
export const loadStartupMetadata = (): Promise<void> =>
  metadataState.metadataLoaded ? refreshMetadataCache() : ensureMetadataCache();

type SettledShortcut = { overview: object; metadata: MetadataData | undefined };

/** False while Steam refuses the write or an open Game Info page holds the old value. */
const isOverviewApplied = (appId: number, overview: any, metadata: MetadataData | undefined) => {
  if (typeof metadata?.rating === "number" && overview.metacritic_score !== metadata.rating) return false;
  const releaseDate = nativeReleaseDate(metadata?.release_date);
  if (
    releaseDate !== undefined &&
    (overview.rt_original_release_date !== releaseDate || overview.rt_steam_release_date !== releaseDate)
  ) return false;
  if (metadata?.store_categories?.some((category) => !overview.m_setStoreCategories?.has(Number(category)))) return false;
  const current = packedCompatibilityValue(overview) & COMPATIBILITY_BITS_MASK;
  const packed = effectiveCompatibilityPacked(
    metadata,
    metadataState.compatibilityDefault,
    metadataState.compatibilityDefaultScope,
    metadataState.compatibilityBaselines[String(appId)] ?? current,
  );
  return packed === null || packed === current;
};

/**
 * One bootstrap pass. Steam can add, replace or unlock overviews for some time after
 * startup, so passes repeat, but each one skips shortcuts that already hold their values.
 */
const applyUnsettledShortcuts = (settled: Map<number, SettledShortcut>) => {
  let changed = false;
  const publications: CompatibilityPublication[] = [];
  for (const [appId, overview] of nativeShortcutOverviewsById()) {
    const metadata = metadataCache[String(appId)];
    const previous = settled.get(appId);
    if (previous?.overview === overview && previous.metadata === metadata) continue;
    const applied = metadata
      ? applyMetadataToOverview(appId, overview)
      : applyCompatibilityToOverview(appId, overview);
    if (applied) {
      changed = true;
      publications.push({ appId, overview });
    } else if (isOverviewApplied(appId, overview, metadata)) {
      settled.set(appId, { overview, metadata });
    }
  }
  publishCompatibilityReplacements(publications);
  return changed;
};

export const startMetadataBootstrap = (): Unpatch => {
  let cancelled = false;
  const settled = new Map<number, SettledShortcut>();
  let attempts = 0;
  let refreshedInitialDateView = false;
  const lifecycleGeneration = metadataState.compatibilityLifecycleGeneration;
  const tick = async () => {
    if (cancelled || lifecycleGeneration !== metadataState.compatibilityLifecycleGeneration) return;
    try {
      await ensureMetadataCache();
      if (cancelled || lifecycleGeneration !== metadataState.compatibilityLifecycleGeneration) return;
      try {
        await ensureCompatibilityDefault();
      } catch (error) {
        // Metadata can still apply Valve/explicit choices while the setting is
        // unavailable. The QAM keeps the load as an error and cannot save it.
        log.warn("bridge", "compatibility default bootstrap failed", error);
      }
      if (cancelled || lifecycleGeneration !== metadataState.compatibilityLifecycleGeneration) return;
      if (applyUnsettledShortcuts(settled)) notifyCompatibilityRevision();
      if (!refreshedInitialDateView) {
        refreshNativeReleaseDateView(gameDetailAppIdFromPath(currentRoutePath()));
        refreshedInitialDateView = true;
      }
    } catch (error) {
      log.warn("bridge", "metadata bootstrap failed", error);
    }
    attempts += 1;
    if (!cancelled && lifecycleGeneration === metadataState.compatibilityLifecycleGeneration && attempts < 24) {
      window.setTimeout(tick, 500);
    }
  };
  void tick();
  return () => {
    cancelled = true;
    if (lifecycleGeneration === metadataState.compatibilityLifecycleGeneration) {
      cancelCompatibilityDefaultLoad();
    }
  };
};

const applyReleaseDateToOverview = (appId: number, overview: SteamOverview): boolean => {
  if (!isNativeNonSteamShortcut(overview)) return false;
  const releaseDate = nativeReleaseDate(metadataCache[String(appId)]?.release_date);
  if (releaseDate === undefined) return false;
  const changed = overview.rt_original_release_date !== releaseDate || overview.rt_steam_release_date !== releaseDate;
  if (!changed) return false;
  try {
    writeTraced(appId, overview, "rt_original_release_date", releaseDate);
    writeTraced(appId, overview, "rt_steam_release_date", releaseDate);
    overview.__cachedReleaseYearString = undefined;
    if (isCurrentGameInfoRoute(currentRoutePath(), appId)) {
      const generation = metadataState.compatibilityLifecycleGeneration;
      // Metadata can apply inside a native render; repaint after that commit.
      queueMicrotask(() => {
        if (isCompatibilityLifecycleCurrent(generation)) refreshNativeReleaseDateView(appId);
      });
    }
    return true;
  } catch {
    return false;
  }
};

// Categories this plugin added, keyed by Steam's category set (replacement overviews share it),
// so a category the user unchecks or a removed record is taken back out.
const pluginStoreCategories = new WeakMap<Set<number>, Set<number>>();

const syncStoreCategories = (overview: any, categories: number[] | undefined) => {
  if (!overview.m_setStoreCategories) {
    overview.m_setStoreCategories = new Set<number>();
  }
  const native: Set<number> = overview.m_setStoreCategories;
  const added = pluginStoreCategories.get(native) ?? new Set<number>();
  const wanted = new Set((categories ?? []).map(Number));
  for (const category of added) {
    if (wanted.has(category)) continue;
    native.delete(category);
    added.delete(category);
  }
  for (const category of wanted) {
    if (native.has(category)) continue;
    native.add(category);
    added.add(category);
  }
  pluginStoreCategories.set(native, added);
};

const applyMetadataToOverview = (appId: number, overview: any) => {
  // Never write PlayTime here: this runs on every page redraw, so another plugin that writes
  // its own playtime back would keep the page redrawing without end (issue #134). Steam's
  // updates and provider changes already apply it.
  if (!isNativeNonSteamShortcut(overview)) return false;
  const metadata = metadataCache[String(appId)];
  // An unloaded news list (no `steam_news` key) is not "no news"; only a loaded empty one is.
  if (!metadata || (Array.isArray(metadata.steam_news) && !metadata.steam_news.length)) {
    clearDeckyNativeActivityForApp(appId);
  }
  if (!metadata) {
    try {
      if (overview.m_setStoreCategories) syncStoreCategories(overview, []);
    } catch {
      // Steam objects are not always writable during early bootstrap.
    }
    return applyCompatibilityToOverview(appId, overview);
  }

  let compatibilityChanged = false;
  try {
    if (typeof metadata.rating === "number" && overview.metacritic_score !== metadata.rating) {
      writeTraced(appId, overview, "metacritic_score", metadata.rating);
    }
    compatibilityChanged = applyCompatibilityToOverview(appId, overview);
    syncStoreCategories(overview, metadata.store_categories);
  } catch {
    // Steam objects are not always writable during early bootstrap.
  }

  applyReleaseDateToOverview(appId, overview);

  const appData = appDetailsStore?.GetAppData?.(appId);
  if (!appData) {
    return compatibilityChanged;
  }
  ensureDetailsOverviewSafeFields(appId);

  const screenshots = steamScreenshotsFromMetadata(appId, metadata, appData.details?.vecScreenShots);
  reassertMatchedAppData(appData, metadata, screenshots, appId);


  const metadataKey = String(appId);
  if (metadataState.appliedMetadataRef[metadataKey] !== metadata) {
    try {
      appDetailsCache?.SetCachedDataForApp?.(
        appId,
        "descriptions",
        1,
        appData.descriptionsData
      );
      appDetailsCache?.SetCachedDataForApp?.(
        appId,
        "associations",
        1,
        appData.associationData
      );
      if (screenshots.length) {
        appDetailsCache?.SetCachedDataForApp?.(
          appId,
          "screenshots",
          1,
          appData.screenshots
        );
      }
      metadataState.appliedMetadataRef[metadataKey] = metadata;
    } catch (_error) {
      // Cache writes can fail if the page has not finished creating app data.
    }
  }
  return compatibilityChanged;
};

/** Apply metadata records through one native-app lookup, never one full scan per record. */
const applyMetadataBatch = (appIds: Iterable<string | number>) => {
  const overviews = nativeShortcutOverviewsById();
  let compatibilityChanged = false;
  const publications: CompatibilityPublication[] = [];
  for (const appIdValue of appIds) {
    const appId = Number(appIdValue);
    if (!Number.isFinite(appId) || appId <= 0) continue;
    const overview = overviews.get(appId);
    if (overview && applyMetadataToOverview(appId, overview)) {
      compatibilityChanged = true;
      publications.push({ appId, overview });
    }
  }
  publishCompatibilityReplacements(publications);
  return compatibilityChanged;
};

type ApplyMetadataOptions = {
  /**
   * The metadata editor can update a native overview while Steam is still
   * open or returning to Game Info. Publishing a replacement in that window
   * makes Steam classify it against stale editor route tokens and cache the
   * non-Steam placeholder. The direct native write remains immediate; queue
   * the observable-map replacement until the matching Game Info render arms
   * its concrete return shield.
   */
  publishCompatibility?: boolean;
  /** Getters can run in Steam's render; defer only the observable-map publication. */
  deferCompatibilityPublication?: boolean;
};

export const applyMetadata = (appId: number, options: ApplyMetadataOptions = {}) => {
  const overview = getNativeOverview(appId);
  const compatibilityChanged = applyMetadataToOverview(appId, overview);
  if (compatibilityChanged && overview) {
    if (options.publishCompatibility === false) {
      metadataState.deferredEditorCompatibilityPublications.add(appId);
    } else if (options.deferCompatibilityPublication) {
      const generation = metadataState.compatibilityLifecycleGeneration;
      queueMicrotask(() => {
        if (isCompatibilityLifecycleCurrent(generation)) publishCompatibilityReplacements([{ appId, overview }]);
      });
    } else {
      publishCompatibilityReplacements([{ appId, overview }]);
    }
  }
  return compatibilityChanged;
};

const EMPTY_SCREENSHOTS: any[] = [];

const steamScreenshotsFromMetadata = (appId: number, metadata: MetadataData, current?: any[]) => {
  const images = metadata.screenshots;
  if (!images?.length) return EMPTY_SCREENSHOTS;
  let count = 0;
  let unchanged = Array.isArray(current);
  for (const image of images) {
    if (!image?.url) continue;
    if (count === 10) break;
    const screenshot = current?.[count];
    if (
      !screenshot ||
      screenshot.appid !== appId ||
      screenshot.id !== (image.id || `${appId}-${count}`) ||
      screenshot.nScreenshotID !== count + 1 ||
      screenshot.strCaption !== (image.caption || metadata.title || "") ||
      screenshot.strImageURL !== image.url ||
      screenshot.strThumbnailURL !== image.url ||
      screenshot.strURL !== image.url ||
      screenshot.url !== image.url ||
      screenshot.nWidth !== (image.width || 1280) ||
      screenshot.nHeight !== (image.height || 720) ||
      screenshot.width !== (image.width || 1280) ||
      screenshot.height !== (image.height || 720) ||
      screenshot.bSpoiler !== false
    ) {
      unchanged = false;
    }
    count += 1;
  }
  if (count === 0) return EMPTY_SCREENSHOTS;
  if (unchanged && current!.length === count) return current!;

  const screenshots: any[] = [];
  for (const image of images) {
    if (!image?.url) continue;
    const index = screenshots.length;
    screenshots.push({
      appid: appId,
      id: image.id || `${appId}-${index}`,
      nScreenshotID: index + 1,
      strCaption: image.caption || metadata.title || "",
      strImageURL: image.url,
      strThumbnailURL: image.url,
      strURL: image.url,
      url: image.url,
      nWidth: image.width || 1280,
      nHeight: image.height || 720,
      width: image.width || 1280,
      height: image.height || 720,
      bSpoiler: false,
    });
    if (screenshots.length === 10) break;
  }
  return screenshots;
};

export const tryFetchMetadataForApp = async (appId: number) => {
  const lifecycleGeneration = metadataState.compatibilityLifecycleGeneration;
  await ensureMetadataCache();
  if (!isCompatibilityLifecycleCurrent(lifecycleGeneration)) return;
  if (metadataCache[String(appId)] || metadataState.metadataRequestOwners.has(appId)) return;
  const overview = getOverview(appId);
  if (!isNonSteamApp(overview)) return;
  const request = { lifecycleGeneration };
  metadataState.metadataRequestOwners.set(appId, request);
  metadataState.loadingMetadata.add(appId);
  try {
    const metadata = await autoFetchMetadata(appId, appName(appId));
    if (!isCompatibilityLifecycleCurrent(lifecycleGeneration)) return;
    if (metadata) {
      setMetadataCacheEntry(appId, metadata);
      applyMetadata(appId);
      notifyCompatibilityRevision();
    }
  } finally {
    if (metadataState.metadataRequestOwners.get(appId) === request) {
      metadataState.metadataRequestOwners.delete(appId);
      metadataState.loadingMetadata.delete(appId);
    }
  }
};

/** Deep JSON equality; key order does not matter. */
const sameRecord = (left: unknown, right: unknown): boolean => {
  if (left === right) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object" || Array.isArray(left) !== Array.isArray(right)) {
    return false;
  }
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) =>
    Object.prototype.hasOwnProperty.call(right, key) && sameRecord((left as any)[key], (right as any)[key]));
};

export const tryEnrichScreenshotsForApp = async (appId: number) => {
  const lifecycleGeneration = metadataState.compatibilityLifecycleGeneration;
  await ensureMetadataCache();
  if (!isCompatibilityLifecycleCurrent(lifecycleGeneration)) return;
  const metadata = metadataCache[String(appId)];
  if (
    !metadata ||
    metadata.screenshots?.length ||
    metadataState.screenshotRequestOwners.has(appId) ||
    String(metadata.source || "").toUpperCase() !== "IGN"
  ) {
    return;
  }
  if (!(metadata.source_url || metadata.id)) return;
  const request = { lifecycleGeneration };
  metadataState.screenshotRequestOwners.set(appId, request);
  metadataState.loadingScreenshots.add(appId);
  try {
    // Snapshot the full record first: the all-records load leaves out news, so saving the
    // summary would drop it, and the fetch source must come from the same snapshot the
    // backend later compares against. A re-match or edit after this point fails that check.
    const full = await fullMetadataForApp(appId);
    if (!isCompatibilityLifecycleCurrent(lifecycleGeneration)) return;
    // A failed full-record read leaves the summary; saving it would drop the stored news.
    if (!full || !("steam_news" in full) || full.screenshots?.length || String(full.source || "").toUpperCase() !== "IGN") return;
    const source = full.source_url || String(full.id || "");
    if (!source) return;
    const refreshed = await fetchMetadata(source);
    if (!isCompatibilityLifecycleCurrent(lifecycleGeneration) || !refreshed?.screenshots?.length) return;
    // The backend commits only while the stored record still equals `base`, so a save, scan
    // or removal during the request wins. An Activity refresh can also store newer news
    // meanwhile (a Steam-matched game gets a new timestamp each time), so retry once against
    // the stored record while it is still the same IGN game without screenshots.
    let base: MetadataData | null = full;
    for (let attempt = 0; base && attempt < 2; attempt += 1) {
      const saved = await saveMetadataIfUnchanged(appId, { ...base, screenshots: refreshed.screenshots }, base);
      if (!isCompatibilityLifecycleCurrent(lifecycleGeneration)) return;
      if (saved) {
        // Content compare: the refresh stores an equal record as a new object.
        if (!sameRecord(metadataCache[String(appId)], base)) return;
        setMetadataCacheEntry(appId, saved);
        applyMetadata(appId);
        notifyCompatibilityRevision();
        return;
      }
      const stored = attempt === 0 ? await getMetadata(appId) : null;
      if (!isCompatibilityLifecycleCurrent(lifecycleGeneration)) return;
      base = stored && !stored.screenshots?.length && String(stored.source || "").toUpperCase() === "IGN" &&
        (stored.source_url || String(stored.id || "")) === source ? stored : null;
    }
  } catch (error) {
    log.warn("bridge", "screenshot enrichment failed", error);
  } finally {
    if (metadataState.screenshotRequestOwners.get(appId) === request) {
      metadataState.screenshotRequestOwners.delete(appId);
      metadataState.loadingScreenshots.delete(appId);
    }
  }
};

export const installMetadataPatches = (unpatchers: Unpatch[]) => {
  const overviewProto = appStore?.allApps?.[0]?.__proto__;
  const detailsProto = appDetailsStore?.__proto__;
  const infoStore = (globalThis as any).appInfoStore;
  if (!overviewProto || !detailsProto) return;
  const knownPlaytimeDetails = new Map<number, unknown>();

  const settings = typeof SteamClient === "undefined" ? undefined : SteamClient.Settings;
  if (settings?.RegisterForTimeZoneChange) {
    const registration = settings.RegisterForTimeZoneChange(() => {
      let changed = false;
      // Enumerate our plain metadata records, never native MobX stores.
      for (const appId of Object.keys(metadataCache)) {
        const overview = getNativeOverview(Number(appId));
        if (overview && applyReleaseDateToOverview(Number(appId), overview)) {
          changed = true;
        }
      }
      if (changed) notifyCompatibilityRevision();
    });
    unpatchers.push(() => registration.unregister());
  }

  let incomingOverviewChanged = false;
  let updateOverviewPatched = false;
  let fallbackRevisionQueued = false;
  const publishFallbackCompatibilityRevision = () => {
    if (fallbackRevisionQueued) return;
    fallbackRevisionQueued = true;
    queueMicrotask(() => {
      fallbackRevisionQueued = false;
      if (!incomingOverviewChanged) return;
      incomingOverviewChanged = false;
      notifyCompatibilityRevision();
    });
  };
  if (infoStore?.OnAppOverviewChange) {
    unpatchers.push(
      patchMethod(infoStore, "OnAppOverviewChange", (_thisValue, original, args) => {
        const incoming = Array.isArray(args[0]) ? args[0] : [];
        incomingOverviewChanged = incoming.reduce((changed: boolean, overview: any) => {
          const compatibilityChanged = applyCompatibilityToIncomingOverview(overview);
          const playtimeChanged = applyPlaytimeToOverview(Number(overview?.appid?.()), overview);
          return compatibilityChanged || playtimeChanged || changed;
        }, incomingOverviewChanged);
        const result = original(...args);
        // Some Steam builds expose UpdateAppOverview as a read-only native
        // method. Publish once in a microtask after this input batch instead
        // of allowing that optional lifecycle hook to abort every Steam patch.
        if (!updateOverviewPatched && incomingOverviewChanged) {
          publishFallbackCompatibilityRevision();
        }
        return result;
      })
    );
  }

  if (appStore?.UpdateAppOverview) {
    try {
      unpatchers.push(
        patchMethod(appStore, "UpdateAppOverview", (_thisValue, original, args) => {
          incomingOverviewChanged = false;
          const result = original(...args);
          if (incomingOverviewChanged) notifyCompatibilityRevision();
          return result;
        })
      );
      updateOverviewPatched = true;
    } catch (error) {
      log.warn("bridge", "UpdateAppOverview patch unavailable; using input-batch revision", error);
    }
  }

  // GetAppData is the narrowest durable boundary around native details
  // replacements. Populate a new matched-shortcut details object before any
  // SteamUI caller can observe the transient shortcut-only version. The
  // identity guard keeps ordinary reads and renders allocation-free.
  if (detailsProto?.GetAppData) {
    unpatchers.push(
      patchMethod(detailsProto, "GetAppData", (_thisValue, original, args) => {
        const appId = Number(args[0]);
        const appData = original(...args);
        const details = appData?.details;
        if (!Number.isFinite(appId) || appId <= 0) return appData;
        const playtimeEnabled = !!getPlaytimeOverviewProvider();
        if (!details) {
          knownPlaytimeDetails.delete(appId);
          restorePlaytimeDetails(appId);
          return appData;
        }
        const detailsWereObserved = knownPlaytimeDetails.get(appId) === details;
        if (detailsWereObserved) return appData;
        const hasPlaytimeEntry = !!getPlaytimeOverviewProvider()?.get(appId);
        const nativeOverview = playtimeEnabled && hasPlaytimeEntry ? getNativeOverview(appId) : null;
        knownPlaytimeDetails.set(appId, details);
        applyPlaytimeToDetails(appId, details, nativeOverview);

        const metadata = metadataCache[String(appId)];
        const overview = getOverview(appId);
        if (hasMatchedSteamAppId(metadata) && isNonSteamAppWithoutPatchedMethod(overview)) {
          reassertMatchedAppData(
            appData,
            metadata,
            steamScreenshotsFromMetadata(appId, metadata, details.vecScreenShots),
            appId
          );
        }
        return appData;
      })
    );
  }

  if (appStore?.GetAppOverviewByAppID) {
    unpatchers.push(
      patchMethod(appStore, "GetAppOverviewByAppID", (_thisValue, original, args) => {
        const requestedAppId = Number(args[0]);
        const result = original(...args);
        if (!Number.isFinite(requestedAppId) || requestedAppId <= 0) {
          return result;
        }
        if (result) return result;
        const shortcutAppId = shortcutAppIdForSteamAppId(requestedAppId);
        if (!shortcutAppId || shortcutAppId === requestedAppId) return result;
        try {
          const shortcutOverview = original(shortcutAppId);
          if (isNonSteamAppWithoutPatchedMethod(shortcutOverview)) return shortcutOverview;
        } catch (_error) {
          // Fall through to Steam's native null result.
        }
        return result;
      })
    );
  }

  if (appStore?.GetIconURLForApp) {
    unpatchers.push(
      patchMethod(appStore, "GetIconURLForApp", (_thisValue, original, args) => {
        const overview = args[0];
        if (
          overview?.icon_data !== undefined ||
          !isNonSteamAppWithoutPatchedMethod(overview) ||
          !metadataCache[String(overview.appid)]
        ) {
          return original(...args);
        }
        // Steam requests a shortcut's icon only while it has native shortcut
        // identity. The menu can first render over Game Info before its route
        // changes to AppRunning; do not let that render-only spoof skip hydration.
        return withInCallTruth(metadataState, () => original(...args));
      })
    );
  }

  unpatchers.push(
    patchMethod(detailsProto, "GetDescriptions", (_thisValue, original, args) => {
      const appId = Number(args[0]);
      const overview = getOverview(appId);
      const originalResult = original(...args);
      if (isNonSteamApp(overview)) {
        ensureDetailsOverviewSafeFields(appId);
        const metadata = metadataCache[String(appId)];
        if (metadata) {
          applyMetadata(appId, { deferCompatibilityPublication: true });
          const appData = appDetailsStore?.GetAppData?.(appId);
          // Keep Steam's first-run detail bootstrap intact. Returning Decky data
          // before Steam has created the native details object can make SteamUI
          // render the play bar with an invalid/null AppOverview and crash on
          // BIsApplicationOrTool during the first page open.
          if (appData?.details && appData?.descriptionsData) {
            return appData.descriptionsData;
          }
        } else {
          const lifecycleGeneration = metadataState.compatibilityLifecycleGeneration;
          void ensureMetadataCache().then(() => {
            if (!isCompatibilityLifecycleCurrent(lifecycleGeneration)) return;
            if (metadataCache[String(appId)]) {
              applyMetadata(appId);
              void tryEnrichScreenshotsForApp(appId);
            } else {
              void tryFetchMetadataForApp(appId);
            }
          });
        }
      }
      return originalResult;
    })
  );

  unpatchers.push(
    patchMethod(detailsProto, "GetAssociations", (_thisValue, original, args) => {
      const appId = Number(args[0]);
      const originalResult = original(...args);
      const overview = getOverview(appId);
      if (isNonSteamApp(overview)) ensureDetailsOverviewSafeFields(appId);
      if (isNonSteamApp(overview) && metadataCache[String(appId)]) {
        applyMetadata(appId, { deferCompatibilityPublication: true });
        const appData = appDetailsStore?.GetAppData?.(appId);
        if (appData?.details && appData?.associationData) {
          return appData.associationData;
        }
      }
      return originalResult;
    })
  );


  unpatchers.push(
    patchMethod(overviewProto, "BHasStoreCategory", (thisValue, original, args) => {
      if (isNonSteamApp(thisValue)) {
        const category = Number(args[0]);
        const metadata = metadataCache[String(thisValue.appid)];
        if (metadata?.store_categories?.includes(category)) return true;
      }
      return original(...args);
    })
  );

  if (overviewProto?.BIsModOrShortcut) {
    unpatchers.push(
      safeAfterPatch(overviewProto, "BIsModOrShortcut", function (this: any, _args: any[], ret: any) {
        const appId = Number(this?.appid);
        const hasCache = !!metadataCache[String(appId)];
        // Steam asks this many times per render. These cases keep Steam's answer on every route, so skip reading it.
        if (!bypassTraceEnabled && (ret !== true || !hasCache || metadataState.bypassCounter === -1)) return ret;
        const path = currentRoutePath();
        const isCurrentMatchedRender = isCurrentMatchedRenderRoute(path, appId);
        const bypassCounterBefore = metadataState.bypassCounter;
        const shieldBefore = metadataState.routeShield ? { ...metadataState.routeShield } : null;

        // The precedence rules live in decideBIsModOrShortcut (pure,
        // unit-tested) — see src/steam/spoofDecision.ts.
        const decision = decideBIsModOrShortcut({
          isPatchedNonSteam: isNonSteamAppWithoutPatchedMethod(this),
          originalRet: ret,
          bypassCounter: metadataState.bypassCounter,
          hasCache,
          isCurrentMatchedRenderRoute: isCurrentMatchedRender,
          canRecoverStaleRoute: !isCurrentMatchedRender && canRecoverStaleGameDetailRoute(path, appId),
          consumeShield: () => consumeRouteShield(appId),
        });
        metadataState.bypassCounter = decision.nextBypassCounter;

        const shieldAfter = decision.shieldConsulted
          ? (metadataState.routeShield ? { ...metadataState.routeShield } : null)
          : shieldBefore;
        const shieldState = { before: shieldBefore, after: shieldAfter, hit: decision.shieldHit };
        traceBIsModDecision(
          appId,
          path,
          ret,
          decision.finalRet,
          decision.reason,
          shieldState,
          bypassCounterBefore,
          metadataState.bypassCounter,
          hasCache,
          isCurrentMatchedRender
        );
        if (decision.reason === "truth-window") {
          traceBypassTruthWindowHit(appId, metadataState.bypassCounter);
        }
        return decision.finalRet;
      }).unpatch
    );
  }

  if (detailsProto?.BHasRecentlyLaunched) {
    unpatchers.push(
      safeAfterPatch(detailsProto, "BHasRecentlyLaunched", (_args: any[], ret: any) => {
        const wasIdle = metadataState.bypassCounter === 0;
        metadataState.bypassCounter = 4;
        if (wasIdle) traceBypassArm("BHasRecentlyLaunched");
        return ret;
      }).unpatch
    );
  }

  ["GetGameID", "GetPrimaryAppID"].forEach((methodName) => {
    if (!overviewProto?.[methodName]) return;
    unpatchers.push(
      patchMethod(overviewProto, methodName, (_thisValue, original, args) => {
        return withInCallTruth(metadataState, () => original(...args));
      })
    );
  });

  if (overviewProto?.GetCanonicalReleaseDate) {
    unpatchers.push(
      patchMethod(overviewProto, "GetCanonicalReleaseDate", (thisValue, original, args) => {
        if (isNativeNonSteamShortcut(thisValue)) {
          const releaseDate = nativeReleaseDate(metadataCache[String(thisValue?.appid)]?.release_date);
          if (releaseDate !== undefined) return releaseDate;
        }
        return original(...args);
      })
    );
  }

  if (overviewProto?.GetPerClientData) {
    unpatchers.push(
      safeAfterPatch(overviewProto, "GetPerClientData", (_args: any[], ret: any) => {
        const wasIdle = metadataState.bypassCounter === 0;
        metadataState.bypassCounter = 4;
        if (wasIdle) traceBypassArm("GetPerClientData");
        return ret;
      }).unpatch
    );
  }

  try {
    const isAppDetailsSectionsClass = (candidate: unknown): candidate is { prototype: { GetSections: Function } } =>
      typeof candidate === "function" &&
      typeof (candidate as { prototype?: { GetSections?: unknown } }).prototype?.GetSections === "function";
    const appDetailsSections = findModuleChild((module: any) => {
      if (typeof module !== "object") return undefined;
      for (const prop in module) {
        try {
          if (isAppDetailsSectionsClass(module[prop])) {
            return module[prop];
          }
        } catch (_error) {
          continue;
        }
      }
      return undefined;
    }) ?? findSteamVar(isAppDetailsSectionsClass);
    if (appDetailsSections?.prototype?.GetSections) {
      unpatchers.push(
        safeAfterPatch(
          appDetailsSections.prototype,
          "GetSections",
          function (this: any, _args: any[], ret: Set<string>) {
            const overview = this?.props?.overview;
            const appId = Number(overview?.appid);
            if (appId && isNonSteamApp(overview)) ensureDetailsOverviewSafeFields(appId);
            if (appId && isNonSteamApp(overview) && metadataCache[String(appId)]) {
              metadataState.lastObservedGameDetailAppId = appId;
              const metadata = metadataCache[String(appId)];
              if (metadata?.screenshots?.length) {
                ret.add("screenshots");
              } else {
                void tryEnrichScreenshotsForApp(appId);
              }
              ret.add("community");
              // Add the real Steam Activity section too. News are deliberately
              // served through the Activity feed patch, not the Community feed.
              ret.add("activity");
            }
            return ret;
          }
        ).unpatch
      );
    }
  } catch (error) {
    log.warn("patch", "app details sections patch skipped", error);
  }
  const playtimeOverviewForId = (appId: number) => {
    const overviews = appStore?.m_mapApps;
    return typeof overviews?.get === "function"
      ? overviews.get(appId) ?? null
      : getNativeOverview(appId);
  };
  const refreshPlaytimeOverviews = () => {
    const publications: CompatibilityPublication[] = [];
    for (const appId of getPlaytimeOverviewAppIds()) {
      const overview = playtimeOverviewForId(appId);
      if (!overview) {
        restorePlaytimeOverview(appId);
        continue;
      }
      if (applyPlaytimeToOverview(appId, overview)) {
        publications.push({ appId, overview, allowNativeSteamGame: true });
      }
    }
    publishCompatibilityReplacements(publications);
    for (const [appId, details] of knownPlaytimeDetails) {
      const overview = getPlaytimeOverviewProvider()?.get(appId)
        ? playtimeOverviewForId(appId)
        : null;
      applyPlaytimeToDetails(appId, details as Record<string, unknown>, overview ?? undefined);
    }
  };
  const unsubscribePlaytimeOverview = subscribePlaytimeOverview(refreshPlaytimeOverviews);
  refreshPlaytimeOverviews();
  unpatchers.push(() => {
    unsubscribePlaytimeOverview();
    const publications: CompatibilityPublication[] = [];
    for (const appId of getPlaytimeOverviewAppIds()) {
      if (getPlaytimeOverviewProvider()?.get(appId)) {
        const overview = playtimeOverviewForId(appId);
        if (restorePlaytimeOverview(appId, overview ?? undefined) && overview) {
          publications.push({ appId, overview, allowNativeSteamGame: true });
        }
      } else {
        restorePlaytimeOverview(appId);
      }
    }
    publishCompatibilityReplacements(publications);
    for (const [appId, details] of knownPlaytimeDetails) {
      restorePlaytimeDetails(appId, details as Record<string, unknown>);
    }
    knownPlaytimeDetails.clear();
    clearPlaytimeSnapshots();
  });
};

export const allNonSteamGames = async (): Promise<{ appid: number; name: string; exe?: string; start_dir?: string; launch_options?: string; shortcut_path?: string }[]> => {
  const byId = new Map<number, { appid: number; name: string; exe?: string; start_dir?: string; launch_options?: string; shortcut_path?: string }>();
  const addEntry = (entry: any) => {
    const appid = Number(
      entry?.appid ?? entry?.app_id ?? entry?.unAppID ?? entry?.nAppID ?? entry
    );
    if (!Number.isFinite(appid) || appid <= 0) return;
    const overview = getOverview(appid);
    const nonSteam = entry?.isNonSteam === true || isNonSteamApp(overview);
    if (!nonSteam) return;
    const previous = byId.get(appid) || ({} as { appid?: number; name?: string; exe?: string; start_dir?: string; launch_options?: string; shortcut_path?: string });
    byId.set(appid, {
      ...previous,
      appid,
      name: cleanTitle(
        overview?.display_name ||
          overview?.localized_name ||
          entry?.name ||
          entry?.title ||
          previous.name ||
          `App ${appid}`
      ),
      exe: entry?.exe || previous.exe || "",
      start_dir: entry?.start_dir || previous.start_dir || "",
      launch_options: entry?.launch_options || previous.launch_options || "",
      shortcut_path: entry?.shortcut_path || previous.shortcut_path || "",
    });
  };

  try {
    appStore?.allApps?.forEach?.(addEntry);
    appStore?.m_mapAppOverview?.forEach?.(addEntry);
  } catch (_error) {
    // Continue with backend fallback.
  }

  try {
    const localShortcuts = await import("../backend").then((m) => m.getLocalShortcuts());
    localShortcuts.forEach(addEntry);
  } catch (_error) {
    // Optional fallback.
  }

  return Array.from(byId.values()).sort((a, b) => a.name.localeCompare(b.name));
};
