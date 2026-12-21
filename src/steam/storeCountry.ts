import { findModuleExport } from "@decky/ui";

/** Steam's own web config module. Steam sets COUNTRY from the account's login info. */
type SteamWebConfig = { COUNTRY: string };

const isSteamWebConfig = (value: unknown): value is SteamWebConfig =>
  typeof value === "object" && value !== null &&
  "COUNTRY" in value && typeof value.COUNTRY === "string" &&
  "LANGUAGE" in value && "EUNIVERSE" in value;

let config: SteamWebConfig | null | undefined;

/** The Steam account's store country (ISO 3166-1 alpha-2), or null when Steam does not expose it. */
export const accountStoreCountry = (): string | null => {
  if (config === undefined) {
    try {
      const found: unknown = findModuleExport(isSteamWebConfig);
      config = isSteamWebConfig(found) ? found : null;
    } catch {
      config = null;
    }
  }
  // Read on each call: Steam fills COUNTRY at login, after the module exists.
  const country = config?.COUNTRY.trim().toUpperCase() ?? "";
  return /^[A-Z]{2}$/.test(country) ? country : null;
};
