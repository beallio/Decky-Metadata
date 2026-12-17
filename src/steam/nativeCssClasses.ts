import { steamUiWindow } from "./steamUiHost";

export type NativeCssClassKey =
  | "appDetailsHeader"
  | "appDetailsInnerContainer"
  | "playSection"
  | "appDetailsRoot"
  | "appActionButton"
  | "appButtons"
  | "gameInfoQuickLinks"
  | "gameInfoContainer"
  | "appGameInfoContainer"
  | "topCapsule"
  | "headerBackgroundImage"
  | "headerImgContainer"
  | "headerImgSrc"
  | "headerTopGradient"
  | "boxSizerContainer"
  | "boxSizerValidRegion"
  | "boxSizer"
  | "titleImageContainer"
  | "titleLogo"
  | "titleLogoLoaded"
  | "logoUpperLeft"
  | "logoUpperCenter"
  | "logoCenterCenter"
  | "logoBottomLeft"
  | "logoBottomCenter"
  | "fullscreenEnterStart"
  | "fullscreenEnterActive"
  | "fullscreenEnterDone"
  | "fullscreenExitStart"
  | "fullscreenExitActive"
  | "fullscreenExitDone"
  | "cloudStatusRow"
  | "menuButton"
  | "controllerConfigButton"
  | "gameStatsSection"
  | "playBar"
  | "deckVerifiedInfo"
  | "deckVerifiedDetails"
  | "deckVerifiedFocused"
  | "gameDescription"
  | "descriptionInnerContainer"
  | "libraryItemBox"
  | "libraryItemDraggable"
  | "libraryItemIcons"
  | "libraryItemOverlayInnerArea"
  | "recentGamesContainer"
  | "recentGamesBackgroundImages"
  | "recentGamesBackgroundImage"
  | "recentGamesBackgroundContainer"
  | "playButton"
  | "deckCompat"
  | "gameCapsule";

// Rejects leading hyphen + digit (e.g. "-1abc"), which causes querySelector to throw.
const CSS_IDENTIFIER_RE = /^-?[A-Za-z_][A-Za-z0-9_-]*$/;
const CSS_CLASS_SELECTOR_RE = /\.(-?[A-Za-z_][A-Za-z0-9_-]*)/g;
const GLOBAL_MIRROR_KEY = "__DECKY_METADATA_NATIVE_CLASSES__";
const MAX_RULE_NODES = 100_000;

export type CssRuleLike = {
  selectorText?: unknown;
  cssRules?: ArrayLike<CssRuleLike> | null;
};

export type StyleSheetLike = {
  href?: string | null;
  cssRules?: ArrayLike<CssRuleLike> | null;
};

export type SheetScanState = {
  scannedHrefs: Set<string>;
  seenClasses: Set<string>;
};

export type SelectActiveCssClassesResult = {
  classes: Partial<Record<NativeCssClassKey, string>>;
  readableSheets: number;
  usedFallback: boolean;
};

let translatedClasses: Partial<Record<NativeCssClassKey, string>> = {};
const listeners = new Set<() => void>();

export function isValidCssIdentifier(value: unknown): value is string {
  return typeof value === "string" && CSS_IDENTIFIER_RE.test(value);
}

export function isSteamCssHref(href: unknown): href is string {
  if (typeof href !== "string" || !href.includes("/css/")) return false;
  return (
    href.startsWith("/") ||
    href.startsWith("https://steamloopback.host/") ||
    href.startsWith("http://steamloopback.host/") ||
    href.startsWith("https://127.0.0.1") ||
    href.startsWith("http://127.0.0.1")
  );
}

function mirrorToSteamWindow(next: Partial<Record<NativeCssClassKey, string>>): void {
  try {
    const host = steamUiWindow() as Record<string, unknown> | undefined;
    if (host && typeof host === "object") {
      host[GLOBAL_MIRROR_KEY] = { ...next };
    }
  } catch {
    // Steam UI window may not be attached yet in unit tests or early boot.
  }
  try {
    (globalThis as Record<string, unknown>)[GLOBAL_MIRROR_KEY] = { ...next };
  } catch {
    // Ignore read-only globals.
  }
}

function mapsEqual(
  a: Partial<Record<NativeCssClassKey, string>>,
  b: Partial<Record<NativeCssClassKey, string>>,
): boolean {
  const keysA = Object.keys(a) as NativeCssClassKey[];
  const keysB = Object.keys(b) as NativeCssClassKey[];
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

export function setNativeCssClasses(
  raw: Record<string, unknown> | null | undefined,
): void {
  const next: Partial<Record<NativeCssClassKey, string>> = {};
  if (raw && typeof raw === "object") {
    for (const [key, value] of Object.entries(raw)) {
      if (isValidCssIdentifier(value)) {
        next[key as NativeCssClassKey] = value;
      }
    }
  }
  const changed = !mapsEqual(translatedClasses, next);
  translatedClasses = next;
  mirrorToSteamWindow(next);
  if (!changed) return;
  for (const listener of Array.from(listeners)) {
    try {
      listener();
    } catch {
      // Listener errors must never block class hydration.
    }
  }
}

export function getNativeCssClass(key: NativeCssClassKey): string | undefined {
  const value = translatedClasses[key];
  return isValidCssIdentifier(value) ? value : undefined;
}

export function resolveSteamCssClass(
  primary: unknown,
  key: NativeCssClassKey,
): string | undefined {
  if (isValidCssIdentifier(primary)) return primary;
  return getNativeCssClass(key);
}

export function subscribeNativeCssClasses(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function createSheetScanState(): SheetScanState {
  return { scannedHrefs: new Set<string>(), seenClasses: new Set<string>() };
}

function collectClassesFromRules(
  rules: ArrayLike<CssRuleLike>,
  target: Set<string>,
  remaining: { count: number },
): void {
  const stack: Array<ArrayLike<CssRuleLike>> = [rules];
  while (stack.length > 0 && remaining.count > 0) {
    const list = stack.pop()!;
    const len = list.length;
    for (let i = 0; i < len && remaining.count > 0; i += 1) {
      remaining.count -= 1;
      const rule = list[i];
      if (!rule || typeof rule !== "object") continue;
      // Shape check instead of `instanceof CSSStyleRule`: rules come from other Steam windows.
      if (typeof rule.selectorText === "string" && rule.selectorText.includes(".")) {
        CSS_CLASS_SELECTOR_RE.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = CSS_CLASS_SELECTOR_RE.exec(rule.selectorText)) !== null) {
          target.add(match[1]);
        }
      }
      // Recurse into grouping/nested rules (@media, @supports, @layer, @container, nested rules).
      let nested: ArrayLike<CssRuleLike> | null | undefined;
      try {
        nested = rule.cssRules;
      } catch {
        nested = undefined;
      }
      if (nested && nested.length > 0) {
        stack.push(nested);
      }
    }
  }
}

/**
 * Pure active-class selector.
 * Scans Steam's loaded `/css/` stylesheets (deduplicated by `href`, marking a sheet
 * scanned only after its `cssRules` read succeeds) and picks the highest-priority
 * candidate present in the active stylesheets.
 *
 * When at least one Steam stylesheet was readable, keys with no active match are
 * omitted (`undefined`) so stale classes never leak. When zero Steam stylesheets
 * could be read, falls back to the first valid candidate per key.
 */
export function selectActiveCssClasses(
  candidates: Record<string, readonly unknown[] | undefined>,
  sheets: Iterable<StyleSheetLike>,
  state: SheetScanState = createSheetScanState(),
): SelectActiveCssClassesResult {
  const cleanCandidates = new Map<NativeCssClassKey, string[]>();
  const firstChoices: string[] = [];
  for (const [key, rawList] of Object.entries(candidates)) {
    if (!Array.isArray(rawList)) continue;
    const valid: string[] = [];
    for (const item of rawList) {
      if (isValidCssIdentifier(item) && !valid.includes(item)) {
        valid.push(item);
      }
    }
    if (valid.length > 0) {
      cleanCandidates.set(key as NativeCssClassKey, valid);
      firstChoices.push(valid[0]);
    }
  }

  let readableSheets = state.scannedHrefs.size;
  const allFirstMatched = (): boolean =>
    firstChoices.length > 0 && firstChoices.every((cls) => state.seenClasses.has(cls));

  const remaining = { count: MAX_RULE_NODES };
  for (const sheet of sheets) {
    if (!sheet || !isSteamCssHref(sheet.href)) continue;
    if (state.scannedHrefs.has(sheet.href)) continue;
    if (allFirstMatched()) break;
    let rules: ArrayLike<CssRuleLike> | null | undefined;
    try {
      rules = sheet.cssRules;
    } catch {
      // Sheet may still be loading or cross-origin; do NOT mark as scanned so it retries later.
      continue;
    }
    if (!rules) continue;
    collectClassesFromRules(rules, state.seenClasses, remaining);
    // Mark scanned only if we finished reading this sheet cleanly without hitting the node cap.
    if (remaining.count > 0) {
      state.scannedHrefs.add(sheet.href);
      readableSheets += 1;
    }
  }

  const classes: Partial<Record<NativeCssClassKey, string>> = {};
  const usedFallback = readableSheets === 0;
  for (const [key, list] of cleanCandidates.entries()) {
    if (usedFallback) {
      classes[key] = list[0];
      continue;
    }
    const matched = list.find((candidate) => state.seenClasses.has(candidate));
    if (matched) {
      classes[key] = matched;
    }
  }

  return { classes, readableSheets, usedFallback };
}
