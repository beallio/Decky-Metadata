import { describe, expect, it } from "vitest";
import { assignTimelineLanes, TIMELINE_MIN_BLOCK_MIN } from "./timeline";

describe("assignTimelineLanes", () => {
  it("separates minimum-width sessions whose rendered windows overlap", () => {
    const first = { key: "first", startMin: 600, durMin: 2 };
    const second = { key: "second", startMin: 610, durMin: 2 };
    const { items, laneCount } = assignTimelineLanes([second, first]);

    expect(items.map((item) => [item.key, item.lane])).toEqual([
      ["first", 0],
      ["second", 1],
    ]);
    expect(laneCount).toBe(2);
    // The rendered 10:00 block extends past 10:10 because the day's 0.8% minimum is wider than 2 minutes.
    expect(600 + TIMELINE_MIN_BLOCK_MIN).toBeGreaterThan(610);
  });

  it("reuses a lane once the previous rendered window has ended", () => {
    const first = { key: "first", startMin: 600, durMin: 2 };
    const second = { key: "second", startMin: 613, durMin: 2 };
    const { items, laneCount } = assignTimelineLanes([first, second]);

    expect(items.map((item) => [item.key, item.lane])).toEqual([
      ["first", 0],
      ["second", 0],
    ]);
    expect(laneCount).toBe(1);
    // 10:13 starts after the 10:00 block's minimum rendered width ends (600 + 11.52 = 611.52).
    expect(613).toBeGreaterThan(600 + TIMELINE_MIN_BLOCK_MIN);
  });
});
