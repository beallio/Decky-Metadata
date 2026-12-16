import { ButtonItem, DialogControlsSection, DropdownItem, Field, SliderField, ToggleField } from "@decky/ui";
import { SettingsSectionHeader } from "../SettingsSectionHeader";
import {
  hexToHsl,
  hslToHex,
  normalizeHexColor,
  PRESET_ACCENT_HEX,
  resolveAccentPalette,
} from "../../finished/colors";
import type { FinishedBadgeSnapshot } from "../../finished/controller";
import { useT } from "../../i18n";
import { inlineStatusStyle } from "../../styles";
import { colors } from "../../tokens";
import type {
  FinishedBadgeAccent,
  FinishedBadgeIcon,
  FinishedBadgePosition,
  FinishedBadgeSettings,
  FinishedBadgeStyle,
  PlayTimeFinishedCoverStyle,
  PlayTimeFinishedRowTag,
} from "../../types";

type FinishedBadgesBodyProps = {
  snapshot: FinishedBadgeSnapshot;
  /** Applies to the latest published settings, so same-task changes do not overwrite each other. */
  onSettingsChange: (update: (current: FinishedBadgeSettings) => FinishedBadgeSettings) => void | Promise<unknown>;
};

const dropdownValueStyle = { whiteSpace: "normal" } as const;

const swatchRowStyle = {
  display: "flex",
  alignItems: "center",
  gap: "10px",
} as const;

export function FinishedBadgesBody({ snapshot, onSettingsChange }: FinishedBadgesBodyProps) {
  const t = useT();
  const { settings } = snapshot;
  const controlsDisabled = !snapshot.settingsLoaded;
  const dependentControlsDisabled = controlsDisabled || !settings.enabled;
  const coverOptionsDisabled = dependentControlsDisabled || (!settings.home && !settings.library);
  const hasAnyCoverSurface = settings.home || settings.library || settings.playtimeCoverStyle !== "off";
  const visualOptionsDisabled = dependentControlsDisabled || !hasAnyCoverSurface;
  const positionDisabled = visualOptionsDisabled || (settings.style === "banner" && settings.playtimeCoverStyle !== "sash");
  const iconDisabled = visualOptionsDisabled || (settings.style === "sash" && settings.playtimeCoverStyle !== "banner");
  const customEnabled = normalizeHexColor(settings.customAccentColor) !== null;
  const customHex = normalizeHexColor(settings.customAccentColor) ?? PRESET_ACCENT_HEX[settings.accent];
  const customHsl = hexToHsl(customHex);
  const customPalette = resolveAccentPalette(settings.accent, customHex);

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
  const allIconOptions: Array<{ data: FinishedBadgeIcon; label: string }> = [
    { data: "check", label: t("qam.finished.iconCheck") },
    { data: "trophy", label: t("qam.finished.iconTrophy") },
    { data: "star", label: t("qam.finished.iconStar") },
    { data: "crown", label: t("qam.finished.iconCrown") },
    { data: "flag", label: t("qam.finished.iconFlag") },
    { data: "medal", label: t("qam.finished.iconMedal") },
    { data: "none", label: t("qam.finished.iconNone") },
  ];
  const playtimeCoverOptions: Array<{ data: PlayTimeFinishedCoverStyle; label: string }> = [
    { data: "off", label: t("qam.finished.playtimeCoverOff") },
    { data: "banner", label: t("qam.finished.styleBanner") },
    { data: "sash", label: t("qam.finished.styleSash") },
  ];
  const playtimeRowTagOptions: Array<{ data: PlayTimeFinishedRowTag; label: string }> = [
    { data: "when_no_badge", label: t("qam.finished.playtimeRowTagWhenNoBadge") },
    { data: "always", label: t("qam.finished.playtimeRowTagAlways") },
    { data: "off", label: t("qam.finished.playtimeRowTagOff") },
  ];
  const iconOptions = settings.style === "medallion"
    ? allIconOptions.filter((option) => option.data !== "none")
    : allIconOptions;
  const selectedIcon: FinishedBadgeIcon =
    settings.style === "medallion" && settings.icon === "none" ? "check" : settings.icon;

  const updateSetting = <K extends keyof FinishedBadgeSettings>(key: K, value: FinishedBadgeSettings[K]) => {
    void onSettingsChange((current) => ({ ...current, [key]: value }));
  };

  const handleStyleChange = (style: FinishedBadgeStyle) => {
    void onSettingsChange((current) => ({
      ...current,
      style,
      icon: style === "medallion" && current.icon === "none" ? "check" : current.icon,
    }));
  };

  const updateCustomHsl = (partial: Partial<{ h: number; s: number; l: number }>) => {
    void onSettingsChange((current) => {
      const currentHex = normalizeHexColor(current.customAccentColor) ?? PRESET_ACCENT_HEX[current.accent];
      const base = hexToHsl(currentHex);
      const nextHex = hslToHex(partial.h ?? base.h, partial.s ?? base.s, partial.l ?? base.l);
      return { ...current, customAccentColor: nextHex };
    });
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
        <ToggleField
          label={t("qam.finished.contextMenuLabel")}
          description={t("qam.finished.contextMenuDescription")}
          checked={settings.contextMenu}
          disabled={controlsDisabled}
          onChange={(contextMenu) => updateSetting("contextMenu", contextMenu)}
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
          disabled={visualOptionsDisabled}
          onChange={(enabled) => updateSetting("focusOnly", enabled)}
        />
        <DropdownItem
          label={t("qam.finished.styleLabel")}
          description={t("qam.finished.styleDescription")}
          rgOptions={styleOptions}
          selectedOption={settings.style}
          disabled={coverOptionsDisabled}
          onChange={(option) => handleStyleChange(option.data)}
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
          disabled={visualOptionsDisabled || customEnabled}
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
          selectedOption={selectedIcon}
          disabled={iconDisabled}
          onChange={(option) => updateSetting("icon", option.data)}
          renderButtonValue={() => (
            <span style={dropdownValueStyle}>
              {iconOptions.find((option) => option.data === selectedIcon)?.label}
            </span>
          )}
        />
        <SliderField
          label={t("qam.finished.opacityLabel")}
          description={t("qam.finished.opacityDescription")}
          value={settings.opacity}
          min={20}
          max={100}
          step={5}
          showValue
          valueSuffix="%"
          resetValue={100}
          disabled={visualOptionsDisabled}
          onChange={(opacity) => updateSetting("opacity", opacity)}
        />
      </DialogControlsSection>
      <DialogControlsSection>
        <SettingsSectionHeader>{t("qam.finished.playtimeHeading")}</SettingsSectionHeader>
        <DropdownItem
          label={t("qam.finished.playtimeCoverLabel")}
          description={t("qam.finished.playtimeCoverDescription")}
          rgOptions={playtimeCoverOptions}
          selectedOption={settings.playtimeCoverStyle}
          disabled={dependentControlsDisabled}
          onChange={(option) => updateSetting("playtimeCoverStyle", option.data)}
          renderButtonValue={() => (
            <span style={dropdownValueStyle}>
              {playtimeCoverOptions.find((option) => option.data === settings.playtimeCoverStyle)?.label}
            </span>
          )}
        />
        <DropdownItem
          label={t("qam.finished.playtimeRowTagLabel")}
          description={t("qam.finished.playtimeRowTagDescription")}
          rgOptions={playtimeRowTagOptions}
          selectedOption={settings.playtimeRowTag}
          disabled={controlsDisabled}
          onChange={(option) => updateSetting("playtimeRowTag", option.data)}
          renderButtonValue={() => (
            <span style={dropdownValueStyle}>
              {playtimeRowTagOptions.find((option) => option.data === settings.playtimeRowTag)?.label}
            </span>
          )}
        />
      </DialogControlsSection>
      <DialogControlsSection>
        <SettingsSectionHeader>{t("qam.finished.advancedHeading")}</SettingsSectionHeader>
        <ToggleField
          label={t("qam.finished.customColorEnableLabel")}
          description={t("qam.finished.customColorEnableDescription")}
          checked={customEnabled}
          disabled={visualOptionsDisabled}
          onChange={(enabled) =>
            void onSettingsChange((current) => ({
              ...current,
              customAccentColor: enabled ? PRESET_ACCENT_HEX[current.accent] : null,
            }))
          }
        />
        {customEnabled ? (
          <>
            <Field
              focusable={false}
              label={t("qam.finished.customColorPreviewLabel")}
              description={customHex.toUpperCase()}
            >
              <div style={swatchRowStyle}>
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    padding: "2px 12px",
                    borderRadius: "2px",
                    background: customPalette.hex,
                    color: customPalette.fg,
                    fontSize: "10px",
                    fontWeight: 700,
                    letterSpacing: "0.5px",
                    textTransform: "uppercase",
                    opacity: settings.opacity / 100,
                    border: `1px solid ${colors.textSecondary}33`,
                  }}
                >
                  {t("finished.coverLabel")}
                </span>
              </div>
            </Field>
            <SliderField
              label={t("qam.finished.customHueLabel")}
              value={customHsl.h}
              min={0}
              max={355}
              step={5}
              showValue
              valueSuffix="°"
              disabled={visualOptionsDisabled}
              onChange={(h) => updateCustomHsl({ h })}
            />
            <SliderField
              label={t("qam.finished.customSaturationLabel")}
              value={customHsl.s}
              min={0}
              max={100}
              step={5}
              showValue
              valueSuffix="%"
              disabled={visualOptionsDisabled}
              onChange={(s) => updateCustomHsl({ s })}
            />
            <SliderField
              label={t("qam.finished.customLightnessLabel")}
              value={customHsl.l}
              min={20}
              max={85}
              step={5}
              showValue
              valueSuffix="%"
              disabled={visualOptionsDisabled}
              onChange={(l) => updateCustomHsl({ l })}
            />
            <ButtonItem
              layout="inline"
              label={t("qam.finished.customColorResetLabel")}
              disabled={visualOptionsDisabled}
              onClick={() => updateSetting("customAccentColor", null)}
            >
              {t("qam.finished.customColorResetAction")}
            </ButtonItem>
          </>
        ) : null}
      </DialogControlsSection>
    </>
  );
}
