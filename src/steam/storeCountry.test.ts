import { beforeEach, describe, expect, it, vi } from "vitest";

const findModuleExport = vi.hoisted(() => vi.fn());
vi.mock("@decky/ui", () => ({ findModuleExport }));

describe("accountStoreCountry", () => {
  let accountStoreCountry: () => string | null;
  beforeEach(async () => {
    // A static import would retain the previously discovered Steam config across tests.
    vi.resetModules();
    findModuleExport.mockReset();
    ({ accountStoreCountry } = await import("./storeCountry"));
  });

  it("reads the account country from Steam's config and follows login changes", () => {
    const config = { COUNTRY: "", LANGUAGE: "english", EUNIVERSE: 1 };
    findModuleExport.mockImplementation((matches) => [{ COUNTRY: "US" }, config].find(matches));

    expect(accountStoreCountry()).toBeNull();
    config.COUNTRY = "jp";
    expect(accountStoreCountry()).toBe("JP");
    config.COUNTRY = "JPN";
    expect(accountStoreCountry()).toBeNull();
    expect(findModuleExport).toHaveBeenCalledTimes(1);
  });

  it("caches a missing Steam config", () => {
    findModuleExport.mockReturnValue(undefined);

    expect(accountStoreCountry()).toBeNull();
    expect(accountStoreCountry()).toBeNull();
    expect(findModuleExport).toHaveBeenCalledTimes(1);
  });

  it("caches null when module discovery throws", () => {
    findModuleExport.mockImplementation(() => { throw new Error("Steam unavailable"); });

    expect(accountStoreCountry()).toBeNull();
    expect(accountStoreCountry()).toBeNull();
    expect(findModuleExport).toHaveBeenCalledTimes(1);
  });
});
