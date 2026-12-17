import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ findSteamValue: vi.fn() }));

vi.mock("@beallio/decky-extras", () => ({
  extras: {},
  findSteamValue: mocks.findSteamValue,
}));
vi.mock("../i18n", () => ({ t: (key: string) => key }));

type SteamUrlBuilder = {
  BuildStoreAppDlcURL: (steamAppid: number, tracking?: string | null) => string;
  BuildAppPointsShopURL: (steamAppid: number) => string;
};

const builder = (overrides: Partial<SteamUrlBuilder> = {}): SteamUrlBuilder => ({
  BuildStoreAppDlcURL: (appid, tracking) => `native://dlc/${appid}/${tracking ?? ""}`,
  BuildAppPointsShopURL: (appid) => `native://points/${appid}`,
  ...overrides,
});

const loadResources = async () => {
  vi.resetModules();
  // Dynamic import is necessary to reload the module-level builder cache after resetModules.
  const { resolveQuickLinkResources } = await import("./quickLinkResources");
  return resolveQuickLinkResources();
};

const appid = 570;
const fallbackDlc = "https://store.steampowered.com/dlc/570/";
const fallbackPoints = "https://store.steampowered.com/points/shop/app/570";

beforeEach(() => {
  mocks.findSteamValue.mockReset();
});

describe("resolveQuickLinkResources", () => {
  it("builds both URLs from a direct SteamUrlBuilder object", async () => {
    mocks.findSteamValue.mockReturnValue(builder());
    const resources = await loadResources();

    expect(resources.buildDlcUrl(appid)).toBe("native://dlc/570/primarylinks");
    expect(resources.buildPointsShopUrl(appid)).toBe("native://points/570");
    expect(mocks.findSteamValue).toHaveBeenCalledWith("SteamUrlBuilder");
  });

  it("finds a nested builder and skips throwing properties", async () => {
    const wrapper: Record<string, unknown> = {
      get broken() { throw new Error("blocked"); },
      nested: builder(),
    };
    mocks.findSteamValue.mockReturnValue(wrapper);
    const resources = await loadResources();

    expect(resources.buildDlcUrl(appid)).toBe("native://dlc/570/primarylinks");
    expect(resources.buildPointsShopUrl(appid)).toBe("native://points/570");
  });

  it.each([null, undefined, "unavailable", { BuildStoreAppDlcURL: "not a function" }])(
    "uses public fallback URLs for a missing, ambiguous, or malformed value (%s)",
    async (value) => {
      mocks.findSteamValue.mockReturnValue(value);
      const resources = await loadResources();

      expect(resources.buildDlcUrl(appid)).toBe(fallbackDlc);
      expect(resources.buildPointsShopUrl(appid)).toBe(fallbackPoints);
    },
  );

  it("uses public fallback URLs when discovery throws", async () => {
    mocks.findSteamValue.mockImplementation(() => { throw new Error("unavailable"); });
    const resources = await loadResources();

    expect(resources.buildDlcUrl(appid)).toBe(fallbackDlc);
    expect(resources.buildPointsShopUrl(appid)).toBe(fallbackPoints);
  });

  it("uses public fallback URLs when builder methods throw or return empty", async () => {
    mocks.findSteamValue.mockReturnValue(builder({
      BuildStoreAppDlcURL: () => { throw new Error("failed"); },
      BuildAppPointsShopURL: () => "",
    }));
    const resources = await loadResources();

    expect(resources.buildDlcUrl(appid)).toBe(fallbackDlc);
    expect(resources.buildPointsShopUrl(appid)).toBe(fallbackPoints);
  });

  it("caches a positive builder across URLs and calls", async () => {
    const native = builder();
    mocks.findSteamValue.mockReturnValueOnce(native).mockReturnValue(null);
    const resources = await loadResources();

    expect(resources.buildDlcUrl(appid)).toBe("native://dlc/570/primarylinks");
    expect(resources.buildPointsShopUrl(appid)).toBe("native://points/570");
    expect(resources.buildDlcUrl(571)).toBe("native://dlc/571/primarylinks");
    expect(mocks.findSteamValue).toHaveBeenCalledTimes(1);
  });

  it("retries discovery after initial null values and caches the first positive result", async () => {
    mocks.findSteamValue
      .mockReturnValueOnce(null)
      .mockReturnValueOnce(undefined)
      .mockReturnValueOnce(builder());
    const resources = await loadResources();

    expect(resources.buildDlcUrl(appid)).toBe(fallbackDlc);
    expect(resources.buildPointsShopUrl(appid)).toBe(fallbackPoints);
    expect(resources.buildDlcUrl(571)).toBe("native://dlc/571/primarylinks");
    expect(resources.buildPointsShopUrl(571)).toBe("native://points/571");
    expect(mocks.findSteamValue).toHaveBeenCalledTimes(3);
  });
});
