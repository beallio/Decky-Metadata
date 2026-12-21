import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@decky/ui", () => ({
  afterPatch: vi.fn(),
  findInReactTree: vi.fn(),
}));
const backend = vi.hoisted(() => ({
  getAllMetadata: vi.fn(async () => ({})),
  getAllSteamOverrides: vi.fn(async () => ({})),
  getFinishedBadgeSettings: vi.fn(),
  getPlayTimeFinishedGames: vi.fn(async () => ({})),
  setFinishedBadgeSettings: vi.fn(),
  setGameFinished: vi.fn(),
}));
vi.mock("../backend", () => backend);

import { DEFAULT_FINISHED_BADGE_SETTINGS, FinishedBadgeController } from "./controller";

const microtasks = async () => {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
};

describe("FinishedBadgeController finished polling", () => {
  beforeEach(() => {
    backend.getFinishedBadgeSettings.mockReset();
    backend.getFinishedBadgeSettings.mockResolvedValue(DEFAULT_FINISHED_BADGE_SETTINGS);
  });
  it("refreshes from the backend only when the finished ID set changes and stops polling on stop", async () => {
    vi.useFakeTimers();
    try {
      let entries: Record<string, boolean> = { finished_a: true };
      backend.getPlayTimeFinishedGames.mockReset();
      backend.getPlayTimeFinishedGames.mockImplementation(async () => entries);
      const controller = new FinishedBadgeController();
      const refresh = vi.spyOn(controller, "refreshFromBackend");

      controller.mount();
      await microtasks();
      expect(backend.getPlayTimeFinishedGames).toHaveBeenCalledTimes(1);
      expect(refresh).not.toHaveBeenCalled();

      // Same finished set: poll reads it but does not refresh.
      await vi.advanceTimersByTimeAsync(60_000);
      await microtasks();
      expect(backend.getPlayTimeFinishedGames).toHaveBeenCalledTimes(2);
      expect(refresh).not.toHaveBeenCalled();

      // A peer's finished flag arrived: refresh once.
      entries = { finished_a: true, finished_b: true };
      await vi.advanceTimersByTimeAsync(60_000);
      await microtasks();
      expect(refresh).toHaveBeenCalledTimes(1);

      // Stable again: no repeated refresh.
      const callsAfterChange = backend.getPlayTimeFinishedGames.mock.calls.length;
      await vi.advanceTimersByTimeAsync(60_000);
      await microtasks();
      expect(backend.getPlayTimeFinishedGames.mock.calls.length).toBe(callsAfterChange + 1);
      expect(refresh).toHaveBeenCalledTimes(1);

      controller.stop();
      const callsAtStop = backend.getPlayTimeFinishedGames.mock.calls.length;
      await vi.advanceTimersByTimeAsync(180_000);
      await microtasks();
      expect(backend.getPlayTimeFinishedGames.mock.calls.length).toBe(callsAtStop);
      expect(refresh).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not overlap polls while the previous poll is still pending", async () => {
    vi.useFakeTimers();
    try {
      let entries: Record<string, boolean> = {};
      backend.getPlayTimeFinishedGames.mockReset();
      backend.getPlayTimeFinishedGames.mockImplementation(async () => entries);
      const controller = new FinishedBadgeController();
      const refresh = vi.spyOn(controller, "refreshFromBackend");

      controller.mount();
      await microtasks();

      const pending = Promise.withResolvers<Record<string, boolean>>();
      backend.getPlayTimeFinishedGames.mockImplementationOnce(() => pending.promise);
      await vi.advanceTimersByTimeAsync(60_000);
      const callsWhilePending = backend.getPlayTimeFinishedGames.mock.calls.length;
      await vi.advanceTimersByTimeAsync(120_000);
      expect(backend.getPlayTimeFinishedGames.mock.calls.length).toBe(callsWhilePending);

      entries = { finished_a: true };
      backend.getPlayTimeFinishedGames.mockImplementation(async () => entries);
      pending.resolve(entries);
      await microtasks();
      expect(refresh).toHaveBeenCalledTimes(1);

      controller.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
