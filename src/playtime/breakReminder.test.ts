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

  it("reminds again after each interval while the game is still running", async () => {
    vi.useFakeTimers({ now: 0 });
    const notify = vi.fn();
    const reminder = new BreakReminder(() => 15, notify);
    reminder.setActive(true);
    await vi.advanceTimersByTimeAsync(15 * 60 * 1000);
    await vi.advanceTimersByTimeAsync(15 * 60 * 1000);
    expect(notify).toHaveBeenCalledTimes(2);
    reminder.stop();
  });

  it("reschedules from the new interval without stopping an active reminder", async () => {
    vi.useFakeTimers({ now: 0 });
    let minutes = 15;
    const notify = vi.fn();
    const reminder = new BreakReminder(() => minutes, notify);
    reminder.setActive(true);
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);

    minutes = 5;
    reminder.refresh();
    await vi.advanceTimersByTimeAsync(4 * 60 * 1000);
    expect(notify).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60 * 1000);
    expect(notify).toHaveBeenCalledWith("warning", "Time for a break", "You have played for 5 min. Take a short break.");
    reminder.stop();
  });

  it("stays stopped until gameplay restarts even when the interval changes", async () => {
    vi.useFakeTimers({ now: 0 });
    let minutes = 15;
    const notify = vi.fn();
    const reminder = new BreakReminder(() => minutes, notify);
    reminder.setActive(true);
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);

    reminder.stop();
    minutes = 30;
    reminder.refresh();
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(notify).not.toHaveBeenCalled();

    reminder.setActive(true);
    await vi.advanceTimersByTimeAsync(30 * 60 * 1000);
    expect(notify).toHaveBeenCalledTimes(1);
    reminder.stop();
  });
});
