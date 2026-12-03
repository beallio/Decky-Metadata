import { ButtonItem, PanelSection, PanelSectionRow } from "@decky/ui";
import { useEffect } from "react";
import { useT } from "./i18n";
import { closeDeckyActivePlugin, openSettings } from "./settingsRoute";

const launchSettingsFromQam = () => {
  // Only request returning to the Decky QAM plugin list when Decky's active plugin cleared
  // cleanly; otherwise reopening Decky QAM on B would re-mount this launcher in a loop.
  const closedActivePlugin = closeDeckyActivePlugin();
  openSettings(undefined, { returnToQam: closedActivePlugin });
};

/**
 * Decky Loader lists only plugins with a truthy `content` element. Selecting Decky Metadata
 * in the Decky QAM list mounts this launcher, which immediately opens full-screen Settings.
 */
export const Content = () => {
  const t = useT();

  useEffect(() => {
    launchSettingsFromQam();
  }, []);

  return (
    <PanelSection>
      <PanelSectionRow>
        <ButtonItem layout="below" onClick={launchSettingsFromQam}>
          {t("settings.open")}
        </ButtonItem>
      </PanelSectionRow>
    </PanelSection>
  );
};
