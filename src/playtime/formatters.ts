import { formatDate, formatNumber, t } from "../i18n";

export type PlaytimeDisplayTime = { showTimeInHours: boolean; showSeconds: boolean };

export function formatPlaytimeDuration(seconds: number, display: PlaytimeDisplayTime): string {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const days = display.showTimeInHours ? 0 : Math.floor(total / 86_400);
  const hours = display.showTimeInHours ? Math.floor(total / 3_600) : Math.floor((total % 86_400) / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  const remainderSeconds = total % 60;
  const parts: string[] = [];
  const add = (unit: "daysShort" | "hoursShort" | "minutesShort" | "secondsShort", value: number) => {
    if (value > 0) parts.push(t(`playtimeCore.units.${unit}`, { value: formatNumber(value) }));
  };
  add("daysShort", days);
  add("hoursShort", hours);
  add("minutesShort", minutes);
  if (display.showSeconds) add("secondsShort", remainderSeconds);
  if (parts.length === 0) parts.push(t(`playtimeCore.units.${display.showSeconds ? "secondsShort" : "minutesShort"}`, { value: formatNumber(0) }));
  return parts.join(" ");
}

export function formatPlaytimeDate(value: string | number | null | undefined): string {
  if (value == null || value === 0) return "";
  const date = typeof value === "number" ? new Date(value * 1000) : new Date(value);
  return Number.isNaN(date.getTime()) ? "" : formatDate(date);
}
