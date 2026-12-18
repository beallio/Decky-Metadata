import { describe, expect, it } from "vitest";
import { formatPlaytimeDate, formatPlaytimeDuration } from "./formatters";

describe("PlayTime formatters", () => {
  it("renders long durations in total hours or day/hour parts and respects seconds", () => {
    expect(formatPlaytimeDuration(90_061, { showTimeInHours: true, showSeconds: true })).toBe("25 h 1 min 1 s");
    expect(formatPlaytimeDuration(90_061, { showTimeInHours: false, showSeconds: true })).toBe("1 d 1 h 1 min 1 s");
    expect(formatPlaytimeDuration(3_661, { showTimeInHours: true, showSeconds: false })).toBe("1 h 1 min");
  });
  it("shows zero and sub-minute durations in the selected units", () => {
    expect(formatPlaytimeDuration(0, { showTimeInHours: true, showSeconds: false })).toBe("0 min");
    expect(formatPlaytimeDuration(30, { showTimeInHours: true, showSeconds: false })).toBe("0 min");
    expect(formatPlaytimeDuration(0, { showTimeInHours: true, showSeconds: true })).toBe("0 s");
    expect(formatPlaytimeDuration(30, { showTimeInHours: true, showSeconds: true })).toBe("30 s");
  });

  it("formats dates through the active locale and rejects invalid input", () => {
    expect(formatPlaytimeDate("2026-12-01T12:00:00")).not.toBe("");
    expect(formatPlaytimeDate("invalid")).toBe("");
  });
});
