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
  emptyLabel?: string;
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
  emptyLabel,
  onActivate,
}: PlayTimeBarRowProps): JSX.Element {
  const positive = Number.isFinite(seconds) && seconds > 0;
  const width = positive && maxSeconds > 0
    ? `${Math.min(100, Math.max(4, (seconds / maxSeconds) * 100))}%`
    : "0%";
  const coverUrl = gameId && /^\d+$/.test(gameId)
    ? `https://cdn.cloudflare.steamstatic.com/steam/apps/${gameId}/library_600x900.jpg`
    : undefined;

  return (
    <Field
      label={title}
      description={detail}
      icon={coverUrl ? <img src={coverUrl} alt="" style={{ width: 36, height: 54, objectFit: "cover", borderRadius: 2 }} /> : undefined}
      focusable={Boolean(onActivate)}
      highlightOnFocus={Boolean(onActivate)}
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
