import { DialogBody, DialogHeader, Focusable, Navigation, SteamSpinner, gamepadDialogClasses } from "@decky/ui";
import { useSyncExternalStore, type ComponentProps, type CSSProperties, type FC, type ReactNode, type Ref } from "react";
import type { GamepadEvent } from "@decky/ui";
import { useT } from "../../i18n";
import { playtimeController } from "../controller";
import { space } from "../../tokens";
import {
  PLAYTIME_CONTENT_MAX_WIDTH,
  PLAYTIME_MESSAGE_CSS,
  PLAYTIME_PAGE_BACKGROUND,
  PLAYTIME_PAGE_GUTTER,
  playtimeReportsClass,
} from "./reportsStyles";
import { PlayTimeScrollPanel } from "./PlayTimeScrollPanel";

// @decky/ui's FocusableProps omits Steam's NavNode autoFocus/focusableIfEmpty props.
type ShellFocusableProps = ComponentProps<typeof Focusable> & {
  autoFocus?: boolean;
  focusableIfEmpty?: boolean;
};
const ShellFocusable = Focusable as FC<ShellFocusableProps>;

// Starts under Steam's top bar, like Settings, so the bar sits on the same gray as the page.
export const PLAYTIME_SHELL_STYLE: CSSProperties = {
  position: "absolute",
  top: 0,
  bottom: "var(--gamepadui-current-footer-height, 40px)",
  left: 0,
  right: 0,
  display: "flex",
  flexDirection: "column",
  boxSizing: "border-box",
  overflow: "hidden",
  padding: "var(--basicui-header-height, 40px) 0 0",
  background: PLAYTIME_PAGE_BACKGROUND,
};

// "Use Library background" setting: Steam's Library shows through and the page starts below the top bar.
export const PLAYTIME_LIBRARY_SHELL_STYLE: CSSProperties = {
  ...PLAYTIME_SHELL_STYLE,
  top: "var(--basicui-header-height, 40px)",
  padding: 0,
  background: undefined,
};

export const PLAYTIME_CONTENT_STYLE: CSSProperties = {
  maxWidth: PLAYTIME_CONTENT_MAX_WIDTH,
  width: "100%",
  minWidth: 0,
  margin: "0 auto",
  padding: `${space.md}px ${PLAYTIME_PAGE_GUTTER} ${space.xl}px`,
  boxSizing: "border-box",
};

const tabbedHeaderStyle: CSSProperties = {
  maxWidth: PLAYTIME_CONTENT_MAX_WIDTH,
  width: "100%",
  minWidth: 0,
  margin: "0 auto",
  padding: `${space.md}px ${PLAYTIME_PAGE_GUTTER} 0`,
  boxSizing: "border-box",
  flexShrink: 0,
};

const tabbedBodyHostStyle: CSSProperties = {
  flex: 1,
  minHeight: 0,
  minWidth: 0,
  position: "relative",
};

const scrollPanelStyle: CSSProperties = {
  flex: 1,
  minHeight: 0,
  overflowY: "auto",
};

const scrollPanelWithTopBarStyle: CSSProperties = {
  ...scrollPanelStyle,
  scrollPaddingTop: "16px",
  scrollPaddingBottom: "24px",
};

const topBarHostStyle: CSSProperties = {
  flexShrink: 0,
};

const bodyStackStyle: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: space.lg,
  minWidth: 0,
};

const emptyFocusStyle: CSSProperties = {
  ...bodyStackStyle,
  width: "100%",
  boxSizing: "border-box",
};

const loadingContainerStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  width: "100%",
  minWidth: 0,
  boxSizing: "border-box",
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
  /** Default false. Set true when the page renders its own layout inside ScrollPanel without DialogHeader/DialogBody. */
  hideHeader?: boolean;
  /** Optional pinned top bar rendered above ScrollPanel so scrolling content never slides behind it. */
  topBar?: ReactNode;
  shellRef?: Ref<HTMLDivElement>;
  onButtonDown?: (event: GamepadEvent) => void;
  onCancel?: () => void;
  onSecondaryButton?: (event: GamepadEvent) => void;
  onSecondaryActionDescription?: string;
  onOptionsButton?: (event: GamepadEvent) => void;
  onOptionsActionDescription?: string;
  onMenuButton?: (event: GamepadEvent) => void;
  onMenuActionDescription?: string;
  children: ReactNode;
};

export function PlayTimePageShell({
  title,
  scrollable = true,
  hideHeader = false,
  topBar,
  shellRef,
  onButtonDown,
  onCancel,
  onSecondaryButton,
  onSecondaryActionDescription,
  onOptionsButton,
  onOptionsActionDescription,
  onMenuButton,
  onMenuActionDescription,
  children,
}: PlayTimePageShellProps): JSX.Element {
  const libraryBackground = useSyncExternalStore(
    playtimeController.subscribe,
    () => playtimeController.getSnapshot().settings.libraryBackground,
  );
  const shellClassName = [
    gamepadDialogClasses?.GamepadDialogContent,
    "DialogContent",
    libraryBackground ? `${playtimeReportsClass}--library` : "",
  ].filter(Boolean).join(" ");
  return (
    <ShellFocusable
      ref={shellRef}
      className={shellClassName}
      flow-children="column"
      style={libraryBackground ? PLAYTIME_LIBRARY_SHELL_STYLE : PLAYTIME_SHELL_STYLE}
      autoFocus={scrollable}
      focusableIfEmpty
      noFocusRing
      onCancelButton={onCancel ?? (() => Navigation.NavigateBack())}
      onButtonDown={onButtonDown}
      onSecondaryButton={onSecondaryButton}
      onSecondaryActionDescription={onSecondaryActionDescription}
      onOptionsButton={onOptionsButton}
      onOptionsActionDescription={onOptionsActionDescription}
      onMenuButton={onMenuButton}
      onMenuActionDescription={onMenuActionDescription}
    >
      <style>{PLAYTIME_MESSAGE_CSS}</style>
      {scrollable ? (
        <>
          {topBar ? <div style={topBarHostStyle}>{topBar}</div> : null}
          <PlayTimeScrollPanel
            className="decky-metadata-playtime-scroll"
            flow-children="column"
            style={topBar ? scrollPanelWithTopBarStyle : scrollPanelStyle}
          >
            {hideHeader ? children : (
              <div style={PLAYTIME_CONTENT_STYLE}>
                <DialogHeader>{title}</DialogHeader>
                <DialogBody style={bodyStackStyle}>{children}</DialogBody>
              </div>
            )}
          </PlayTimeScrollPanel>
        </>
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
  const t = useT();
  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      aria-label={t("playtimeSetup.loading")}
      style={loadingContainerStyle}
    >
      <SteamSpinner style={spinnerStyle} />
    </div>
  );
}

/** Shared empty/error block. `error` uses alert semantics; plain text uses status. */
export function PlayTimeMessage({ children, error = false }: { children: ReactNode; error?: boolean }): JSX.Element {
  return (
    <div className={`${playtimeReportsClass}__empty-card`} role={error ? "alert" : "status"}>
      {children}
    </div>
  );
}

export function PlayTimeEmptyFocus({ children }: { children: ReactNode }): JSX.Element {
  return (
    <ShellFocusable autoFocus noFocusRing style={emptyFocusStyle}>
      {children}
    </ShellFocusable>
  );
}
