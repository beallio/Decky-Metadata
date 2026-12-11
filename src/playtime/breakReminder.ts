import { formatNumber, t } from "../i18n";
import { toastWarn } from "../toast";

type Notify = (kind: "warning", heading: string, body: string) => void;

/** Reminds once per configured play interval while a game is running. */
export class BreakReminder {
  private active = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly getIntervalMinutes: () => number,
    private readonly notify: Notify = (_kind, heading, body) => toastWarn(heading, body),
  ) {}

  setActive(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    this.refresh();
  }

  refresh(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    const minutes = this.getIntervalMinutes();
    if (!this.active || minutes <= 0) return;
    this.timer = setTimeout(() => this.onTime(), minutes * 60 * 1000);
  }

  stop(): void {
    this.active = false;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private onTime(): void {
    this.timer = undefined;
    const minutes = this.getIntervalMinutes();
    if (!this.active || minutes <= 0) return;
    this.notify(
      "warning",
      t("playtimeCore.breakReminder.title"),
      t("playtimeCore.breakReminder.body", { minutes: formatNumber(minutes) }),
    );
    this.refresh();
  }
}
