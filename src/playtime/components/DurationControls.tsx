import { Focusable, TextField } from "@decky/ui";
import { useT } from "../../i18n";
import { playtimeReportsClass } from "./reportsStyles";

/** Matches the mockup's hours cap; keeps every draft inside a sane backend range. */
const MAX_DURATION_SECONDS = 359999999;
const QUICK_NUDGES_MIN = [-60, -15, -5, 5, 15, 60] as const;
const UNIT_STEPS = [3600, 60, 1] as const;
const UNIT_MAX = [99999, 59, 59] as const;
const UNIT_LABELS = ["playtimeScreens.hours", "playtimeScreens.minutes", "playtimeScreens.seconds"] as const;

const LABEL_STYLE = {
  fontSize: 10,
  fontWeight: 700,
  textTransform: "uppercase",
  color: "#8b929a",
  textAlign: "center",
} as const;

const VALUE_STYLE = { fontSize: 18, fontWeight: 700, color: "#ffffff" } as const;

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
  disabled?: boolean;
};

/** Controller-native duration nudges, steppers and exact hour/minute/second inputs. */
export function DurationControls({
  seconds,
  onChange,
  minSeconds = 0,
  nudgeAttribute,
  exact = false,
  disabled = false,
}: DurationControlsProps): JSX.Element {
  const t = useT();
  const value = Math.max(minSeconds, Math.min(MAX_DURATION_SECONDS, Math.round(seconds)));
  const parts = [Math.floor(value / 3600), Math.floor(value / 60) % 60, value % 60];

  // Shared by every edit path so nudges, steppers and typing keep the same bounds.
  const clamp = (next: number) => Math.max(minSeconds, Math.min(MAX_DURATION_SECONDS, Math.round(next)));
  const adjust = (delta: number) => onChange((current) => clamp(current + delta));

  const setPart = (index: number, raw: string) => {
    const part = Math.max(0, Math.min(UNIT_MAX[index]!, Math.floor(Number(raw || "0") || 0)));
    const next = [parts[0], parts[1], parts[2]];
    next[index] = part;
    onChange(clamp(next[0]! * 3600 + next[1]! * 60 + next[2]!));
  };

  return (
    <>
      <Focusable flow-children="row" className={`${playtimeReportsClass}__adj-nudges`}>
        {QUICK_NUDGES_MIN.map((deltaMin) => {
          const label = deltaMin < 0
            ? (Math.abs(deltaMin) >= 60 ? `−${Math.abs(deltaMin) / 60}h` : `−${Math.abs(deltaMin)}m`)
            : (deltaMin >= 60 ? `+${deltaMin / 60}h` : `+${deltaMin}m`);
          return (
            <Focusable
              key={deltaMin}
              {...{ [nudgeAttribute]: deltaMin }}
              className={`${playtimeReportsClass}__inline-btn`}
              noFocusRing
              onActivate={() => adjust(deltaMin * 60)}
              onClick={() => adjust(deltaMin * 60)}
            >
              {label}
            </Focusable>
          );
        })}
      </Focusable>

      <Focusable
        flow-children="row"
        className={`${playtimeReportsClass}__adj-steppers`}
        style={{ gridTemplateColumns: "repeat(3, minmax(0, 1fr))" }}
      >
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
            <div style={LABEL_STYLE}>{t(key)}</div>
            <Focusable flow-children="row" className={`${playtimeReportsClass}__stepper-row`}>
              <Focusable
                className={`${playtimeReportsClass}__inline-btn`}
                noFocusRing
                onActivate={() => adjust(-UNIT_STEPS[index]!)}
                onClick={() => adjust(-UNIT_STEPS[index]!)}
              >−</Focusable>
              <span style={VALUE_STYLE}>{parts[index]}</span>
              <Focusable
                className={`${playtimeReportsClass}__inline-btn`}
                noFocusRing
                onActivate={() => adjust(UNIT_STEPS[index]!)}
                onClick={() => adjust(UNIT_STEPS[index]!)}
              >+</Focusable>
            </Focusable>
          </div>
        ))}
      </Focusable>
    </>
  );
}
