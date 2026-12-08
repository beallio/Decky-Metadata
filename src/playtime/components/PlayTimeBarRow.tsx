import { Field } from "@decky/ui";
import { useState, type ComponentProps, type FC } from "react";
import type { PlaytimeDisplayTime } from "../formatters";
import { formatPlaytimeDuration } from "../formatters";
import { colors, fontWeight, space } from "../../tokens";

// @decky/ui's FieldProps omits Steam's NavNode navKey/data-* props forwarded to Focusable.
type NavFieldProps = ComponentProps<typeof Field> & {
  navKey?: string;
  "data-playtime-focus-key"?: string;
};
const NavField = Field as FC<NavFieldProps>;

export type PlayTimeBarRowProps = {
  title: string;
  seconds: number;
  maxSeconds: number;
  displayTime: PlaytimeDisplayTime;
  detail?: string;
  gameId?: string;
  coverScale?: number;
  emptyLabel?: string;
  focusable?: boolean;
  focusKey?: string;
  onActivate?: () => void;
};

const rowStyle = {
  display: "flex",
  flexDirection: "row",
  alignItems: "center",
  width: "100%",
  gap: space.sm,
} as const;

const trackStyle = {
  flex: 1,
  minWidth: 0,
  height: 6,
  overflow: "hidden",
  borderRadius: 3,
  background: "rgba(255,255,255,0.08)",
} as const;

const valueStyle = {
  flexShrink: 0,
  whiteSpace: "nowrap",
  fontWeight: fontWeight.semibold,
  textAlign: "right",
} as const;

type SteamAppStoreLike = {
  GetAppOverviewByAppID?: (appId: number) => unknown;
  GetCustomVerticalCapsuleURLs?: (overview: unknown) => string[] | undefined;
  GetVerticalCapsuleURLForApp?: (overview: unknown) => string | undefined;
};

export function resolveCoverUrls(gameId: string | undefined): string[] {
  if (!gameId || !/^\d+$/.test(gameId)) return [];
  const numericId = Number(gameId);
  if (!Number.isSafeInteger(numericId) || numericId <= 0) return [];
  const urls: string[] = [];
  const add = (url: unknown) => {
    if (typeof url === "string" && url.length > 0 && !urls.includes(url)) urls.push(url);
  };
  try {
    const appStore = (globalThis as { appStore?: SteamAppStoreLike }).appStore;
    const overview = appStore?.GetAppOverviewByAppID?.(numericId);
    if (overview) {
      const custom = appStore?.GetCustomVerticalCapsuleURLs?.(overview);
      if (Array.isArray(custom)) {
        for (const url of custom) add(url);
      }
      add(appStore?.GetVerticalCapsuleURLForApp?.(overview));
    }
  } catch {
    // Fall back to Steam CDN when appStore is unavailable.
  }
  if (numericId < 0x80000000) {
    add(`https://cdn.cloudflare.steamstatic.com/steam/apps/${gameId}/library_600x900.jpg`);
  }
  return urls;
}

export function PlayTimeBarRow({
  title,
  seconds,
  maxSeconds,
  displayTime,
  detail,
  gameId,
  coverScale = 1,
  emptyLabel,
  focusable,
  focusKey,
  onActivate,
}: PlayTimeBarRowProps): JSX.Element {
  const positive = Number.isFinite(seconds) && seconds > 0;
  const width = positive && maxSeconds > 0
    ? `${Math.min(100, Math.max(4, (seconds / maxSeconds) * 100))}%`
    : "0%";
  const coverWidth = 36 * coverScale;
  const coverHeight = 54 * coverScale;
  const coverUrls = resolveCoverUrls(gameId);
  const coverKey = `${gameId ?? ""}\0${coverUrls.join("\0")}`;
  const [failedCover, setFailedCover] = useState<{ key: string; index: number }>({ key: coverKey, index: 0 });
  const urlIndex = failedCover.key === coverKey ? failedCover.index : 0;
  const coverUrl = coverUrls[urlIndex];
  const coverIcon = gameId ? (
    <span style={{ position: "relative", display: "block", flexShrink: 0, width: coverWidth, height: coverHeight, overflow: "hidden", borderRadius: 2 }}>
      <span aria-hidden="true" style={{ display: "block", width: coverWidth, height: coverHeight, background: colors.surfaceKnockout }} />
      {coverUrl ? <img
        key={`${gameId}-${urlIndex}`}
        src={coverUrl}
        alt=""
        loading="lazy"
        decoding="async"
        style={{ position: "absolute", inset: 0, width: coverWidth, height: coverHeight, objectFit: "cover", borderRadius: 2 }}
        onError={() => setFailedCover({ key: coverKey, index: urlIndex + 1 })}
      /> : null}
    </span>
  ) : undefined;
  const isFocusable = focusable ?? Boolean(onActivate);

  return (
    <NavField
      label={title}
      description={detail}
      icon={coverIcon}
      focusable={isFocusable}
      highlightOnFocus={isFocusable}
      navKey={focusKey}
      data-playtime-focus-key={focusKey}
      onActivate={onActivate}
      onClick={onActivate}
      bottomSeparator="standard"
      childrenLayout="below"
    >
      <div style={rowStyle}>
        <div style={trackStyle}>
          <div style={{ height: "100%", width, background: colors.accent }} />
        </div>
        <span style={valueStyle}>
          {positive ? formatPlaytimeDuration(seconds, displayTime) : emptyLabel ?? formatPlaytimeDuration(0, displayTime)}
        </span>
      </div>
    </NavField>
  );
}
