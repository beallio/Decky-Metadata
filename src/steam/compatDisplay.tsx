import { createElement, type ComponentType, type ElementType } from "react";

export type CompatDisplayHook = () => [boolean, number];

/** Overview field the native indicator reads for a display value; null for 0/unknown. */
export const compatFieldForDisplay = (display: number) => {
  switch (display) {
    case 1: return "steam_deck_compat_category";
    case 2:
    case 5: return "steam_os_compat_category";
    case 3: return "steam_machine_compat_category";
    case 4: return "steam_frame_compat_category";
    default: return null;
  }
};

/** Find Steam's style hook by source fingerprints; null when absent. */
const isCompatDisplayHook = (value: unknown): value is CompatDisplayHook => {
  if (typeof value !== "function") return false;
  try {
    const source = value.toString();
    return source.includes("bForceShowCompatInfo") &&
      source.includes("FORCED_DISPLAY_MODE") &&
      source.includes("steammachine");
  } catch {
    return false;
  }
};

export const findSteamCompatDisplayHook = (
  findModulesBySource: (fragments: string[]) => unknown[] | unknown,
  findSteamVar?: (filter: (value: unknown) => boolean) => unknown,
): CompatDisplayHook | null => {
  let candidates: unknown;
  try {
    candidates = findModulesBySource(["bForceShowCompatInfo", "FORCED_DISPLAY_MODE"]);
  } catch {
    candidates = [];
  }
  const modules = Array.isArray(candidates) ? candidates : [candidates];
  const matches = new Set<CompatDisplayHook>();
  for (const module of modules) {
    if (!module || typeof module !== "object") continue;
    let keys: string[];
    try {
      keys = Object.keys(module);
    } catch {
      continue;
    }
    for (const key of keys) {
      let exported: unknown;
      try {
        exported = (module as Record<string, unknown>)[key];
      } catch {
        continue;
      }
      if (isCompatDisplayHook(exported)) matches.add(exported);
    }
  }
  if (matches.size === 1) return matches.values().next().value ?? null;
  if (matches.size > 1 || !findSteamVar) return null;
  try {
    const standalone = findSteamVar(isCompatDisplayHook);
    return isCompatDisplayHook(standalone) ? standalone : null;
  } catch {
    return null;
  }
};

const compatCategoryFor = (overview: any, display: number): number => {
  const field = compatFieldForDisplay(display);
  if (!field) return 0;
  try {
    const category = Number(overview?.[field]);
    return Number.isFinite(category) ? category : 0;
  } catch {
    return 0;
  }
};

export type OwnedCompatIndicatorOptions = {
  /**
   * Non-Steam shortcuts can have a Deck-only user override while SteamOS asks
   * for another device row. Fall back to the Deck row only when that requested
   * row has no category, keeping native per-device rows authoritative.
   */
  fallbackToDeck?: boolean;
};

export const makeOwnedCompatIndicator = (
  native: ElementType,
  hook: CompatDisplayHook | null,
  fallbackDisplay: number | null,
  options: OwnedCompatIndicatorOptions = {},
): ComponentType<{ overview: any; forcedDisplay?: number; className?: string }> => {
  return function OwnedCompatIndicator({ overview, forcedDisplay, className }) {
    const hookResult: unknown = hook ? hook() : null;
    let show: boolean;
    let hookDisplay: number;
    if (hook) {
      if (!Array.isArray(hookResult) || hookResult.length !== 2 || typeof hookResult[0] !== "boolean" || typeof hookResult[1] !== "number" || !Number.isFinite(hookResult[1])) {
        return null;
      }
      [show, hookDisplay] = hookResult;
    } else {
      show = fallbackDisplay !== null;
      hookDisplay = fallbackDisplay ?? 0;
    }
    if (!show) return null;

    const override = typeof forcedDisplay === "number" && Number.isFinite(forcedDisplay) ? forcedDisplay : undefined;
    let display = override ?? hookDisplay;
    let category = compatCategoryFor(overview, display);
    if (options.fallbackToDeck && override === undefined && category <= 0 && display !== 1) {
      const deckCategory = compatCategoryFor(overview, 1);
      if (deckCategory > 0) {
        display = 1;
        category = deckCategory;
      }
    }
    if (!compatFieldForDisplay(display) || category <= 0) return null;
    return createElement(native, { display, overview, className });
  };
};
