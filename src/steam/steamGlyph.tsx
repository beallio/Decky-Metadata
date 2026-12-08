import React, { useEffect, useState } from "react";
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

type Mapper = (button: SteamActionButtonValue) => { eControllerSource: number; eControllerModeInput: number };
type GlyphLookup = (
  source: number,
  input: number,
  controllerType: number,
  controllerStyle: number,
  knockout: boolean,
) => { strPath: string; bPillShapedIcon: boolean } | undefined;
type GlyphInfo = {
  nControllerType?: number;
  nControllerStyle?: number;
  GetValue?: () => { nControllerType: number; nControllerStyle: number };
  Subscribe?: (callback: () => void) => { Unsubscribe?: () => void };
};

let mapper: Mapper | undefined;
let glyphLookup: GlyphLookup | undefined;
let helpersMissedAt: number | undefined;
const GLYPH_RETRY_INTERVAL = 2000;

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
  // A little under the timer interval, so each 2 s retry tick runs one shared lookup.
  if (helpersMissedAt !== undefined && Date.now() - helpersMissedAt < GLYPH_RETRY_INTERVAL - 100) return false;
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
    let info: GlyphInfo | undefined;
    try {
      const host = steamUiWindow() as typeof globalThis & { FocusNavController?: { NavigationSourceGlyphInfo?: GlyphInfo } };
      info = host.FocusNavController?.NavigationSourceGlyphInfo ?? (globalThis as typeof globalThis & {
        FocusNavController?: { NavigationSourceGlyphInfo?: GlyphInfo };
      }).FocusNavController?.NavigationSourceGlyphInfo;
      const subscription = info?.Subscribe?.(() => rerender((revision) => revision + 1));
      return () => {
        try { subscription?.Unsubscribe?.(); } catch { /* Steam windows may close before the glyph unmounts. */ }
      };
    } catch {
      return undefined;
    }
  }, []);
  useEffect(() => {
    if (findGlyphHelpers()) return undefined;
    let attempts = 0;
    const timer = setInterval(() => {
      attempts += 1;
      if (findGlyphHelpers()) rerender((revision) => revision + 1);
      if ((mapper && glyphLookup) || attempts >= 10) clearInterval(timer);
    }, GLYPH_RETRY_INTERVAL);
    return () => clearInterval(timer);
  }, []);

  const fallback = FALLBACK_GLYPHS[button];
  let strPath: string | undefined;
  try {
    if (findGlyphHelpers()) {
      const host = steamUiWindow() as typeof globalThis & { FocusNavController?: { NavigationSourceGlyphInfo?: GlyphInfo } };
      const info = (host.FocusNavController?.NavigationSourceGlyphInfo ?? (globalThis as typeof globalThis & {
        FocusNavController?: { NavigationSourceGlyphInfo?: GlyphInfo };
      }).FocusNavController?.NavigationSourceGlyphInfo)?.GetValue?.();
      if (info) {
        const m = mapper!(button);
        strPath = glyphLookup!(m.eControllerSource, m.eControllerModeInput, info.nControllerType, info.nControllerStyle, false)?.strPath;
      }
    }
  } catch {
    strPath = undefined;
  }
  return <img src={strPath || fallback} className={className} style={style} alt="" aria-hidden />;
}
