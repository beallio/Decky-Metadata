import type { SteamLogoAnchor, SteamLogoPosition } from "../../../types";

export type LogoDirection = "up" | "down" | "left" | "right";

const ANCHOR_MOVES: Record<SteamLogoAnchor, Partial<Record<LogoDirection, SteamLogoAnchor>>> = {
  UpperLeft: { down: "BottomLeft", right: "UpperCenter" },
  UpperCenter: { down: "CenterCenter", left: "UpperLeft" },
  CenterCenter: { up: "UpperCenter", down: "BottomCenter" },
  BottomLeft: { up: "UpperLeft", right: "BottomCenter" },
  BottomCenter: { up: "CenterCenter", left: "BottomLeft" },
};

export const moveLogoAnchor = (anchor: SteamLogoAnchor, direction: LogoDirection): SteamLogoAnchor | null =>
  ANCHOR_MOVES[anchor][direction] ?? null;

export function resizeLogo(position: SteamLogoPosition, direction: LogoDirection): SteamLogoPosition | null {
  if (direction === "left" || direction === "right") {
    const nWidthPct = Math.min(100, Math.max(10, position.nWidthPct + (direction === "right" ? 5 : -5)));
    return nWidthPct === position.nWidthPct ? null : { ...position, nWidthPct };
  }

  const nHeightPct = Math.min(100, Math.max(10, position.nHeightPct + (direction === "up" ? 5 : -5)));
  return nHeightPct === position.nHeightPct ? null : { ...position, nHeightPct };
}
