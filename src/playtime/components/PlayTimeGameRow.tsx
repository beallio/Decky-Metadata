import { Focusable } from "@decky/ui";
import { useState, type ComponentProps, type FC } from "react";
import { formatNumber, useT } from "../../i18n";
import { isNativeNonSteamShortcut, isNativeSteamGame } from "../../steam/core";
import { colors } from "../../tokens";
import { formatPlaytimeDuration, type PlaytimeDisplayTime } from "../formatters";
import { playtimeReportsClass } from "./reportsStyles";

// @decky/ui's FocusableProps omits Steam's NavNode navKey/data-* props.
type NavFocusableProps = ComponentProps<typeof Focusable> & {
  navKey?: string;
  "data-playtime-focus-key"?: string;
  "data-reports-initial-focus"?: string;
};
const NavFocusable = Focusable as FC<NavFocusableProps>;

export type GameLibrarySource = "steam" | "nonSteam";

type SteamOverviewLike = {
  appid?: number;
  app_type?: number;
  BIsShortcut?: () => boolean;
};

type SteamAppStoreLike = {
  GetAppOverviewByAppID?: (appId: number) => SteamOverviewLike | null | undefined;
  // Valve's SteamUI spells this method "GetCustomLandcapeImageURLs" (missing the "s").
  GetCustomLandcapeImageURLs?: (overview: SteamOverviewLike) => string[] | undefined;
  GetCustomLandscapeImageURLs?: (overview: SteamOverviewLike) => string[] | undefined;
  GetCustomHeroImageURLs?: (overview: SteamOverviewLike) => string[] | undefined;
  GetCustomVerticalCapsuleURLs?: (overview: SteamOverviewLike) => string[] | undefined;
  GetVerticalCapsuleURLForApp?: (overview: SteamOverviewLike) => string | undefined;
};

type SteamAppDetailsStoreLike = {
  GetHeaderImages?: (overview: SteamOverviewLike, prefer2x?: boolean) => string[] | undefined;
};

const BASE_WIDE_WIDTH = 118;
const BASE_WIDE_HEIGHT = 55;

export function classifyGameSource(gameId: string): GameLibrarySource {
  if (!/^\d+$/.test(gameId)) return "nonSteam";
  const numericId = Number(gameId);
  if (!Number.isSafeInteger(numericId) || numericId <= 0) return "nonSteam";
  try {
    const appStore = (globalThis as { appStore?: SteamAppStoreLike }).appStore;
    const overview = appStore?.GetAppOverviewByAppID?.(numericId);
    if (overview) {
      if (isNativeNonSteamShortcut(overview)) return "nonSteam";
      if (isNativeSteamGame(overview)) return "steam";
    }
  } catch {
    // Fall back to numeric ID bounds when appStore is unavailable.
  }
  return numericId < 0x80000000 ? "steam" : "nonSteam";
}

export function resolveLandscapeCoverUrls(
  gameId: string | undefined,
  extraUrls?: readonly (string | undefined | null)[],
): string[] {
  const urls: string[] = [];
  const add = (url: unknown) => {
    if (typeof url === "string" && url.length > 0 && !urls.includes(url)) urls.push(url);
  };
  const addAll = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const url of list) add(url);
  };
  if (gameId && /^\d+$/.test(gameId)) {
    const numericId = Number(gameId);
    if (Number.isSafeInteger(numericId) && numericId > 0) {
      try {
        const globals = globalThis as {
          appStore?: SteamAppStoreLike;
          appDetailsStore?: SteamAppDetailsStoreLike;
        };
        const overview = globals.appStore?.GetAppOverviewByAppID?.(numericId);
        if (overview) {
          addAll(globals.appStore?.GetCustomLandcapeImageURLs?.(overview));
          addAll(globals.appStore?.GetCustomLandscapeImageURLs?.(overview));
          addAll(globals.appDetailsStore?.GetHeaderImages?.(overview, false));
          addAll(globals.appStore?.GetCustomHeroImageURLs?.(overview));
          // Shortcuts without a custom wide capsule may still have custom vertical art.
          if (numericId >= 0x80000000) {
            addAll(globals.appStore?.GetCustomVerticalCapsuleURLs?.(overview));
            add(globals.appStore?.GetVerticalCapsuleURLForApp?.(overview));
          }
        }
      } catch {
        // Fall back to Steam CDN when Steam stores are unavailable.
      }
      if (numericId < 0x80000000) {
        add(`https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${gameId}/header.jpg`);
        add(`https://cdn.cloudflare.steamstatic.com/steam/apps/${gameId}/header.jpg`);
        add(`https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${gameId}/capsule_616x353.jpg`);
        add(`https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${gameId}/library_hero.jpg`);
      }
    }
  }
  if (extraUrls) {
    for (const url of extraUrls) add(url);
  }
  return urls;
}

export function resolveHeroCoverUrls(
  gameId: string | undefined,
  extraUrls?: readonly (string | undefined | null)[],
): string[] {
  const urls: string[] = [];
  const add = (url: unknown) => {
    if (typeof url === "string" && url.length > 0 && !urls.includes(url)) urls.push(url);
  };
  const addAll = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const url of list) add(url);
  };
  if (gameId && /^\d+$/.test(gameId)) {
    const numericId = Number(gameId);
    if (Number.isSafeInteger(numericId) && numericId > 0) {
      try {
        const globals = globalThis as { appStore?: SteamAppStoreLike };
        const overview = globals.appStore?.GetAppOverviewByAppID?.(numericId);
        if (overview) {
          addAll(globals.appStore?.GetCustomHeroImageURLs?.(overview));
        }
      } catch {
        // Fall back to Steam CDN / landscape URLs when Steam stores are unavailable.
      }
      if (numericId < 0x80000000) {
        add(`https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${gameId}/library_hero.jpg`);
        add(`https://cdn.cloudflare.steamstatic.com/steam/apps/${gameId}/library_hero.jpg`);
      }
    }
  }
  for (const url of resolveLandscapeCoverUrls(gameId, extraUrls)) add(url);
  return urls;
}

const FALLBACK_GRADIENTS = [
  "linear-gradient(135deg, #21344a 0%, #111924 100%)",
  "linear-gradient(135deg, #2a2847 0%, #151424 100%)",
  "linear-gradient(135deg, #1d383d 0%, #101e22 100%)",
  "linear-gradient(135deg, #38253b 0%, #1c131e 100%)",
  "linear-gradient(135deg, #3a3123 0%, #1c1812 100%)",
  "linear-gradient(135deg, #22382c 0%, #121e18 100%)",
] as const;

export function fallbackTileGradient(seed: string): string {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return FALLBACK_GRADIENTS[Math.abs(hash) % FALLBACK_GRADIENTS.length]!;
}

const SHARE_LABEL_KEYS = {
  weekly: "playtimeScreens.weeklyShare",
  monthly: "playtimeScreens.monthlyShare",
  allTime: "playtimeScreens.allTimeShare",
} as const;

export type PlayTimeGameRowProps = {
  gameId: string;
  title: string;
  seconds: number;
  /** Report variant only. */
  maxSeconds?: number;
  /** Report variant only. */
  totalPeriodSeconds?: number;
  /** Names the period in the share label, e.g. "25% of week". Report variant only. */
  sharePeriod?: keyof typeof SHARE_LABEL_KEYS;
  sessions: number;
  lastPlayedLabel?: string;
  displayTime: PlaytimeDisplayTime;
  coverScale?: number;
  recent?: boolean;
  barColor?: string;
  resolvedCoverUrl?: string;
  onCoverMissing?: (gameId: string, title: string) => void;
  focusKey?: string;
  initialFocus?: boolean;
  actionDescription?: string;
  /** "picker" drops the comparison bar and share to keep Manage playtime a game choice. */
  variant?: "report" | "picker";
  onFocus?: () => void;
  /** Receives the pressed row so callers can hand gamepad focus back after a dialog closes. */
  onActivate: (opener: Element | null) => void;
};

const steamBadgeIcon = (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M12 2a10 10 0 0 0-9.9 8.6l5.3 2.2a2.9 2.9 0 0 1 1.6-.5h.2l2.4-3.4v-.1a3.8 3.8 0 1 1 3.8 3.8h-.1l-3.3 2.4v.2a2.9 2.9 0 0 1-5.7.6l-3.8-1.6A10 10 0 1 0 12 2Zm-3.1 14.3-1.2-.5a2.1 2.1 0 0 0 4-.7 2.1 2.1 0 0 0-1.2-2.7l1.2.5a1.5 1.5 0 0 1-1.1 2.8 1.5 1.5 0 0 1-.8-.8l-.9-.4a2.1 2.1 0 0 0 0 1.8Zm6.5-5.6a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z" />
  </svg>
);

const nonSteamBadgeIcon = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
    <rect x="3" y="6" width="18" height="12" rx="3" />
    <path d="M8 10v4M6 12h4" />
    <circle cx="15.5" cy="11" r="1" fill="currentColor" />
    <circle cx="18" cy="13" r="1" fill="currentColor" />
  </svg>
);

const sessionsIcon = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
    <polygon points="6 4 20 12 6 20 6 4" />
  </svg>
);

const clockIcon = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3 2" />
  </svg>
);

const avgIcon = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
    <path d="M4 18h16M7 14v-4M12 14V6M17 14v-6" />
  </svg>
);

const chevronIcon = (
  <svg className={`${playtimeReportsClass}__row-chevron`} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden="true">
    <path d="m9 6 6 6-6 6" />
  </svg>
);

/** Tries each cover URL in turn on load errors; reports the game once every URL failed. */
export function useCoverFallback(
  gameId: string,
  title: string,
  coverUrls: readonly string[],
  onCoverMissing?: (gameId: string, title: string) => void,
): { coverUrl: string | undefined; urlIndex: number; handleCoverError: () => void } {
  const coverKey = `${gameId}\0${coverUrls.join("\0")}`;
  const [failedCover, setFailedCover] = useState<{ key: string; index: number }>({ key: coverKey, index: 0 });
  const urlIndex = failedCover.key === coverKey ? failedCover.index : 0;
  const handleCoverError = () => {
    const nextIndex = urlIndex + 1;
    setFailedCover({ key: coverKey, index: nextIndex });
    if (nextIndex >= coverUrls.length) onCoverMissing?.(gameId, title);
  };
  return { coverUrl: coverUrls[urlIndex], urlIndex, handleCoverError };
}

/** Cover art: fallback tile plus `<img>`; call inside a sized `__cover-wrap`. */
export function PlayTimeCover({ gameId, title, coverUrls, onCoverMissing, lazy = false }: {
  gameId: string;
  title: string;
  coverUrls: readonly string[];
  onCoverMissing?: (gameId: string, title: string) => void;
  lazy?: boolean;
}): JSX.Element {
  const { coverUrl, urlIndex, handleCoverError } = useCoverFallback(gameId, title, coverUrls, onCoverMissing);
  return (
    <>
      <div
        className={`${playtimeReportsClass}__cover-placeholder`}
        style={{ background: fallbackTileGradient(`${gameId}:${title}`) }}
        aria-hidden="true"
      >
        <span className={`${playtimeReportsClass}__cover-placeholder-badge`}>
          {classifyGameSource(gameId) === "steam" ? steamBadgeIcon : nonSteamBadgeIcon}
        </span>
        <span className={`${playtimeReportsClass}__cover-placeholder-title`}>
          {title.trim() || gameId}
        </span>
      </div>
      {coverUrl ? (
        <img
          key={`${gameId}-${urlIndex}`}
          className={`${playtimeReportsClass}__cover-img`}
          src={coverUrl}
          alt=""
          loading={lazy ? "lazy" : undefined}
          decoding="async"
          onError={handleCoverError}
        />
      ) : null}
    </>
  );
}

export function PlayTimeGameRow({
  gameId,
  title,
  seconds,
  maxSeconds,
  totalPeriodSeconds,
  sharePeriod,
  sessions,
  lastPlayedLabel,
  displayTime,
  coverScale = 1,
  recent = false,
  barColor = colors.accent,
  resolvedCoverUrl,
  onCoverMissing,
  focusKey,
  initialFocus = false,
  actionDescription,
  variant = "report",
  onFocus,
  onActivate,
}: PlayTimeGameRowProps): JSX.Element {
  const t = useT();
  const picker = variant === "picker";
  const safeScale = Number.isFinite(coverScale) && coverScale > 0 ? coverScale : 1;
  const coverWidth = Math.round(BASE_WIDE_WIDTH * safeScale);
  const coverHeight = Math.round(BASE_WIDE_HEIGHT * safeScale);
  const coverUrls = resolveLandscapeCoverUrls(gameId, resolvedCoverUrl ? [resolvedCoverUrl] : undefined);

  const positive = Number.isFinite(seconds) && seconds > 0;
  const barWidth = !picker && positive && (maxSeconds ?? 0) > 0
    ? `${Math.min(100, Math.max(4, Math.round((seconds / (maxSeconds ?? 1)) * 100)))}%`
    : "0%";
  const periodSharePercent = !picker && positive && (totalPeriodSeconds ?? 0) > 0
    ? Math.max(1, Math.round((seconds / (totalPeriodSeconds ?? 1)) * 100))
    : 0;
  const avgSeconds = !picker && positive && sessions > 0 ? Math.round(seconds / sessions) : 0;

  return (
    <NavFocusable
      className={picker
        ? `${playtimeReportsClass}__game-row ${playtimeReportsClass}__game-row--picker`
        : `${playtimeReportsClass}__game-row`}
      noFocusRing
      navKey={focusKey}
      data-playtime-focus-key={focusKey}
      data-reports-initial-focus={initialFocus ? "" : undefined}
      onFocus={onFocus}
      onActivate={(event) => onActivate((event?.currentTarget as Element | null) ?? null)}
      onClick={(event) => onActivate(event?.currentTarget ?? null)}
      onOKActionDescription={actionDescription ?? t("playtimeScreens.gameActivityActionHint")}
    >
      <div
        className={`${playtimeReportsClass}__cover-wrap`}
        style={{ width: coverWidth, height: coverHeight }}
      >
        <PlayTimeCover
          gameId={gameId}
          title={title}
          coverUrls={coverUrls}
          onCoverMissing={onCoverMissing}
          lazy
        />
      </div>

      <div className={`${playtimeReportsClass}__row-info`}>
        <div className={`${playtimeReportsClass}__row-left`}>
          <div className={`${playtimeReportsClass}__row-title-line`}>
            <span className={`${playtimeReportsClass}__row-name`}>{title}</span>
            {!picker && recent ? (
              <span className={`${playtimeReportsClass}__row-tag`}>{t("playtimeScreens.recent")}</span>
            ) : null}
          </div>
          <div className={`${playtimeReportsClass}__row-meta`}>
            {picker ? (
              <>
                {lastPlayedLabel ? (
                  <span className={`${playtimeReportsClass}__meta-item ${playtimeReportsClass}__picker-meta-item`}>
                    {t("playtimeScreens.lastPlayedMeta", { date: lastPlayedLabel })}
                  </span>
                ) : null}
                {lastPlayedLabel ? (
                  <span className={`${playtimeReportsClass}__picker-meta-dot`} aria-hidden="true">·</span>
                ) : null}
                <span className={`${playtimeReportsClass}__meta-item ${playtimeReportsClass}__picker-meta-item`}>
                  {t("playtimeSetup.sessionCount", { count: sessions, value: formatNumber(sessions) })}
                </span>
              </>
            ) : (
              <>
                <span className={`${playtimeReportsClass}__meta-item`}>
                  {sessionsIcon}
                  {t("playtimeSetup.sessionCount", { count: sessions, value: formatNumber(sessions) })}
                </span>
                {lastPlayedLabel ? (
                  <span className={`${playtimeReportsClass}__meta-item`}>
                    {clockIcon}
                    {lastPlayedLabel}
                  </span>
                ) : null}
                {avgSeconds > 0 ? (
                  <span className={`${playtimeReportsClass}__meta-item`}>
                    {avgIcon}
                    {t("playtimeScreens.avgSession", { value: formatPlaytimeDuration(avgSeconds, displayTime) })}
                  </span>
                ) : null}
              </>
            )}
          </div>
          {!picker ? (
            <div className={`${playtimeReportsClass}__row-bar-track`} aria-hidden="true">
              <div
                className={`${playtimeReportsClass}__row-bar-fill`}
                style={{ width: barWidth, background: barColor }}
              />
            </div>
          ) : null}
        </div>

        <div className={`${playtimeReportsClass}__row-right`}>
          <div className={`${playtimeReportsClass}__row-time-stack`}>
            <span className={`${playtimeReportsClass}__row-duration`}>
              {formatPlaytimeDuration(positive ? seconds : 0, displayTime)}
            </span>
            {!picker && periodSharePercent > 0 ? (
              <span className={`${playtimeReportsClass}__row-share`}>
                {t(SHARE_LABEL_KEYS[sharePeriod ?? "allTime"], { value: formatNumber(periodSharePercent) })}
              </span>
            ) : null}
          </div>
          {chevronIcon}
        </div>
      </div>
    </NavFocusable>
  );
}
