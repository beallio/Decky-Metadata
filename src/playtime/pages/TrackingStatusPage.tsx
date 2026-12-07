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
import { BusySpinner, FocusableButton, inlineStatusStyle } from "../../styles";
import { space } from "../../tokens";

const statusKeys: Record<TrackingStatus, string> = {
  default: "playtimeScreens.default",
  pause: "playtimeScreens.pause",
  hidden: "playtimeScreens.hidden",
  ignore: "playtimeScreens.ignore",
};
const statusOptions: TrackingStatus[] = ["default", "pause", "hidden", "ignore"];
const newRuleOptions: TrackingStatus[] = ["pause", "hidden", "ignore"];

function AddRuleModal({
  games,
  onSave,
  closeModal,
}: {
  games: PlaytimeGame[];
  onSave(gameId: string, status: TrackingStatus): Promise<void>;
  closeModal?: () => void;
}): JSX.Element {
  const t = useT();
  const [gameId, setGameId] = useState("");
  const [status, setStatus] = useState<TrackingStatus>("pause");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!gameId || busy) return;
    setBusy(true);
    try {
      await onSave(gameId, status);
    } finally {
      setBusy(false);
    }
  };
  return <ConfirmModal
    strTitle={t("playtimeScreens.addGameRule")}
    onOK={save}
    bOKDisabled={!gameId || busy}
    bCancelDisabled={busy}
    closeModal={closeModal}
  >
    <DropdownItem
      label={t("playtimeScreens.selectGame")}
      selectedOption={gameId}
      disabled={busy}
      rgOptions={games.map((game) => ({ data: game.id, label: game.name }))}
      onChange={(option) => setGameId(String(option.data))}
    />
    <DropdownItem
      label={t("playtimeScreens.ruleStatus")}
      selectedOption={status}
      disabled={busy}
      rgOptions={newRuleOptions.map((value) => ({ data: value, label: t(statusKeys[value]) }))}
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
  const [busy, setBusy] = useState(false);
  const available = snapshot.settingsLoaded && snapshot.settings.enabled && !snapshot.conflict.pluginName && Boolean(snapshot.currentUser);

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
  }, [available, refreshCount, snapshot.currentUser]);

  const refresh = () => setRefreshCount((count) => count + 1);
  const performAction = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (cause: unknown) {
      setError(translateBackendError(cause));
    } finally {
      setBusy(false);
    }
  };
  const remove = (config: TrackingConfig) => showModal(
    <ConfirmModal
      strTitle={t("playtimeScreens.removeRuleTitle")}
      strDescription={t("playtimeScreens.removeRuleBody")}
      bDestructiveWarning
      bOKDisabled={busy}
      bCancelDisabled={busy}
      onOK={() => {
        void performAction(async () => {
          const removed = await removeGameTrackingStatus(config.gameId);
          if (!removed) throw new Error(t("playtimeScreens.ruleFailure"));
          refresh();
        });
      }}
    />,
  );
  const update = (gameId: string, status: TrackingStatus) => {
    if (status === "default") {
      const config = configs.find((item) => item.gameId === gameId);
      if (config) remove(config);
      return;
    }
    void performAction(async () => {
      const saved = await setGameTrackingStatus({ game_id: gameId, status });
      if (!saved) throw new Error(t("playtimeScreens.ruleFailure"));
      refresh();
    });
  };
  const add = (gameId: string, status: TrackingStatus) => performAction(async () => {
    const saved = await setGameTrackingStatus({ game_id: gameId, status });
    if (!saved) throw new Error(t("playtimeScreens.ruleFailure"));
    refresh();
  });
  const openAddRule = () => {
    if (busy) return;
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
    content = <>
      {snapshot.lastError ? <Field focusable={false} childrenLayout="below">
        <div style={inlineStatusStyle("error")}>{snapshot.lastError}</div>
      </Field> : <BusySpinner />}
      <FocusableButton onClick={() => Navigation.NavigateBack()}>{t("playtimeScreens.back")}</FocusableButton>
    </>;
  } else if (!available) {
    content = <>
      <Field
        label={t("playtimeScreens.featureName")}
        description={snapshot.conflict.pluginName
          ? featureConflictNotice(snapshot.conflict, t("playtimeScreens.featureName"), snapshot.settings.enabled)
          : t("playtimeScreens.disabledNotice")}
        focusable={false}
      />
      <FocusableButton onClick={() => Navigation.NavigateBack()}>{t("playtimeScreens.back")}</FocusableButton>
    </>;
  } else if (loading) {
    content = <>
      <BusySpinner />
      <FocusableButton onClick={() => Navigation.NavigateBack()}>{t("playtimeScreens.back")}</FocusableButton>
    </>;
  } else {
    content = <>
      <DialogControlsSection>
        <DialogControlsSectionHeader>{t("playtimeScreens.trackingStatus")}</DialogControlsSectionHeader>
        <ButtonItem label={t("playtimeScreens.trackingStatus")} layout="inline" disabled={busy} onClick={openAddRule}>
          {t("playtimeScreens.addGameRule")}
        </ButtonItem>
        {busy ? <BusySpinner /> : null}
        {error ? <Field focusable={false} childrenLayout="below"><div style={inlineStatusStyle("error")}>{error}</div></Field> : null}
        {configs.length ? configs.map((config) => (
          <DropdownItem
            key={config.gameId}
            label={config.gameName ?? t("common.unknown")}
            selectedOption={config.status}
            disabled={busy}
            rgOptions={statusOptions.map((status) => ({ data: status, label: t(statusKeys[status]) }))}
            onChange={(option) => update(config.gameId, option.data as TrackingStatus)}
          />
        )) : !error ? <Field label={t("playtimeScreens.allDefault")} focusable={false} /> : null}
        <Field label={t("playtimeScreens.trackingStatus")} description={t("playtimeScreens.trackingLegend")} focusable={false} />
        <ButtonItem label={t("playtimeScreens.trackingStatus")} layout="inline" disabled={busy} onClick={refresh}>
          {t("settings.action.refresh")}
        </ButtonItem>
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
