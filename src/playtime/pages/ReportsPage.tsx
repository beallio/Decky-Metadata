import {
  ButtonItem,
  DialogControlsSection,
  DialogControlsSectionHeader,
  DialogHeader,
  DropdownItem,
  Field,
  Focusable,
  Navigation,
  ScrollPanelGroup,
  Tabs,
} from "@decky/ui";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { dailyStatisticsForPeriod, perGameOverallStatistics, statisticsForLastTwoWeeks } from "../api";
import type { DailyStatistics, PlaytimeGame, PlaytimeOverallStats, PlaytimeScope } from "../api";
import { playtimeController } from "../controller";
import { formatPlaytimeDate, formatPlaytimeDuration } from "../formatters";
import { playtimeGameRoute } from "../routes";
import { featureConflictNotice } from "../../pluginConflicts";
import { formatDate, formatNumber, t as i18nT, translateBackendError, useT } from "../../i18n";
import { BusySpinner } from "../../styles";
import { PlayTimeBarRow } from "../components/PlayTimeBarRow";
import { PeriodPager } from "../components/PeriodPager";
import { space } from "../../tokens";

export type ReportTab = "weekly" | "monthly" | "allTime";

type ReportRange = { start: Date; end: Date };
type PeriodGame = { game: PlaytimeGame; totalTime: number; sessions: number; lastSession: string | null };

const dateKey = (date: Date): string => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};

export function reportRange(tab: ReportTab, offset: number, weekStartsOn: 0 | 1): ReportRange {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (tab === "allTime") return { start: new Date(1970, 0, 1), end: today };
  if (tab === "monthly") {
    const start = new Date(today.getFullYear(), today.getMonth() + offset, 1);
    return { start, end: new Date(start.getFullYear(), start.getMonth() + 1, 0) };
  }
  const start = new Date(today);
  start.setDate(start.getDate() - ((start.getDay() - weekStartsOn + 7) % 7) + offset * 7);
  const end = new Date(start);
  end.setDate(end.getDate() + 6);
  return { start, end };
}

function aggregatePeriodGames(days: DailyStatistics["data"]): PeriodGame[] {
  const games = new Map<string, PeriodGame>();
  for (const day of days) {
    for (const entry of day.games) {
      const current = games.get(entry.game.id) ?? {
        game: entry.game,
        totalTime: 0,
        sessions: 0,
        lastSession: null,
      };
      current.totalTime += entry.totalTime;
      current.sessions += entry.sessions.length;
      if (entry.lastSession && (!current.lastSession || entry.lastSession.date > current.lastSession)) {
        current.lastSession = entry.lastSession.date;
      }
      games.set(entry.game.id, current);
    }
  }
  return [...games.values()].sort((left, right) => right.totalTime - left.totalTime);
}

function displayDate(date: string): Date {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(year, month - 1, day);
}

function reportLabel(range: ReportRange): string {
  return `${formatDate(range.start)} – ${formatDate(range.end)}`;
}

function reportBody(props: {
  tab: ReportTab;
  range: ReportRange;
  daily: DailyStatistics | null;
  overall: PlaytimeOverallStats[];
  recentIds: ReadonlySet<string>;
  loading: boolean;
  error: string;
  scope: PlaytimeScope;
  displayTime: { showTimeInHours: boolean; showSeconds: boolean };
  translate: typeof i18nT;
  hasPrevious: boolean;
  hasNext: boolean;
  onScopeChange(scope: PlaytimeScope): void;
  onPrevious(): void;
  onNext(): void;
  onRefresh(): void;
}) {
  const { tab, range, daily, overall, recentIds, loading, error, scope, displayTime, translate: t, onScopeChange, hasPrevious, hasNext, onPrevious, onNext, onRefresh } = props;
  const activeDays = daily?.data.filter((day) => day.total > 0).length ?? 0;
  const periodGames = tab === "allTime"
    ? overall.map((item) => ({
      game: item.game,
      totalTime: item.totalTime,
      sessions: item.totalSessions,
      lastSession: item.lastSession?.date ?? null,
    }))
    : aggregatePeriodGames(daily?.data ?? []);
  const totalTime = tab === "allTime"
    ? overall.reduce((total, item) => total + item.totalTime, 0)
    : daily?.data.reduce((total, day) => total + day.total, 0) ?? 0;
  const dailyAverage = activeDays > 0 ? totalTime / activeDays : 0;
  const maxGameTime = Math.max(0, ...periodGames.map((item) => item.totalTime));

  const dailyRows = (() => {
    if (!daily || tab === "allTime") return [];
    const byDate = new Map(daily.data.map((day) => [day.date, day]));
    if (tab === "monthly") return daily.data.filter((day) => day.total > 0);
    return Array.from({ length: 7 }, (_, index) => {
      const date = new Date(range.start);
      date.setDate(date.getDate() + index);
      const key = dateKey(date);
      return byDate.get(key) ?? { date: key, games: [], total: 0 };
    });
  })();
  const maxDayTime = Math.max(0, ...dailyRows.map((day) => day.total));

  return (
    <>
      <DropdownItem
        label={t("playtimeScreens.scope")}
        selectedOption={scope}
        rgOptions={[
          { data: "device", label: t("playtimeScreens.thisDevice") },
          { data: "all", label: t("playtimeScreens.allDevices") },
        ]}
        onChange={(option) => onScopeChange(option.data as PlaytimeScope)}
      />
      {tab !== "allTime" ? (
        <PeriodPager
          label={reportLabel(range)}
          hasPrevious={hasPrevious}
          hasNext={hasNext}
          onPrevious={onPrevious}
          onNext={onNext}
        />
      ) : null}
      {loading ? <BusySpinner /> : error ? (
        <>
          <Field label={t("playtimeScreens.reports")} description={error} focusable={false} />
          <ButtonItem label={t("settings.action.refresh")} layout="inline" onClick={onRefresh} />
        </>
      ) : (
        <>
          <DialogControlsSection>
            <DialogControlsSectionHeader>{t("playtimeScreens.reports")}</DialogControlsSectionHeader>
            <Field label={t("playtimeScreens.total")} description={formatPlaytimeDuration(totalTime, displayTime)} focusable={false} />
            <Field label={t("playtimeScreens.dailyAverage")} description={formatPlaytimeDuration(dailyAverage, displayTime)} focusable={false} />
            <Field label={t("playtimeScreens.activeDays")} description={formatNumber(activeDays)} focusable={false} />
          </DialogControlsSection>
          {tab !== "allTime" ? (
            <DialogControlsSection>
              <DialogControlsSectionHeader>{t("playtimeScreens.byDay")}</DialogControlsSectionHeader>
              {dailyRows.length ? dailyRows.map((day) => {
                const topGame = day.games.slice().sort((left, right) => right.totalTime - left.totalTime)[0]?.game.name;
                return (
                  <PlayTimeBarRow
                    key={day.date}
                    title={formatDate(displayDate(day.date), { weekday: "short", month: "short", day: "numeric" })}
                    detail={topGame}
                    seconds={day.total}
                    maxSeconds={maxDayTime}
                    displayTime={displayTime}
                    emptyLabel={t("playtimeScreens.noTime")}
                  />
                );
              }) : <Field label={t("playtimeScreens.noPeriodActivity")} focusable={false} />}
            </DialogControlsSection>
          ) : null}
          <DialogControlsSection>
            <DialogControlsSectionHeader>{t("playtimeScreens.byGame")}</DialogControlsSectionHeader>
            {periodGames.length ? periodGames.map((item) => {
              const detail = [
                `${t("playtimeScreens.sessions")}: ${formatNumber(item.sessions)}`,
                item.lastSession ? `${t("playtimeScreens.lastPlayed")}: ${formatPlaytimeDate(item.lastSession)}` : "",
                tab === "allTime" && recentIds.has(item.game.id) ? t("playtimeScreens.recent") : "",
              ].filter(Boolean).join(" · ");
              return (
                <PlayTimeBarRow
                  key={item.game.id}
                  gameId={item.game.id}
                  title={item.game.name}
                  detail={detail}
                  seconds={item.totalTime}
                  maxSeconds={maxGameTime}
                  displayTime={displayTime}
                  onActivate={() => Navigation.Navigate(playtimeGameRoute(item.game.id))}
                />
              );
            }) : <Field label={t("playtimeScreens.noGameActivity")} focusable={false} />}
          </DialogControlsSection>
          {error ? <Field label={error} focusable={false} /> : null}
          <ButtonItem label={t("settings.action.refresh")} layout="inline" onClick={onRefresh} />
        </>
      )}
    </>
  );
}

export function ReportsPage(): JSX.Element {
  const t = useT();
  const snapshot = useSyncExternalStore(playtimeController.subscribe, playtimeController.getSnapshot);
  const [tab, setTab] = useState<ReportTab>("weekly");
  const [offset, setOffset] = useState(0);
  const [refreshCount, setRefreshCount] = useState(0);
  const [daily, setDaily] = useState<DailyStatistics | null>(null);
  const [overall, setOverall] = useState<PlaytimeOverallStats[]>([]);
  const [recentIds, setRecentIds] = useState<ReadonlySet<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const available = snapshot.settingsLoaded && snapshot.settings.enabled && !snapshot.conflict.pluginName;
  const range = useMemo(() => reportRange(tab, offset, snapshot.settings.weekStartsOn), [tab, offset, snapshot.settings.weekStartsOn]);

  useEffect(() => {
    if (!available) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError("");
    void Promise.all([
      dailyStatisticsForPeriod({ start_date: dateKey(range.start), end_date: dateKey(range.end) }, snapshot.scope),
      perGameOverallStatistics(snapshot.scope),
      statisticsForLastTwoWeeks(snapshot.scope),
    ]).then(([period, allTime, recent]) => {
      if (cancelled) return;
      setDaily(period);
      setOverall(allTime);
      setRecentIds(new Set(recent.map((item) => item.game.id)));
      setLoading(false);
    }).catch((cause: unknown) => {
      if (cancelled) return;
      setError(translateBackendError(cause));
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [available, range, refreshCount, snapshot.scope]);

  const changeTab = (next: string) => {
    setTab(next as ReportTab);
    setOffset(0);
  };
  const scopeOptions = [
    { data: "weekly", title: t("playtimeScreens.weekly"), content: null },
    { data: "monthly", title: t("playtimeScreens.monthly"), content: null },
    { data: "allTime", title: t("playtimeScreens.allTime"), content: null },
  ];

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
  } else {
    content = <Tabs
      activeTab={tab}
      onShowTab={changeTab}
      autoFocusContents
      tabs={scopeOptions.map((item) => ({
        id: item.data,
        title: item.title,
        content: reportBody({
          tab: item.data as ReportTab,
          range,
          daily,
          overall,
          recentIds,
          loading,
          error,
          scope: snapshot.scope,
          displayTime: snapshot.settings.displayTime,
          translate: t,
          hasPrevious: range.start > new Date(1970, 0, 1),
          hasNext: offset < 0,
          onScopeChange: (scope) => { void playtimeController.setScope(scope); },
          onPrevious: () => setOffset((value) => value - 1),
          onNext: () => setOffset((value) => value + 1),
          onRefresh: () => setRefreshCount((value) => value + 1),
        }),
      }))}
    />;
  }

  return (
    <Focusable style={{ height: "100%" }} onCancelButton={() => Navigation.NavigateBack()}>
      <DialogHeader>{t("playtimeScreens.reports")}</DialogHeader>
      <ScrollPanelGroup>
        <div style={{ display: "flex", flexDirection: "column", gap: space.md, padding: space.md }}>
          {content}
        </div>
      </ScrollPanelGroup>
    </Focusable>
  );
}

