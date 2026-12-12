import { Focusable, GamepadButton } from "@decky/ui";
import type { GamepadEvent } from "@decky/ui";
import { useT } from "../../i18n";
import { SteamActionButton, SteamActionGlyph } from "../../steam/steamGlyph";
import { FocusableButton } from "../../styles";
import { colors, fontSize, fontWeight, space } from "../../tokens";

export type PeriodPagerProps = {
  label: string;
  hasPrevious: boolean;
  hasNext: boolean;
  onPrevious: () => void;
  onNext: () => void;
  /** Bind L2/R2 directly on this pager (default true). Pass false when handled at page level or for button-only pagers. */
  bindTriggers?: boolean;
  /** Render L2/R2 controller glyphs inside the buttons (default true). Pass false for button-only pagers. */
  showTriggerGlyphs?: boolean;
};

const pagerRowStyle = {
  display: "flex",
  flexDirection: "row",
  alignItems: "center",
  justifyContent: "space-between",
  gap: space.md,
} as const;

const pagerButtonStyle = {
  flex: "0 0 auto",
  width: "auto",
  minWidth: 120,
} as const;

const pagerButtonContentStyle = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  gap: space.xs,
} as const;

const pagerLabelStyle = {
  flex: 1,
  minWidth: 0,
  textAlign: "center",
  color: colors.text,
  fontSize: fontSize.lg,
  fontWeight: fontWeight.medium,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
} as const;

const triggerGlyphStyle = {
  height: 18,
  width: "auto",
  flexShrink: 0,
} as const;

export function PeriodPager({
  label,
  hasPrevious,
  hasNext,
  onPrevious,
  onNext,
  bindTriggers = true,
  showTriggerGlyphs = true,
}: PeriodPagerProps): JSX.Element {
  const t = useT();
  const handleButtonDown = (event: GamepadEvent) => {
    if (event.detail.button === GamepadButton.TRIGGER_LEFT && hasPrevious) {
      event.preventDefault();
      onPrevious();
    } else if (event.detail.button === GamepadButton.TRIGGER_RIGHT && hasNext) {
      event.preventDefault();
      onNext();
    }
  };

  return (
    <Focusable flow-children="row" style={pagerRowStyle} onButtonDown={bindTriggers ? handleButtonDown : undefined}>
      <FocusableButton
        style={pagerButtonStyle}
        disabled={!hasPrevious}
        onOKActionDescription={t("playtimeScreens.previous")}
        onClick={onPrevious}
      >
        {showTriggerGlyphs ? (
          <span style={pagerButtonContentStyle}>
            <SteamActionGlyph button={SteamActionButton.LeftTrigger} style={triggerGlyphStyle} />
            {t("playtimeScreens.previous")}
          </span>
        ) : t("playtimeScreens.previous")}
      </FocusableButton>
      <div style={pagerLabelStyle}>{label}</div>
      <FocusableButton
        style={pagerButtonStyle}
        disabled={!hasNext}
        onOKActionDescription={t("playtimeScreens.next")}
        onClick={onNext}
      >
        {showTriggerGlyphs ? (
          <span style={pagerButtonContentStyle}>
            {t("playtimeScreens.next")}
            <SteamActionGlyph button={SteamActionButton.RightTrigger} style={triggerGlyphStyle} />
          </span>
        ) : t("playtimeScreens.next")}
      </FocusableButton>
    </Focusable>
  );
}
