import { DialogBody, DialogHeader, Focusable, Navigation, ScrollPanel, SteamSpinner, gamepadDialogClasses } from "@decky/ui";
import type { ComponentProps, CSSProperties, FC, ReactNode } from "react";
import type { GamepadEvent } from "@decky/ui";
import { space } from "../../tokens";

// @decky/ui's FocusableProps omits Steam's NavNode autoFocus/focusableIfEmpty props.
type ShellFocusableProps = ComponentProps<typeof Focusable> & {
  autoFocus?: boolean;
  focusableIfEmpty?: boolean;
};
const ShellFocusable = Focusable as FC<ShellFocusableProps>;

// @decky/ui types only children, but Steam's ScrollPanel forwards style without creating a focusable group trap.
const PageScrollPanel = (ScrollPanel ?? "div") as FC<{ children?: ReactNode; style?: CSSProperties }>;

export const PLAYTIME_SHELL_STYLE: CSSProperties = {
  position: "absolute",
  top: "var(--basicui-header-height, 40px)",
  bottom: "var(--gamepadui-current-footer-height, 40px)",
  left: 0,
  right: 0,
  display: "flex",
  flexDirection: "column",
  boxSizing: "border-box",
  overflow: "hidden",
  padding: 0,
};

export const PLAYTIME_CONTENT_STYLE: CSSProperties = {
  maxWidth: 960,
  width: "100%",
  margin: "0 auto",
  padding: `${space.md}px 2.8vw ${space.xl}px`,
  boxSizing: "border-box",
};

const tabbedHeaderStyle: CSSProperties = {
  maxWidth: 960,
  width: "100%",
  margin: "0 auto",
  padding: `${space.sm}px 2.8vw 0`,
  boxSizing: "border-box",
  flexShrink: 0,
};

const tabbedBodyHostStyle: CSSProperties = {
  flex: 1,
  minHeight: 0,
  position: "relative",
};

const scrollPanelStyle: CSSProperties = {
  flex: 1,
  minHeight: 0,
  overflowY: "auto",
};

const bodyStackStyle: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: space.md,
};

const loadingContainerStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  padding: `${space.xxl}px 0`,
  minHeight: 160,
};

const spinnerStyle: CSSProperties = {
  width: 48,
  height: 48,
};

export type PlayTimePageShellProps = {
  title: string;
  /** Default true. Set false when hosting Steam <Tabs>, which owns its own ScrollPanel. */
  scrollable?: boolean;
  onButtonDown?: (event: GamepadEvent) => void;
  children: ReactNode;
};

export function PlayTimePageShell({
  title,
  scrollable = true,
  onButtonDown,
  children,
}: PlayTimePageShellProps): JSX.Element {
  const shellClassName = [gamepadDialogClasses?.GamepadDialogContent, "DialogContent"].filter(Boolean).join(" ");
  return (
    <ShellFocusable
      className={shellClassName}
      style={PLAYTIME_SHELL_STYLE}
      autoFocus={scrollable}
      focusableIfEmpty
      noFocusRing
      onCancelButton={() => Navigation.NavigateBack()}
      onButtonDown={onButtonDown}
    >
      {scrollable ? (
        <PageScrollPanel style={scrollPanelStyle}>
          <div style={PLAYTIME_CONTENT_STYLE}>
            <DialogHeader>{title}</DialogHeader>
            <DialogBody style={bodyStackStyle}>{children}</DialogBody>
          </div>
        </PageScrollPanel>
      ) : (
        <>
          <div style={tabbedHeaderStyle}>
            <DialogHeader>{title}</DialogHeader>
          </div>
          <div style={tabbedBodyHostStyle}>{children}</div>
        </>
      )}
    </ShellFocusable>
  );
}

export function PlayTimeLoadingState(): JSX.Element {
  return (
    <div style={loadingContainerStyle}>
      <SteamSpinner style={spinnerStyle} />
    </div>
  );
}

export function PlayTimeEmptyFocus({ children }: { children: ReactNode }): JSX.Element {
  return (
    <Focusable noFocusRing onActivate={() => undefined} style={bodyStackStyle}>
      {children}
    </Focusable>
  );
}
