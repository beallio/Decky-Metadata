import { Field, Focusable, GamepadButton } from "@decky/ui";
import type { GamepadEvent } from "@decky/ui";
import { useT } from "../../i18n";
import { FocusableButton } from "../../styles";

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
    if (event.detail.button === GamepadButton.TRIGGER_LEFT && hasPrevious) {
      event.preventDefault();
      onPrevious();
    } else if (event.detail.button === GamepadButton.TRIGGER_RIGHT && hasNext) {
      event.preventDefault();
      onNext();
    }
  };

  return (
    <Focusable flow-children="horizontal" onButtonDown={handleButtonDown}>
      <FocusableButton disabled={!hasPrevious} onClick={onPrevious}>
        {`${t("playtimeScreens.leftTrigger")} ${t("playtimeScreens.previous")}`}
      </FocusableButton>
      <Field label={label} focusable={false} bottomSeparator="none" />
      <FocusableButton disabled={!hasNext} onClick={onNext}>
        {`${t("playtimeScreens.rightTrigger")} ${t("playtimeScreens.next")}`}
      </FocusableButton>
    </Focusable>
  );
}
