import { DialogButton, Focusable, NavEntryPositionPreferences, TextField } from "@decky/ui";
import { SettingsSectionHeader } from "../../components/SettingsSectionHeader";
import { useT } from "../../i18n";
import { playtimeReportsClass } from "./reportsStyles";

/** Matches the mockup's hours cap; keeps every draft inside a sane backend range. */
const MAX_DURATION_SECONDS = 359999999;
const QUICK_NUDGES_MIN = [-60, -15, -5, 5, 15, 60] as const;
const UNIT_STEPS = [3600, 60, 1] as const;
const UNIT_MAX = [99999, 59, 59] as const;
const UNIT_LABELS = ["playtimeScreens.hours", "playtimeScreens.minutes", "playtimeScreens.seconds"] as const;

export type DurationControlsProps = {
  /** Draft duration in whole seconds. */
  seconds: number;
  /**
   * State setter for the draft in whole seconds. Accepts an updater so fast controller
   * repeats accumulate even before the parent re-renders.
   */
  onChange: (next: number | ((current: number) => number)) => void;
  /** Lowest allowed duration; sessions need 1, game totals allow 0. */
  minSeconds?: number;
  /** Selector attribute on the quick nudges (`data-adjust-nudge` / `data-session-nudge`). */
  nudgeAttribute: string;
  /** Exact keyboard entry instead of steppers. */
  exact?: boolean;
  /** Show SteamOS SettingsSectionHeaders above Quick adjust and Set duration. */
  showSectionHeaders?: boolean;
  disabled?: boolean;
};

/** Controller-native duration nudges, steppers and exact hour/minute/second inputs. */
export function DurationControls({
  seconds,
  onChange,
  minSeconds = 0,
  nudgeAttribute,
  exact = false,
  showSectionHeaders = false,
  disabled = false,
}: DurationControlsProps): JSX.Element {
  const t = useT();
  const value = Math.max(0, Math.min(MAX_DURATION_SECONDS, Math.round(seconds)));
  const parts = [Math.floor(value / 3600), Math.floor(value / 60) % 60, value % 60];

  // Shared by every edit path so nudges, steppers and typing keep the same bounds.
  const clamp = (next: number) => Math.max(minSeconds, Math.min(MAX_DURATION_SECONDS, Math.round(next)));
  const adjust = (delta: number) => onChange((current) => clamp(current + delta));

  const setPart = (index: number, raw: string) => {
    const part = Math.max(0, Math.min(UNIT_MAX[index]!, Math.floor(Number(raw || "0") || 0)));
    onChange((current) => {
      const currentValue = Math.max(0, Math.min(MAX_DURATION_SECONDS, Math.round(current)));
      const next = [Math.floor(currentValue / 3600), Math.floor(currentValue / 60) % 60, currentValue % 60];
      next[index] = part;
      const total = Math.max(0, Math.min(MAX_DURATION_SECONDS, Math.round(next[0]! * 3600 + next[1]! * 60 + next[2]!)));
      // Exact entry may pass through zero while clearing a unit.
      return total === 0 ? 0 : clamp(total);
    });
  };

  return (
    <>
      {showSectionHeaders ? <SettingsSectionHeader>{t("playtimeScreens.quickAdjust")}</SettingsSectionHeader> : null}
      <Focusable
        flow-children="row"
        navEntryPreferPosition={NavEntryPositionPreferences?.PREFERRED_CHILD}
        className={`${playtimeReportsClass}__adj-nudges`}
      >
        {QUICK_NUDGES_MIN.map((deltaMin) => {
          const magnitude = Math.abs(deltaMin);
          const label = `${deltaMin < 0 ? "−" : "+"}${magnitude >= 60 ? `${magnitude / 60}h` : `${magnitude}m`}`;
          return (
            <DialogButton
              key={deltaMin}
              {...{ [nudgeAttribute]: deltaMin, preferredFocus: deltaMin === 5 }}
              disabled={disabled}
              onClick={() => adjust(deltaMin * 60)}
            >
              {label}
            </DialogButton>
          );
        })}
      </Focusable>

      {showSectionHeaders ? <SettingsSectionHeader>{t("playtimeScreens.durationHeading")}</SettingsSectionHeader> : null}
      <Focusable flow-children="row" className={`${playtimeReportsClass}__adj-steppers`}>
        {UNIT_LABELS.map((key, index) => exact ? (
          <TextField
            key={key}
            label={t(key)}
            mustBeNumeric
            disabled={disabled}
            value={String(parts[index])}
            onChange={(event) => setPart(index, event.currentTarget.value)}
          />
        ) : (
          <div key={key} className={`${playtimeReportsClass}__stepper-box`}>
            <div className={`${playtimeReportsClass}__stepper-label`}>{t(key)}</div>
            <Focusable flow-children="row" className={`${playtimeReportsClass}__stepper-row`}>
              <DialogButton
                aria-label={`${t(key)} −`}
                disabled={disabled}
                onClick={() => adjust(-UNIT_STEPS[index]!)}
              >−</DialogButton>
              <span className={`${playtimeReportsClass}__stepper-value`}>{parts[index]}</span>
              <DialogButton
                aria-label={`${t(key)} +`}
                disabled={disabled}
                onClick={() => adjust(UNIT_STEPS[index]!)}
              >+</DialogButton>
            </Focusable>
          </div>
        ))}
      </Focusable>
    </>
  );
}
