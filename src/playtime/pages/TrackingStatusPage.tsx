import {
  ButtonItem,
  ConfirmModal,
  DialogControlsSection,
  DialogControlsSectionHeader,
  DialogHeader,
  DropdownItem,
  Field,
  Focusable,
  Navigation,
  ScrollPanelGroup,
  showModal,
} from "@decky/ui";
import { useEffect, useState, useSyncExternalStore } from "react";
import { getAllTrackingConfigs, getGamesDictionary, removeGameTrackingStatus, setGameTrackingStatus } from "../api";
import type { PlaytimeGame, TrackingConfig, TrackingStatus } from "../api";
import { playtimeController } from "../controller";
import { featureConflictNotice } from "../../pluginConflicts";
import { translateBackendError, useT } from "../../i18n";
import { BusySpinner } from "../../styles";
import { space } from "../../tokens";

const statusKeys: Record<TrackingStatus, string> = {
  default: "playtimeScreens.default",
  pause: "playtimeScreens.pause",
  hidden: "playtimeScreens.hidden",
  ignore: "playtimeScreens.ignore",
};
const statusOptions: TrackingStatus[] = ["default", "pause", "hidden", "ignore"];

function AddRuleModal({ games, onSave }: { games: PlaytimeGame[]; onSave(gameId: string, status: TrackingStatus): void }): JSX.Element {
  const t = useT();
  const [gameId, setGameId] = useState("");
  const [status, setStatus] = useState<TrackingStatus>("pause");
  return <ConfirmModal
    strTitle={t("playtimeScreens.addGameRule")}
    onOK={() => { if (gameId && status !== "default") onSave(gameId, status); }}
    bOKDisabled={!gameId || status === "default"}
  >
    <DropdownItem
      label={t("playtimeScreens.selectGame")}
      selectedOption={gameId}
      rgOptions={games.map((game) => ({ data: game.id, label: game.name }))}
      onChange={(option) => setGameId(String(option.data))}
    />
    <DropdownItem
      label={t("playtimeScreens.ruleStatus")}
      selectedOption={status}
      rgOptions={statusOptions.map((value) => ({ data: value, label: t(statusKeys[value]) }))}
      onChange={(option) => setStatus(option.data as TrackingStatus)}
    />
  </ConfirmModal>;
}

export function TrackingStatusPage(): JSX.Element {
  const t = useT();
  const snapshot = useSyncExternalStore(playtimeController.subscribe, playtimeController.getSnapshot);
  const [configs, setConfigs] = useState<TrackingConfig[]>([]);
  const [games, setGames] = useState<PlaytimeGame[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshCount, setRefreshCount] = useState(0);
  const [error, setError] = useState("");
  const available = snapshot.settingsLoaded && snapshot.settings.enabled && !snapshot.conflict.pluginName;

  useEffect(() => {
    if (!available) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError("");
    void Promise.all([getAllTrackingConfigs(), getGamesDictionary()]).then(([rules, dictionary]) => {
      if (cancelled) return;
      setConfigs(rules);
      const unique = new Map(dictionary.map(({ game }) => [game.id, game]));
      setGames([...unique.values()].sort((left, right) => left.name.localeCompare(right.name)));
      setLoading(false);
    }).catch((cause: unknown) => {
      if (cancelled) return;
      setError(translateBackendError(cause));
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [available, refreshCount]);

  const refresh = () => setRefreshCount((count) => count + 1);
  const remove = (config: TrackingConfig) => showModal(
    <ConfirmModal
      strTitle={t("playtimeScreens.removeRuleTitle")}
      strDescription={t("playtimeScreens.removeRuleBody")}
      bDestructiveWarning
      onOK={() => {
        void removeGameTrackingStatus(config.gameId).then((removed) => {
          if (!removed) throw new Error(t("playtimeScreens.ruleFailure"));
          refresh();
        }).catch((cause: unknown) => setError(translateBackendError(cause)));
      }}
    />,
  );
  const update = (gameId: string, status: TrackingStatus) => {
    if (status === "default") {
      const config = configs.find((item) => item.gameId === gameId);
      if (config) remove(config);
      return;
    }
    void setGameTrackingStatus({ game_id: gameId, status }).then((saved) => {
      if (!saved) throw new Error(t("playtimeScreens.ruleFailure"));
      refresh();
    }).catch((cause: unknown) => setError(translateBackendError(cause)));
  };
  const add = (gameId: string, status: TrackingStatus) => {
    void setGameTrackingStatus({ game_id: gameId, status }).then((saved) => {
      if (!saved) throw new Error(t("playtimeScreens.ruleFailure"));
      refresh();
    }).catch((cause: unknown) => setError(translateBackendError(cause)));
  };
  const openAddRule = () => {
    const configured = new Set(configs.map((config) => config.gameId));
    const candidates = games.filter((game) => !configured.has(game.id));
    if (!candidates.length) {
      setError(t("playtimeScreens.emptyCandidates"));
      return;
    }
    showModal(<AddRuleModal games={candidates} onSave={add} />);
  };

  let content: JSX.Element;
  if (!snapshot.settingsLoaded) {
    content = snapshot.lastError ? <Field label={snapshot.lastError} focusable={false} /> : <BusySpinner />;
  } else if (!available) {
    content = <Field
      label={t("playtimeScreens.featureName")}
      description={snapshot.conflict.pluginName
        ? featureConflictNotice(snapshot.conflict, t("playtimeScreens.featureName"), snapshot.settings.enabled)
        : t("playtimeScreens.disabledNotice")}
      focusable={false}
    />;
  } else if (loading) {
    content = <BusySpinner />;
  } else {
    content = <>
      <DialogControlsSection>
        <DialogControlsSectionHeader>{t("playtimeScreens.trackingStatus")}</DialogControlsSectionHeader>
        <ButtonItem label={t("playtimeScreens.addGameRule")} layout="inline" onClick={openAddRule} />
        {error ? <Field label={error} focusable={false} /> : null}
        {configs.length ? configs.map((config) => (
          <DropdownItem
            key={config.gameId}
            label={config.gameName ?? t("common.unknown")}
            selectedOption={config.status}
            rgOptions={statusOptions.map((status) => ({ data: status, label: t(statusKeys[status]) }))}
            onChange={(option) => update(config.gameId, option.data as TrackingStatus)}
          />
        )) : !error ? <Field label={t("playtimeScreens.allDefault")} focusable={false} /> : null}
        <ButtonItem label={t("settings.action.refresh")} layout="inline" onClick={refresh} />
      </DialogControlsSection>
    </>;
  }

  return (
    <Focusable style={{ height: "100%" }} onCancelButton={() => Navigation.NavigateBack()}>
      <DialogHeader>{t("playtimeScreens.trackingStatus")}</DialogHeader>
      <ScrollPanelGroup>
        <div style={{ display: "flex", flexDirection: "column", gap: space.md, padding: space.md }}>
          {content}
        </div>
      </ScrollPanelGroup>
    </Focusable>
  );
}
