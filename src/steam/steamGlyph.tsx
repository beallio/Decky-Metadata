import React, { Component, useEffect, useState } from "react";
import { findSteamModuleBySource, findSteamVar } from "./steamUiModules";
import { steamUiWindow } from "./steamUiHost";

export const SteamActionButton = { LeftBumper: 12, RightBumper: 13 } as const;
export type SteamActionButtonValue = (typeof SteamActionButton)[keyof typeof SteamActionButton];

type NativeGlyph = React.ComponentType<{ actionButton: SteamActionButtonValue; className?: string }>;
type GlyphInfo = { Subscribe?: (callback: () => void) => { Unsubscribe?: () => void } };

let nativeGlyph: NativeGlyph | null | undefined;

const isGlyph = (value: unknown): value is NativeGlyph =>
  typeof value === "function" && Function.prototype.toString.call(value).includes("Couldn't generate controller glyph");

const findNativeGlyph = (): NativeGlyph | undefined => {
  if (nativeGlyph !== undefined) return nativeGlyph ?? undefined;
  try {
    const module = findSteamModuleBySource(["Couldn't generate controller glyph"]);
    if (module && typeof module === "object") {
      const found = Object.values(module).find(isGlyph);
      if (found) return (nativeGlyph = found);
    }
  } catch {
    // Continue to the ESM variable finder if webpack lookup is unavailable.
  }
  try {
    nativeGlyph = (findSteamVar(isGlyph) as NativeGlyph | undefined) ?? null;
  } catch {
    nativeGlyph = null;
  }
  return nativeGlyph ?? undefined;
};

export const resetSteamGlyphCacheForTests = () => { nativeGlyph = undefined; };

const ControllerGlyphFallback = ({ button, className }: { button: SteamActionButtonValue; className?: string }) => (
  <img
    src={button === SteamActionButton.LeftBumper ? "/steaminputglyphs/sd_l1.svg" : "/steaminputglyphs/sd_r1.svg"}
    className={className}
    alt=""
    aria-hidden
  />
);

class GlyphErrorBoundary extends Component<{
  fallback: React.ReactNode;
  children: React.ReactNode;
}, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } { return { failed: true }; }

  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

export function SteamActionGlyph(props: { button: SteamActionButtonValue; className?: string }): JSX.Element {
  const [, rerender] = useState(0);
  useEffect(() => {
    let info: GlyphInfo | undefined;
    try {
      const host = steamUiWindow() as typeof globalThis & { FocusNavController?: { NavigationSourceGlyphInfo?: GlyphInfo } };
      info = host.FocusNavController?.NavigationSourceGlyphInfo ?? (globalThis as typeof globalThis & {
        FocusNavController?: { NavigationSourceGlyphInfo?: GlyphInfo };
      }).FocusNavController?.NavigationSourceGlyphInfo;
      const subscription = info?.Subscribe?.(() => rerender((revision) => revision + 1));
      return () => subscription?.Unsubscribe?.();
    } catch {
      return undefined;
    }
  }, []);

  const Native = findNativeGlyph();
  const fallback = <ControllerGlyphFallback button={props.button} className={props.className} />;
  if (!Native) return fallback;
  return (
    <GlyphErrorBoundary fallback={fallback}>
      <Native actionButton={props.button} className={props.className} />
    </GlyphErrorBoundary>
  );
}
