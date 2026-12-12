import {
  DialogButton,
  Field,
  Focusable,
  GamepadButton,
  Menu,
  MenuItem,
  NavEntryPositionPreferences,
  Navigation,
  showContextMenu,
} from "@decky/ui";
import type { GamepadEvent } from "@decky/ui";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { allTimeSummary, dailyStatisticsForPeriod, perGameOverallStatistics, resolveCovers, statisticsForLastTwoWeeks } from "../api";
import type { DailyStatistics, PlaytimeGame, PlaytimeOverallStats, PlaytimeScope } from "../api";
import { playtimeController } from "../controller";
import { formatPlaytimeDate, formatPlaytimeDuration } from "../formatters";
import { PLAYTIME_ROUTES, playtimeDayRoute, playtimeGameRoute } from "../routes";
import { featureConflictNotice } from "../../pluginConflicts";
import { formatDate, formatNumber, translateBackendError, useT } from "../../i18n";
import { currentRouteHistoryKey } from "../../settingsRoute";
import { FocusableButton } from "../../styles";
import { nativeFocusedElement, takeNativeFocus } from "../../steam/nativeFocus";
import { SteamActionButton, SteamActionGlyph } from "../../steam/steamGlyph";
import { useOwnedModals, type ModalHandle } from "../components/ownedModals";
import { PeriodPager } from "../components/PeriodPager";
import { PlayTimeGameRow, resolveLandscapeCoverUrls } from "../components/PlayTimeGameRow";
import { assignGameColors, useRankedGameColors } from "../gameColors";
import {
  PlayTimeEmptyFocus,
  PlayTimeLoadingState,
  PlayTimeMessage,
  PlayTimePageShell,
} from "../components/PlayTimePageShell";
import {
  applyReportFilters,
  countActiveReportFilters,
  DEFAULT_REPORTS_FILTER,
  ReportsFilterModal,
  type ReportsFilterState,
} from "../components/ReportsFilterModal";
import {
  PLAYTIME_EXTENDED_PALETTE,
  PLAYTIME_USAGE_PALETTE,
  playtimeReportsClass,
  playtimeReportsCss,
} from "../components/reportsStyles";

export type ReportTab = "weekly" | "monthly" | "allTime";

const REPORT_TABS: readonly ReportTab[] = ["weekly", "monthly", "allTime"];

type ReportRange = { start: Date; end: Date };
type PeriodGame = {
  game: PlaytimeGame;
  totalTime: number;
  sessions: number;
  lastSession: string | null;
  firstSession: string | null;
};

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

const sortOptions = [
  "mostPlayed",
  "leastPlayed",
  "recentlyLaunched",
  "firstPlaytime",
  "name",
  "mostLaunched",
  "leastLaunched",
  "mostAverageTimePlayed",
  "leastAverageTimePlayed",
] as const;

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

function reportLabel(tab: ReportTab, range: ReportRange): string {
  if (tab === "monthly") {
    return formatDate(range.start, { month: "long", year: "numeric" });
  }
  return `${formatDate(range.start)} – ${formatDate(range.end)}`;
}

// Mounting every game row at once stalls Gaming Mode on large libraries.
const GAME_PAGE_SIZE = 50;
const MAX_REPORTS_RETURN_ENTRIES = 8;

type ReportsReturnState = {
  tab: ReportTab;
  offset: number;
  gamePage: number;
  filters: ReportsFilterState;
  gameId?: string;
  dayDate?: string;
  scrollTop: number;
  historyKey: string | null;
};

const reportsReturnStates = new Map<string, ReportsReturnState>();
let pendingReportsReturn: ReportsReturnState | null = null;

const gameFocusKey = (gameId: string): string => `playtime-game-${gameId}`;
const dayFocusKey = (date: string): string => `playtime-day-${date}`;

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

const allDevicesIcon = (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
    <rect x="2" y="4" width="13" height="9" rx="2" />
    <path d="M5 17h7M17 9h3a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-6a2 2 0 0 1-2-2v-2" />
  </svg>
);

const thisDeviceIcon = (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
    <rect x="2" y="6" width="20" height="12" rx="3" />
    <circle cx="7" cy="12" r="1.5" fill="currentColor" />
    <circle cx="17" cy="12" r="1.5" fill="currentColor" />
    <rect x="10" y="9" width="4" height="6" rx="0.8" />
  </svg>
);

const filterIcon = (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
    <path d="M3 5h18l-7 8v6l-4-2v-4L3 5Z" />
  </svg>
);

const sortArrowIcon = (
  <svg width="10" height="10" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
    <path d="M1.5 3.5h9L6 9.5 1.5 3.5Z" />
  </svg>
);

const sortLinesIcon = (
  <svg width="16" height="14" viewBox="0 0 18 14" fill="currentColor" aria-hidden="true">
    <rect x="0" y="1" width="18" height="2.2" rx="1" />
    <rect x="0" y="6" width="13" height="2.2" rx="1" />
    <rect x="0" y="11" width="8" height="2.2" rx="1" />
  </svg>
);

const minSecondsLabelKey = (minSeconds: ReportsFilterState["minSeconds"]): string => {
  if (minSeconds === 1800) return "playtimeScreens.filterMinTime30m";
  if (minSeconds === 3600) return "playtimeScreens.filterMinTime1h";
  if (minSeconds === 10800) return "playtimeScreens.filterMinTime3h";
  return "playtimeScreens.filterMinTimeAny";
};

export function ReportsPage(): JSX.Element {
  const t = useT();
  const snapshot = useSyncExternalStore(playtimeController.subscribe, playtimeController.getSnapshot);
  const showOwned = useOwnedModals();
  const [initialReturn] = useState(() => consumeReportsReturnState());
  const [tab, setTab] = useState<ReportTab>(() => initialReturn?.tab ?? "weekly");
  const [offset, setOffset] = useState(() => initialReturn?.offset ?? 0);
  const [filters, setFilters] = useState<ReportsFilterState>(() => initialReturn?.filters ?? { ...DEFAULT_REPORTS_FILTER });
  const [selectedDayDate, setSelectedDayDate] = useState<string | null>(() => initialReturn?.dayDate ?? null);
  const [refreshCount, setRefreshCount] = useState(0);
  const [daily, setDaily] = useState<DailyStatistics | null>(null);
  const [overall, setOverall] = useState<PlaytimeOverallStats[]>([]);
  const [allTimeSummaryData, setAllTimeSummaryData] = useState<{ active_days: number; first_sessions: Record<string, string> } | null>(null);
  const [recentIds, setRecentIds] = useState<ReadonlySet<string>>(new Set());
  const [resolvedCovers, setResolvedCovers] = useState<Record<string, string>>({});
  const [hasLoaded, setHasLoaded] = useState(false);
  const [periodLoading, setPeriodLoading] = useState(true);
  const [scopeLoading, setScopeLoading] = useState(true);
  const [error, setError] = useState("");
  const loading = periodLoading || scopeLoading;
  const available = snapshot.settingsLoaded && snapshot.settings.enabled && !snapshot.conflict.pluginName && Boolean(snapshot.currentUser);
  const rankedColors = useRankedGameColors(available, `${snapshot.currentUser}:${refreshCount}`);
  const range = useMemo(() => reportRange(tab, offset, snapshot.settings.weekStartsOn), [tab, offset, snapshot.settings.weekStartsOn]);
  const [gamePage, setGamePage] = useState(() => initialReturn?.gamePage ?? 0);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const requestedCoversRef = useRef<Set<string>>(new Set());
  const dailyCacheRef = useRef<Map<string, DailyStatistics>>(new Map());
  const returnFocusKeyRef = useRef<string | null>(
    initialReturn?.dayDate
      ? dayFocusKey(initialReturn.dayDate)
      : initialReturn?.gameId
        ? gameFocusKey(initialReturn.gameId)
        : null,
  );
  const returnScrollTopRef = useRef<number | null>(initialReturn?.scrollTop ?? null);
  const pendingPageScrollResetRef = useRef(false);
  const didMountGamePageResetRef = useRef(false);
  // L1/R1 can fire twice before a re-render; read the latest tab, not the render's closure.
  const activeTabRef = useRef<ReportTab>(tab);
  activeTabRef.current = tab;

  useEffect(() => {
    if (!didMountGamePageResetRef.current) {
      didMountGamePageResetRef.current = true;
      return;
    }
    setGamePage(0);
  }, [range, refreshCount, snapshot.currentUser, snapshot.scope, snapshot.settings.selectedSortByOption, filters]);

  const resetShellScroll = (root: HTMLDivElement | null) => {
    if (!root || typeof root.querySelector !== "function") return;
    const scrollEl = root.querySelector<HTMLElement>(".decky-metadata-playtime-scroll");
    if (scrollEl) scrollEl.scrollTop = 0;
    if (typeof root.querySelectorAll === "function") {
      for (const candidate of Array.from(root.querySelectorAll<HTMLElement>("*"))) {
        if (candidate.scrollTop > 0) candidate.scrollTop = 0;
      }
    }
  };

  const didMountDayResetRef = useRef(false);
  useEffect(() => {
    if (!didMountDayResetRef.current) {
      didMountDayResetRef.current = true;
      return;
    }
    setSelectedDayDate(null);
    resetShellScroll(shellRef.current);
  }, [range, tab, snapshot.scope]);

  useEffect(() => {
    if (!pendingPageScrollResetRef.current) return;
    pendingPageScrollResetRef.current = false;
    const root = shellRef.current;
    if (!root || typeof root.querySelector !== "function") return;
    const resetScrollAndFocus = () => {
      resetShellScroll(root);
      const firstRow = root.querySelector<HTMLElement>("[data-reports-initial-focus]");
      if (firstRow && firstRow.isConnected) takeNativeFocus(firstRow);
      resetShellScroll(root);
    };
    resetScrollAndFocus();
    const timer = setTimeout(resetScrollAndFocus, 25);
    return () => clearTimeout(timer);
  }, [gamePage]);

  useEffect(() => {
    const focusKey = returnFocusKeyRef.current;
    if (!focusKey || loading || !available) return;
    const restore = () => {
      const root = shellRef.current;
      if (!root || returnFocusKeyRef.current !== focusKey) return;
      returnFocusKeyRef.current = null;
      const scrollTop = returnScrollTopRef.current;
      returnScrollTopRef.current = null;
      const candidates = root.querySelectorAll<HTMLElement>("[data-playtime-focus-key]");
      const target = Array.from(candidates).find(
        (candidate) => candidate.getAttribute("data-playtime-focus-key") === focusKey,
      ) ?? null;
      const focused = nativeFocusedElement();
      if (focused && !root.contains(focused)) return;
      if (target && target.isConnected && focused !== target && !target.contains(focused)) {
        takeNativeFocus(target);
      }
      // Restore scroll only after focus, and even when the target already has focus.
      if (scrollTop === null) return;
      const scrollEl = typeof root.querySelector === "function"
        ? root.querySelector<HTMLElement>(".decky-metadata-playtime-scroll")
        : null;
      if (scrollEl && scrollEl.scrollTop !== scrollTop) scrollEl.scrollTop = scrollTop;
    };
    const timer = setTimeout(restore, 25);
    return () => clearTimeout(timer);
  }, [available, loading]);

  // Load scope-wide data (All Time totals, last-2-weeks recents, All Time summary) once per account/scope/refresh.
  useEffect(() => {
    if (!available) {
      setScopeLoading(false);
      return;
    }
    let cancelled = false;
    setScopeLoading(true);
    setError("");
    void Promise.all([
      perGameOverallStatistics(snapshot.scope),
      statisticsForLastTwoWeeks(snapshot.scope),
      allTimeSummary(snapshot.scope),
    ]).then(([allTime, recent, summary]) => {
      if (cancelled) return;
      setOverall(allTime);
      setRecentIds(new Set(recent.map((item) => item.game.id)));
      setAllTimeSummaryData(summary);
      setScopeLoading(false);
      setHasLoaded(true);
    }).catch((cause: unknown) => {
      if (cancelled) return;
      setError(translateBackendError(cause));
      setScopeLoading(false);
    });
    return () => { cancelled = true; };
  }, [available, refreshCount, snapshot.currentUser, snapshot.scope]);

  // Load period daily buckets for Weekly/Monthly with an in-memory cache so tab transitions never flash a spinner.
  useEffect(() => {
    if (!available || tab === "allTime") {
      setPeriodLoading(false);
      return;
    }
    const cacheKey = `${snapshot.currentUser ?? ""}|${snapshot.scope}|${dateKey(range.start)}|${dateKey(range.end)}|${refreshCount}`;
    const cached = dailyCacheRef.current.get(cacheKey);
    if (cached) {
      setDaily(cached);
      setPeriodLoading(false);
      setHasLoaded(true);
      return;
    }
    let cancelled = false;
    setPeriodLoading(true);
    setError("");
    void dailyStatisticsForPeriod(
      { start_date: dateKey(range.start), end_date: dateKey(range.end) },
      snapshot.scope,
    ).then((period) => {
      if (cancelled) return;
      dailyCacheRef.current.set(cacheKey, period);
      setDaily(period);
      setPeriodLoading(false);
      setHasLoaded(true);
    }).catch((cause: unknown) => {
      if (cancelled) return;
      setError(translateBackendError(cause));
      setPeriodLoading(false);
    });
    return () => { cancelled = true; };
  }, [available, range, refreshCount, snapshot.currentUser, snapshot.scope, tab]);

  const changeTab = (next: ReportTab) => {
    if (next === activeTabRef.current) return;
    activeTabRef.current = next;
    returnFocusKeyRef.current = null;
    setTab(next);
    setOffset(0);
  };

  const cycleTab = (delta: number) => {
    const index = REPORT_TABS.indexOf(activeTabRef.current);
    const next = REPORT_TABS[(index + delta + REPORT_TABS.length) % REPORT_TABS.length]!;
    activeTabRef.current = next;
    returnFocusKeyRef.current = null;
    const root = shellRef.current;
    if (root && typeof root.querySelector === "function") {
      const focused = nativeFocusedElement();
      const shouldMoveFocusToTab = Boolean(
        focused
        && root.contains(focused)
        && (
          focused.closest?.("[data-reports-tab]")
          || focused.closest?.("[data-reports-period]")
          || focused.closest?.(`.${playtimeReportsClass}__daily-col`)
          || focused.closest?.(`.${playtimeReportsClass}__game-row`)
        ),
      );
      if (shouldMoveFocusToTab) {
        const nextTabEl = root.querySelector<HTMLElement>(`[data-reports-tab="${next}"]`);
        if (nextTabEl) takeNativeFocus(nextTabEl);
      }
    }
    setTab(next);
    setOffset(0);
  };

  const changeScope = (scope: PlaytimeScope) => {
    if (scope === snapshot.scope) return;
    returnFocusKeyRef.current = null;
    void playtimeController.setScope(scope);
  };

  const changeSort = (selectedSortByOption: string) => {
    returnFocusKeyRef.current = null;
    void playtimeController.setSettings({ ...snapshot.settings, selectedSortByOption });
  };

  const currentScrollTop = (): number => {
    const root = shellRef.current;
    const scrollEl = root && typeof root.querySelector === "function"
      ? root.querySelector<HTMLElement>(".decky-metadata-playtime-scroll")
      : null;
    return scrollEl?.scrollTop ?? 0;
  };

  const openGame = (gameId: string) => {
    rememberReportsReturnState({ tab, offset, gamePage, filters, gameId, scrollTop: currentScrollTop() });
    Navigation.Navigate(playtimeGameRoute(gameId));
  };

  const openDay = (date: string) => {
    rememberReportsReturnState({ tab, offset, gamePage, filters, dayDate: date, scrollTop: currentScrollTop() });
    Navigation.Navigate(playtimeDayRoute(date));
  };

  const leaveReports = () => {
    clearReportsReturnState();
    Navigation.NavigateBack();
  };

  const refreshReports = () => {
    returnFocusKeyRef.current = null;
    setRefreshCount((value) => value + 1);
  };

  const openFilterModal = () => {
    returnFocusKeyRef.current = null;
    let modal: ModalHandle | undefined;
    modal = showOwned(
      <ReportsFilterModal
        initialFilter={filters}
        initialScope={snapshot.scope}
        onApply={(nextFilter, nextScope) => {
          setFilters(nextFilter);
          if (nextScope !== snapshot.scope) {
            void playtimeController.setScope(nextScope);
          }
        }}
        closeModal={() => modal?.Close()}
      />,
    );
  };

  const openSortMenu = (target?: EventTarget | null) => {
    returnFocusKeyRef.current = null;
    const currentSort = snapshot.settings.selectedSortByOption;
    showContextMenu(
      <Menu label={t("playtimeSetup.sortBy")}>
        {sortOptions.map((option) => (
          <MenuItem
            key={option}
            selected={option === currentSort}
            tone={option === currentSort ? "emphasis" : undefined}
            onSelected={() => changeSort(option)}
          >
            {option === currentSort ? `✓ ${t(`playtimeSetup.sort_${option}`)}` : t(`playtimeSetup.sort_${option}`)}
          </MenuItem>
        ))}
      </Menu>,
      target ?? (typeof window !== "undefined" ? window : (globalThis as unknown as EventTarget)),
    );
  };

  // Steam's Menu button is a menu, not a shortcut: Refresh lives here, not on a row.
  const openMoreMenu = (target?: EventTarget | null) => {
    returnFocusKeyRef.current = null;
    showContextMenu(
      <Menu label={t("playtimeSetup.otherActions")}>
        <MenuItem onSelected={refreshReports}>{t("settings.action.refresh")}</MenuItem>
      </Menu>,
      target ?? (typeof window !== "undefined" ? window : (globalThis as unknown as EventTarget)),
    );
  };

  const showChrome = snapshot.settingsLoaded && available;

  const handleButtonDown = showChrome
    ? (event: GamepadEvent) => {
      const button = event.detail.button;
      if (button === GamepadButton.BUMPER_LEFT) {
        event.preventDefault();
        event.stopPropagation?.();
        cycleTab(-1);
        return;
      }
      if (button === GamepadButton.BUMPER_RIGHT) {
        event.preventDefault();
        event.stopPropagation?.();
        cycleTab(1);
        return;
      }
      if (tab === "allTime" || periodLoading) return;
      if (button === GamepadButton.TRIGGER_LEFT && Boolean(daily?.hasPrev)) {
        event.preventDefault();
        returnFocusKeyRef.current = null;
        setOffset((value) => value - 1);
      } else if (button === GamepadButton.TRIGGER_RIGHT && Boolean(daily?.hasNext)) {
        event.preventDefault();
        returnFocusKeyRef.current = null;
        setOffset((value) => value + 1);
      }
    }
    : undefined;

  const activeDays = tab === "allTime"
    ? allTimeSummaryData?.active_days ?? 0
    : daily?.data.filter((day) => day.total > 0).length ?? 0;

  const aggregatedGames = useMemo(() => aggregatePeriodGames(daily?.data ?? []), [daily]);

  const allPeriodGames = useMemo(() => {
    const raw: PeriodGame[] = tab === "allTime"
      ? overall.map((item) => ({
        game: item.game,
        totalTime: item.totalTime,
        sessions: item.totalSessions,
        lastSession: item.lastSession?.date ?? null,
        firstSession: allTimeSummaryData?.first_sessions?.[item.game.id] ?? null,
      }))
      : aggregatedGames;
    return sortPeriodGames(raw, snapshot.settings.selectedSortByOption);
  }, [tab, overall, allTimeSummaryData, aggregatedGames, snapshot.settings.selectedSortByOption]);

  const filteredGames = useMemo(
    () => applyReportFilters(allPeriodGames, filters, recentIds),
    [allPeriodGames, filters, recentIds],
  );

  const totalTime = tab === "allTime"
    ? overall.reduce((total, item) => total + item.totalTime, 0)
    : daily?.data.reduce((total, day) => total + day.total, 0) ?? 0;
  const totalSessions = allPeriodGames.reduce((total, item) => total + item.sessions, 0);
  const dailyAverage = activeDays > 0 ? totalTime / activeDays : 0;
  const maxGameTime = allPeriodGames.reduce((max, item) => (item.totalTime > max ? item.totalTime : max), 0);
  const safeGamePage = Math.min(gamePage, Math.max(0, Math.ceil(filteredGames.length / GAME_PAGE_SIZE) - 1));
  const gameStart = safeGamePage * GAME_PAGE_SIZE;
  const shownGames = filteredGames.slice(gameStart, gameStart + GAME_PAGE_SIZE);
  const shownGamesCoverKey = shownGames.map((item) => `${item.game.id}\0${item.game.name}`).join("\n");

  useEffect(() => {
    if (!available || loading || typeof resolveCovers !== "function") return;
    const missing = shownGames
      .filter((item) => !requestedCoversRef.current.has(item.game.id) && resolveLandscapeCoverUrls(item.game.id).length === 0)
      .map((item) => ({ game_id: item.game.id, name: item.game.name, allow_online: true }));
    if (missing.length === 0) return;
    for (const item of missing) requestedCoversRef.current.add(item.game_id);
    let cancelled = false;
    void resolveCovers(missing).then((result) => {
      if (cancelled || !result?.covers) return;
      const entries = Object.entries(result.covers).filter(([, url]) => typeof url === "string" && url.length > 0);
      if (entries.length === 0) return;
      setResolvedCovers((previous) => {
        const next = { ...previous };
        let changed = false;
        for (const [id, url] of entries) {
          if (next[id] !== url) {
            next[id] = url;
            changed = true;
          }
        }
        return changed ? next : previous;
      });
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [available, loading, shownGamesCoverKey]);

  const handleCoverMissing = (gameId: string, name: string) => {
    if (!available || typeof resolveCovers !== "function" || requestedCoversRef.current.has(gameId)) return;
    requestedCoversRef.current.add(gameId);
    void resolveCovers([{ game_id: gameId, name, allow_online: true }]).then((result) => {
      const url = result?.covers?.[gameId];
      if (typeof url === "string" && url.length > 0) {
        setResolvedCovers((previous) => (previous[gameId] === url ? previous : { ...previous, [gameId]: url }));
      }
    }).catch(() => undefined);
  };

  // Segmented Storage-style share bar: top 4 games by duration + "Other games".
  const gamesByTime = useMemo(
    () => allPeriodGames.slice().sort((left, right) => right.totalTime - left.totalTime),
    [allPeriodGames],
  );
  // One color per game across Weekly, Monthly and Daily (ranked by all-time play time).
  const barColorByGameId = useMemo(
    () => assignGameColors(gamesByTime.map((item) => item.game.id), rankedColors),
    [gamesByTime, rankedColors],
  );
  const usageSegments = useMemo(() => {
    if (totalTime <= 0 || gamesByTime.length === 0) return [];
    const top4 = gamesByTime.slice(0, 4);
    const rest = gamesByTime.slice(4).reduce((sum, item) => sum + item.totalTime, 0);
    const segments = top4.map((item) => ({
      id: item.game.id,
      name: item.game.name,
      seconds: item.totalTime,
      color: barColorByGameId.get(item.game.id)!,
    }));
    if (rest > 0) {
      segments.push({
        id: "__other__",
        name: t("playtimeScreens.otherGames"),
        seconds: rest,
        color: PLAYTIME_USAGE_PALETTE[4],
      });
    }
    return segments;
  }, [gamesByTime, totalTime, barColorByGameId, t]);

  const dailyRows = useMemo(() => {
    if (!daily || tab === "allTime" || daily.data.every((day) => day.total <= 0)) return [];
    const byDate = new Map(daily.data.map((day) => [day.date, day]));
    if (tab === "monthly") {
      const daysInMonth = range.end.getDate();
      return Array.from({ length: daysInMonth }, (_, index) => {
        const date = new Date(range.start.getFullYear(), range.start.getMonth(), index + 1);
        const key = dateKey(date);
        return byDate.get(key) ?? { date: key, games: [], total: 0 };
      });
    }
    return Array.from({ length: 7 }, (_, index) => {
      const date = new Date(range.start);
      date.setDate(date.getDate() + index);
      const key = dateKey(date);
      return byDate.get(key) ?? { date: key, games: [], total: 0 };
    });
  }, [daily, tab, range]);

  const maxDayTime = Math.max(0, ...dailyRows.map((day) => day.total));
  const peakDay = useMemo(() => {
    if (!dailyRows.length) return null;
    return dailyRows.reduce((best, day) => (day.total > best.total ? day : best), dailyRows[0]!);
  }, [dailyRows]);
  const activeDay = dailyRows.find((day) => day.date === selectedDayDate) ?? peakDay;

  const activeFilterCount = countActiveReportFilters(filters);
  const hasPreviousPeriod = !periodLoading && Boolean(daily?.hasPrev);
  const hasNextPeriod = !periodLoading && Boolean(daily?.hasNext);
  const displayTime = snapshot.settings.displayTime;
  const activeScopeSummary = `${formatPlaytimeDuration(totalTime, displayTime)} · ${t("playtimeSetup.gameCount", {
    count: allPeriodGames.length,
    value: formatNumber(allPeriodGames.length),
  })}`;
  const activeSortLabel = t(`playtimeSetup.sort_${snapshot.settings.selectedSortByOption}`);

  let topBar: JSX.Element | undefined;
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
  } else {
    const activeDayGames = (activeDay?.games ?? [])
      .filter((entry) => entry.totalTime > 0)
      .slice()
      .sort((left, right) => right.totalTime - left.totalTime);
    const activeDayTopGame = activeDayGames[0]?.game.name;
    const activeDayLabel = activeDay
      ? formatDate(displayDate(activeDay.date), { weekday: "short", month: "short", day: "numeric" })
      : "";
    const activeDaySummary = activeDay
      ? activeDay.total > 0 && activeDayGames.length > 1
        ? t("playtimeScreens.daySummaryMulti", {
          count: activeDayGames.length,
          day: activeDayLabel,
          duration: formatPlaytimeDuration(activeDay.total, displayTime),
          game: activeDayTopGame ?? "",
        })
        : activeDay.total > 0 && activeDayTopGame
          ? t("playtimeScreens.daySummary", {
            day: activeDayLabel,
            duration: formatPlaytimeDuration(activeDay.total, displayTime),
            game: activeDayTopGame,
          })
          : activeDay.total > 0
            ? `${activeDayLabel}: ${formatPlaytimeDuration(activeDay.total, displayTime)}`
            : t("playtimeScreens.daySummaryEmpty", { day: activeDayLabel })
      : "";

    topBar = (
      <>
        <style>{playtimeReportsCss}</style>
        {/* PART 1: ARTWORK-STYLE PINNED BUMPER NAVIGATION */}
        <div className={`${playtimeReportsClass}__header`}>
          <div className={`${playtimeReportsClass}__header-inner`}>
            <Focusable
              flow-children="row"
              className={`${playtimeReportsClass}__tabs-bar`}
              navEntryPreferPosition={NavEntryPositionPreferences.PREFERRED_CHILD}
            >
              <div className={`${playtimeReportsClass}__tabs-cluster`}>
                <span
                  className={`${playtimeReportsClass}__bumper`}
                  aria-label={t("editor.artwork.bumperLeft")}
                  onClick={() => cycleTab(-1)}
                >
                  <SteamActionGlyph button={SteamActionButton.LeftBumper} />
                </span>
                <Focusable
                  flow-children="row"
                  className={`${playtimeReportsClass}__tab-list`}
                  navEntryPreferPosition={NavEntryPositionPreferences.PREFERRED_CHILD}
                >
                  {REPORT_TABS.map((itemTab) => {
                    const labelKey = itemTab === "weekly"
                      ? "playtimeScreens.weekly"
                      : itemTab === "monthly"
                        ? "playtimeScreens.monthly"
                        : "playtimeScreens.allTime";
                    return (
                      <Focusable
                        key={itemTab}
                        data-reports-tab={itemTab}
                        className={`${playtimeReportsClass}__tab${itemTab === tab ? " is-active" : ""}`}
                        preferredFocus={itemTab === tab}
                        noFocusRing
                        onGamepadFocus={() => changeTab(itemTab)}
                        onActivate={() => changeTab(itemTab)}
                        onClick={() => changeTab(itemTab)}
                      >
                        {t(labelKey)}
                      </Focusable>
                    );
                  })}
                </Focusable>
                <span
                  className={`${playtimeReportsClass}__bumper`}
                  aria-label={t("editor.artwork.bumperRight")}
                  onClick={() => cycleTab(1)}
                >
                  <SteamActionGlyph button={SteamActionButton.RightBumper} />
                </span>
              </div>

              {tab !== "allTime" ? (
                <Focusable flow-children="row" className={`${playtimeReportsClass}__period-nav`}>
                  {hasPreviousPeriod ? (
                    <Focusable
                      data-reports-period="prev"
                      className={`${playtimeReportsClass}__period-btn`}
                      noFocusRing
                      onActivate={() => {
                        returnFocusKeyRef.current = null;
                        setOffset((value) => value - 1);
                      }}
                      onClick={() => {
                        returnFocusKeyRef.current = null;
                        setOffset((value) => value - 1);
                      }}
                      onOKActionDescription={t("playtimeScreens.previous")}
                    >
                      <SteamActionGlyph button={SteamActionButton.LeftTrigger} className={`${playtimeReportsClass}__period-glyph`} />
                      <span>{t("playtimeScreens.previous")}</span>
                    </Focusable>
                  ) : (
                    <div
                      data-reports-period="prev"
                      aria-disabled="true"
                      className={`${playtimeReportsClass}__period-btn is-disabled`}
                    >
                      <SteamActionGlyph button={SteamActionButton.LeftTrigger} className={`${playtimeReportsClass}__period-glyph`} />
                      <span>{t("playtimeScreens.previous")}</span>
                    </div>
                  )}
                  <span className={`${playtimeReportsClass}__period-label`}>{reportLabel(tab, range)}</span>
                  {hasNextPeriod ? (
                    <Focusable
                      data-reports-period="next"
                      className={`${playtimeReportsClass}__period-btn`}
                      noFocusRing
                      onActivate={() => {
                        returnFocusKeyRef.current = null;
                        setOffset((value) => value + 1);
                      }}
                      onClick={() => {
                        returnFocusKeyRef.current = null;
                        setOffset((value) => value + 1);
                      }}
                      onOKActionDescription={t("playtimeScreens.next")}
                    >
                      <span>{t("playtimeScreens.next")}</span>
                      <SteamActionGlyph button={SteamActionButton.RightTrigger} className={`${playtimeReportsClass}__period-glyph`} />
                    </Focusable>
                  ) : (
                    <div
                      data-reports-period="next"
                      aria-disabled="true"
                      className={`${playtimeReportsClass}__period-btn is-disabled`}
                    >
                      <span>{t("playtimeScreens.next")}</span>
                      <SteamActionGlyph button={SteamActionButton.RightTrigger} className={`${playtimeReportsClass}__period-glyph`} />
                    </div>
                  )}
                </Focusable>
              ) : null}
            </Focusable>
          </div>
        </div>
      </>
    );

    content = (
      <div className={playtimeReportsClass}>
        {/* BODY */}
        <Focusable flow-children="column" className={`${playtimeReportsClass}__body`}>
          {/* PART 2: STEAMOS STORAGE-STYLE SCOPE PILLS + SUMMARY KPIS */}
          <div className={`${playtimeReportsClass}__scope-row`}>
            <Focusable flow-children="row" className={`${playtimeReportsClass}__scope-pills`}>
              <Focusable
                data-reports-scope="all"
                className={`${playtimeReportsClass}__scope-pill${snapshot.scope === "all" ? " is-selected" : ""}`}
                noFocusRing
                onActivate={() => changeScope("all")}
                onClick={() => changeScope("all")}
                onOKActionDescription={t("playtimeScreens.allDevices")}
              >
                <span className={`${playtimeReportsClass}__scope-icon`}>{allDevicesIcon}</span>
                <span className={`${playtimeReportsClass}__scope-text`}>
                  <span className={`${playtimeReportsClass}__scope-title`}>
                    {t("playtimeScreens.allDevices")}
                    {snapshot.scope === "all" ? <span className={`${playtimeReportsClass}__scope-star`} aria-hidden="true">★</span> : null}
                  </span>
                  <span className={`${playtimeReportsClass}__scope-sub`}>
                    {snapshot.scope === "all" && hasLoaded ? activeScopeSummary : t("playtimeScreens.allDevicesHint")}
                  </span>
                </span>
              </Focusable>

              <Focusable
                data-reports-scope="device"
                className={`${playtimeReportsClass}__scope-pill${snapshot.scope === "device" ? " is-selected" : ""}`}
                noFocusRing
                onActivate={() => changeScope("device")}
                onClick={() => changeScope("device")}
                onOKActionDescription={t("playtimeScreens.thisDevice")}
              >
                <span className={`${playtimeReportsClass}__scope-icon`}>{thisDeviceIcon}</span>
                <span className={`${playtimeReportsClass}__scope-text`}>
                  <span className={`${playtimeReportsClass}__scope-title`}>
                    {t("playtimeScreens.thisDevice")}
                    {snapshot.scope === "device" ? <span className={`${playtimeReportsClass}__scope-star`} aria-hidden="true">★</span> : null}
                  </span>
                  <span className={`${playtimeReportsClass}__scope-sub`}>
                    {snapshot.scope === "device" && hasLoaded ? activeScopeSummary : t("playtimeScreens.thisDeviceHint")}
                  </span>
                </span>
              </Focusable>
            </Focusable>

            {hasLoaded && !error ? (
              <div className={`${playtimeReportsClass}__kpi-strip`}>
                <div className={`${playtimeReportsClass}__kpi`}>
                  <span className={`${playtimeReportsClass}__kpi-value`}>{formatPlaytimeDuration(totalTime, displayTime)}</span>
                  <span className={`${playtimeReportsClass}__kpi-label`}>{t("playtimeScreens.total")}</span>
                </div>
                <div className={`${playtimeReportsClass}__kpi`}>
                  <span className={`${playtimeReportsClass}__kpi-value`}>{formatPlaytimeDuration(dailyAverage, displayTime)}</span>
                  <span className={`${playtimeReportsClass}__kpi-label`}>{t("playtimeScreens.dailyAverage")}</span>
                </div>
                <div className={`${playtimeReportsClass}__kpi`}>
                  <span className={`${playtimeReportsClass}__kpi-value`}>{formatNumber(activeDays)}</span>
                  <span className={`${playtimeReportsClass}__kpi-label`}>{t("playtimeScreens.activeDays")}</span>
                </div>
                <div className={`${playtimeReportsClass}__kpi`}>
                  <span className={`${playtimeReportsClass}__kpi-value`}>{formatNumber(totalSessions)}</span>
                  <span className={`${playtimeReportsClass}__kpi-label`}>{t("playtimeScreens.sessions")}</span>
                </div>
              </div>
            ) : null}
          </div>

          {!hasLoaded && loading ? <PlayTimeLoadingState /> : error ? (
            <PlayTimeMessage error>
              <span>{error}</span>
              <DialogButton className={`${playtimeReportsClass}__action-btn`} onClick={refreshReports}>
                {t("settings.action.refresh")}
              </DialogButton>
            </PlayTimeMessage>
          ) : (
            <>
              {/* STEAMOS STORAGE-STYLE SEGMENTED BREAKDOWN BAR + DOT LEGEND */}
              <div className={`${playtimeReportsClass}__usage-block`}>
                <div className={`${playtimeReportsClass}__usage-eyebrow`}>
                  <span>{`${t("playtimeScreens.playtimeShareHeading")} · ${snapshot.scope === "all" ? t("playtimeScreens.allDevices") : t("playtimeScreens.thisDevice")}`}</span>
                  <span>{t("playtimeSetup.gameCount", { count: allPeriodGames.length, value: formatNumber(allPeriodGames.length) })}</span>
                </div>
                <div className={`${playtimeReportsClass}__usage-track`}>
                  {usageSegments.map((segment) => (
                    <div
                      key={segment.id}
                      className={`${playtimeReportsClass}__usage-seg`}
                      style={{
                        width: `${Math.max(2, (segment.seconds / Math.max(1, totalTime)) * 100)}%`,
                        background: segment.color,
                      }}
                    />
                  ))}
                </div>
                <div className={`${playtimeReportsClass}__usage-legend`}>
                  {usageSegments.length > 0 ? usageSegments.map((segment) => (
                    <div key={segment.id} className={`${playtimeReportsClass}__usage-item`}>
                      <span className={`${playtimeReportsClass}__usage-dot`} style={{ background: segment.color }} />
                      <span className={`${playtimeReportsClass}__usage-name`}>{segment.name}</span>
                      <span className={`${playtimeReportsClass}__usage-num`}>{formatPlaytimeDuration(segment.seconds, displayTime)}</span>
                    </div>
                  )) : (
                    <div className={`${playtimeReportsClass}__usage-item`}>
                      <span className={`${playtimeReportsClass}__usage-num`}>{t("playtimeScreens.noPeriodActivity")}</span>
                    </div>
                  )}
                </div>
              </div>

              {/* COMPACT DAILY ACTIVITY STRIP (Weekly & Monthly) */}
              {tab !== "allTime" ? (
                dailyRows.length > 0 ? (
                  <div className={`${playtimeReportsClass}__daily-card`}>
                    <div className={`${playtimeReportsClass}__daily-header`}>
                      <span>{t("playtimeScreens.byDay")}</span>
                      <span className={`${playtimeReportsClass}__daily-detail`}>{activeDaySummary}</span>
                    </div>
                    <Focusable
                      flow-children="row"
                      className={`${playtimeReportsClass}__daily-bars${tab === "monthly" ? " is-monthly" : ""}`}
                      style={{ gridTemplateColumns: `repeat(${dailyRows.length}, minmax(0, 1fr))` }}
                    >
                      {dailyRows.map((day) => {
                        const isSelected = activeDay?.date === day.date;
                        const dayDate = displayDate(day.date);
                        const dayOfWeek = dayDate.getDay();
                        const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;
                        const pct = day.total > 0 && maxDayTime > 0
                          ? Math.max(12, Math.round((day.total / maxDayTime) * 100))
                          : 0;
                        const label = tab === "weekly"
                          ? formatDate(dayDate, { weekday: "short" })
                          : formatNumber(dayDate.getDate());
                        const stackedGames = day.games
                          .filter((entry) => entry.totalTime > 0)
                          .slice()
                          .sort((left, right) => right.totalTime - left.totalTime);
                        const hasPlaytime = day.total > 0;
                        const handleDayActivate = () => {
                          setSelectedDayDate(day.date);
                          if (hasPlaytime) openDay(day.date);
                        };
                        return (
                          <Focusable
                            key={day.date}
                            data-reports-day={day.date}
                            data-playtime-focus-key={dayFocusKey(day.date)}
                            className={`${playtimeReportsClass}__daily-col${isSelected ? " is-selected" : ""}${isWeekend ? " is-weekend" : ""}`}
                            noFocusRing
                            onGamepadFocus={() => setSelectedDayDate(day.date)}
                            onMouseEnter={() => setSelectedDayDate(day.date)}
                            onActivate={handleDayActivate}
                            onClick={handleDayActivate}
                            onOKActionDescription={hasPlaytime ? t("playtimeScreens.openDailyReportHint") : undefined}
                          >
                            <div className={`${playtimeReportsClass}__daily-track`}>
                              {hasPlaytime ? (
                                <div
                                  className={`${playtimeReportsClass}__daily-stack`}
                                  style={{ height: `${pct}%` }}
                                >
                                  {stackedGames.map((entry, segIndex) => (
                                    <div
                                      key={entry.game.id}
                                      data-day-game-id={entry.game.id}
                                      className={`${playtimeReportsClass}__daily-seg`}
                                      style={{
                                        height: `${(entry.totalTime / Math.max(1, day.total)) * 100}%`,
                                        background: barColorByGameId.get(entry.game.id)
                                          ?? PLAYTIME_EXTENDED_PALETTE[segIndex % PLAYTIME_EXTENDED_PALETTE.length],
                                      }}
                                    />
                                  ))}
                                </div>
                              ) : (
                                <div className={`${playtimeReportsClass}__daily-stack is-zero`} />
                              )}
                            </div>
                            <span className={`${playtimeReportsClass}__daily-label`}>{label}</span>
                          </Focusable>
                        );
                      })}
                    </Focusable>
                    {activeDay && activeDayGames.length > 0 ? (
                      <div className={`${playtimeReportsClass}__daily-breakdown`}>
                        <div className={`${playtimeReportsClass}__daily-breakdown-items`}>
                          {activeDayGames.slice(0, 5).map((entry, idx) => (
                            <span key={entry.game.id} className={`${playtimeReportsClass}__usage-item`}>
                              <span
                                className={`${playtimeReportsClass}__usage-dot`}
                                style={{
                                  background: barColorByGameId.get(entry.game.id)
                                    ?? PLAYTIME_EXTENDED_PALETTE[idx % PLAYTIME_EXTENDED_PALETTE.length],
                                }}
                              />
                              <span className={`${playtimeReportsClass}__usage-name`}>{entry.game.name}</span>
                              <span className={`${playtimeReportsClass}__usage-num`}>
                                {formatPlaytimeDuration(entry.totalTime, displayTime)}
                              </span>
                            </span>
                          ))}
                        </div>
                        <span className={`${playtimeReportsClass}__daily-open-hint`}>
                          {t("playtimeScreens.openDailyReportHint")}
                        </span>
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <PlayTimeMessage>
                    <div style={{ color: "#dcdedf", fontWeight: 600 }}>{t("playtimeScreens.noPeriodActivity")}</div>
                    {snapshot.scope === "device" ? (
                      <div>{`${t("playtimeScreens.scope")}: ${t("playtimeScreens.thisDevice")}`}</div>
                    ) : null}
                  </PlayTimeMessage>
                )
              ) : null}

              {/* PART 3: STEAMOS STORAGE-STYLE GAME LIST HEADER & FILTER/SORT CONTROLS */}
              <Focusable flow-children="column">
                <div className={`${playtimeReportsClass}__list-header`}>
                  <span className={`${playtimeReportsClass}__list-title`}>{t("playtimeScreens.gamesHeading")}</span>
                  <span className={`${playtimeReportsClass}__list-count`}>{formatNumber(filteredGames.length)}</span>
                  <div className={`${playtimeReportsClass}__list-rule`} />
                  <Focusable flow-children="row" className={`${playtimeReportsClass}__list-controls`}>
                    <FocusableButton
                      data-reports-action="filter"
                      className={`${playtimeReportsClass}__header-btn`}
                      onClick={openFilterModal}
                      onOKActionDescription={t("editor.artwork.filterActionHint")}
                    >
                      {filterIcon}
                      <span>{t("editor.artwork.filterButton")}</span>
                      {activeFilterCount > 0 ? (
                        <span className={`${playtimeReportsClass}__header-badge`}>{formatNumber(activeFilterCount)}</span>
                      ) : null}
                    </FocusableButton>
                    <FocusableButton
                      data-reports-action="sort"
                      className={`${playtimeReportsClass}__header-btn`}
                      onClick={(event) => openSortMenu(event.currentTarget)}
                      onOKActionDescription={t("playtimeScreens.sortActionHint")}
                    >
                      {sortArrowIcon}
                      <span>{activeSortLabel}</span>
                      {sortLinesIcon}
                    </FocusableButton>
                  </Focusable>
                </div>

                {activeFilterCount > 0 ? (
                  <Focusable flow-children="row" className={`${playtimeReportsClass}__active-filters`}>
                    {filters.search.trim() ? (
                      <span className={`${playtimeReportsClass}__pill ${playtimeReportsClass}__pill--accent`}>
                        {t("playtimeScreens.searchChip", { query: filters.search.trim() })}
                      </span>
                    ) : null}
                    {filters.source !== "all" ? (
                      <span className={`${playtimeReportsClass}__pill ${playtimeReportsClass}__pill--accent`}>
                        {filters.source === "steam"
                          ? t("playtimeScreens.filterSourceSteam")
                          : t("playtimeScreens.filterSourceNonSteam")}
                      </span>
                    ) : null}
                    {filters.activity !== "any" ? (
                      <span className={`${playtimeReportsClass}__pill ${playtimeReportsClass}__pill--accent`}>
                        {filters.activity === "recent"
                          ? t("playtimeScreens.filterActivityRecent")
                          : t("playtimeScreens.filterActivityMulti")}
                      </span>
                    ) : null}
                    {filters.minSeconds > 0 ? (
                      <span className={`${playtimeReportsClass}__pill ${playtimeReportsClass}__pill--accent`}>
                        {t(minSecondsLabelKey(filters.minSeconds))}
                      </span>
                    ) : null}
                    <FocusableButton
                      data-reports-action="clear-filters"
                      className={`${playtimeReportsClass}__pill ${playtimeReportsClass}__pill--accent ${playtimeReportsClass}__pill--clear`}
                      onClick={() => setFilters({ ...DEFAULT_REPORTS_FILTER })}
                      onOKActionDescription={t("playtimeScreens.clearFilters")}
                    >
                      {t("playtimeScreens.clearFilters")}
                    </FocusableButton>
                  </Focusable>
                ) : null}

                {/* STEAMOS STORAGE-STYLE GAME ROWS */}
                <Focusable flow-children="column" className={`${playtimeReportsClass}__game-list`}>
                  {shownGames.length > 0 ? shownGames.map((item, index) => (
                    <PlayTimeGameRow
                      key={item.game.id}
                      gameId={item.game.id}
                      title={item.game.name}
                      seconds={item.totalTime}
                      maxSeconds={maxGameTime}
                      totalPeriodSeconds={totalTime}
                      sessions={item.sessions}
                      lastPlayedLabel={item.lastSession ? formatPlaytimeDate(item.lastSession) : undefined}
                      displayTime={displayTime}
                      coverScale={snapshot.settings.coverScale}
                      recent={tab === "allTime" && recentIds.has(item.game.id)}
                      barColor={barColorByGameId.get(item.game.id)}
                      resolvedCoverUrl={resolvedCovers[item.game.id]}
                      onCoverMissing={handleCoverMissing}
                      focusKey={gameFocusKey(item.game.id)}
                      initialFocus={index === 0}
                      onActivate={() => openGame(item.game.id)}
                    />
                  )) : activeFilterCount > 0 && allPeriodGames.length > 0 ? (
                    <PlayTimeMessage>
                      <div>{t("playtimeScreens.noMatchingGames")}</div>
                      <DialogButton
                        className={`${playtimeReportsClass}__action-btn`}
                        onClick={() => setFilters({ ...DEFAULT_REPORTS_FILTER })}
                      >
                        {t("playtimeScreens.clearFilters")}
                      </DialogButton>
                    </PlayTimeMessage>
                  ) : (
                    <PlayTimeMessage>{t("playtimeScreens.noGameActivity")}</PlayTimeMessage>
                  )}
                </Focusable>

                {filteredGames.length > GAME_PAGE_SIZE ? (
                  <div style={{ marginTop: 12 }}>
                    <PeriodPager
                      label={`${formatNumber(gameStart + 1)}–${formatNumber(gameStart + shownGames.length)} / ${formatNumber(filteredGames.length)}`}
                      hasPrevious={safeGamePage > 0}
                      hasNext={gameStart + GAME_PAGE_SIZE < filteredGames.length}
                      onPrevious={() => {
                        returnFocusKeyRef.current = null;
                        pendingPageScrollResetRef.current = true;
                        setGamePage(safeGamePage - 1);
                      }}
                      onNext={() => {
                        returnFocusKeyRef.current = null;
                        pendingPageScrollResetRef.current = true;
                        setGamePage(safeGamePage + 1);
                      }}
                      bindTriggers={false}
                      showTriggerGlyphs={false}
                    />
                  </div>
                ) : null}
              </Focusable>
            </>
          )}
        </Focusable>
      </div>
    );
  }

  return (
    <PlayTimePageShell
      title={t("playtimeScreens.reports")}
      scrollable
      hideHeader={showChrome}
      topBar={topBar}
      shellRef={shellRef}
      onButtonDown={handleButtonDown}
      onCancel={leaveReports}
      onSecondaryButton={showChrome ? openFilterModal : undefined}
      onSecondaryActionDescription={showChrome ? t("editor.artwork.filterActionHint") : undefined}
      onOptionsButton={showChrome ? (event) => openSortMenu(event.currentTarget) : undefined}
      onOptionsActionDescription={showChrome ? t("playtimeScreens.sortActionHint") : undefined}
      onMenuButton={showChrome ? (event) => openMoreMenu(event.currentTarget) : undefined}
      onMenuActionDescription={showChrome ? t("playtimeSetup.otherActions") : undefined}
    >
      {content}
    </PlayTimePageShell>
  );
}
