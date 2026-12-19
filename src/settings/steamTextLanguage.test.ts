import { beforeEach, describe, expect, it, vi } from "vitest";
import { getSteamTextLanguage } from "../backend";
import { currentSteamLanguage } from "../i18n";
import { effectiveSteamTextLanguage, steamTextLanguageOptions } from "./steamTextLanguage";

vi.mock("../backend", () => ({ getSteamTextLanguage: vi.fn() }));
vi.mock("../i18n", () => ({ currentSteamLanguage: vi.fn(async () => "koreana") }));
vi.mock("../steam/storeCountry", () => ({ accountStoreCountry: vi.fn() }));

describe("Steam text language", () => {
  beforeEach(() => vi.clearAllMocks());

  it("follows the current Steam client language in auto mode", async () => {
    vi.mocked(getSteamTextLanguage).mockResolvedValueOnce("auto");
    await expect(effectiveSteamTextLanguage()).resolves.toBe("koreana");
  });

  it("uses an explicit choice without consulting the client language", async () => {
    vi.mocked(getSteamTextLanguage).mockResolvedValueOnce("japanese");
    await expect(effectiveSteamTextLanguage()).resolves.toBe("japanese");
    expect(currentSteamLanguage).not.toHaveBeenCalled();
  });

  it("still uses Steam's language if reading settings fails", async () => {
    vi.mocked(getSteamTextLanguage).mockRejectedValueOnce(new Error("offline"));
    await expect(effectiveSteamTextLanguage()).resolves.toBe("koreana");
  });

  it("labels the choices in the UI locale and distinguishes regional variants", () => {
    const options = steamTextLanguageOptions("fr-FR", "Utiliser la langue de Steam");
    expect(options[0]).toEqual({ data: "auto", label: "Utiliser la langue de Steam" });
    expect(options).toContainEqual({ data: "english", label: "anglais" });
    const label = (language: string) => options.find(({ data }) => data === language)?.label;
    for (const [base, variant] of [["spanish", "latam"], ["portuguese", "brazilian"], ["schinese", "tchinese"]]) {
      expect(label(base)).toBeTruthy();
      expect(label(variant)).toBeTruthy();
      expect(label(base)).not.toEqual(label(variant));
    }
  });
});
