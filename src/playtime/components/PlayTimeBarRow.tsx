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
  flexDirection: "column",
  width: "100%",
  gap: space.xs,
} as const;

const trackStyle = {
  width: "100%",
  height: 6,
  overflow: "hidden",
  borderRadius: 3,
  background: "rgba(255,255,255,0.08)",
} as const;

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
  const coverUrl = gameId && /^\d+$/.test(gameId) && Number(gameId) < 0x80000000
    ? `https://cdn.cloudflare.steamstatic.com/steam/apps/${gameId}/library_600x900.jpg`
    : undefined;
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
        <span style={{ fontWeight: fontWeight.semibold }}>
          {positive ? formatPlaytimeDuration(seconds, displayTime) : emptyLabel ?? formatPlaytimeDuration(0, displayTime)}
        </span>
        <div style={trackStyle}>
          <div style={{ height: "100%", width, background: colors.accent }} />
        </div>
      </div>
    </Field>
  );
}
