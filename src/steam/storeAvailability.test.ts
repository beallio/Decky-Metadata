import { beforeEach, describe, expect, it, vi } from "vitest";
import { cachedStoreUnavailable, storeUnavailableInCountry } from "./storeAvailability";

const fetchNoCors = vi.hoisted(() => vi.fn());
vi.mock("@decky/api", () => ({ fetchNoCors }));

const storeItems = (...items: unknown[]) => ({
  status: 200,
  json: async () => ({ response: { store_items: items } }),
});
const restricted = { success: 15, visible: false, unvailable_for_country_restriction: true };

describe("storeUnavailableInCountry", () => {
  beforeEach(() => {
    fetchNoCors.mockReset();
  });

  it("shares pending and resolved requests by app and account country", async () => {
    fetchNoCors.mockResolvedValueOnce(storeItems(restricted))
      .mockResolvedValueOnce(storeItems({ success: 1, visible: true }))
      .mockResolvedValueOnce(storeItems({ success: 1, visible: true }));

    const request = storeUnavailableInCountry(553850, "VN");
    expect(cachedStoreUnavailable(553850, "VN")).toBeUndefined();
    expect(storeUnavailableInCountry(553850, "VN")).toBe(request);
    await expect(request).resolves.toBe(true);
    expect(cachedStoreUnavailable(553850, "VN")).toBe(true);
    await expect(storeUnavailableInCountry(553850, "VN")).resolves.toBe(true);
    expect(fetchNoCors).toHaveBeenCalledTimes(1);
    const [url, init] = fetchNoCors.mock.calls[0];
    expect(init.method).toBe("GET");
    expect(JSON.parse(new URL(url).searchParams.get("input_json")!)).toEqual({
      ids: [{ appid: 553850 }],
      context: { language: "english", country_code: "VN" },
      data_request: {},
    });

    await expect(storeUnavailableInCountry(553850, "US")).resolves.toBe(false);
    await expect(storeUnavailableInCountry(570, "VN")).resolves.toBe(false);
    expect(cachedStoreUnavailable(553850, "US")).toBe(false);
    expect(cachedStoreUnavailable(553850, "VN")).toBe(true);
  });

  it("accepts the corrected spelling but never infers a restriction from visibility or status", async () => {
    fetchNoCors.mockResolvedValueOnce(storeItems({ unavailable_for_country_restriction: true }))
      .mockResolvedValueOnce(storeItems({ success: 15, visible: false }))
      .mockResolvedValueOnce(storeItems({ unvailable_for_country_restriction: "true" }));

    await expect(storeUnavailableInCountry(553850, "JP")).resolves.toBe(true);
    await expect(storeUnavailableInCountry(570, "JP")).resolves.toBe(false);
    await expect(storeUnavailableInCountry(440, "JP")).resolves.toBe(false);
  });

  it("keeps the link and retries after transport, HTTP or malformed response failures", async () => {
    fetchNoCors.mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ ...storeItems(restricted), status: 503 })
      .mockResolvedValueOnce(storeItems())
      .mockResolvedValueOnce(storeItems(restricted));

    for (let attempt = 0; attempt < 3; attempt++) {
      await expect(storeUnavailableInCountry(553850, "DE")).resolves.toBe(false);
      expect(cachedStoreUnavailable(553850, "DE")).toBeUndefined();
    }
    await expect(storeUnavailableInCountry(553850, "DE")).resolves.toBe(true);
  });
});
