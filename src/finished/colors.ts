import { colors } from "../tokens";
import type { FinishedBadgeAccent } from "../types";

export type AccentPalette = {
  hex: string;
  rgb: string;
  fg: string;
  glow: string;
};

export const PRESET_ACCENT_HEX: Record<FinishedBadgeAccent, string> = {
  green: colors.success,
  gold: colors.warning,
  blue: colors.accent,
  platinum: "#d8e7ff",
};

const HEX_RE = /^#[0-9a-f]{6}$/i;

export const normalizeHexColor = (value: string | null | undefined): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return HEX_RE.test(trimmed) ? trimmed.toLowerCase() : null;
};

export const hexToRgb = (hex: string): [number, number, number] => {
  const clean = normalizeHexColor(hex) ?? PRESET_ACCENT_HEX.green;
  return [
    parseInt(clean.slice(1, 3), 16),
    parseInt(clean.slice(3, 5), 16),
    parseInt(clean.slice(5, 7), 16),
  ];
};

export const rgbToHex = (r: number, g: number, b: number): string => {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  return `#${clamp(r)}${clamp(g)}${clamp(b)}`;
};

export const hexToHsl = (hex: string): { h: number; s: number; l: number } => {
  const [r255, g255, b255] = hexToRgb(hex);
  const r = r255 / 255;
  const g = g255 / 255;
  const b = b255 / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
    else if (max === g) h = ((b - r) / d + 2) / 6;
    else h = ((r - g) / d + 4) / 6;
  }
  return {
    h: Math.round(h * 360) % 360,
    s: Math.round(s * 100),
    l: Math.round(l * 100),
  };
};

export const hslToHex = (h: number, s: number, l: number): string => {
  const hue = (((h % 360) + 360) % 360) / 360;
  const sat = Math.max(0, Math.min(100, s)) / 100;
  const lig = Math.max(0, Math.min(100, l)) / 100;
  if (sat === 0) {
    const v = Math.round(lig * 255);
    return rgbToHex(v, v, v);
  }
  const q = lig < 0.5 ? lig * (1 + sat) : lig + sat - lig * sat;
  const p = 2 * lig - q;
  const hue2rgb = (t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  return rgbToHex(hue2rgb(hue + 1 / 3) * 255, hue2rgb(hue) * 255, hue2rgb(hue - 1 / 3) * 255);
};

/** Computes WCAG-legible foreground color (#ffffff or dark knockout) for any accent hex. */
export const contrastingForeground = (hex: string): string => {
  const [r, g, b] = hexToRgb(hex).map((channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luminance > 0.42 ? colors.surfaceKnockout : "#ffffff";
};

export const resolveAccentPalette = (
  accent: FinishedBadgeAccent,
  customAccentColor?: string | null,
): AccentPalette => {
  const hex = normalizeHexColor(customAccentColor) ?? PRESET_ACCENT_HEX[accent] ?? PRESET_ACCENT_HEX.green;
  const [r, g, b] = hexToRgb(hex);
  const rgb = `${r},${g},${b}`;
  return {
    hex,
    rgb,
    fg: contrastingForeground(hex),
    glow: `rgba(${rgb},.42)`,
  };
};
