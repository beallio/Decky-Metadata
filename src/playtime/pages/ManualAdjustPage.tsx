import {
  ButtonItem,
  ConfirmModal,
  DialogControlsSection,
  DialogControlsSectionHeader,
  DropdownItem,
  Field,
  Focusable,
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
import { inlineStatusStyle } from "../../styles";
import { PlayTimeEmptyFocus, PlayTimeLoadingState, PlayTimePageShell } from "../components/PlayTimePageShell";
import { space } from "../../tokens";

const timeInputsRowStyle = {
  display: "flex",
  flexDirection: "row",
  alignItems: "flex-end",
  gap: space.md,
} as const;

const timeInputCellStyle = {
  flex: 1,
  minWidth: 0,
} as const;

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

export type ManualAdjustPageProps = { initialGameId?: string };

export function ManualAdjustPage({ initialGameId = "" }: ManualAdjustPageProps = {}): JSX.Element {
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
      const sortedGames = [...unique.values()].sort((left, right) => left.name.localeCompare(right.name));
      setGames(sortedGames);
      setOverall(items);
      if (initialGameId && unique.has(initialGameId)) {
        setGameId((current) => {
          if (current) return current;
          const total = items.find((item) => item.game.id === initialGameId)?.totalTime ?? 0;
          const [nextHours, nextMinutes, nextSeconds] = fieldsFromSeconds(total);
          setHours(nextHours);
          setMinutes(nextMinutes);
          setSeconds(nextSeconds);
          return initialGameId;
        });
      }
      setLoading(false);
    }).catch((cause: unknown) => {
      if (cancelled) return;
      setError(translateBackendError(cause));
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [available, initialGameId, refreshCount, snapshot.currentUser]);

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
        <Field label={t("playtimeScreens.currentTotal")} focusable={false}>
          {formatPlaytimeDuration(currentTotal, snapshot.settings.displayTime)}
        </Field>
        <Field label={t("playtimeScreens.newTotal")} focusable={false}>
          {formatPlaytimeDuration(targetTotal, snapshot.settings.displayTime)}
        </Field>
      </ConfirmModal>,
    );
  };

  let content: JSX.Element;
  if (!snapshot.settingsLoaded) {
    content = snapshot.lastError ? (
      <PlayTimeEmptyFocus>
        <Field focusable={false} childrenLayout="below">
          <div style={inlineStatusStyle("error")}>{snapshot.lastError}</div>
        </Field>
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
  } else if (error && games.length === 0) {
    content = <>
      <Field focusable={false} childrenLayout="below">
        <div style={inlineStatusStyle("error")}>{error}</div>
      </Field>
      <ButtonItem label={t("playtimeScreens.refreshList")} layout="inline" onClick={() => setRefreshCount((count) => count + 1)}>
        {t("settings.action.refresh")}
      </ButtonItem>
    </>;
  } else {
    const inputsDisabled = !selectedGame || busy;
    content = <>
      <DialogControlsSection>
        <DialogControlsSectionHeader>{t("playtimeScreens.adjustTimeHeading")}</DialogControlsSectionHeader>
        <DropdownItem
          label={t("playtimeScreens.selectGame")}
          strDefaultLabel={t("playtimeScreens.selectGame")}
          selectedOption={gameId}
          disabled={!games.length || busy}
          rgOptions={games.map((game) => ({ data: game.id, label: game.name }))}
          onChange={(option) => setSelectedGame(String(option.data))}
        />
        {games.length === 0 ? <Field label={t("playtimeScreens.noGameActivity")} focusable={false} /> : null}
        <Field label={t("playtimeScreens.currentTotal")} focusable={false}>
          {formatPlaytimeDuration(currentTotal, snapshot.settings.displayTime)}
        </Field>
        <Focusable flow-children="horizontal" style={timeInputsRowStyle}>
          <div style={timeInputCellStyle}>
            <TextField label={t("playtimeScreens.hours")} mustBeNumeric disabled={inputsDisabled} value={hours} onChange={(event) => { setHours(event.currentTarget.value); setSaved(false); }} />
          </div>
          <div style={timeInputCellStyle}>
            <TextField label={t("playtimeScreens.minutes")} mustBeNumeric disabled={inputsDisabled} value={minutes} onChange={(event) => { setMinutes(event.currentTarget.value); setSaved(false); }} />
          </div>
          <div style={timeInputCellStyle}>
            <TextField label={t("playtimeScreens.seconds")} mustBeNumeric disabled={inputsDisabled} value={seconds} onChange={(event) => { setSeconds(event.currentTarget.value); setSaved(false); }} />
          </div>
        </Focusable>
        <Field label={t("playtimeScreens.delta")} focusable={false}>
          {delta === null ? t("playtimeScreens.invalidTime") : `${delta > 0 ? "+" : delta < 0 ? "−" : ""}${formatPlaytimeDuration(Math.abs(delta), snapshot.settings.displayTime)}`}
        </Field>
        <ButtonItem
          label={t("playtimeScreens.applyAdjustment")}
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
    <PlayTimePageShell title={t("playtimeScreens.manualAdjust")}>
      {content}
    </PlayTimePageShell>
  );
}
