import { describe, expect, it } from "vitest";
import { DEFAULT_LOGO_POSITION, STEAM_LOGO_ANCHORS } from "../../../steam/customArtwork";
import type { SteamLogoAnchor } from "../../../types";
import { moveLogoAnchor, resizeLogo, type LogoDirection } from "./logoPositionNav";

const moves: [SteamLogoAnchor, LogoDirection, SteamLogoAnchor | null][] = [
  ["UpperLeft", "up", null],
  ["UpperLeft", "down", "BottomLeft"],
  ["UpperLeft", "left", null],
  ["UpperLeft", "right", "UpperCenter"],
  ["UpperCenter", "up", null],
  ["UpperCenter", "down", "CenterCenter"],
  ["UpperCenter", "left", "UpperLeft"],
  ["UpperCenter", "right", null],
  ["CenterCenter", "up", "UpperCenter"],
  ["CenterCenter", "down", "BottomCenter"],
  ["CenterCenter", "left", null],
  ["CenterCenter", "right", null],
  ["BottomLeft", "up", "UpperLeft"],
  ["BottomLeft", "down", null],
  ["BottomLeft", "left", null],
  ["BottomLeft", "right", "BottomCenter"],
  ["BottomCenter", "up", "CenterCenter"],
  ["BottomCenter", "down", null],
  ["BottomCenter", "left", "BottomLeft"],
  ["BottomCenter", "right", null],
];

describe("moveLogoAnchor", () => {
  it.each(moves)("moves %s %s to %s", (anchor, direction, expected) => {
    expect(moveLogoAnchor(anchor, direction)).toBe(expected);
  });

  it("covers all anchor and direction pairs", () => {
    expect(moves).toHaveLength(STEAM_LOGO_ANCHORS.length * 4);
  });
});

describe("resizeLogo", () => {
  it("clamps width and height to 10–100 and returns null at the limits", () => {
    expect(resizeLogo({ ...DEFAULT_LOGO_POSITION, nWidthPct: 12 }, "left"))
      .toEqual({ ...DEFAULT_LOGO_POSITION, nWidthPct: 10 });
    expect(resizeLogo({ ...DEFAULT_LOGO_POSITION, nWidthPct: 10 }, "left")).toBeNull();
    expect(resizeLogo({ ...DEFAULT_LOGO_POSITION, nWidthPct: 98 }, "right"))
      .toEqual({ ...DEFAULT_LOGO_POSITION, nWidthPct: 100 });
    expect(resizeLogo({ ...DEFAULT_LOGO_POSITION, nWidthPct: 100 }, "right")).toBeNull();
    expect(resizeLogo({ ...DEFAULT_LOGO_POSITION, nHeightPct: 12 }, "down"))
      .toEqual({ ...DEFAULT_LOGO_POSITION, nHeightPct: 10 });
    expect(resizeLogo({ ...DEFAULT_LOGO_POSITION, nHeightPct: 10 }, "down")).toBeNull();
    expect(resizeLogo({ ...DEFAULT_LOGO_POSITION, nHeightPct: 98 }, "up"))
      .toEqual({ ...DEFAULT_LOGO_POSITION, nHeightPct: 100 });
    expect(resizeLogo({ ...DEFAULT_LOGO_POSITION, nHeightPct: 100 }, "up")).toBeNull();
  });
});
