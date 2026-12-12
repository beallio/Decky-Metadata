import {
  ButtonItem,
  ConfirmModal,
  DialogControlsSection,
  DropdownItem,
  Field,
} from "@decky/ui";
import { SettingsSectionHeader } from "../../components/SettingsSectionHeader";
import { useEffect, useState, useSyncExternalStore } from "react";
import { getAllTrackingConfigs, getGamesDictionary, removeGameTrackingStatus, setGameTrackingStatus } from "../api";
import type { PlaytimeGame, TrackingConfig, TrackingStatus } from "../api";
import { playtimeController } from "../controller";
import { featureConflictNotice } from "../../pluginConflicts";
import { translateBackendError, useT } from "../../i18n";
import { BusySpinner } from "../../styles";
import { useOwnedModals } from "../components/ownedModals";
import { PlayTimeEmptyFocus, PlayTimeLoadingState, PlayTimeMessage, PlayTimePageShell } from "../components/PlayTimePageShell";

const statusKeys: Record<TrackingStatus, string> = {
  default: "playtimeSetup.trackNormally",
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
  const [error, setError] = useState("");
  const save = async () => {
    if (!gameId || busy) return;
    setBusy(true);
    setError("");
    try {
      await onSave(gameId, status);
      closeModal?.();
    } catch (cause: unknown) {
      setError(translateBackendError(cause));
    } finally {
      setBusy(false);
    }
  };
  return <ConfirmModal
    strTitle={t("playtimeScreens.addGameRule")}
    onOK={save}
    onCancel={() => { if (!busy) closeModal?.(); }}
    onEscKeypress={() => { if (!busy) closeModal?.(); }}
    bOKDisabled={!gameId || busy}
    bCancelDisabled={busy}
    bDisableBackgroundDismiss={busy}
  >
    <DropdownItem
      label={t("playtimeScreens.selectGame")}
      strDefaultLabel={t("playtimeScreens.selectGame")}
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
    {error ? <PlayTimeMessage error>{error}</PlayTimeMessage> : null}
  </ConfirmModal>;
}

export function TrackingStatusPage(): JSX.Element {
  const t = useT();
  const snapshot = useSyncExternalStore(playtimeController.subscribe, playtimeController.getSnapshot);
  const showOwned = useOwnedModals();
  const [configs, setConfigs] = useState<TrackingConfig[]>([]);
  const [games, setGames] = useState<PlaytimeGame[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [refreshCount, setRefreshCount] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const available = snapshot.settingsLoaded && snapshot.settings.enabled && !snapshot.conflict.pluginName && Boolean(snapshot.currentUser);

  useEffect(() => {
    if (!available) {
      setLoading(false);
      setLoadFailed(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setLoadFailed(false);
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
      setLoadFailed(true);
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
  const remove = (config: TrackingConfig) => showOwned(
    <ConfirmModal
      strTitle={t("playtimeScreens.removeRuleTitle")}
      strDescription={t("playtimeScreens.removeRuleBody")}
      bDestructiveWarning
      {...{ focusButton: "secondary" }}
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
      // Removing the exception is explicit: confirm first. A stale row without a saved exception just reloads.
      const config = configs.find((item) => item.gameId === gameId);
      if (config) remove(config);
      else refresh();
      return;
    }
    void performAction(async () => {
      const saved = await setGameTrackingStatus({ game_id: gameId, status });
      if (!saved) throw new Error(t("playtimeScreens.ruleFailure"));
      refresh();
    });
  };
  const add = async (gameId: string, status: TrackingStatus) => {
    const saved = await setGameTrackingStatus({ game_id: gameId, status });
    if (!saved) throw new Error(t("playtimeScreens.ruleFailure"));
    refresh();
  };
  const openAddRule = () => {
    if (busy) return;
    const configured = new Set(configs.map((config) => config.gameId));
    const candidates = games.filter((game) => !configured.has(game.id));
    if (!candidates.length) {
      setError(t("playtimeScreens.emptyCandidates"));
      return;
    }
    showOwned(<AddRuleModal games={candidates} onSave={add} />);
  };

  let content: JSX.Element;
  if (!snapshot.settingsLoaded) {
    content = snapshot.lastError ? (
      <PlayTimeEmptyFocus>
        <PlayTimeMessage error>{snapshot.lastError}</PlayTimeMessage>
      </PlayTimeEmptyFocus>
    ) : <PlayTimeLoadingState />;
  } else if (!available) {
    content = (
      <PlayTimeEmptyFocus>
        <Field
          label={t("playtimeScreens.featureName")}
          description={snapshot.conflict.pluginName
            ? featureConflictNotice(snapshot.conflict, t("playtimeScreens.featureName"), snapshot.settings.enabled)
            : t("playtimeScreens.disabledNotice")}
          focusable={false}
        />
      </PlayTimeEmptyFocus>
    );
  } else if (loading) {
    content = <PlayTimeLoadingState />;
  } else if (loadFailed) {
    content = (
      <PlayTimeEmptyFocus>
        <PlayTimeMessage error>{error}</PlayTimeMessage>
        <ButtonItem label={t("playtimeSetup.retry")} layout="inline" onClick={refresh}>
          {t("playtimeSetup.retry")}
        </ButtonItem>
      </PlayTimeEmptyFocus>
    );
  } else {
    content = <>
      <DialogControlsSection>
        <SettingsSectionHeader>{t("playtimeScreens.trackingRulesHeading")}</SettingsSectionHeader>
        <ButtonItem label={t("playtimeScreens.addGameRule")} layout="inline" disabled={busy} onClick={openAddRule}>
          {t("playtimeScreens.addAction")}
        </ButtonItem>
        {busy ? <BusySpinner /> : null}
        {error ? <PlayTimeMessage error>{error}</PlayTimeMessage> : null}
        {configs.length ? configs.map((config) => (
          <DropdownItem
            key={config.gameId}
            label={config.gameName ?? t("common.unknown")}
            selectedOption={config.status}
            disabled={busy}
            rgOptions={statusOptions.map((status) => ({ data: status, label: t(statusKeys[status]) }))}
            onChange={(option) => update(config.gameId, option.data as TrackingStatus)}
          />
        )) : !error ? <PlayTimeMessage>{t("playtimeScreens.allDefault")}</PlayTimeMessage> : null}
        <Field label={t("playtimeScreens.ruleModes")} description={t("playtimeScreens.trackingLegend")} focusable={false} />
        <ButtonItem label={t("playtimeScreens.refreshList")} layout="inline" disabled={busy} onClick={refresh}>
          {t("settings.action.refresh")}
        </ButtonItem>
      </DialogControlsSection>
    </>;
  }

  return (
    <PlayTimePageShell title={t("playtimeScreens.trackingStatus")}>
      {content}
    </PlayTimePageShell>
  );
}
