import {
  ButtonItem,
  DialogBody,
  DialogControlsSection,
  DialogControlsSectionHeader,
  DropdownItem,
  Field,
  GamepadButton,
  Navigation,
  Tabs,
} from "@decky/ui";
import type { GamepadEvent } from "@decky/ui";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { allTimeSummary, dailyStatisticsForPeriod, perGameOverallStatistics, statisticsForLastTwoWeeks } from "../api";
import type { DailyStatistics, PlaytimeGame, PlaytimeOverallStats, PlaytimeScope } from "../api";
import { playtimeController } from "../controller";
import { formatPlaytimeDate, formatPlaytimeDuration } from "../formatters";
import { PLAYTIME_ROUTES, playtimeGameRoute } from "../routes";
import { featureConflictNotice } from "../../pluginConflicts";
import { formatDate, formatNumber, t as i18nT, translateBackendError, useT } from "../../i18n";
import { currentRouteHistoryKey } from "../../settingsRoute";
import { nativeFocusedElement, takeNativeFocus } from "../../steam/nativeFocus";
import { inlineStatusStyle } from "../../styles";
import { PlayTimeBarRow } from "../components/PlayTimeBarRow";
import { PeriodPager } from "../components/PeriodPager";
import {
  PLAYTIME_CONTENT_STYLE,
  PlayTimeEmptyFocus,
  PlayTimeLoadingState,
  PlayTimePageShell,
} from "../components/PlayTimePageShell";
import { space } from "../../tokens";

export type ReportTab = "weekly" | "monthly" | "allTime";

type ReportRange = { start: Date; end: Date };
type PeriodGame = { game: PlaytimeGame; totalTime: number; sessions: number; lastSession: string | null; firstSession: string | null };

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
        firstSession: null,
      };
      current.totalTime += entry.totalTime;
      current.sessions += entry.sessions.length;
      if (entry.lastSession && (!current.lastSession || entry.lastSession.date > current.lastSession)) {
        current.lastSession = entry.lastSession.date;
      }
      for (const session of entry.sessions) {
        if (!current.firstSession || session.date < current.firstSession) current.firstSession = session.date;
      }
      games.set(entry.game.id, current);
    }
  }
  return [...games.values()];
}

const sortOptions = ["name", "recentlyLaunched", "firstPlaytime", "mostPlayed", "leastPlayed", "mostLaunched", "leastLaunched", "mostAverageTimePlayed", "leastAverageTimePlayed"] as const;

function sortPeriodGames(games: PeriodGame[], selected: string): PeriodGame[] {
  return games.slice().sort((left, right) => {
    const byName = left.game.name.localeCompare(right.game.name);
    let comparison: number;
    switch (selected) {
      case "name":
        comparison = byName;
        break;
      case "recentlyLaunched":
        comparison = (right.lastSession ?? "").localeCompare(left.lastSession ?? "");
        break;
      case "firstPlaytime":
        comparison = (left.firstSession ?? "\uffff").localeCompare(right.firstSession ?? "\uffff");
        break;
      case "leastPlayed":
        comparison = left.totalTime - right.totalTime;
        break;
      case "mostLaunched":
        comparison = right.sessions - left.sessions;
        break;
      case "leastLaunched":
        comparison = left.sessions - right.sessions;
        break;
      case "mostAverageTimePlayed":
        comparison = right.totalTime / Math.max(1, right.sessions) - left.totalTime / Math.max(1, left.sessions);
        break;
      case "leastAverageTimePlayed":
        comparison = left.totalTime / Math.max(1, left.sessions) - right.totalTime / Math.max(1, right.sessions);
        break;
      case "mostPlayed":
      default:
        comparison = right.totalTime - left.totalTime;
        break;
    }
    return comparison || byName;
  });
}

function displayDate(date: string): Date {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(year, month - 1, day);
}

function reportLabel(range: ReportRange): string {
  return `${formatDate(range.start)} – ${formatDate(range.end)}`;
}

// Mounting every game row at once stalls Gaming Mode on large libraries.
const GAME_PAGE_SIZE = 50;
const MAX_REPORTS_RETURN_ENTRIES = 8;

type ReportsReturnState = {
  tab: ReportTab;
  offset: number;
  gamePage: number;
  gameId: string;
  historyKey: string | null;
};

const reportsReturnStates = new Map<string, ReportsReturnState>();
let pendingReportsReturn: ReportsReturnState | null = null;

const gameFocusKey = (gameId: string): string => `playtime-game-${gameId}`;

const rememberReportsReturnState = (state: Omit<ReportsReturnState, "historyKey">) => {
  const historyKey = currentRouteHistoryKey(PLAYTIME_ROUTES.reports);
  const entry: ReportsReturnState = { ...state, historyKey };
  pendingReportsReturn = entry;
  if (!historyKey) return;
  if (reportsReturnStates.has(historyKey)) reportsReturnStates.delete(historyKey);
  reportsReturnStates.set(historyKey, entry);
  while (reportsReturnStates.size > MAX_REPORTS_RETURN_ENTRIES) {
    const oldest = reportsReturnStates.keys().next().value;
    if (oldest !== undefined) reportsReturnStates.delete(oldest);
  }
};

const consumeReportsReturnState = (): ReportsReturnState | null => {
  const historyKey = currentRouteHistoryKey(PLAYTIME_ROUTES.reports);
  if (historyKey) {
    const fromHistory = reportsReturnStates.get(historyKey) ?? null;
    reportsReturnStates.delete(historyKey);
    const matchingPending = pendingReportsReturn
      && (pendingReportsReturn.historyKey === null || pendingReportsReturn.historyKey === historyKey)
      ? pendingReportsReturn
      : null;
    pendingReportsReturn = null;
    return matchingPending ?? fromHistory;
  }
  const pending = pendingReportsReturn;
  pendingReportsReturn = null;
  return pending;
};

const clearReportsReturnState = () => {
  const historyKey = currentRouteHistoryKey(PLAYTIME_ROUTES.reports);
  if (historyKey) reportsReturnStates.delete(historyKey);
  pendingReportsReturn = null;
};

function reportBody(props: {
  tab: ReportTab;
  range: ReportRange;
  daily: DailyStatistics | null;
  overall: PlaytimeOverallStats[];
  allTimeSummary: { active_days: number; first_sessions: Record<string, string> } | null;
  recentIds: ReadonlySet<string>;
  loading: boolean;
  error: string;
  scope: PlaytimeScope;
  displayTime: { showTimeInHours: boolean; showSeconds: boolean };
  coverScale: number;
  sortBy: string;
  translate: typeof i18nT;
  hasPrevious: boolean;
  hasNext: boolean;
  onScopeChange(scope: PlaytimeScope): void;
  onSortChange(sortBy: string): void;
  onPrevious(): void;
  onNext(): void;
  onRefresh(): void;
  onOpenGame(gameId: string): void;
  gamePage: number;
  onGamePage(page: number): void;
}) {
  const { tab, range, daily, overall, recentIds, allTimeSummary, loading, error, scope, displayTime, coverScale, sortBy, translate: t, onScopeChange, onSortChange, hasPrevious, hasNext, onPrevious, onNext, onRefresh, onOpenGame, gamePage, onGamePage } = props;
  const activeDays = tab === "allTime"
    ? allTimeSummary?.active_days ?? 0
    : daily?.data.filter((day) => day.total > 0).length ?? 0;
  const aggregatedGames = aggregatePeriodGames(daily?.data ?? []);
  const firstSessions = tab === "allTime"
    ? new Map(Object.entries(allTimeSummary?.first_sessions ?? {}))
    : new Map(aggregatedGames.map((item) => [item.game.id, item.firstSession]));
  const periodGames = sortPeriodGames(tab === "allTime"
    ? overall.map((item) => ({
      game: item.game,
      totalTime: item.totalTime,
      sessions: item.totalSessions,
      lastSession: item.lastSession?.date ?? null,
      firstSession: firstSessions.get(item.game.id) ?? null,
    }))
    : aggregatedGames, sortBy);
  const totalTime = tab === "allTime"
    ? overall.reduce((total, item) => total + item.totalTime, 0)
    : daily?.data.reduce((total, day) => total + day.total, 0) ?? 0;
  const dailyAverage = activeDays > 0 ? totalTime / activeDays : 0;
  const maxGameTime = Math.max(0, ...periodGames.map((item) => item.totalTime));
  const safeGamePage = Math.min(gamePage, Math.max(0, Math.ceil(periodGames.length / GAME_PAGE_SIZE) - 1));
  const gameStart = safeGamePage * GAME_PAGE_SIZE;
  const shownGames = periodGames.slice(gameStart, gameStart + GAME_PAGE_SIZE);

  const dailyRows = (() => {
    if (!daily || tab === "allTime" || (tab === "weekly" && daily.data.every((day) => day.total <= 0))) return [];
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
    <DialogBody style={{ ...PLAYTIME_CONTENT_STYLE, display: "flex", flexDirection: "column", gap: space.md }}>
      <DropdownItem
        label={t("playtimeScreens.scope")}
        selectedOption={scope}
        rgOptions={[
          { data: "device", label: t("playtimeScreens.thisDevice") },
          { data: "all", label: t("playtimeScreens.allDevices") },
        ]}
        onChange={(option) => onScopeChange(option.data as PlaytimeScope)}
      />
      <DropdownItem
        label={t("playtimeSetup.sortBy")}
        selectedOption={sortBy}
        rgOptions={sortOptions.map((value) => ({ data: value, label: t(`playtimeSetup.sort_${value}`) }))}
        onChange={(option) => onSortChange(String(option.data))}
      />
      {tab !== "allTime" ? (
        <PeriodPager
          label={reportLabel(range)}
          hasPrevious={hasPrevious}
          hasNext={hasNext}
          onPrevious={onPrevious}
          onNext={onNext}
          bindTriggers={false}
        />
      ) : null}
      {loading ? <PlayTimeLoadingState /> : error ? (
        <>
          <Field focusable={false} childrenLayout="below">
            <div style={inlineStatusStyle("error")}>{error}</div>
          </Field>
          <ButtonItem label={t("playtimeScreens.refreshData")} layout="inline" onClick={onRefresh}>
            {t("settings.action.refresh")}
          </ButtonItem>
        </>
      ) : (
        <>
          <DialogControlsSection>
            <DialogControlsSectionHeader>{t("playtimeScreens.summary")}</DialogControlsSectionHeader>
            <Field label={t("playtimeScreens.total")} focusable={false}>{formatPlaytimeDuration(totalTime, displayTime)}</Field>
            <Field label={t("playtimeScreens.dailyAverage")} focusable={false}>{formatPlaytimeDuration(dailyAverage, displayTime)}</Field>
            <Field label={t("playtimeScreens.activeDays")} focusable={false}>{formatNumber(activeDays)}</Field>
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
              }) : <Field
                label={t("playtimeScreens.noPeriodActivity")}
                description={scope === "device" ? `${t("playtimeScreens.scope")}: ${t("playtimeScreens.thisDevice")}` : undefined}
                focusable={false}
              />}
            </DialogControlsSection>
          ) : null}
          <DialogControlsSection>
            <DialogControlsSectionHeader>{t("playtimeScreens.byGame")}</DialogControlsSectionHeader>
            {shownGames.length ? shownGames.map((item) => {
              const detail = [
                `${t("playtimeScreens.sessions")}: ${formatNumber(item.sessions)}`,
                item.lastSession ? `${t("playtimeScreens.lastPlayed")}: ${formatPlaytimeDate(item.lastSession)}` : "",
                tab === "allTime" && recentIds.has(item.game.id) ? t("playtimeScreens.recent") : "",
              ].filter(Boolean).join(" · ");
              return (
                <PlayTimeBarRow
                  key={item.game.id}
                  gameId={item.game.id}
                  coverScale={coverScale}
                  title={item.game.name}
                  detail={detail}
                  seconds={item.totalTime}
                  maxSeconds={maxGameTime}
                  displayTime={displayTime}
                  focusKey={gameFocusKey(item.game.id)}
                  onActivate={() => onOpenGame(item.game.id)}
                />
              );
            }) : <Field label={t("playtimeScreens.noGameActivity")} focusable={false} />}
            {periodGames.length > GAME_PAGE_SIZE ? (
              <PeriodPager
                label={`${formatNumber(gameStart + 1)}–${formatNumber(gameStart + shownGames.length)} / ${formatNumber(periodGames.length)}`}
                hasPrevious={safeGamePage > 0}
                hasNext={gameStart + GAME_PAGE_SIZE < periodGames.length}
                onPrevious={() => onGamePage(safeGamePage - 1)}
                onNext={() => onGamePage(safeGamePage + 1)}
                bindTriggers={false}
                showTriggerGlyphs={false}
              />
            ) : null}
          </DialogControlsSection>
          <ButtonItem label={t("playtimeScreens.refreshData")} layout="inline" onClick={onRefresh}>
            {t("settings.action.refresh")}
          </ButtonItem>
        </>
      )}
    </DialogBody>
  );
}

export function ReportsPage(): JSX.Element {
  const t = useT();
  const snapshot = useSyncExternalStore(playtimeController.subscribe, playtimeController.getSnapshot);
  const [initialReturn] = useState(() => consumeReportsReturnState());
  const [tab, setTab] = useState<ReportTab>(() => initialReturn?.tab ?? "weekly");
  const [offset, setOffset] = useState(() => initialReturn?.offset ?? 0);
  const [refreshCount, setRefreshCount] = useState(0);
  const [daily, setDaily] = useState<DailyStatistics | null>(null);
  const [overall, setOverall] = useState<PlaytimeOverallStats[]>([]);
  const [allTimeSummaryData, setAllTimeSummaryData] = useState<{ active_days: number; first_sessions: Record<string, string> } | null>(null);
  const [recentIds, setRecentIds] = useState<ReadonlySet<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const available = snapshot.settingsLoaded && snapshot.settings.enabled && !snapshot.conflict.pluginName && Boolean(snapshot.currentUser);
  const range = useMemo(() => reportRange(tab, offset, snapshot.settings.weekStartsOn), [tab, offset, snapshot.settings.weekStartsOn]);
  const [gamePage, setGamePage] = useState(() => initialReturn?.gamePage ?? 0);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const returnFocusKeyRef = useRef<string | null>(initialReturn ? gameFocusKey(initialReturn.gameId) : null);
  const didMountGamePageResetRef = useRef(false);
  useEffect(() => {
    if (!didMountGamePageResetRef.current) {
      didMountGamePageResetRef.current = true;
      return;
    }
    setGamePage(0);
  }, [range, refreshCount, snapshot.currentUser, snapshot.scope, snapshot.settings.selectedSortByOption]);

  useEffect(() => {
    const focusKey = returnFocusKeyRef.current;
    if (!focusKey || loading || !available) return;
    const restore = () => {
      const root = shellRef.current;
      if (!root || returnFocusKeyRef.current !== focusKey) return;
      returnFocusKeyRef.current = null;
      const candidates = root.querySelectorAll<HTMLElement>("[data-playtime-focus-key]");
      const target = Array.from(candidates).find(
        (candidate) => candidate.getAttribute("data-playtime-focus-key") === focusKey,
      ) ?? null;
      if (!target || !target.isConnected) return;
      const focused = nativeFocusedElement();
      if (focused && !root.contains(focused)) return;
      if (focused === target || target.contains(focused)) return;
      takeNativeFocus(target);
    };
    const timer = setTimeout(restore, 25);
    return () => clearTimeout(timer);
  }, [available, loading]);

  useEffect(() => {
    if (!available) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError("");
    void Promise.all([
      tab === "allTime"
        ? Promise.resolve(null)
        : dailyStatisticsForPeriod({ start_date: dateKey(range.start), end_date: dateKey(range.end) }, snapshot.scope),
      perGameOverallStatistics(snapshot.scope),
      statisticsForLastTwoWeeks(snapshot.scope),
      tab === "allTime" ? allTimeSummary(snapshot.scope) : Promise.resolve(null),
    ]).then(([period, allTime, recent, summary]) => {
      if (cancelled) return;
      setDaily(period);
      setOverall(allTime);
      setRecentIds(new Set(recent.map((item) => item.game.id)));
      setAllTimeSummaryData(summary);
      setLoading(false);
    }).catch((cause: unknown) => {
      if (cancelled) return;
      setError(translateBackendError(cause));
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [available, range, refreshCount, snapshot.currentUser, snapshot.scope, tab]);

  const changeTab = (next: string) => {
    returnFocusKeyRef.current = null;
    setTab(next as ReportTab);
    setOffset(0);
  };
  const openGame = (gameId: string) => {
    rememberReportsReturnState({ tab, offset, gamePage, gameId });
    Navigation.Navigate(playtimeGameRoute(gameId));
  };
  const leaveReports = () => {
    clearReportsReturnState();
    Navigation.NavigateBack();
  };
  const scopeOptions = [
    { data: "weekly", title: t("playtimeScreens.weekly"), content: null },
    { data: "monthly", title: t("playtimeScreens.monthly"), content: null },
    { data: "allTime", title: t("playtimeScreens.allTime"), content: null },
  ];

  const showTabs = snapshot.settingsLoaded && available;
  const handleTriggerNavigation = showTabs && tab !== "allTime"
    ? (event: GamepadEvent) => {
      if (event.detail.button !== GamepadButton.TRIGGER_LEFT
        && event.detail.button !== GamepadButton.TRIGGER_RIGHT) return;
      returnFocusKeyRef.current = null;
      if (loading) return;
      if (event.detail.button === GamepadButton.TRIGGER_LEFT && Boolean(daily?.hasPrev)) {
        event.preventDefault();
        setOffset((value) => value - 1);
      } else if (event.detail.button === GamepadButton.TRIGGER_RIGHT && Boolean(daily?.hasNext)) {
        event.preventDefault();
        setOffset((value) => value + 1);
      }
    }
    : undefined;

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
  } else {
    content = <Tabs
      activeTab={tab}
      onShowTab={changeTab}
      autoFocusContents
      cancelSkipTabHeader
      tabs={scopeOptions.map((item) => ({
        id: item.data,
        title: item.title,
        content: item.data === tab ? reportBody({
          tab,
          range,
          daily,
          overall,
          allTimeSummary: allTimeSummaryData,
          recentIds,
          loading,
          error,
          scope: snapshot.scope,
          displayTime: snapshot.settings.displayTime,
          coverScale: snapshot.settings.coverScale,
          sortBy: snapshot.settings.selectedSortByOption,
          translate: t,
          hasPrevious: !loading && Boolean(daily?.hasPrev),
          hasNext: !loading && Boolean(daily?.hasNext),
          onScopeChange: (scope) => {
            returnFocusKeyRef.current = null;
            void playtimeController.setScope(scope);
          },
          onSortChange: (selectedSortByOption) => {
            returnFocusKeyRef.current = null;
            void playtimeController.setSettings({ ...snapshot.settings, selectedSortByOption });
          },
          onPrevious: () => { returnFocusKeyRef.current = null; setOffset((value) => value - 1); },
          onNext: () => { returnFocusKeyRef.current = null; setOffset((value) => value + 1); },
          onRefresh: () => {
            returnFocusKeyRef.current = null;
            setRefreshCount((value) => value + 1);
          },
          onOpenGame: openGame,
          gamePage,
          onGamePage: (nextPage) => { returnFocusKeyRef.current = null; setGamePage(nextPage); },
        }) : null,
      }))}
    />;
  }

  return (
    <PlayTimePageShell
      title={t("playtimeScreens.reports")}
      scrollable={!showTabs}
      shellRef={shellRef}
      onButtonDown={handleTriggerNavigation}
      onCancel={leaveReports}
    >
      {content}
    </PlayTimePageShell>
  );
}

