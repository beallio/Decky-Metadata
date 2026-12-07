import { describe, expect, it, vi } from "vitest";
vi.mock("./api", () => ({
  setCurrentUser: async () => null,
  clearCurrentUser: async () => null,
  getCurrentUser: async () => null,
}));
import { UserStateManager } from "./userState";

const flush = async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); };
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => { resolve = resolvePromise; reject = rejectPromise; });
  return { promise, resolve, reject };
};

describe("UserStateManager", () => {
  it("applies only the latest switch queued behind an in-flight request", async () => {
    const first = deferred<null>();
    const applied: string[] = [];
    const api = {
      setCurrentUser: vi.fn((id: string) => id.endsWith("01") ? first.promise : Promise.resolve(null)),
      clearCurrentUser: vi.fn(async () => null),
      getCurrentUser: vi.fn(async () => null),
    };
    const users = new UserStateManager(api);
    const initialized: string[] = [];
    users.subscribe((event) => { if (event.type === "UserInitialized") initialized.push(event.steamId); });

    const a = users.setCurrentUser("76561198000000001");
    await flush();
    const b = users.setCurrentUser("76561198000000002");
    const c = users.setCurrentUser("76561198000000003");
    first.resolve(null);
    await Promise.all([a, b, c]);

    expect(api.setCurrentUser.mock.calls.map(([id]) => id)).toEqual([
      "76561198000000001",
      "76561198000000003",
    ]);
    expect(await users.getCurrentUser()).toBe("76561198000000003");
    expect(initialized).toEqual(["76561198000000001", "76561198000000003"]);
  });

  it("surfaces a failed switch without emitting UserInitialized", async () => {
    const api = {
      setCurrentUser: vi.fn(async () => { throw new Error("switch failed"); }),
      clearCurrentUser: vi.fn(async () => null),
      getCurrentUser: vi.fn(async () => null),
    };
    const users = new UserStateManager(api);
    const listener = vi.fn();
    users.subscribe(listener);

    await expect(users.setCurrentUser("76561198000000001")).rejects.toThrow("switch failed");
    expect(listener).not.toHaveBeenCalled();
    expect(await users.getCurrentUser()).toBeNull();
  });

  it("clears the backend user on logout", async () => {
    const api = {
      setCurrentUser: vi.fn(async () => null),
      clearCurrentUser: vi.fn(async () => null),
      getCurrentUser: vi.fn(async () => null),
    };
    const users = new UserStateManager(api);
    await users.setCurrentUser("76561198000000001");
    await users.clear();
    expect(api.clearCurrentUser).toHaveBeenCalledOnce();
    expect(await users.getCurrentUser()).toBeNull();
  });
});
