import { DialogButton, Field, Focusable, GamepadButton } from "@decky/ui";
import type { GamepadEvent } from "@decky/ui";
import { useT } from "../../i18n";
import { SteamActionButton, SteamActionGlyph } from "../../steam/steamGlyph";

export type PeriodPagerProps = {
  label: string;
  hasPrevious: boolean;
  hasNext: boolean;
  onPrevious: () => void;
  onNext: () => void;
};

export function PeriodPager({ label, hasPrevious, hasNext, onPrevious, onNext }: PeriodPagerProps): JSX.Element {
  const t = useT();
  const handleButtonDown = (event: GamepadEvent) => {
    if (event.detail.button === GamepadButton.BUMPER_LEFT && hasPrevious) {
      event.preventDefault();
      onPrevious();
    } else if (event.detail.button === GamepadButton.BUMPER_RIGHT && hasNext) {
      event.preventDefault();
      onNext();
    }
  };

  return (
    <Focusable flow-children="horizontal" onButtonDown={handleButtonDown}>
      <DialogButton disabled={!hasPrevious} onClick={onPrevious}>
        <SteamActionGlyph button={SteamActionButton.LeftBumper} /> {t("playtimeScreens.previous")}
      </DialogButton>
      <Field label={label} focusable={false} bottomSeparator="none" />
      <DialogButton disabled={!hasNext} onClick={onNext}>
        <SteamActionGlyph button={SteamActionButton.RightBumper} /> {t("playtimeScreens.next")}
      </DialogButton>
    </Focusable>
  );
}
