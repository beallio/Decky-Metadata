import type {
  FinishedBadgePosition,
  FinishedBadgeSettings,
  ProtonDbBadgeSettings,
} from "../types";

export const oppositeTopCorner = (pos: FinishedBadgePosition): FinishedBadgePosition =>
  pos === "top-left" ? "top-right" : "top-left";

export const isTopCorner = (
  pos: ProtonDbBadgeSettings["coverPosition"],
): pos is FinishedBadgePosition => pos === "top-left" || pos === "top-right";

/**
 * True when both ProtonDB and Finished badges can render on the same cover surface
 * and Finished uses a corner style (Top banner is centered and never collides).
 */
export const badgesShareCoverCornerSpace = (
  proton: Pick<ProtonDbBadgeSettings, "enabled" | "home" | "library">,
  protonEffectiveEnabled: boolean,
  finished: Pick<FinishedBadgeSettings, "enabled" | "home" | "library" | "style">,
): boolean => {
  if (!protonEffectiveEnabled || !proton.enabled || !finished.enabled) return false;
  if (finished.style === "banner") return false;
  return (proton.home && finished.home) || (proton.library && finished.library);
};

/**
 * When ProtonDB settings change, return an updated Finished settings object if
 * both badges now occupy the same top corner on a shared cover surface (auto-swapping
 * Finished to the opposite top corner), or null if no swap is needed.
 */
export const autoSwapFinishedForProtonDbChange = (
  nextProton: ProtonDbBadgeSettings,
  protonEffectiveEnabled: boolean,
  currentFinished: FinishedBadgeSettings,
): FinishedBadgeSettings | null => {
  if (!badgesShareCoverCornerSpace(nextProton, protonEffectiveEnabled, currentFinished)) {
    return null;
  }
  if (!isTopCorner(nextProton.coverPosition)) return null;
  if (currentFinished.coverPosition !== nextProton.coverPosition) return null;
  return {
    ...currentFinished,
    coverPosition: oppositeTopCorner(nextProton.coverPosition),
  };
};

/**
 * When Finished settings change:
 * - If the user explicitly changed `coverPosition` to the top corner ProtonDB currently uses,
 *   keep Finished in the chosen corner and auto-swap ProtonDB to the opposite top corner.
 * - Otherwise (e.g. enabling Finished, enabling Home/Library, or switching away from Top banner),
 *   auto-move Finished to the free top corner so ProtonDB stays where the user placed it.
 */
export const resolveFinishedChangeWithProtonDb = (
  previousFinished: FinishedBadgeSettings,
  nextFinished: FinishedBadgeSettings,
  currentProton: ProtonDbBadgeSettings,
  protonEffectiveEnabled: boolean,
): { finished: FinishedBadgeSettings; protonSwap: ProtonDbBadgeSettings | null } => {
  if (!badgesShareCoverCornerSpace(currentProton, protonEffectiveEnabled, nextFinished)) {
    return { finished: nextFinished, protonSwap: null };
  }
  if (!isTopCorner(currentProton.coverPosition) || nextFinished.coverPosition !== currentProton.coverPosition) {
    return { finished: nextFinished, protonSwap: null };
  }
  if (previousFinished.coverPosition !== nextFinished.coverPosition) {
    return {
      finished: nextFinished,
      protonSwap: {
        ...currentProton,
        coverPosition: oppositeTopCorner(nextFinished.coverPosition),
      },
    };
  }
  return {
    finished: {
      ...nextFinished,
      coverPosition: oppositeTopCorner(currentProton.coverPosition),
    },
    protonSwap: null,
  };
};
