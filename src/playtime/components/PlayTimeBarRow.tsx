import { Field } from "@decky/ui";
import type { PlaytimeDisplayTime } from "../formatters";
import { formatPlaytimeDuration } from "../formatters";
import { colors, fontWeight, space } from "../../tokens";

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

function resolveCoverUrl(gameId: string | undefined): string | undefined {
  if (!gameId || !/^\d+$/.test(gameId)) return undefined;
  const numericId = Number(gameId);
  if (!Number.isSafeInteger(numericId) || numericId <= 0) return undefined;
  try {
    const appStore = (globalThis as { appStore?: SteamAppStoreLike }).appStore;
    const overview = appStore?.GetAppOverviewByAppID?.(numericId);
    if (overview) {
      const custom = appStore?.GetCustomVerticalCapsuleURLs?.(overview)?.find((url) => typeof url === "string" && url.length > 0);
      if (custom) return custom;
      const native = appStore?.GetVerticalCapsuleURLForApp?.(overview);
      if (typeof native === "string" && native.length > 0) return native;
    }
  } catch {
    // Fall back to Steam CDN when appStore is unavailable.
  }
  return numericId < 0x80000000
    ? `https://cdn.cloudflare.steamstatic.com/steam/apps/${gameId}/library_600x900.jpg`
    : undefined;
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
  onActivate,
}: PlayTimeBarRowProps): JSX.Element {
  const positive = Number.isFinite(seconds) && seconds > 0;
  const width = positive && maxSeconds > 0
    ? `${Math.min(100, Math.max(4, (seconds / maxSeconds) * 100))}%`
    : "0%";
  const coverWidth = 36 * coverScale;
  const coverHeight = 54 * coverScale;
  const coverUrl = resolveCoverUrl(gameId);
  const coverIcon = gameId ? (
    <span style={{ position: "relative", display: "block", flexShrink: 0, width: coverWidth, height: coverHeight, overflow: "hidden", borderRadius: 2 }}>
      <span aria-hidden="true" style={{ display: "block", width: coverWidth, height: coverHeight, background: colors.surfaceKnockout }} />
      {coverUrl ? <img
        key={gameId}
        src={coverUrl}
        alt=""
        loading="lazy"
        decoding="async"
        style={{ position: "absolute", inset: 0, width: coverWidth, height: coverHeight, objectFit: "cover", borderRadius: 2 }}
        onError={(event) => { event.currentTarget.style.display = "none"; }}
      /> : null}
    </span>
  ) : undefined;
  const isFocusable = focusable ?? Boolean(onActivate);

  return (
    <Field
      label={title}
      description={detail}
      icon={coverIcon}
      focusable={isFocusable}
      highlightOnFocus={isFocusable}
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
    </Field>
  );
}
