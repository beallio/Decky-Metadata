import React, { useEffect, useState } from "react";
import { getActiveControllerInfo, type ActiveControllerInternals } from "./controllerTypes";
import { findSteamModuleBySource, findSteamVar } from "./steamUiModules";
import { steamUiWindow } from "./steamUiHost";

export const SteamActionButton = { LeftBumper: 12, RightBumper: 13, LeftTrigger: 14, RightTrigger: 15 } as const;
export type SteamActionButtonValue = (typeof SteamActionButton)[keyof typeof SteamActionButton];

const FALLBACK_GLYPHS: Record<SteamActionButtonValue, string> = {
  [SteamActionButton.LeftBumper]: "/steaminputglyphs/sd_l1.svg",
  [SteamActionButton.RightBumper]: "/steaminputglyphs/sd_r1.svg",
  [SteamActionButton.LeftTrigger]: "/steaminputglyphs/sd_l2.svg",
  [SteamActionButton.RightTrigger]: "/steaminputglyphs/sd_r2.svg",
};

const XBOX_GLYPHS: Record<SteamActionButtonValue, string> = {
  [SteamActionButton.LeftBumper]: "/steaminputglyphs/xbox_lb.svg",
  [SteamActionButton.RightBumper]: "/steaminputglyphs/xbox_rb.svg",
  [SteamActionButton.LeftTrigger]: "/steaminputglyphs/xbox_lt.svg",
  [SteamActionButton.RightTrigger]: "/steaminputglyphs/xbox_rt.svg",
};

const PS4_GLYPHS: Record<SteamActionButtonValue, string> = {
  [SteamActionButton.LeftBumper]: "/steaminputglyphs/ps4_l1.svg",
  [SteamActionButton.RightBumper]: "/steaminputglyphs/ps4_r1.svg",
  [SteamActionButton.LeftTrigger]: "/steaminputglyphs/ps4_l2.svg",
  [SteamActionButton.RightTrigger]: "/steaminputglyphs/ps4_r2.svg",
};

const PS5_GLYPHS: Record<SteamActionButtonValue, string> = {
  [SteamActionButton.LeftBumper]: "/steaminputglyphs/ps5_l1.svg",
  [SteamActionButton.RightBumper]: "/steaminputglyphs/ps5_r1.svg",
  [SteamActionButton.LeftTrigger]: "/steaminputglyphs/ps5_l2.svg",
  [SteamActionButton.RightTrigger]: "/steaminputglyphs/ps5_r2.svg",
};

const SWITCH_GLYPHS: Record<SteamActionButtonValue, string> = {
  [SteamActionButton.LeftBumper]: "/steaminputglyphs/switch_l.svg",
  [SteamActionButton.RightBumper]: "/steaminputglyphs/switch_r.svg",
  [SteamActionButton.LeftTrigger]: "/steaminputglyphs/switch_zl.svg",
  [SteamActionButton.RightTrigger]: "/steaminputglyphs/switch_zr.svg",
};

const CONTROLLER_TYPE_GLYPHS: Record<number, Record<SteamActionButtonValue, string>> = {
  30: XBOX_GLYPHS,
  31: XBOX_GLYPHS,
  32: XBOX_GLYPHS,
  33: PS4_GLYPHS,
  34: PS4_GLYPHS,
  38: SWITCH_GLYPHS,
  39: SWITCH_GLYPHS,
  40: SWITCH_GLYPHS,
  41: SWITCH_GLYPHS,
  42: SWITCH_GLYPHS,
  43: XBOX_GLYPHS,
  45: PS5_GLYPHS,
  46: XBOX_GLYPHS,
};

type Mapper = (button: SteamActionButtonValue) => { eControllerSource: number; eControllerModeInput: number };
type GlyphLookup = (
  source: number,
  input: number,
  controllerType: number,
  controllerStyle: number,
  knockout: boolean,
) => { strPath: string; bPillShapedIcon: boolean } | undefined;
type GlyphInfoValue = {
  nControllerType?: number;
  nControllerStyle?: number;
};
type GlyphInfo = GlyphInfoValue & {
  GetValue?: () => GlyphInfoValue | undefined;
  Subscribe?: (callback: () => void) => { Unsubscribe?: () => void };
};
type SteamGlyphWindowLike = {
  FocusNavController?: { NavigationSourceGlyphInfo?: GlyphInfo };
  SteamUIStore?: {
    m_WindowStore?: {
      GamepadUIMainWindowInstance?: { m_BrowserWindow?: { FocusNavController?: { NavigationSourceGlyphInfo?: GlyphInfo } } };
      MainWindowInstance?: { m_BrowserWindow?: { FocusNavController?: { NavigationSourceGlyphInfo?: GlyphInfo } } };
    };
  };
};

const readGlyphInfoFromContext = (context: SteamGlyphWindowLike | undefined): GlyphInfo | undefined => {
  if (!context) return undefined;
  try {
    const direct = context.FocusNavController?.NavigationSourceGlyphInfo;
    if (direct) return direct;
  } catch {
    // Ignore restricted FocusNavController access.
  }
  try {
    const windowStore = context.SteamUIStore?.m_WindowStore;
    const gamepadInfo = windowStore?.GamepadUIMainWindowInstance?.m_BrowserWindow?.FocusNavController?.NavigationSourceGlyphInfo;
    if (gamepadInfo) return gamepadInfo;
    const mainInfo = windowStore?.MainWindowInstance?.m_BrowserWindow?.FocusNavController?.NavigationSourceGlyphInfo;
    if (mainInfo) return mainInfo;
  } catch {
    // Ignore missing or restricted SteamUIStore internals.
  }
  return undefined;
};

const findNavigationSourceGlyphInfo = (): GlyphInfo | undefined => {
  let host: SteamGlyphWindowLike | undefined;
  try {
    host = steamUiWindow() as SteamGlyphWindowLike | undefined;
  } catch {
    host = undefined;
  }
  return readGlyphInfoFromContext(host) ?? readGlyphInfoFromContext(globalThis as unknown as SteamGlyphWindowLike);
};

const findActiveControllerGlyphInfo = (): GlyphInfoValue | undefined => {
  let host: ActiveControllerInternals | undefined;
  try {
    host = steamUiWindow() as ActiveControllerInternals | undefined;
  } catch {
    host = undefined;
  }
  const fromHost = host ? getActiveControllerInfo(host) : null;
  if (fromHost) return fromHost;
  if (host === (globalThis as unknown)) return undefined;
  return getActiveControllerInfo(globalThis as unknown as ActiveControllerInternals) ?? undefined;
};

const readGlyphInfoValue = (glyphInfo: GlyphInfo | undefined): GlyphInfoValue | undefined => {
  if (!glyphInfo) return undefined;
  try {
    const value = typeof glyphInfo.GetValue === "function" ? glyphInfo.GetValue() : glyphInfo;
    return value && typeof value === "object" ? value : undefined;
  } catch {
    return undefined;
  }
};

const controllerTypeGlyph = (controllerType: unknown, button: SteamActionButtonValue): string | undefined => {
  if (typeof controllerType !== "number") return undefined;
  return CONTROLLER_TYPE_GLYPHS[controllerType]?.[button];
};

let mapper: Mapper | undefined;
let glyphLookup: GlyphLookup | undefined;
let helpersMissedAt: number | undefined;
let helperDiscoveryAttempts = 0;
const GLYPH_RETRY_INTERVAL = 2000;
const GLYPH_MAX_DISCOVERY_ATTEMPTS = 10;

const sourceOf = (value: unknown): string => typeof value === "function" ? Function.prototype.toString.call(value) : "";
const isMapper = (value: unknown): value is Mapper => {
  const source = sourceOf(value);
  return source.includes("eControllerModeInput") && source.includes("RearRightLower");
};
const isGlyphLookup = (value: unknown): value is GlyphLookup => {
  const source = sourceOf(value);
  return source.includes("bKnockout") && source.includes("eControllerStyle");
};

const findGlyphHelpers = (): boolean => {
  if (mapper && glyphLookup) return true;
  if (helperDiscoveryAttempts >= GLYPH_MAX_DISCOVERY_ATTEMPTS) return false;
  // A little under the timer interval, so each 2 s retry tick runs one shared lookup.
  if (helpersMissedAt !== undefined && Date.now() - helpersMissedAt < GLYPH_RETRY_INTERVAL - 100) return false;
  helperDiscoveryAttempts += 1;
  let foundMapper: Mapper | undefined;
  let foundLookup: GlyphLookup | undefined;
  try {
    const module = findSteamModuleBySource(["Couldn't generate controller glyph"]);
    if (module && typeof module === "object") {
      const exports = Object.values(module);
      foundMapper = exports.find(isMapper);
      foundLookup = exports.find(isGlyphLookup);
    }
  } catch {
    // Continue to the ESM variable finder if webpack lookup is unavailable.
  }
  if (!foundMapper) {
    try { foundMapper = findSteamVar(isMapper) as Mapper | undefined; } catch { foundMapper = undefined; }
  }
  if (!foundLookup) {
    try { foundLookup = findSteamVar(isGlyphLookup) as GlyphLookup | undefined; } catch { foundLookup = undefined; }
  }
  if (foundMapper && foundLookup) {
    mapper = foundMapper;
    glyphLookup = foundLookup;
    helpersMissedAt = undefined;
    return true;
  }
  helpersMissedAt = Date.now();
  return false;
};

export const resetSteamGlyphCacheForTests = () => {
  mapper = undefined;
  glyphLookup = undefined;
  helpersMissedAt = undefined;
  helperDiscoveryAttempts = 0;
};

export function SteamActionGlyph({
  button,
  className,
  style,
}: {
  button: SteamActionButtonValue;
  className?: string;
  style?: React.CSSProperties;
}): JSX.Element {
  const [, rerender] = useState(0);
  useEffect(() => {
    try {
      const info = findNavigationSourceGlyphInfo();
      const subscription = info?.Subscribe?.(() => rerender((revision) => revision + 1));
      return () => {
        try { subscription?.Unsubscribe?.(); } catch { /* Steam windows may close before the glyph unmounts. */ }
      };
    } catch {
      return undefined;
    }
  }, []);
  useEffect(() => {
    if (findGlyphHelpers() || helperDiscoveryAttempts >= GLYPH_MAX_DISCOVERY_ATTEMPTS) return undefined;
    const timer = setInterval(() => {
      if (findGlyphHelpers()) rerender((revision) => revision + 1);
      if ((mapper && glyphLookup) || helperDiscoveryAttempts >= GLYPH_MAX_DISCOVERY_ATTEMPTS) clearInterval(timer);
    }, GLYPH_RETRY_INTERVAL);
    return () => clearInterval(timer);
  }, []);

  const fallback = FALLBACK_GLYPHS[button];
  const info = findActiveControllerGlyphInfo() ?? readGlyphInfoValue(findNavigationSourceGlyphInfo());
  let strPath: string | undefined;
  try {
    if (findGlyphHelpers() && info && typeof info.nControllerType === "number") {
      const m = mapper!(button);
      strPath = glyphLookup!(m.eControllerSource, m.eControllerModeInput, info.nControllerType, info.nControllerStyle ?? 0, false)?.strPath;
    }
  } catch {
    strPath = undefined;
  }
  const resolved = strPath || controllerTypeGlyph(info?.nControllerType, button) || fallback;
  return <img src={resolved} className={className} style={style} alt="" aria-hidden />;
}
