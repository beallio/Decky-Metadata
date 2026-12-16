import { Focusable } from "@decky/ui";
import { useState, type ComponentProps, type CSSProperties, type FC } from "react";
import { resolveAccentPalette } from "../../finished/colors";
import {
  isGameFinished,
  shouldShowPlayTimeCoverBadge,
  shouldShowPlayTimeRowTag,
} from "../../finished/state";
import { formatNumber, useT } from "../../i18n";
import { isNativeNonSteamShortcut, isNativeSteamGame } from "../../steam/core";
import { colors } from "../../tokens";
import type { FinishedBadgeIcon, FinishedBadgeSettings } from "../../types";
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
  maxSeconds?: number;
  totalPeriodSeconds?: number;
  /** Names the period in the share label, e.g. "25% of week". */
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
  onFocus?: () => void;
  /** Receives the pressed row so callers can hand gamepad focus back after a dialog closes. */
  onActivate: (opener: Element | null) => void;
  /** Optional Options (☰) handler for quick row actions such as toggling Finished. */
  onMenuAction?: (opener: Element | null) => void;
  menuActionDescription?: string;
  /** Explicit finished override; falls back to reading `isGameFinished(gameId)`. */
  finished?: boolean;
  /** Inherited Finished badge settings for PlayTime cover art and row tag visibility. */
  finishedBadgeSettings?: FinishedBadgeSettings;
};

const DEFAULT_REPORT_FINISHED_SETTINGS: FinishedBadgeSettings = {
  enabled: true,
  contextMenu: true,
  home: true,
  library: true,
  focusOnly: false,
  style: "medallion",
  coverPosition: "top-left",
  accent: "green",
  icon: "check",
  opacity: 100,
  customAccentColor: null,
  playtimeCoverStyle: "banner",
  playtimeRowTag: "when_no_badge",
};

export function renderFinishedGlyph(icon: FinishedBadgeIcon): JSX.Element | null {
  switch (icon) {
    case "none":
      return null;
    case "trophy":
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M6 3h12v3h3v3c0 2.8-1.9 5-4.6 5.6A6 6 0 0 1 13 17v2h4v2H7v-2h4v-2a6 6 0 0 1-3.4-2.4C4.9 14 3 11.8 3 9V6h3V3Zm-1 5v1c0 1.6 1 2.9 2.4 3.4A6 6 0 0 1 6 9V8H5Zm14 0h-1v1a6 6 0 0 1-1.4 3.4C18 11.9 19 10.6 19 9V8Z" />
        </svg>
      );
    case "star":
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="m12 2.5 2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.4 6.1 20.5l1.2-6.5-4.8-4.6 6.6-.9L12 2.5Z" />
        </svg>
      );
    case "crown":
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M3 18h18v2H3v-2Zm0-2L5 7l4.5 4L12 5l2.5 6L19 7l2 9H3Z" />
        </svg>
      );
    case "flag":
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M5 3h2v18H5V3Zm3 1h11l-2.5 5L19 14H8V4Z" />
        </svg>
      );
    case "medal":
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M7 2h4l1 4 1-4h4l-2.5 7.2a6 6 0 1 1-5 0L7 2Zm5 10a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z" />
        </svg>
      );
    case "check":
    default:
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4.5 12.5 9.5 17.5 19.5 6.5" />
        </svg>
      );
  }
}

export function PlayTimeCoverFinishedBadge({
  finished,
  settings,
}: {
  finished: boolean;
  settings: FinishedBadgeSettings;
}): JSX.Element | null {
  const t = useT();
  if (!shouldShowPlayTimeCoverBadge(settings, finished)) return null;
  const palette = resolveAccentPalette(settings.accent, settings.customAccentColor);
  const clampedOpacity = Math.max(20, Math.min(100, Number.isFinite(settings.opacity) ? settings.opacity : 100)) / 100;
  const styleVars = {
    "--dm-pt-fin-accent": palette.hex,
    "--dm-pt-fin-rgb": palette.rgb,
    "--dm-pt-fin-fg": palette.fg,
    "--dm-pt-fin-opacity": String(clampedOpacity),
  } as CSSProperties;
  const label = t("finished.coverLabel");

  return (
    <div
      className={`${playtimeReportsClass}__cover-fin${settings.focusOnly ? ` ${playtimeReportsClass}__cover-fin--focus` : ""}`}
      style={styleVars}
      data-playtime-finished-style={settings.playtimeCoverStyle}
      aria-hidden="true"
    >
      {settings.playtimeCoverStyle === "sash" ? (
        <div
          className={`${playtimeReportsClass}__cover-fin-sash ${playtimeReportsClass}__cover-fin-sash--${settings.coverPosition}`}
        >
          {label}
        </div>
      ) : (
        <div className={`${playtimeReportsClass}__cover-fin-banner`}>
          {renderFinishedGlyph(settings.icon)}
          <span>{label}</span>
        </div>
      )}
    </div>
  );
}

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
          loading={lazy && !coverUrl.startsWith("data:") ? "lazy" : undefined}
          decoding={coverUrl.startsWith("data:") ? "sync" : "async"}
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
  onFocus,
  onActivate,
  onMenuAction,
  menuActionDescription,
  finished: finishedProp,
  finishedBadgeSettings,
}: PlayTimeGameRowProps): JSX.Element {
  const t = useT();
  const safeScale = Number.isFinite(coverScale) && coverScale > 0 ? coverScale : 1;
  const coverWidth = Math.round(BASE_WIDE_WIDTH * safeScale);
  const coverHeight = Math.round(BASE_WIDE_HEIGHT * safeScale);
  const coverUrls = resolveLandscapeCoverUrls(gameId, resolvedCoverUrl ? [resolvedCoverUrl] : undefined);

  const positive = Number.isFinite(seconds) && seconds > 0;
  const barWidth = positive && (maxSeconds ?? 0) > 0
    ? `${Math.min(100, Math.max(4, Math.round((seconds / (maxSeconds ?? 1)) * 100)))}%`
    : "0%";
  const periodSharePercent = positive && (totalPeriodSeconds ?? 0) > 0
    ? Math.max(1, Math.round((seconds / (totalPeriodSeconds ?? 1)) * 100))
    : 0;
  const avgSeconds = positive && sessions > 0 ? Math.round(seconds / sessions) : 0;
  const finished = finishedProp ?? isGameFinished(gameId);
  const badgeSettings = finishedBadgeSettings ?? DEFAULT_REPORT_FINISHED_SETTINGS;
  const showRowTag = shouldShowPlayTimeRowTag(badgeSettings, finished);
  const palette = showRowTag
    ? resolveAccentPalette(badgeSettings.accent, badgeSettings.customAccentColor)
    : null;

  return (
    <NavFocusable
      className={`${playtimeReportsClass}__game-row`}
      noFocusRing
      navKey={focusKey}
      data-playtime-focus-key={focusKey}
      data-reports-initial-focus={initialFocus ? "" : undefined}
      onFocus={onFocus}
      onActivate={(event) => onActivate((event?.currentTarget as Element | null) ?? null)}
      onClick={(event) => onActivate(event?.currentTarget ?? null)}
      onOKActionDescription={actionDescription ?? t("playtimeScreens.gameActivityActionHint")}
      onMenuButton={onMenuAction ? (event) => onMenuAction((event?.currentTarget as Element | null) ?? null) : undefined}
      onMenuActionDescription={onMenuAction ? menuActionDescription : undefined}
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
        <PlayTimeCoverFinishedBadge finished={finished} settings={badgeSettings} />
      </div>

      <div className={`${playtimeReportsClass}__row-info`}>
        <div className={`${playtimeReportsClass}__row-left`}>
          <div className={`${playtimeReportsClass}__row-title-line`}>
            <span className={`${playtimeReportsClass}__row-name`}>{title}</span>
            {showRowTag && palette ? (
              <span
                className={`${playtimeReportsClass}__row-tag`}
                data-playtime-finished-tag="1"
                style={{ background: `rgba(${palette.rgb}, 0.2)`, color: palette.hex }}
              >
                {t("finished.coverLabel")}
              </span>
            ) : null}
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
