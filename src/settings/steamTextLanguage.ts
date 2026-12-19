import { getSteamTextLanguage } from "../backend";
import { currentLocale, currentSteamLanguage } from "../i18n";
import { accountStoreCountry } from "../steam/storeCountry";

export const effectiveSteamTextLanguage = async (): Promise<string> => {
  try {
    const language = await getSteamTextLanguage();
    if (language !== "auto") return language;
  } catch {
    // A settings read failure must not block a metadata or news refresh.
  }
  return currentSteamLanguage();
};

/** Keep the original RPC argument list when Steam does not expose the account country. */
export const steamTextArgs = (language: string): [language: string, country?: string] => {
  const country = accountStoreCountry();
  return country ? [language, country] : [language];
};

/** Steam's raw language values to BCP-47 tags, for `Intl.DisplayNames`. */
const STEAM_LANGUAGE_TAGS: Record<string, string> = {
  english: "en",
  german: "de",
  french: "fr",
  italian: "it",
  koreana: "ko",
  spanish: "es",
  schinese: "zh-CN",
  tchinese: "zh-TW",
  russian: "ru",
  thai: "th",
  japanese: "ja",
  portuguese: "pt",
  polish: "pl",
  danish: "da",
  dutch: "nl",
  finnish: "fi",
  norwegian: "no",
  swedish: "sv",
  hungarian: "hu",
  czech: "cs",
  romanian: "ro",
  turkish: "tr",
  brazilian: "pt-BR",
  bulgarian: "bg",
  greek: "el",
  ukrainian: "uk",
  latam: "es-419",
  vietnamese: "vi",
  indonesian: "id",
  malay: "ms",
};

// Intl.DisplayNames exists at runtime but not in this project's ES2020 Intl typings.
type DisplayNamesConstructor = new (
  locales: string[],
  options: { type: "language" },
) => { of: (code: string) => string | undefined };
const languageNames = (locale: string) => {
  const { DisplayNames } = Intl as unknown as { DisplayNames?: DisplayNamesConstructor };
  return DisplayNames && new DisplayNames([locale], { type: "language" });
};

export const steamLanguageName = (language: string, names = languageNames(currentLocale())): string => {
  try {
    return names?.of(STEAM_LANGUAGE_TAGS[language] ?? language) || language;
  } catch {
    return language;
  }
};

export const steamTextLanguageOptions = (locale: string, autoLabel: string) => {
  const names = languageNames(locale);
  const options = Object.keys(STEAM_LANGUAGE_TAGS).map((data) => ({
    data,
    label: steamLanguageName(data, names),
  }));
  const collator = new Intl.Collator(locale);
  options.sort((a, b) => collator.compare(a.label, b.label));
  options.unshift({ data: "auto", label: autoLabel });
  return options;
};
