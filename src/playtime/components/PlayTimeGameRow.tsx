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

export function resolveLandscapeCoverUrls(gameId: string | undefined): string[] {
  if (!gameId || !/^\d+$/.test(gameId)) return [];
  const numericId = Number(gameId);
  if (!Number.isSafeInteger(numericId) || numericId <= 0) return [];
  const urls: string[] = [];
  const add = (url: unknown) => {
    if (typeof url === "string" && url.length > 0 && !urls.includes(url)) urls.push(url);
  };
  const addAll = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const url of list) add(url);
  };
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
  }
  return urls;
}

export type PlayTimeGameRowProps = {
  gameId: string;
  title: string;
  seconds: number;
  maxSeconds: number;
  totalPeriodSeconds: number;
  sessions: number;
  lastPlayedLabel?: string;
  displayTime: PlaytimeDisplayTime;
  coverScale?: number;
  recent?: boolean;
  barColor?: string;
  focusKey?: string;
  initialFocus?: boolean;
  onActivate: () => void;
};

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

export function PlayTimeGameRow({
  gameId,
  title,
  seconds,
  maxSeconds,
  totalPeriodSeconds,
  sessions,
  lastPlayedLabel,
  displayTime,
  coverScale = 1,
  recent = false,
  barColor = colors.accent,
  focusKey,
  initialFocus = false,
  onActivate,
}: PlayTimeGameRowProps): JSX.Element {
  const t = useT();
  const safeScale = Number.isFinite(coverScale) && coverScale > 0 ? coverScale : 1;
  const coverWidth = Math.round(BASE_WIDE_WIDTH * safeScale);
  const coverHeight = Math.round(BASE_WIDE_HEIGHT * safeScale);
  const coverUrls = resolveLandscapeCoverUrls(gameId);
  const coverKey = `${gameId}\0${coverUrls.join("\0")}`;
  const [failedCover, setFailedCover] = useState<{ key: string; index: number }>({ key: coverKey, index: 0 });
  const urlIndex = failedCover.key === coverKey ? failedCover.index : 0;
  const coverUrl = coverUrls[urlIndex];

  const positive = Number.isFinite(seconds) && seconds > 0;
  const barWidth = positive && maxSeconds > 0
    ? `${Math.min(100, Math.max(4, Math.round((seconds / maxSeconds) * 100)))}%`
    : "0%";
  const periodSharePercent = positive && totalPeriodSeconds > 0
    ? Math.max(1, Math.round((seconds / totalPeriodSeconds) * 100))
    : 0;
  const avgSeconds = positive && sessions > 0 ? Math.round(seconds / sessions) : 0;
  const initialLetter = title.trim().charAt(0).toUpperCase() || "#";

  return (
    <NavFocusable
      className={`${playtimeReportsClass}__game-row`}
      noFocusRing
      navKey={focusKey}
      data-playtime-focus-key={focusKey}
      data-reports-initial-focus={initialFocus ? "" : undefined}
      onActivate={onActivate}
      onClick={onActivate}
      onOKActionDescription={t("playtimeScreens.gameActivityActionHint")}
    >
      <div
        className={`${playtimeReportsClass}__cover-wrap`}
        style={{ width: coverWidth, height: coverHeight }}
      >
        <div className={`${playtimeReportsClass}__cover-placeholder`} aria-hidden="true">
          {initialLetter}
        </div>
        {coverUrl ? (
          <img
            key={`${gameId}-${urlIndex}`}
            className={`${playtimeReportsClass}__cover-img`}
            src={coverUrl}
            alt=""
            loading="lazy"
            decoding="async"
            onError={() => setFailedCover({ key: coverKey, index: urlIndex + 1 })}
          />
        ) : null}
      </div>

      <div className={`${playtimeReportsClass}__row-info`}>
        <div className={`${playtimeReportsClass}__row-left`}>
          <div className={`${playtimeReportsClass}__row-title-line`}>
            <span className={`${playtimeReportsClass}__row-name`}>{title}</span>
            {recent ? (
              <span className={`${playtimeReportsClass}__row-tag`}>{t("playtimeScreens.recent")}</span>
            ) : null}
          </div>
          <div className={`${playtimeReportsClass}__row-meta`}>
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
          </div>
          <div className={`${playtimeReportsClass}__row-bar-track`} aria-hidden="true">
            <div
              className={`${playtimeReportsClass}__row-bar-fill`}
              style={{ width: barWidth, background: barColor }}
            />
          </div>
        </div>

        <div className={`${playtimeReportsClass}__row-right`}>
          <div className={`${playtimeReportsClass}__row-time-stack`}>
            <span className={`${playtimeReportsClass}__row-duration`}>
              {formatPlaytimeDuration(positive ? seconds : 0, displayTime)}
            </span>
            {periodSharePercent > 0 ? (
              <span className={`${playtimeReportsClass}__row-share`}>
                {t("playtimeScreens.periodShare", { value: formatNumber(periodSharePercent) })}
              </span>
            ) : null}
          </div>
          {chevronIcon}
        </div>
      </div>
    </NavFocusable>
  );
}
