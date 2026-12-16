import { describe, expect, it } from "vitest";
import type { FinishedBadgeSettings, ProtonDbBadgeSettings } from "../types";
import {
  autoSwapFinishedForProtonDbChange,
  badgesShareCoverCornerSpace,
  oppositeTopCorner,
  resolveFinishedChangeWithProtonDb,
} from "./badgeCorners";

const baseProton: ProtonDbBadgeSettings = {
  enabled: true,
  home: true,
  library: true,
  gameView: true,
  store: true,
  focusOnly: false,
  coverPosition: "top-left",
};

const baseFinished: FinishedBadgeSettings = {
  enabled: true,
  contextMenu: true,
  home: true,
  library: true,
  focusOnly: false,
  style: "medallion",
  coverPosition: "top-right",
  accent: "green",
  icon: "check",
  opacity: 100,
  customAccentColor: null,
  playtimeCoverStyle: "banner",
  playtimeRowTag: "when_no_badge",
};

describe("badgeCorners auto-swap", () => {
  it("computes the opposite top corner", () => {
    expect(oppositeTopCorner("top-left")).toBe("top-right");
    expect(oppositeTopCorner("top-right")).toBe("top-left");
  });

  it("auto-swaps Finished when ProtonDB picks Finished's top corner on a shared surface", () => {
    const nextProton: ProtonDbBadgeSettings = { ...baseProton, coverPosition: "top-right" };
    expect(autoSwapFinishedForProtonDbChange(nextProton, true, baseFinished)).toEqual({
      ...baseFinished,
      coverPosition: "top-left",
    });
  });

  it("does not swap Finished when ProtonDB picks bottom-left, uses a disjoint surface, or Finished is Top banner", () => {
    expect(
      autoSwapFinishedForProtonDbChange({ ...baseProton, coverPosition: "bottom-left" }, true, baseFinished),
    ).toBeNull();
    expect(
      autoSwapFinishedForProtonDbChange(
        { ...baseProton, coverPosition: "top-right", home: true, library: false },
        true,
        { ...baseFinished, home: false, library: true },
      ),
    ).toBeNull();
    expect(
      autoSwapFinishedForProtonDbChange(
        { ...baseProton, coverPosition: "top-right" },
        true,
        { ...baseFinished, style: "banner" },
      ),
    ).toBeNull();
    expect(
      autoSwapFinishedForProtonDbChange({ ...baseProton, coverPosition: "top-right" }, false, baseFinished),
    ).toBeNull();
  });

  it("auto-swaps ProtonDB when the user explicitly picks ProtonDB's top corner in Finished settings", () => {
    const requested: FinishedBadgeSettings = { ...baseFinished, coverPosition: "top-left" };
    const result = resolveFinishedChangeWithProtonDb(baseFinished, requested, baseProton, true);
    expect(result.finished.coverPosition).toBe("top-left");
    expect(result.protonSwap).toEqual({ ...baseProton, coverPosition: "top-right" });
  });

  it("moves Finished to the free top corner when enabling Finished or switching from Top banner without disturbing ProtonDB", () => {
    const prevBanner: FinishedBadgeSettings = {
      ...baseFinished,
      style: "banner",
      coverPosition: "top-left",
    };
    const nextMedallion: FinishedBadgeSettings = { ...prevBanner, style: "medallion" };
    const result = resolveFinishedChangeWithProtonDb(prevBanner, nextMedallion, baseProton, true);
    expect(result.finished.coverPosition).toBe("top-right");
    expect(result.protonSwap).toBeNull();
  });

  it("reports shared cover corner space only when both badges overlap on Home or Library with a corner style", () => {
    expect(badgesShareCoverCornerSpace(baseProton, true, baseFinished)).toBe(true);
    expect(badgesShareCoverCornerSpace({ ...baseProton, enabled: false }, true, baseFinished)).toBe(false);
    expect(badgesShareCoverCornerSpace(baseProton, true, { ...baseFinished, enabled: false })).toBe(false);
  });
});
