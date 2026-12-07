import {
  ButtonItem,
  DialogButton,
  DialogControlsSection,
  DialogControlsSectionHeader,
  DialogHeader,
  DropdownItem,
  Field,
  Focusable,
  Navigation,
  ScrollPanelGroup,
} from "@decky/ui";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { dailyStatisticsForPeriod, gameSessions, perGameOverallStatistics } from "../api";
import type { DailyStatistics, GameSessionsPage, PlaytimeOverallStats, PlaytimeScope } from "../api";
import { playtimeController } from "../controller";
import { formatPlaytimeDuration } from "../formatters";
import { featureConflictNotice } from "../../pluginConflicts";
import { formatDate, formatDateTime, formatNumber, translateBackendError, useT } from "../../i18n";
import { BusySpinner } from "../../styles";
import { PlayTimeBarRow } from "../components/PlayTimeBarRow";
import { PeriodPager } from "../components/PeriodPager";
import { space } from "../../tokens";

const SESSION_LIMIT = 50;
const dateKey = (date: Date): string => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

export type GameActivityPageProps = { gameId: string };

export function GameActivityPage({ gameId }: GameActivityPageProps): JSX.Element {
  const t = useT();
  const snapshot = useSyncExternalStore(playtimeController.subscribe, playtimeController.getSnapshot);
  const [year, setYear] = useState(new Date().getFullYear());
  const [offset, setOffset] = useState(0);
  const [refreshCount, setRefreshCount] = useState(0);
  const [daily, setDaily] = useState<DailyStatistics | null>(null);
  const [sessions, setSessions] = useState<GameSessionsPage | null>(null);
  const [overall, setOverall] = useState<PlaytimeOverallStats[]>([]);
  const [loading, setLoading] = useState(true);
  const [totalLoading, setTotalLoading] = useState(true);
  const [error, setError] = useState("");
  const available = snapshot.settingsLoaded && snapshot.settings.enabled && !snapshot.conflict.pluginName;
  const range = useMemo(() => ({ start: new Date(year, 0, 1), end: new Date(year, 11, 31) }), [year]);

  useEffect(() => {
    if (!available || !gameId) {
      setTotalLoading(false);
      return;
    }
    let cancelled = false;
    setTotalLoading(true);
    void perGameOverallStatistics(snapshot.scope).then((items) => {
      if (cancelled) return;
      setOverall(items);
      setTotalLoading(false);
    }).catch((cause: unknown) => {
      if (cancelled) return;
      setError(translateBackendError(cause));
      setTotalLoading(false);
    });
    return () => { cancelled = true; };
  }, [available, gameId, refreshCount, snapshot.scope]);

  useEffect(() => {
    if (!available || !gameId) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError("");
    void Promise.all([
      dailyStatisticsForPeriod({ start_date: dateKey(range.start), end_date: dateKey(range.end), game_id: gameId }, snapshot.scope),
      gameSessions(gameId, dateKey(range.start), dateKey(range.end), snapshot.scope, offset, SESSION_LIMIT),
    ]).then(([period, page]) => {
      if (cancelled) return;
      setDaily(period);
      setSessions(page);
      setLoading(false);
    }).catch((cause: unknown) => {
      if (cancelled) return;
      setError(translateBackendError(cause));
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [available, gameId, offset, range, refreshCount, snapshot.scope]);

  const game = overall.find((item) => item.game.id === gameId);
  const monthTotals = Array.from({ length: 12 }, () => 0);
  for (const day of daily?.data ?? []) {
    const month = Number(day.date.slice(5, 7)) - 1;
    if (month >= 0 && month < 12) monthTotals[month] += day.total;
  }
  const activeMonths = monthTotals.flatMap((seconds, month) => seconds > 0 ? [{ month, seconds }] : []);
  const maxMonth = Math.max(0, ...activeMonths.map((item) => item.seconds));
  const monthLabel = (month: number) => formatDate(new Date(2024, month, 1), { month: "long" });
  const currentYear = new Date().getFullYear();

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
  } else if (loading || totalLoading) {
    content = <BusySpinner />;
  } else if (error) {
    content = <>
      <Field label={t("playtimeScreens.gameActivity")} description={error} focusable={false} />
      <ButtonItem label={t("settings.action.refresh")} layout="inline" onClick={() => setRefreshCount((count) => count + 1)} />
    </>;
  } else {
    const sessionRows = sessions?.sessions ?? [];
    content = <>
      <DropdownItem
        label={t("playtimeScreens.scope")}
        selectedOption={snapshot.scope}
        rgOptions={[
          { data: "device", label: t("playtimeScreens.thisDevice") },
          { data: "all", label: t("playtimeScreens.allDevices") },
        ]}
        onChange={(option) => { void playtimeController.setScope(option.data as PlaytimeScope); }}
      />
      <Field
        label={game?.game.name ?? gameId}
        description={formatPlaytimeDuration(game?.totalTime ?? 0, snapshot.settings.displayTime)}
        focusable={false}
      />
      <PeriodPager
        label={String(year)}
        hasPrevious={year > 1970}
        hasNext={year < currentYear}
        onPrevious={() => { setYear((value) => value - 1); setOffset(0); }}
        onNext={() => { setYear((value) => value + 1); setOffset(0); }}
      />
      <DialogControlsSection>
        <DialogControlsSectionHeader>{t("playtimeScreens.monthlyActivity")}</DialogControlsSectionHeader>
        {activeMonths.length ? activeMonths.map(({ month, seconds }) => (
          <PlayTimeBarRow
            key={month}
            title={monthLabel(month)}
            seconds={seconds}
            maxSeconds={maxMonth}
            displayTime={snapshot.settings.displayTime}
          />
        )) : <Field label={t("playtimeScreens.noPeriodActivity")} focusable={false} />}
      </DialogControlsSection>
      <DialogControlsSection>
        <DialogControlsSectionHeader>{t("playtimeScreens.sessions")}</DialogControlsSectionHeader>
        {sessionRows.length ? sessionRows.map((session) => {
          const start = new Date(session.date);
          const end = new Date(start.getTime() + session.duration * 1000);
          const details = [
            formatPlaytimeDuration(session.duration, snapshot.settings.displayTime),
            session.deviceId ? session.deviceId.slice(0, 8) : "",
            session.migrated === "manually-changed" ? t("playtimeScreens.manual") : "",
          ].filter(Boolean).join(" · ");
          return <Field
            key={`${session.date}-${session.duration}`}
            label={`${formatDateTime(start)} – ${formatDateTime(end)}`}
            description={details}
            focusable={false}
          />;
        }) : <Field label={t("playtimeScreens.noSessions")} focusable={false} />}
        {sessions ? (
          <Focusable flow-children="horizontal">
            <DialogButton disabled={!sessions.hasPrev} onClick={() => setOffset((value) => Math.max(0, value - SESSION_LIMIT))}>
              {t("playtimeScreens.previous")}
            </DialogButton>
            <Field label={`${formatNumber(sessions.offset + 1)}–${formatNumber(sessions.offset + sessionRows.length)}`} focusable={false} />
            <DialogButton disabled={!sessions.hasNext} onClick={() => setOffset((value) => value + SESSION_LIMIT)}>
              {t("playtimeScreens.next")}
            </DialogButton>
          </Focusable>
        ) : null}
      </DialogControlsSection>
      <ButtonItem label={t("settings.action.refresh")} layout="inline" onClick={() => setRefreshCount((count) => count + 1)} />
    </>;
  }

  return (
    <Focusable style={{ height: "100%" }} onCancelButton={() => Navigation.NavigateBack()}>
      <DialogHeader>{t("playtimeScreens.gameActivity")}</DialogHeader>
      <ScrollPanelGroup>
        <div style={{ display: "flex", flexDirection: "column", gap: space.md, padding: space.md }}>
          {content}
        </div>
      </ScrollPanelGroup>
    </Focusable>
  );
}
