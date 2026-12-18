import type { CSSProperties, ReactNode } from "react";

export type SettingsSectionHeaderProps = {
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
};

/**
 * Native SteamOS Settings section subheading (`SettingsDialogSubHeader`).
 * Unlike `@decky/ui`'s `DialogControlsSectionHeader` (which draws a bottom divider line),
 * SteamOS Settings renders section subheadings with `SettingsDialogSubHeader` and no divider.
 */
export function SettingsSectionHeader({
  children,
  className,
  style,
}: SettingsSectionHeaderProps): JSX.Element {
  const classes = className ? `SettingsDialogSubHeader ${className}` : "SettingsDialogSubHeader";
  return (
    <div className={classes} role="heading" aria-level={3} style={style}>
      {children}
    </div>
  );
}
