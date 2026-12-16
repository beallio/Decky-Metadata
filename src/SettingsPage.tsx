import { Focusable } from "@decky/ui";
import { useEffect, useRef, useState, type ComponentProps } from "react";
import { FaBars, FaChartBar, FaCheckCircle, FaClock, FaFileAlt, FaFlask, FaImage, FaInfoCircle, FaPlayCircle, FaSyncAlt, FaTrophy } from "react-icons/fa";
import { FaTags } from "react-icons/fa6";
import { SiSteamdeck } from "react-icons/si";
import { artworkController } from "./artwork/controller";
import { ArtworkBody } from "./components/qam/ArtworkSection";
import { CompatibilityBody } from "./components/qam/CompatibilitySection";
import { ContextMenuBody } from "./components/qam/ContextMenuSection";
import { GameTrailersBody } from "./components/qam/GameTrailersSection";
import { HltbBody } from "./components/qam/HltbSection";
import { LogsBody } from "./components/qam/LogsSection";
import { MetadataMaintenanceBody, MetadataScanBody } from "./components/qam/MetadataSection";
import { MiniAchievementsBody } from "./components/qam/MiniAchievementsSection";
import { PluginUpdateBody } from "./components/qam/PluginUpdateSection";
import { ProtonDbBadgesBody } from "./components/qam/ProtonDbBadgesSection";
import { FinishedBadgesBody } from "./components/qam/FinishedBadgesSection";
import { TestingBody } from "./components/qam/TestingSection";
import { PlayTimeSection } from "./playtime/settings/PlayTimeSection";
import { VersionsBody } from "./components/qam/VersionsSection";
import { hltbController } from "./hltb/gameView";
import { currentSteamLanguage, refreshLanguage, useT } from "./i18n";
import { metadataScanStore } from "./metadataScan";
import { protonDbBadgeController } from "./protondb/controller";
import { finishedBadgeController } from "./finished/controller";
import {
  autoSwapFinishedForProtonDbChange,
  resolveFinishedChangeWithProtonDb,
} from "./steam/badgeCorners";
import { ProtonDbIcon } from "./protondb/Icon";
import { useCompatibilityPolicy } from "./settings/useCompatibilityPolicy";
import { useContextMenuSettings } from "./settings/useContextMenuSettings";
import { useLogsSettings } from "./settings/useLogsSettings";
import { useMetadataMaintenance } from "./settings/useMetadataMaintenance";
import { useVersions } from "./settings/useVersions";
import { useScanGames } from "./settings/useScanGames";
import { scanView } from "./settings/scanView";
import { SettingsLayout, type SettingsLayoutPage } from "./settingsLayout";
import {
  consumeSettingsLaunchState,
  exitSettings,
  setActiveSettingsState,
} from "./settingsRoute";
import { miniAchievementsController } from "./steam/miniAchievementsController";
import { nativeFocusedElement, takeNativeFocus } from "./steam/nativeFocus";
import { trailerController } from "./trailers/controller";
import { usePluginUpdateController } from "./updater/pluginUpdateController";

const rootClassName = "decky-metadata-settings";
// Steam's settings wrapper fills the route host; without this the page stops short of the footer.
const css = `.${rootClassName} { height: 100%; }`;

// Module constants so page descriptors stay stable across renders.
const icons = {
  metadata: <FaTags />,
  artwork: <FaImage />,
  compat: <SiSteamdeck />,
  protondb: <ProtonDbIcon />,
  finished: <FaCheckCircle />,
  hltb: <FaClock />,
  trailers: <FaPlayCircle />,
  miniAchievements: <FaTrophy />,
  playtime: <FaChartBar />,
  logs: <FaFileAlt />,
  contextMenu: <FaBars />,
  updates: <FaSyncAlt />,
  testing: <FaFlask />,
  versions: <FaInfoCircle />,
};

type SnapshotStore<T> = { subscribe(listener: () => void): () => void; getSnapshot(): T };

/** Subscribe in the tab that shows the snapshot: a change re-renders that tab, not the whole page. */
function useStoreSnapshot<T>(store: SnapshotStore<T>): T {
  const [snapshot, setSnapshot] = useState(store.getSnapshot());
  useEffect(() => {
    const unsubscribe = store.subscribe(() => setSnapshot(store.getSnapshot()));
    setSnapshot(store.getSnapshot());
    return unsubscribe;
  }, [store]);
  return snapshot;
}

function ArtworkTab({ games, listReady }: { games: ReturnType<typeof useScanGames>["games"]; listReady: boolean }) {
  const artwork = useStoreSnapshot(artworkController);
  useEffect(() => {
    if (listReady) void artworkController.refreshSummary(games);
  }, [games, listReady]);
  return (
    <ArtworkBody
      snapshot={artwork}
      listReady={listReady}
      onSettingsChange={(update) =>
        void artworkController.setSettings(update(artworkController.getSnapshot().settings))
      }
      onFillMissing={() => void artworkController.runBulk(games, "fill-missing")}
      onReplaceAll={() => void artworkController.runBulk(games, "replace-all")}
    />
  );
}

// The feature controllers are module singletons, so their state survives a tab switch without a page-level hook.
function ProtonDbTab() {
  const protonDb = useStoreSnapshot(protonDbBadgeController);
  const saveProtonDb = async (next: typeof protonDb.settings): Promise<boolean> => {
    const saved = await protonDbBadgeController.setSettings(next);
    if (saved) {
      const nextEffective = next.enabled && !protonDbBadgeController.getSnapshot().conflict.pluginName;
      const finishedSwap = autoSwapFinishedForProtonDbChange(
        next,
        nextEffective,
        finishedBadgeController.getSnapshot().settings,
      );
      if (finishedSwap) void finishedBadgeController.setSettings(finishedSwap);
    }
    return saved;
  };
  return (
    <ProtonDbBadgesBody
      snapshot={protonDb}
      onSettingsChange={(update) => saveProtonDb(update(protonDbBadgeController.getSnapshot().settings))}
      onCoverPositionChange={(coverPosition) => saveProtonDb({
        ...protonDbBadgeController.getSnapshot().settings, coverPosition,
      })}
    />
  );
}

function FinishedTab() {
  const finished = useStoreSnapshot(finishedBadgeController);
  return (
    <FinishedBadgesBody
      snapshot={finished}
      onSettingsChange={async (update) => {
        const previous = finishedBadgeController.getSnapshot().settings;
        const requested = update(previous);
        const protonSnap = protonDbBadgeController.getSnapshot();
        const { finished: nextFinished, protonSwap } = resolveFinishedChangeWithProtonDb(
          previous,
          requested,
          protonSnap.settings,
          protonSnap.effectiveEnabled,
        );
        const saved = await finishedBadgeController.setSettings(nextFinished);
        if (saved && protonSwap) void protonDbBadgeController.setSettings(protonSwap);
        return saved;
      }}
    />
  );
}

function HltbTab() {
  const hltb = useStoreSnapshot(hltbController);
  return (
    <HltbBody
      settings={hltb.settings}
      settingsLoaded={hltb.settingsLoaded}
      conflict={hltb.conflict}
      settingsError={hltb.settingsError}
      cacheStatus={hltb.cacheStatus}
      onSettingsChange={(update) => hltbController.setSettings(update(hltbController.getSnapshot().settings))}
      onClearCache={() => hltbController.clearCache()}
      onStyleChange={(style) => hltbController.setSettings({ ...hltbController.getSnapshot().settings, style })}
      onBlurChange={(blur) => {
        const current = hltbController.getSnapshot().settings;
        return hltbController.setSettings({ ...current, appearance: { ...current.appearance, blur } });
      }}
    />
  );
}

function TrailersTab({ visible }: { visible: boolean }) {
  const trailers = useStoreSnapshot(trailerController);
  // The tab shows live trailer status, so the controller checks Steam every 2 s while it is open.
  useEffect(() => {
    trailerController.setPanelVisible(visible);
    return () => trailerController.setPanelVisible(false);
  }, [visible]);
  return (
    <GameTrailersBody
      state={trailers}
      onEnabledChange={(enabled) => void trailerController.setEnabled(enabled)}
      onDetailEnabledChange={(enabled) => void trailerController.setDetailEnabled(enabled)}
      onHomeEnabledChange={(enabled) => void trailerController.setHomeEnabled(enabled)}
      onAudioChange={(enabled) => void trailerController.setAudioEnabled(enabled)}
      onHideLogoChange={(hide) => void trailerController.setHideLogoDuringTrailer(hide)}
      onDetailFadeInDelayChange={(seconds) => void trailerController.setDetailFadeInDelaySeconds(seconds)}
      onHomeFadeInDelayChange={(seconds) => void trailerController.setHomeFadeInDelaySeconds(seconds)}
      onQualityChange={(quality) => trailerController.setQuality(quality)}
    />
  );
}

function MiniAchievementsTab() {
  const miniAchievements = useStoreSnapshot(miniAchievementsController);
  return (
    <MiniAchievementsBody
      state={miniAchievements}
      onEnabledChange={(enabled) => void miniAchievementsController.setEnabled(enabled)}
    />
  );
}

function VersionsTab(props: Omit<ComponentProps<typeof VersionsBody>, "pluginVersion">) {
  const { pluginVersion } = usePluginUpdateController();
  return <VersionsBody pluginVersion={pluginVersion} {...props} />;
}

export function SettingsPage() {
  const t = useT();
  const [initialLaunch] = useState(() => consumeSettingsLaunchState());
  const [page, setPage] = useState(() => initialLaunch.tab ?? "metadata");
  const returnToQam = initialLaunch.returnToQam;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const returnFocusRef = useRef<string | null>(initialLaunch.focusKey ?? null);

  // Hooks with page-local state run here, above the layout: the native layout mounts only the active page,
  // so state kept in a page body would reset on a tab switch.
  const { games, loaded, scan } = useScanGames();
  const maintenance = useMetadataMaintenance(games, loaded);
  const compatibility = useCompatibilityPolicy();
  const logs = useLogsSettings();
  const versions = useVersions();
  const contextMenu = useContextMenuSettings();
  const { testingTabEnabled } = usePluginUpdateController();

  useEffect(() => {
    void refreshLanguage();
  }, []);

  useEffect(() => {
    setActiveSettingsState(page, returnToQam);
    return () => setActiveSettingsState(null, false);
  }, [page, returnToQam]);

  const activePage = !testingTabEnabled && page === "testing" ? "updates" : page;

  useEffect(() => {
    const focusKey = returnFocusRef.current;
    if (!focusKey) return;
    if (initialLaunch.tab && activePage !== initialLaunch.tab) {
      returnFocusRef.current = null;
      return;
    }
    const restore = () => {
      const root = rootRef.current;
      if (!root || returnFocusRef.current !== focusKey) return;
      const candidates = root.querySelectorAll<HTMLElement>("[data-settings-focus-key]");
      const target = Array.from(candidates).find(
        (candidate) => candidate.getAttribute("data-settings-focus-key") === focusKey,
      ) ?? null;
      if (!target) return;
      returnFocusRef.current = null;
      if (!target.isConnected) return;
      const focused = nativeFocusedElement();
      if (focused && !root.contains(focused)) return;
      if (focused === target || target.contains(focused)) return;
      takeNativeFocus(target);
    };
    // Run after Steam's FocusHistory restore window (~2ms) if native restore missed the opener control.
    const timer = setTimeout(restore, 25);
    return () => clearTimeout(timer);
  }, [activePage, initialLaunch.tab]);
  // Each body renders its own Steam settings sections.
  const pages: SettingsLayoutPage[] = [
    {
      id: "metadata",
      label: t("qam.metadata.title"),
      icon: icons.metadata,
      content: (
        <>
          <MetadataScanBody
            inline
            {...scanView(scan)}
            detectedCount={games.length}
            savedCount={scan.savedCount}
            missingCount={scan.missingCount}
            onRefreshMetadata={() => void metadataScanStore.start(games, currentSteamLanguage)}
            listReady={loaded}
          />
          <MetadataMaintenanceBody scanBusy={scan.busy} listReady={loaded} {...maintenance} />
        </>
      ),
    },
    {
      id: "artwork",
      label: t("qam.artwork.title"),
      icon: icons.artwork,
      content: <ArtworkTab games={games} listReady={loaded} />,
    },
    { id: "compat", label: t("qam.compat.title"), icon: icons.compat, content: <CompatibilityBody {...compatibility} /> },
    { id: "protondb", label: t("qam.protondb.title"), icon: icons.protondb, content: <ProtonDbTab /> },
    { id: "finished", label: t("qam.finished.title"), icon: icons.finished, content: <FinishedTab /> },
    { id: "hltb", label: t("qam.hltb.title"), icon: icons.hltb, content: <HltbTab /> },
    { id: "trailers", label: t("qam.trailers.title"), icon: icons.trailers, content: <TrailersTab visible={activePage === "trailers"} /> },
    {
      id: "miniAchievements",
      label: t("qam.miniAchievements.title"),
      icon: icons.miniAchievements,
      content: <MiniAchievementsTab />,
    },
    { id: "playtime", label: t("playtimeSetup.title"), icon: icons.playtime, content: <PlayTimeSection /> },
    { id: "contextMenu", label: t("qam.contextMenu.title"), icon: icons.contextMenu, content: <ContextMenuBody {...contextMenu} /> },
    { id: "logs", label: t("qam.logs.title"), icon: icons.logs, separatorBefore: true, content: <LogsBody {...logs} /> },
    { id: "updates", label: t("qam.update.title"), icon: icons.updates, content: <PluginUpdateBody /> },
    ...(testingTabEnabled
      ? [{ id: "testing", label: t("qam.testing.title"), icon: icons.testing, content: <TestingBody /> }]
      : []),
    { id: "versions", label: t("qam.versions.title"), icon: icons.versions, content: <VersionsTab {...versions} /> },
  ];
  return (
    <Focusable ref={rootRef} className={rootClassName} onCancelButton={() => exitSettings(returnToQam)}>
      <style>{css}</style>
      <SettingsLayout pages={pages} page={activePage} onPageRequested={setPage} />
    </Focusable>
  );
}
