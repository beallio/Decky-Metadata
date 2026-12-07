import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("../toast", () => ({ toastWarn: () => undefined }));
import { BreakReminder } from "./breakReminder";

afterEach(() => { vi.useRealTimers(); });

describe("BreakReminder", () => {
  it("uses the configured interval and translated Decky notification", async () => {
    vi.useFakeTimers({ now: 0 });
    const notify = vi.fn();
    const reminder = new BreakReminder(() => 15, notify);
    reminder.setActive(true);
    await vi.advanceTimersByTimeAsync(15 * 60 * 1000);
    expect(notify).toHaveBeenCalledWith("warning", "Time for a break", "You have played for 15 min. Take a short break.");
    reminder.stop();
  });

  it("cancels reminders when gameplay stops", async () => {
    vi.useFakeTimers({ now: 0 });
    const notify = vi.fn();
    const reminder = new BreakReminder(() => 15, notify);
    reminder.setActive(true);
    reminder.setActive(false);
    await vi.advanceTimersByTimeAsync(15 * 60 * 1000);
    expect(notify).not.toHaveBeenCalled();
    reminder.stop();
  });
});
