import { describe, expect, it, vi } from "vitest";

vi.mock("./api", () => ({ perGameOverallStatistics: vi.fn() }));

import { assignGameColors, rankedGameColors } from "./gameColors";
import { PLAYTIME_EXTENDED_PALETTE as PALETTE } from "./components/reportsStyles";

const game = (id: string, totalTime: number) => ({ game: { id, name: `Game ${id}` }, totalTime });

describe("game colors", () => {
  it("gives each game the same color in every view, ranked by all-time play time", () => {
    const ranked = rankedGameColors([game("b", 100), game("a", 300), game("c", 200)]);
    expect([...ranked]).toEqual([["a", PALETTE[0]], ["c", PALETTE[1]], ["b", PALETTE[2]]]);
    // A week and a single day with different rankings still use each game's ranked color.
    expect(assignGameColors(["b", "a"], ranked)).toEqual(new Map([["b", PALETTE[2]], ["a", PALETTE[0]]]));
    expect(assignGameColors(["c"], ranked)).toEqual(new Map([["c", PALETTE[1]]]));
  });

  it("never reuses a color inside one view when ranked colors collide or a game is unranked", () => {
    const allTime = Array.from({ length: PALETTE.length + 1 }, (_, index) => game(`g${index}`, 1000 - index));
    const ranked = rankedGameColors(allTime);
    // g0 and g12 share a ranked color; the later one in the view takes the first free color.
    const colors = assignGameColors(["g0", `g${PALETTE.length}`, "new"], ranked);
    expect(colors.get("g0")).toBe(PALETTE[0]);
    expect(colors.get(`g${PALETTE.length}`)).toBe(PALETTE[1]);
    expect(colors.get("new")).toBe(PALETTE[2]);
  });
});
