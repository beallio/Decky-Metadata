import { fetchNoCors } from "@decky/api";

const STORE_ITEMS_URL = "https://api.steampowered.com/IStoreBrowseService/GetItems/v1/";
type Availability = { request: Promise<boolean>; unavailable?: boolean };
const availability = new Map<string, Availability>();

const fetchRestriction = async (appid: number, country: string): Promise<boolean> => {
  const input = {
    ids: [{ appid }],
    context: { language: "english", country_code: country },
    data_request: {},
  };
  const response = await fetchNoCors(
    `${STORE_ITEMS_URL}?input_json=${encodeURIComponent(JSON.stringify(input))}`,
    { method: "GET" },
  );
  if (response.status !== 200) throw new Error(`Steam store items request failed with HTTP ${response.status}`);
  const items = (await response.json())?.response?.store_items;
  const item = Array.isArray(items) ? items[0] : undefined;
  // Steam spells the flag "unvailable" and omits it on available games.
  if (item?.unvailable_for_country_restriction === true || item?.unavailable_for_country_restriction === true) return true;
  if (item?.success === 1 || item?.visible === true ||
      item?.unvailable_for_country_restriction === false || item?.unavailable_for_country_restriction === false) return false;
  throw new Error("Steam returned no usable store item");
};

export const cachedStoreUnavailable = (appid: number, country: string): boolean | undefined =>
  availability.get(`${country}:${appid}`)?.unavailable;

export const storeUnavailableInCountry = (appid: number, country: string): Promise<boolean> => {
  const key = `${country}:${appid}`;
  const cached = availability.get(key);
  if (cached) return cached.request;

  const entry: Availability = {
    request: fetchRestriction(appid, country).then((unavailable) => {
      entry.unavailable = unavailable;
      return unavailable;
    }).catch(() => {
      availability.delete(key);
      return false;
    }),
  };
  availability.set(key, entry);
  return entry.request;
};
