import { useT } from "../../i18n";
import { SteamActionButton, SteamActionGlyph } from "../../steam/steamGlyph";
import { playtimeReportsClass } from "./reportsStyles";

export type TriggerPeriodNavProps = {
  /** Data attribute set to "prev"/"next" on the two glyphs. */
  dataAttribute: string;
  label: string;
  hasPrevious: boolean;
  hasNext: boolean;
  onPrevious: () => void;
  onNext: () => void;
};

// L2/R2 page through periods. Like the L1/R1 bumpers, the glyphs are tap targets, not focus stops.
export function TriggerPeriodNav({ dataAttribute, label, hasPrevious, hasNext, onPrevious, onNext }: TriggerPeriodNavProps): JSX.Element {
  const t = useT();
  const trigger = (direction: "prev" | "next", enabled: boolean, onStep: () => void) => (
    <span
      {...{ [dataAttribute]: direction }}
      role="button"
      aria-label={t(direction === "prev" ? "playtimeScreens.previous" : "playtimeScreens.next")}
      aria-disabled={enabled ? undefined : "true"}
      className={`${playtimeReportsClass}__bumper${enabled ? "" : " is-disabled"}`}
      onClick={enabled ? onStep : undefined}
    >
      <SteamActionGlyph button={direction === "prev" ? SteamActionButton.LeftTrigger : SteamActionButton.RightTrigger} />
    </span>
  );
  return (
    <div className={`${playtimeReportsClass}__period-nav`}>
      {trigger("prev", hasPrevious, onPrevious)}
      <span className={`${playtimeReportsClass}__period-label`}>{label}</span>
      {trigger("next", hasNext, onNext)}
    </div>
  );
}
