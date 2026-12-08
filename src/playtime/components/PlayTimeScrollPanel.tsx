import { findModuleExport, ScrollPanel } from "@decky/ui";
import { findSteamVar } from "../../steam/steamUiModules";
import type { ComponentType, CSSProperties, ReactNode } from "react";

export type PlayTimeScrollPanelProps = {
  children?: ReactNode;
  style?: CSSProperties;
  className?: string;
  "flow-children"?: string;
};

type PlayTimeScrollPanelComponent = ComponentType<PlayTimeScrollPanelProps> | "div";

export const PLAYTIME_MODAL_SCROLL_STYLE: CSSProperties = {
  maxHeight: "60vh",
  overflowY: "auto",
};

// Matches both webpack's `{case"x":` and SteamOS 3.9.7 Vite ESM's ``{case`x`:``.
const SCROLL_PANEL_CASE_X = /\{\s*case\s*["'`]x["'`]\s*:/;

const isScrollPanelExport = (candidate: unknown): candidate is ComponentType<PlayTimeScrollPanelProps> => {
  try {
    if (!candidate || typeof candidate !== "object" || !("render" in candidate)) return false;
    const render = candidate.render;
    return typeof render === "function" && SCROLL_PANEL_CASE_X.test(Function.prototype.toString.call(render));
  } catch {
    return false;
  }
};

let resolvedScrollPanel: ComponentType<PlayTimeScrollPanelProps> | null | undefined;

export function resolvePlayTimeScrollPanel(): PlayTimeScrollPanelComponent {
  if (
    typeof ScrollPanel === "function"
    || typeof ScrollPanel === "string"
    || (ScrollPanel && typeof ScrollPanel === "object")
  ) {
    return ScrollPanel as unknown as PlayTimeScrollPanelComponent;
  }
  if (resolvedScrollPanel !== undefined) return resolvedScrollPanel ?? "div";
  let found: ComponentType<PlayTimeScrollPanelProps> | null = null;
  try {
    if (typeof findModuleExport === "function") {
      const matched = findModuleExport(isScrollPanelExport);
      if (isScrollPanelExport(matched)) found = matched;
    }
  } catch {
    found = null;
  }
  if (!found) {
    try {
      const matched = findSteamVar(isScrollPanelExport);
      if (isScrollPanelExport(matched)) found = matched;
    } catch {
      found = null;
    }
  }
  resolvedScrollPanel = found;
  return found ?? "div";
}


export function resetPlayTimeScrollPanelCacheForTests(): void {
  resolvedScrollPanel = undefined;
}

export function PlayTimeScrollPanel(props: PlayTimeScrollPanelProps): JSX.Element {
  const Panel = resolvePlayTimeScrollPanel();
  return <Panel {...props} />;
}
