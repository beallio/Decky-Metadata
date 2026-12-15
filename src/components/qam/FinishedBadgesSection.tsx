import { DialogControlsSection, DropdownItem, Field, ToggleField } from "@decky/ui";
import { SettingsSectionHeader } from "../SettingsSectionHeader";
import type { FinishedBadgeSnapshot } from "../../finished/controller";
import { useT } from "../../i18n";
import { inlineStatusStyle } from "../../styles";
import type {
  FinishedBadgeAccent,
  FinishedBadgeIcon,
  FinishedBadgePosition,
  FinishedBadgeSettings,
  FinishedBadgeStyle,
} from "../../types";

type FinishedBadgesBodyProps = {
  snapshot: FinishedBadgeSnapshot;
  /** Applies to the latest published settings, so same-task changes do not overwrite each other. */
  onSettingsChange: (update: (current: FinishedBadgeSettings) => FinishedBadgeSettings) => void | Promise<unknown>;
};

const dropdownValueStyle = { whiteSpace: "normal" } as const;

export function FinishedBadgesBody({ snapshot, onSettingsChange }: FinishedBadgesBodyProps) {
  const t = useT();
  const { settings } = snapshot;
  const controlsDisabled = !snapshot.settingsLoaded;
  const dependentControlsDisabled = controlsDisabled || !settings.enabled;
  const coverOptionsDisabled = dependentControlsDisabled || (!settings.home && !settings.library);
  const positionDisabled = coverOptionsDisabled || settings.style === "banner";
  const iconDisabled = coverOptionsDisabled || settings.style === "sash";

  const styleOptions: Array<{ data: FinishedBadgeStyle; label: string }> = [
    { data: "medallion", label: t("qam.finished.styleMedallion") },
    { data: "banner", label: t("qam.finished.styleBanner") },
    { data: "sash", label: t("qam.finished.styleSash") },
    { data: "pill", label: t("qam.finished.stylePill") },
    { data: "bookmark", label: t("qam.finished.styleBookmark") },
  ];
  const positionOptions: Array<{ data: FinishedBadgePosition; label: string }> = [
    { data: "top-left", label: t("qam.finished.positionTopLeft") },
    { data: "top-right", label: t("qam.finished.positionTopRight") },
  ];
  const accentOptions: Array<{ data: FinishedBadgeAccent; label: string }> = [
    { data: "green", label: t("qam.finished.accentGreen") },
    { data: "gold", label: t("qam.finished.accentGold") },
    { data: "blue", label: t("qam.finished.accentBlue") },
    { data: "platinum", label: t("qam.finished.accentPlatinum") },
  ];
  const iconOptions: Array<{ data: FinishedBadgeIcon; label: string }> = [
    { data: "check", label: t("qam.finished.iconCheck") },
    { data: "trophy", label: t("qam.finished.iconTrophy") },
  ];

  const updateSetting = <K extends keyof FinishedBadgeSettings>(key: K, value: FinishedBadgeSettings[K]) => {
    void onSettingsChange((current) => ({ ...current, [key]: value }));
  };

  return (
    <>
      <DialogControlsSection>
        <ToggleField
          label={t("qam.finished.enableLabel")}
          description={t("qam.finished.enableDescription")}
          checked={settings.enabled}
          disabled={controlsDisabled}
          onChange={(enabled) => updateSetting("enabled", enabled)}
        />
        {(!snapshot.settingsLoaded || snapshot.settingsError) ? (
          <Field focusable={false} childrenLayout="below" padding="none">
            {!snapshot.settingsLoaded ? (
              <div style={inlineStatusStyle("active")}>{t("qam.finished.loadingPreferences")}</div>
            ) : null}
            {snapshot.settingsError ? (
              <div style={inlineStatusStyle("error")}>{snapshot.settingsError}</div>
            ) : null}
          </Field>
        ) : null}
      </DialogControlsSection>
      <DialogControlsSection>
        <SettingsSectionHeader>{t("qam.finished.gameCoversHeading")}</SettingsSectionHeader>
        <ToggleField
          label={t("qam.finished.homeLabel")}
          description={t("qam.finished.homeDescription")}
          checked={settings.home}
          disabled={dependentControlsDisabled}
          onChange={(enabled) => updateSetting("home", enabled)}
        />
        <ToggleField
          label={t("qam.finished.libraryLabel")}
          description={t("qam.finished.libraryDescription")}
          checked={settings.library}
          disabled={dependentControlsDisabled}
          onChange={(enabled) => updateSetting("library", enabled)}
        />
        <ToggleField
          label={t("qam.finished.focusOnlyLabel")}
          description={t("qam.finished.focusOnlyDescription")}
          checked={settings.focusOnly}
          disabled={coverOptionsDisabled}
          onChange={(enabled) => updateSetting("focusOnly", enabled)}
        />
        <DropdownItem
          label={t("qam.finished.styleLabel")}
          description={t("qam.finished.styleDescription")}
          rgOptions={styleOptions}
          selectedOption={settings.style}
          disabled={coverOptionsDisabled}
          onChange={(option) => updateSetting("style", option.data)}
          renderButtonValue={() => (
            <span style={dropdownValueStyle}>
              {styleOptions.find((option) => option.data === settings.style)?.label}
            </span>
          )}
        />
        <DropdownItem
          label={t("qam.finished.positionLabel")}
          description={t("qam.finished.positionDescription")}
          rgOptions={positionOptions}
          selectedOption={settings.coverPosition}
          disabled={positionDisabled}
          onChange={(option) => updateSetting("coverPosition", option.data)}
          renderButtonValue={() => (
            <span style={dropdownValueStyle}>
              {positionOptions.find((option) => option.data === settings.coverPosition)?.label}
            </span>
          )}
        />
        <DropdownItem
          label={t("qam.finished.accentLabel")}
          description={t("qam.finished.accentDescription")}
          rgOptions={accentOptions}
          selectedOption={settings.accent}
          disabled={coverOptionsDisabled}
          onChange={(option) => updateSetting("accent", option.data)}
          renderButtonValue={() => (
            <span style={dropdownValueStyle}>
              {accentOptions.find((option) => option.data === settings.accent)?.label}
            </span>
          )}
        />
        <DropdownItem
          label={t("qam.finished.iconLabel")}
          description={t("qam.finished.iconDescription")}
          rgOptions={iconOptions}
          selectedOption={settings.icon}
          disabled={iconDisabled}
          onChange={(option) => updateSetting("icon", option.data)}
          renderButtonValue={() => (
            <span style={dropdownValueStyle}>
              {iconOptions.find((option) => option.data === settings.icon)?.label}
            </span>
          )}
        />
      </DialogControlsSection>
    </>
  );
}
