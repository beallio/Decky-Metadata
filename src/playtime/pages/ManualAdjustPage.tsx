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
  TextField,
  showModal,
} from "@decky/ui";
import { useEffect, useState, useSyncExternalStore } from "react";
import { applyManualTimeCorrection, getGamesDictionary, perGameOverallStatistics } from "../api";
import type { PlaytimeGame, PlaytimeOverallStats } from "../api";
import { playtimeController } from "../controller";
import { formatPlaytimeDuration } from "../formatters";
import { featureConflictNotice } from "../../pluginConflicts";
import { translateBackendError, useT } from "../../i18n";
import { BusySpinner, FocusableButton, inlineStatusStyle } from "../../styles";
import { space } from "../../tokens";

function secondsFromFields(hours: string, minutes: string, seconds: string): number | null {
  const values = [hours, minutes, seconds].map((value) => value === "" ? 0 : Number(value));
  if (values.some((value) => !Number.isSafeInteger(value) || value < 0)) return null;
  const total = values[0] * 3600 + values[1] * 60 + values[2];
  return Number.isSafeInteger(total) ? total : null;
}

function fieldsFromSeconds(total: number): [string, string, string] {
  const safe = Math.max(0, Math.floor(total));
  return [String(Math.floor(safe / 3600)), String(Math.floor((safe % 3600) / 60)), String(safe % 60)];
}

export function ManualAdjustPage(): JSX.Element {
  const t = useT();
  const snapshot = useSyncExternalStore(playtimeController.subscribe, playtimeController.getSnapshot);
  const [games, setGames] = useState<PlaytimeGame[]>([]);
  const [overall, setOverall] = useState<PlaytimeOverallStats[]>([]);
  const [gameId, setGameId] = useState("");
  const [hours, setHours] = useState("");
  const [minutes, setMinutes] = useState("");
  const [seconds, setSeconds] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshCount, setRefreshCount] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const available = snapshot.settingsLoaded && snapshot.settings.enabled && !snapshot.conflict.pluginName && Boolean(snapshot.currentUser);
  const currentTotal = overall.find((item) => item.game.id === gameId)?.totalTime ?? 0;
  const targetTotal = secondsFromFields(hours, minutes, seconds);
  const delta = targetTotal === null ? null : targetTotal - currentTotal;

  useEffect(() => {
    setGameId("");
    setHours("");
    setMinutes("");
    setSeconds("");
    setSaved(false);
  }, [available, snapshot.currentUser]);

  useEffect(() => {
    if (!available) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError("");
    void Promise.all([getGamesDictionary(), perGameOverallStatistics("all")]).then(([dictionary, items]) => {
      if (cancelled) return;
      const unique = new Map(dictionary.map(({ game }) => [game.id, game]));
      setGames([...unique.values()].sort((left, right) => left.name.localeCompare(right.name)));
      setOverall(items);
      setLoading(false);
    }).catch((cause: unknown) => {
      if (cancelled) return;
      setError(translateBackendError(cause));
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [available, refreshCount, snapshot.currentUser]);

  const selectedGame = games.find((game) => game.id === gameId);
  const setSelectedGame = (nextId: string) => {
    setGameId(nextId);
    const total = overall.find((item) => item.game.id === nextId)?.totalTime ?? 0;
    const [nextHours, nextMinutes, nextSeconds] = fieldsFromSeconds(total);
    setHours(nextHours);
    setMinutes(nextMinutes);
    setSeconds(nextSeconds);
    setError("");
    setSaved(false);
  };

  const apply = async () => {
    if (!selectedGame || targetTotal === null || delta === 0 || busy) return;
    setBusy(true);
    setError("");
    setSaved(false);
    try {
      await applyManualTimeCorrection([{ game: selectedGame, time: targetTotal }]);
      setOverall((items) => {
        const existing = items.find((item) => item.game.id === selectedGame.id);
        return existing
          ? items.map((item) => item.game.id === selectedGame.id ? { ...item, totalTime: targetTotal } : item)
          : [...items, { game: selectedGame, totalTime: targetTotal, totalSessions: 0, lastSession: null }];
      });
      setSaved(true);
      setRefreshCount((count) => count + 1);
      await playtimeController.refreshOverview();
    } catch (cause) {
      setError(translateBackendError(cause));
    } finally {
      setBusy(false);
    }
  };

  const review = () => {
    if (!selectedGame || targetTotal === null || delta === null || delta === 0) {
      if (targetTotal === null) setError(t("playtimeScreens.invalidTime"));
      return;
    }
    showModal(
      <ConfirmModal
        strTitle={t("playtimeScreens.manualReviewTitle")}
        strDescription={t("playtimeScreens.manualReviewBody")}
        onOK={() => { void apply(); }}
        bOKDisabled={busy}
        bCancelDisabled={busy}
      >
        <Field label={t("playtimeScreens.currentTotal")} description={formatPlaytimeDuration(currentTotal, snapshot.settings.displayTime)} focusable={false} />
        <Field label={t("playtimeScreens.newTotal")} description={formatPlaytimeDuration(targetTotal, snapshot.settings.displayTime)} focusable={false} />
      </ConfirmModal>,
    );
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
  } else if (error && games.length === 0) {
    content = <>
      <Field label={t("playtimeScreens.manualAdjust")} focusable={false} childrenLayout="below">
        <div style={inlineStatusStyle("error")}>{error}</div>
      </Field>
      <ButtonItem label={t("playtimeScreens.manualAdjust")} layout="inline" onClick={() => setRefreshCount((count) => count + 1)}>
        {t("settings.action.refresh")}
      </ButtonItem>
    </>;
  } else {
    content = <>
      <DialogControlsSection>
        <DialogControlsSectionHeader>{t("playtimeScreens.manualAdjust")}</DialogControlsSectionHeader>
        <DropdownItem
          label={t("playtimeScreens.selectGame")}
          selectedOption={gameId}
          disabled={!games.length || busy}
          rgOptions={games.map((game) => ({ data: game.id, label: game.name }))}
          onChange={(option) => setSelectedGame(String(option.data))}
        />
        {games.length === 0 ? <Field label={t("playtimeScreens.noGameActivity")} focusable={false} /> : null}
        <Field
          label={t("playtimeScreens.currentTotal")}
          description={formatPlaytimeDuration(currentTotal, snapshot.settings.displayTime)}
          focusable={false}
        />
        <Focusable flow-children="horizontal">
          <TextField label={t("playtimeScreens.hours")} mustBeNumeric disabled={busy} value={hours} onChange={(event) => { setHours(event.currentTarget.value); setSaved(false); }} />
          <TextField label={t("playtimeScreens.minutes")} mustBeNumeric disabled={busy} value={minutes} onChange={(event) => { setMinutes(event.currentTarget.value); setSaved(false); }} />
          <TextField label={t("playtimeScreens.seconds")} mustBeNumeric disabled={busy} value={seconds} onChange={(event) => { setSeconds(event.currentTarget.value); setSaved(false); }} />
        </Focusable>
        <Field
          label={t("playtimeScreens.delta")}
          description={delta === null ? t("playtimeScreens.invalidTime") : `${delta > 0 ? "+" : delta < 0 ? "−" : ""}${formatPlaytimeDuration(Math.abs(delta), snapshot.settings.displayTime)}`}
          focusable={false}
        />
        <ButtonItem
          label={t("playtimeScreens.manualAdjust")}
          layout="inline"
          disabled={!selectedGame || targetTotal === null || delta === 0 || busy}
          onClick={review}
        >
          {t("playtimeScreens.reviewApply")}
        </ButtonItem>
        {saved ? <Field focusable={false} childrenLayout="below">
          <div style={inlineStatusStyle("success")}>{t("playtimeScreens.adjustmentSaved")}</div>
        </Field> : null}
        {error ? <Field focusable={false} childrenLayout="below"><div style={inlineStatusStyle("error")}>{error}</div></Field> : null}
      </DialogControlsSection>
    </>;
  }

  return (
    <Focusable style={{ height: "100%" }} onCancelButton={() => Navigation.NavigateBack()}>
      <DialogHeader>{t("playtimeScreens.manualAdjust")}</DialogHeader>
      <ScrollPanelGroup>
        <div style={{ display: "flex", flexDirection: "column", gap: space.md, padding: space.md }}>
          {content}
        </div>
      </ScrollPanelGroup>
    </Focusable>
  );
}
