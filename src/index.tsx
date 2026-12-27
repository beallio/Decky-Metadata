import { routerHook } from "@decky/api";
import { definePlugin } from "@decky/ui";
import { stopExtrasUpdates } from "@beallio/decky-extras";
import { FaTags } from "react-icons/fa6";
import { Content } from "./ContentPanel";
import { MetadataPage } from "./MetadataPage";
import { SettingsPage } from "./SettingsPage";
import {
  refreshOpenSettingsRoute,
  rememberSettingsTabForReload,
  SETTINGS_ROUTE,
} from "./settingsRoute";
import contextMenuPatch, { LibraryContextMenu } from "./contextMenuPatch";
import { frontendLog, getDebugLogging } from "./backend";
import * as log from "./log";
import { logSteamClientVersion } from "./steam/clientVersion";
import { startNativeCssClasses } from "./steam/nativeCssClassesController";
import { getGamepadTextArea } from "./steam/gamepadTextArea";
import { metadataScanStore } from "./metadataScan";
import { loadNonSteamGames } from "./useNonSteamGames";
import { pluginUpdateController } from "./updater/pluginUpdateController";
import { startTrailerController } from "./trailers/controller";
import { startMiniAchievementsController } from "./steam/miniAchievementsController";
import { protonDbBadgeController } from "./protondb/controller";
import { finishedBadgeController } from "./finished/controller";
import { installFinishedCoverBadges } from "./finished/covers";
import { artworkController } from "./artwork/controller";
import { installProtonDbCoverBadges } from "./protondb/covers";
import { resetProtonDbAppIdResolution } from "./protondb/identity";
import { installProtonDbGameView } from "./protondb/gameView";
import { installStoreInfoRow } from "./storeRow";
import { startPluginConflicts } from "./pluginConflicts";
import { hltbController } from "./hltb/gameView";
import { playtimeController } from "./playtime/controller";
import { registerPlaytimeRoutes } from "./playtime/pages/register";
import { refreshLanguage } from "./i18n";
import { releaseProviderCache } from "./providerCache";
import {
  installSteamPatches,
  beginCompatibilityLifecycle,
  cancelCompatibilityDefaultLoad,
  discardRetainedCompatibilityState,
  ensureCompatibilityDefault,
  loadStartupMetadata,
  retainCompatibilityBaselinesForReload,
  restoreAllCompatibilityBaselines,
  startMetadataBootstrap,
} from "./steam";

const METADATA_ROUTE = "/decky-metadata/:appid";
const noCleanup = () => undefined;

const setupOptional = <T,>(name: string, setup: () => T, fallback: T): T => {
  try {
    return setup();
  } catch (error) {
    log.warn("bridge", `${name} failed`, error);
    void frontendLog("patch", `${name} failed`, {
      error: error instanceof Error ? error.stack || error.message : String(error),
    }, "error").catch(() => undefined);
    return fallback;
  }
};

const installInPlaceReloadGuard = (onFailedReload: () => void) => {
  const loader = (globalThis as any).DeckyPluginLoader;
  if (!loader || typeof loader.importPlugin !== "function") {
    return { isPending: () => false, unpatch: () => undefined };
  }
  const original = loader.importPlugin;
  let pending = false;
  const guardedImport = async function (this: any, name: string, ...args: any[]) {
    const isThisPlugin = name === "Decky Metadata";
    if (isThisPlugin) pending = true;
    try {
      return await original.call(this, name, ...args);
    } catch (error) {
      if (isThisPlugin && pending) onFailedReload();
      throw error;
    } finally {
      if (isThisPlugin) pending = false;
    }
  };
  loader.importPlugin = guardedImport;
  return {
    isPending: () => pending,
    unpatch: () => {
      if (loader.importPlugin === guardedImport) loader.importPlugin = original;
    },
  };
};

export default definePlugin(() => {
  void refreshLanguage();
  void logSteamClientVersion();
  const stopPluginConflicts = startPluginConflicts();
  beginCompatibilityLifecycle();
  let retainedReloadBaselines = false;
  const reloadGuard = installInPlaceReloadGuard(() => {
    if (!retainedReloadBaselines) return;
    try {
      restoreAllCompatibilityBaselines();
    } finally {
      discardRetainedCompatibilityState();
      retainedReloadBaselines = false;
    }
  });
  void getDebugLogging()
    .then((enabled) => log.setVerboseLogging(enabled))
    .catch((error) => log.warn("bridge", "debug logging setting load failed", error));
  const stopNativeCssClasses = setupOptional(
    "startNativeCssClasses",
    startNativeCssClasses,
    noCleanup,
  );
  // Pre-warm outside any React render so MetadataPage uses Steam's OSK-plumbed textarea immediately.
  setupOptional("preloadGamepadTextArea", getGamepadTextArea, null);
  const metadataReady = loadStartupMetadata();
  // The first QAM open then shows counts at once instead of waiting for its own Decky calls.
  void loadNonSteamGames()
    .then((games) => metadataScanStore.refreshCounts(games, metadataReady))
    .catch((error) => log.warn("bridge", "metadata count preload failed", error));
  void ensureCompatibilityDefault().catch((error) =>
    log.warn("bridge", "compatibility default load failed", error)
  );

  resetProtonDbAppIdResolution();
  protonDbBadgeController.mount();
  finishedBadgeController.mount();
  artworkController.mount();
  hltbController.mount();
  playtimeController.start({ afterDeviceSync: () => finishedBadgeController.refreshFromBackend() });
  // Both features started their one shared read of the saved cache.
  releaseProviderCache();
  let unpatchSteam: (() => void) | undefined;
  try {
    unpatchSteam = installSteamPatches();
  } catch (error) {
    log.warn("bridge", "installSteamPatches failed", error);
    void frontendLog("patch", "installSteamPatches failed", {
      error: error instanceof Error ? error.stack || error.message : String(error),
    }, "error").catch(() => undefined);
  }
  const stopMetadataBootstrap = startMetadataBootstrap();
  const stopTrailerController = setupOptional("startTrailerController", startTrailerController, noCleanup);
  const stopMiniAchievementsController = setupOptional(
    "startMiniAchievementsController",
    startMiniAchievementsController,
    noCleanup,
  );
  const stopProtonDbCovers = setupOptional("installProtonDbCoverBadges", installProtonDbCoverBadges, noCleanup);
  const stopFinishedCovers = setupOptional("installFinishedCoverBadges", installFinishedCoverBadges, noCleanup);
  const stopProtonDbGameView = setupOptional("installProtonDbGameView", installProtonDbGameView, noCleanup);
  const stopStoreInfoRow = setupOptional("installStoreInfoRow", installStoreInfoRow, noCleanup);
  const menuPatch = setupOptional("contextMenuPatch", () => contextMenuPatch(LibraryContextMenu), undefined);

  setupOptional("metadata route registration", () =>
    routerHook.addRoute(METADATA_ROUTE, () => <MetadataPage />, { exact: true }), undefined);
  setupOptional("settings route registration", () =>
    routerHook.addRoute(SETTINGS_ROUTE, () => <SettingsPage />, { exact: true }), undefined);
  const removePlaytimeRoutes = setupOptional("playtime route registration", registerPlaytimeRoutes, noCleanup);
  const cancelSettingsRefresh = setupOptional(
    "settings route refresh",
    () => refreshOpenSettingsRoute(routerHook),
    noCleanup,
  );

  return {
    // Plugin identity used by Decky Loader (must match plugin.json "name" so
    // find_plugin_folder resolves this install for in-place self-update, and
    // must equal EXPECTED_PLUGIN_NAME + the manifest pluginName discovery checks).
    name: "Decky Metadata",
    content: <Content />,
    icon: <FaTags />,
    onDismount() {
      // Decky stops the whole teardown when this throws, which left the menu entry and pages behind (#129).
      const cleanup = (name: string, run: () => void) => {
        try {
          run();
        } catch (error) {
          log.error("patch", `${name} failed`, error);
        }
      };
      cleanup("settings refresh cancel", cancelSettingsRefresh);
      cleanup("settings tab save", rememberSettingsTabForReload);
      cleanup("trailer stop", stopTrailerController);
      cleanup("mini-achievements stop", stopMiniAchievementsController);
      cleanup("native CSS classes stop", stopNativeCssClasses);
      cleanup("ProtonDB covers stop", stopProtonDbCovers);
      cleanup("finished covers stop", stopFinishedCovers);
      cleanup("store row stop", stopStoreInfoRow);
      cleanup("ProtonDB game view stop", stopProtonDbGameView);
      cleanup("decky-extras runtime stop", stopExtrasUpdates);
      cleanup("ProtonDB controller stop", () => protonDbBadgeController.stop());
      cleanup("finished controller stop", () => finishedBadgeController.stop());
      cleanup("artwork controller stop", () => artworkController.stop());
      cleanup("HLTB controller stop", () => hltbController.stop());
      cleanup("PlayTime controller stop", () => playtimeController.stop());
      cleanup("plugin conflicts stop", stopPluginConflicts);
      cleanup("ProtonDB app ID reset", resetProtonDbAppIdResolution);
      cleanup("metadata scan stop", () => metadataScanStore.dispose());
      cleanup("plugin update controller stop", () => pluginUpdateController.dispose());
      const reloading = reloadGuard.isPending();
      // The bootstrap stopper invalidates the compatibility lifecycle. Retain
      // the held Game Info intent before it does so during an in-place import.
      cleanup("compatibility reload state retain", () => {
        if (!reloading) return;
        retainCompatibilityBaselinesForReload();
        retainedReloadBaselines = true;
      });
      cleanup("context menu unpatch", () => menuPatch?.unpatch());
      cleanup("metadata bootstrap stop", stopMetadataBootstrap);
      cleanup("compatibility baseline restore", () => {
        if (!reloading) restoreAllCompatibilityBaselines();
      });
      cleanup("compatibility default load stop", cancelCompatibilityDefaultLoad);
      cleanup("Steam unpatch", () => unpatchSteam?.());
      cleanup("reload guard unpatch", reloadGuard.unpatch);
      cleanup("metadata route remove", () => routerHook.removeRoute(METADATA_ROUTE));
      cleanup("settings route remove", () => routerHook.removeRoute(SETTINGS_ROUTE));
      cleanup("PlayTime routes remove", removePlaytimeRoutes);
    },
  };
});
