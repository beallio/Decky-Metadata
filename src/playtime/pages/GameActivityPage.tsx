import {
  DialogButton,
  Field,
  Focusable,
  GamepadButton,
  Menu,
  MenuItem,
  NavEntryPositionPreferences,
  showContextMenu,
} from "@decky/ui";
import type { GamepadEvent } from "@decky/ui";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  allTimeSummary,
  dailyStatisticsForPeriod,
  gameSessions,
  perGameOverallStatistics,
  resolveCovers,
  syncStatus as fetchSyncStatus,
} from "../api";
import type {
  DailyStatistics,
  GameSessionSort,
  GameSessionsPage,
  PlaytimeOverallStats,
  PlaytimeScope,
  PlaytimeSession,
} from "../api";
import { playtimeController } from "../controller";
import { formatPlaytimeDate, formatPlaytimeDuration } from "../formatters";
import { featureConflictNotice } from "../../pluginConflicts";
import { formatDate, formatDateTime, formatNumber, formatTime, translateBackendError, useT } from "../../i18n";
import { takeNativeFocus } from "../../steam/nativeFocus";
import { SteamActionButton, SteamActionGlyph } from "../../steam/steamGlyph";
import { FocusableButton } from "../../styles";
import { PeriodPager } from "../components/PeriodPager";
import {
  classifyGameSource,
  fallbackTileGradient,
  PlayTimeCover,
  resolveHeroCoverUrls,
  resolveLandscapeCoverUrls,
} from "../components/PlayTimeGameRow";
import {
  PlayTimeEmptyFocus,
  PlayTimeLoadingState,
  PlayTimeMessage,
  PlayTimePageShell,
} from "../components/PlayTimePageShell";
import { focusWhenRendered, useOwnedModals, type ModalHandle } from "../components/ownedModals";
import { confirmDeletePlaytimeSession, SessionEditModal } from "../components/SessionEditModal";
import {
  PLAYTIME_USAGE_PALETTE,
  playtimeReportsClass,
  playtimeReportsCss,
} from "../components/reportsStyles";
import { playtimeSetupStore } from "../settings/store";

const SESSION_LIMIT = 50;
const SESSION_SORT_OPTIONS: readonly GameSessionSort[] = ["newest", "oldest", "longest"];
const WEEKDAY_COLOR = "#1a9fff";
const WEEKEND_COLOR = "#9b5cff";
const UNKNOWN_DEVICE_COLOR = "#67707b";

const dateKey = (date: Date): string =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

const isSameLocalDay = (left: Date, right: Date): boolean =>
  left.getFullYear() === right.getFullYear()
  && left.getMonth() === right.getMonth()
  && left.getDate() === right.getDate();

const parseCalendarDate = (isoDay: string): Date => {
  const [year, month, day] = isoDay.split("-").map(Number);
  return new Date(year, month - 1, day);
};

const sortSessionRows = (rows: readonly PlaytimeSession[], sort: GameSessionSort): PlaytimeSession[] => {
  if (sort === "newest") return rows.slice();
  return rows.slice().sort((left, right) => {
    if (sort === "oldest") {
      return left.date.localeCompare(right.date);
    }
    return (right.duration - left.duration) || right.date.localeCompare(left.date);
  });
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

const sortArrowIcon = (
  <svg width="10" height="10" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
    <path d="M1.5 3.5h9L6 9.5 1.5 3.5Z" />
  </svg>
);

const sessionSortLabelKey = (sort: GameSessionSort): string => {
  if (sort === "oldest") return "playtimeScreens.sessionSortOldest";
  if (sort === "longest") return "playtimeScreens.sessionSortLongest";
  return "playtimeScreens.sessionSortNewest";
};

export type GameActivityPageProps = { gameId: string };

export function GameActivityPage({ gameId }: GameActivityPageProps): JSX.Element {
  const t = useT();
  const snapshot = useSyncExternalStore(playtimeController.subscribe, playtimeController.getSnapshot);
  const showOwned = useOwnedModals();
  const setupSnapshot = useSyncExternalStore(playtimeSetupStore.subscribe, playtimeSetupStore.getSnapshot);
  const [localDeviceId, setLocalDeviceId] = useState<string>(setupSnapshot.syncStatus?.device_id ?? "");
  const [year, setYear] = useState(new Date().getFullYear());
  const [selectedMonth, setSelectedMonth] = useState<number | null>(null);
  const [focusedMonth, setFocusedMonth] = useState<number | null>(null);
  const [sessionSort, setSessionSort] = useState<GameSessionSort>("newest");
  const [offset, setOffset] = useState(0);
  const [refreshCount, setRefreshCount] = useState(0);
  const [daily, setDaily] = useState<DailyStatistics | null>(null);
  const [sessions, setSessions] = useState<GameSessionsPage | null>(null);
  const [overall, setOverall] = useState<PlaytimeOverallStats[]>([]);
  const [firstSessionDate, setFirstSessionDate] = useState<string | null>(null);
  const [resolvedCoverUrl, setResolvedCoverUrl] = useState<string | undefined>(undefined);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [dailyLoading, setDailyLoading] = useState(true);
  const [totalLoading, setTotalLoading] = useState(true);
  const [overallError, setOverallError] = useState("");
  const [dailyError, setDailyError] = useState("");
  const [sessionsError, setSessionsError] = useState("");
  const shellRef = useRef<HTMLDivElement | null>(null);
  const pendingPageScrollResetRef = useRef(false);
  const dailyCacheRef = useRef<Map<string, DailyStatistics>>(new Map());
  const requestedCoverRef = useRef<string>("");

  const available = snapshot.settingsLoaded && snapshot.settings.enabled && !snapshot.conflict.pluginName && Boolean(snapshot.currentUser);
  const yearRange = useMemo(() => ({ start: new Date(year, 0, 1), end: new Date(year, 11, 31) }), [year]);
  const sessionRange = useMemo(() => (
    selectedMonth !== null
      ? { start: new Date(year, selectedMonth, 1), end: new Date(year, selectedMonth + 1, 0) }
      : yearRange
  ), [selectedMonth, year, yearRange]);
  const resolvedLocalDeviceId = setupSnapshot.syncStatus?.device_id || localDeviceId;

  useEffect(() => {
    if (!available || resolvedLocalDeviceId || typeof fetchSyncStatus !== "function") return;
    let cancelled = false;
    void fetchSyncStatus().then((status) => {
      if (!cancelled && status?.device_id) setLocalDeviceId(status.device_id);
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [available, resolvedLocalDeviceId, snapshot.currentUser]);

  useEffect(() => {
    setOffset(0);
    setSelectedMonth(null);
    setFocusedMonth(null);
  }, [gameId, snapshot.currentUser, snapshot.scope]);

  useEffect(() => {
    setYear(new Date().getFullYear());
    setResolvedCoverUrl(undefined);
    requestedCoverRef.current = "";
  }, [gameId]);

  useEffect(() => {
    if (!available || !gameId) {
      setTotalLoading(false);
      return;
    }
    let cancelled = false;
    setTotalLoading(true);
    setOverallError("");
    const summaryPromise = typeof allTimeSummary === "function"
      ? allTimeSummary(snapshot.scope).catch(() => null)
      : Promise.resolve(null);
    void Promise.all([perGameOverallStatistics(snapshot.scope), summaryPromise]).then(([items, summary]) => {
      if (cancelled) return;
      setOverall(items);
      setFirstSessionDate(summary?.first_sessions?.[gameId] ?? null);
      setTotalLoading(false);
      setHasLoaded(true);
    }).catch((cause: unknown) => {
      if (cancelled) return;
      setOverallError(translateBackendError(cause));
      setTotalLoading(false);
    });
    return () => { cancelled = true; };
  }, [available, gameId, refreshCount, snapshot.currentUser, snapshot.scope]);

  useEffect(() => {
    if (!available || !gameId) {
      setDailyLoading(false);
      return;
    }
    const cacheKey = `${snapshot.currentUser ?? ""}|${snapshot.scope}|${gameId}|${year}|${refreshCount}`;
    const cached = dailyCacheRef.current.get(cacheKey);
    if (cached) {
      setDaily(cached);
      setDailyError("");
      setDailyLoading(false);
      setHasLoaded(true);
      return;
    }
    let cancelled = false;
    setDailyLoading(true);
    setDailyError("");
    void dailyStatisticsForPeriod(
      { start_date: dateKey(yearRange.start), end_date: dateKey(yearRange.end), game_id: gameId },
      snapshot.scope,
    ).then((period) => {
      if (cancelled) return;
      dailyCacheRef.current.set(cacheKey, period);
      setDaily(period);
      setDailyLoading(false);
      setHasLoaded(true);
    }).catch((cause: unknown) => {
      if (cancelled) return;
      setDailyError(translateBackendError(cause));
      setDailyLoading(false);
    });
    return () => { cancelled = true; };
  }, [available, gameId, year, yearRange, refreshCount, snapshot.currentUser, snapshot.scope]);

  useEffect(() => {
    if (!available || !gameId) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setSessionsError("");
    const startText = dateKey(sessionRange.start);
    const endText = dateKey(sessionRange.end);
    const request = sessionSort === "newest"
      ? gameSessions(gameId, startText, endText, snapshot.scope, offset, SESSION_LIMIT)
      : gameSessions(gameId, startText, endText, snapshot.scope, offset, SESSION_LIMIT, sessionSort);
    void request.then((page) => {
      if (cancelled) return;
      setSessions(page);
      setLoading(false);
      setHasLoaded(true);
    }).catch((cause: unknown) => {
      if (cancelled) return;
      setSessionsError(translateBackendError(cause));
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [available, gameId, offset, sessionRange, sessionSort, refreshCount, snapshot.currentUser, snapshot.scope]);

  useEffect(() => {
    if (!pendingPageScrollResetRef.current || loading) return;
    pendingPageScrollResetRef.current = false;
    const root = shellRef.current;
    if (!root || typeof root.querySelector !== "function") return;
    const resetScrollAndFocus = () => {
      const scrollEl = root.querySelector<HTMLElement>(".decky-metadata-playtime-scroll");
      if (scrollEl) scrollEl.scrollTop = 0;
      if (typeof root.querySelectorAll === "function") {
        for (const candidate of Array.from(root.querySelectorAll<HTMLElement>("*"))) {
          if (candidate.scrollTop > 0) candidate.scrollTop = 0;
        }
      }
      const firstRow = root.querySelector<HTMLElement>('[data-activity-session-row="first"]');
      if (firstRow && firstRow.isConnected) takeNativeFocus(firstRow);
      if (scrollEl) scrollEl.scrollTop = 0;
    };
    resetScrollAndFocus();
    const timer = setTimeout(resetScrollAndFocus, 25);
    return () => clearTimeout(timer);
  }, [loading, offset]);

  const game = overall.find((item) => item.game.id === gameId);
  const gameName = game?.game.name ?? gameId;
  const source = classifyGameSource(gameId);
  const fallbackBg = fallbackTileGradient(`${gameId}:${gameName}`);

  const miniCoverUrls = resolveLandscapeCoverUrls(gameId, resolvedCoverUrl ? [resolvedCoverUrl] : undefined);

  const heroCoverUrls = resolveHeroCoverUrls(gameId, resolvedCoverUrl ? [resolvedCoverUrl] : undefined);
  const heroCoverKey = `${gameId}\0${heroCoverUrls.join("\0")}`;
  const [failedHeroCover, setFailedHeroCover] = useState<{ key: string; index: number }>({ key: heroCoverKey, index: 0 });
  const heroUrlIndex = failedHeroCover.key === heroCoverKey ? failedHeroCover.index : 0;
  const heroCoverUrl = heroCoverUrls[heroUrlIndex];

  useEffect(() => {
    if (!available || !gameId || typeof resolveCovers !== "function") return;
    if (resolveLandscapeCoverUrls(gameId).length > 0) return;
    if (requestedCoverRef.current === gameId) return;
    requestedCoverRef.current = gameId;
    let cancelled = false;
    void resolveCovers([{ game_id: gameId, name: gameName, allow_online: true }]).then((result) => {
      if (cancelled) return;
      const url = result?.covers?.[gameId];
      if (typeof url === "string" && url.length > 0) setResolvedCoverUrl(url);
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [available, gameId, gameName]);

  const requestMissingCover = () => {
    if (!available || !gameId || typeof resolveCovers !== "function" || requestedCoverRef.current === gameId) return;
    requestedCoverRef.current = gameId;
    void resolveCovers([{ game_id: gameId, name: gameName, allow_online: true }]).then((result) => {
      const url = result?.covers?.[gameId];
      if (typeof url === "string" && url.length > 0) setResolvedCoverUrl(url);
    }).catch(() => undefined);
  };

  const {
    monthTotals,
    monthSessionCounts,
    yearTotal,
    yearSessionCount,
    weekdaySeconds,
    weekendSeconds,
    longestSessionSeconds,
    dailyDeviceTotals,
    monthDeviceTotals,
  } = useMemo(() => {
    const totals = Array.from({ length: 12 }, () => 0);
    const counts = Array.from({ length: 12 }, () => 0);
    let weekday = 0;
    let weekend = 0;
    let longest = 0;
    const byDevice = new Map<string, number>();
    const byMonthDevice = Array.from({ length: 12 }, () => new Map<string, number>());

    for (const day of daily?.data ?? []) {
      const month = Number(day.date.slice(5, 7)) - 1;
      if (month >= 0 && month < 12) {
        totals[month] += day.total;
      }
      const dow = parseCalendarDate(day.date).getDay();
      if (dow === 0 || dow === 6) {
        weekend += day.total;
      } else {
        weekday += day.total;
      }
      for (const entry of day.games) {
        if (month >= 0 && month < 12) {
          counts[month] += entry.sessions.length;
        }
        for (const item of entry.sessions) {
          if (item.duration > longest) longest = item.duration;
          if (item.deviceId && item.duration > 0) {
            byDevice.set(item.deviceId, (byDevice.get(item.deviceId) ?? 0) + item.duration);
            if (month >= 0 && month < 12) {
              const monthDevices = byMonthDevice[month]!;
              monthDevices.set(item.deviceId, (monthDevices.get(item.deviceId) ?? 0) + item.duration);
            }
          }
        }
      }
    }
    const totalSum = totals.reduce((sum, value) => sum + value, 0);
    const sessionSum = counts.reduce((sum, value) => sum + value, 0);
    return {
      monthTotals: totals,
      monthSessionCounts: counts,
      yearTotal: totalSum,
      yearSessionCount: sessionSum,
      weekdaySeconds: weekday,
      weekendSeconds: weekend,
      longestSessionSeconds: longest,
      dailyDeviceTotals: byDevice,
      monthDeviceTotals: byMonthDevice,
    };
  }, [daily]);

  const rawSessionRows = sessions?.sessions ?? [];
  const displayedSessions = useMemo(
    () => sortSessionRows(rawSessionRows, sessionSort),
    [rawSessionRows, sessionSort],
  );

  const effectiveDeviceTotals = useMemo(() => {
    if (dailyDeviceTotals.size > 0) return dailyDeviceTotals;
    const fallback = new Map<string, number>();
    for (const item of rawSessionRows) {
      if (item.deviceId && item.duration > 0) {
        fallback.set(item.deviceId, (fallback.get(item.deviceId) ?? 0) + item.duration);
      }
    }
    return fallback;
  }, [dailyDeviceTotals, rawSessionRows]);

  const deviceSegments = useMemo(() => {
    const entries = [...effectiveDeviceTotals.entries()].sort((left, right) => {
      const leftLocal = Boolean(resolvedLocalDeviceId && left[0] === resolvedLocalDeviceId);
      const rightLocal = Boolean(resolvedLocalDeviceId && right[0] === resolvedLocalDeviceId);
      if (leftLocal !== rightLocal) return leftLocal ? -1 : 1;
      return (right[1] - left[1]) || left[0].localeCompare(right[0]);
    });
    const remoteCount = entries.filter(([deviceId]) => deviceId !== resolvedLocalDeviceId).length;
    let remoteNumber = 0;
    return entries.map(([deviceId, seconds], index) => {
      const isLocal = Boolean(resolvedLocalDeviceId && deviceId === resolvedLocalDeviceId);
      if (!isLocal) remoteNumber += 1;
      return {
        id: deviceId,
        name: isLocal
          ? t("playtimeScreens.thisDevice")
          : remoteCount > 1
            ? t("playtimeScreens.otherDeviceNumbered", { number: remoteNumber })
            : t("playtimeScreens.otherDevice"),
        seconds,
        color: PLAYTIME_USAGE_PALETTE[index % PLAYTIME_USAGE_PALETTE.length]!,
      };
    });
  }, [effectiveDeviceTotals, resolvedLocalDeviceId, t]);

  const deviceColorById = useMemo(
    () => new Map(deviceSegments.map((segment) => [segment.id, segment.color])),
    [deviceSegments],
  );
  const deviceNameById = useMemo(
    () => new Map(deviceSegments.map((segment) => [segment.id, segment.name])),
    [deviceSegments],
  );

  // Months with device attribution stack local/remote contributions; unattributed time keeps the bar total intact.
  const monthDeviceSegments = useMemo(() => monthDeviceTotals.map((byDevice, month) => {
    const total = monthTotals[month] ?? 0;
    if (total <= 0 || byDevice.size === 0) return [];
    const known: Array<{ deviceId: string; seconds: number }> = [];
    let knownSeconds = 0;
    for (const device of deviceSegments) {
      const seconds = byDevice.get(device.id) ?? 0;
      if (seconds <= 0) continue;
      known.push({ deviceId: device.id, seconds });
      knownSeconds += seconds;
    }
    const unattributed = total - knownSeconds;
    if (unattributed > 0) known.push({ deviceId: "unknown", seconds: unattributed });
    const denominator = Math.max(total, knownSeconds);
    return known.map((segment) => ({
      ...segment,
      percent: (segment.seconds / denominator) * 100,
      color: segment.deviceId === "unknown"
        ? UNKNOWN_DEVICE_COLOR
        : deviceColorById.get(segment.deviceId) ?? UNKNOWN_DEVICE_COLOR,
    }));
  }), [deviceColorById, deviceSegments, monthDeviceTotals, monthTotals]);

  const maxMonthSeconds = Math.max(0, ...monthTotals);
  const peakMonth = useMemo(() => {
    let best = -1;
    let bestSeconds = 0;
    for (let month = 0; month < 12; month += 1) {
      if (monthTotals[month]! > bestSeconds) {
        bestSeconds = monthTotals[month]!;
        best = month;
      }
    }
    return best >= 0 ? best : null;
  }, [monthTotals]);

  const effectiveLongestSeconds = useMemo(() => {
    if (longestSessionSeconds > 0) return longestSessionSeconds;
    return rawSessionRows.reduce((best, item) => (item.duration > best ? item.duration : best), 0);
  }, [longestSessionSeconds, rawSessionRows]);

  const maxRowDuration = useMemo(
    () => Math.max(1, ...displayedSessions.map((item) => Math.abs(item.duration))),
    [displayedSessions],
  );

  const displayTime = snapshot.settings.displayTime;
  const avgSessionSeconds = yearSessionCount > 0 ? Math.round(yearTotal / yearSessionCount) : 0;
  const showDeviceShare = snapshot.scope === "all" && deviceSegments.length > 1;
  const shareSegments = useMemo(() => {
    if (yearTotal <= 0) return [];
    if (showDeviceShare) return deviceSegments;
    const segments: Array<{ id: string; name: string; seconds: number; color: string }> = [];
    if (weekdaySeconds > 0) {
      segments.push({ id: "weekdays", name: t("playtimeScreens.weekdays"), seconds: weekdaySeconds, color: WEEKDAY_COLOR });
    }
    if (weekendSeconds > 0) {
      segments.push({ id: "weekends", name: t("playtimeScreens.weekends"), seconds: weekendSeconds, color: WEEKEND_COLOR });
    }
    return segments;
  }, [yearTotal, showDeviceShare, deviceSegments, weekdaySeconds, weekendSeconds, t]);

  const shareTotal = shareSegments.reduce((sum, segment) => sum + segment.seconds, 0);

  const changeYear = (delta: number) => {
    if (dailyLoading) return;
    setYear((value) => value + delta);
    setSelectedMonth(null);
    setFocusedMonth(null);
    setOffset(0);
  };

  const changeScope = (nextScope: PlaytimeScope) => {
    if (nextScope === snapshot.scope) return;
    setOffset(0);
    setSelectedMonth(null);
    setFocusedMonth(null);
    void playtimeController.setScope(nextScope);
  };

  const toggleMonthFilter = (month: number) => {
    setSelectedMonth((current) => (current === month ? null : month));
    setOffset(0);
  };

  // The edited or deleted row is replaced on refresh: land on its replacement, else the first session.
  const refocusAfterSessionChange = (item: PlaytimeSession, newSessionId?: string) => {
    focusWhenRendered(shellRef.current?.ownerDocument, `[data-activity-session-id="${item.sessionId}"]`, [
      ...(newSessionId ? [`[data-activity-session-id="${newSessionId}"]`] : []),
      "[data-activity-session-row]",
    ]);
  };

  const openSessionActions = (item: PlaytimeSession) => {
    if (!item.sessionId) return;
    const isRemote = Boolean(resolvedLocalDeviceId && item.deviceId && item.deviceId !== resolvedLocalDeviceId);
    if (item.migrated === "manually-changed") {
      confirmDeletePlaytimeSession({
        session: item,
        gameName,
        isRemote,
        displayTime,
        t,
        onDeleted: () => {
          setRefreshCount((count) => count + 1);
          refocusAfterSessionChange(item);
        },
        show: showOwned,
      });
      return;
    }
    let modal: ModalHandle | undefined;
    modal = showOwned(
      <SessionEditModal
        gameName={gameName}
        session={item}
        isRemote={isRemote}
        displayTime={displayTime}
        onSaved={(_replacedRemote, sessionId) => {
          setRefreshCount((count) => count + 1);
          refocusAfterSessionChange(item, sessionId);
        }}
        onDeleted={() => {
          setRefreshCount((count) => count + 1);
          refocusAfterSessionChange(item);
        }}
        closeModal={() => modal?.Close()}
      />,
    );
  };

  const openSessionSortMenu = (target?: EventTarget | null) => {
    showContextMenu(
      <Menu label={t("playtimeScreens.sortActionHint")}>
        {SESSION_SORT_OPTIONS.map((option) => (
          <MenuItem
            key={option}
            selected={option === sessionSort}
            tone={option === sessionSort ? "emphasis" : undefined}
            onSelected={() => {
              if (option !== sessionSort) {
                setSessionSort(option);
                setOffset(0);
              }
            }}
          >
            {option === sessionSort ? `✓ ${t(sessionSortLabelKey(option))}` : t(sessionSortLabelKey(option))}
          </MenuItem>
        ))}
      </Menu>,
      target ?? (typeof window !== "undefined" ? window : (globalThis as unknown as EventTarget)),
    );
  };

  const showChrome = available && Boolean(gameId);

  const handleTriggerNavigation = showChrome
    ? (event: GamepadEvent) => {
      if (dailyLoading) return;
      if (event.detail.button === GamepadButton.TRIGGER_LEFT && Boolean(daily?.hasPrev)) {
        event.preventDefault();
        changeYear(-1);
      } else if (event.detail.button === GamepadButton.TRIGGER_RIGHT && Boolean(daily?.hasNext)) {
        event.preventDefault();
        changeYear(1);
      }
    }
    : undefined;

  const shortMonthLabel = (month: number) => formatDate(new Date(year, month, 1), { month: "short" });
  const fullMonthLabel = (month: number) => formatDate(new Date(year, month, 1), { month: "long" });
  const monthYearLabel = (month: number) => formatDate(new Date(year, month, 1), { month: "short", year: "numeric" });

  const detailMonth = focusedMonth ?? selectedMonth ?? peakMonth;
  const detailMonthSummary = detailMonth !== null
    ? monthTotals[detailMonth]! > 0
      ? `${t("playtimeScreens.monthSummary", {
        month: monthYearLabel(detailMonth),
        duration: formatPlaytimeDuration(monthTotals[detailMonth]!, displayTime),
      })} · ${t("playtimeSetup.sessionCount", {
        count: monthSessionCounts[detailMonth]!,
        value: formatNumber(monthSessionCounts[detailMonth]!),
      })}`
      : t("playtimeScreens.monthSummaryEmpty", { month: monthYearLabel(detailMonth) })
    : "";

  const subtitleParts = [
    game?.lastSession?.date
      ? t("playtimeScreens.lastPlayedMeta", { date: formatPlaytimeDate(game.lastSession.date) })
      : "",
    firstSessionDate
      ? t("playtimeScreens.firstRecordedMeta", { date: formatPlaytimeDate(firstSessionDate) })
      : "",
  ].filter(Boolean);

  // Keep the loaded year's bounds while the next year loads, so the pressed button keeps focus.
  const hasPreviousYear = Boolean(daily?.hasPrev);
  const hasNextYear = Boolean(daily?.hasNext);
  const initialPending = !hasLoaded && (loading || dailyLoading || totalLoading);
  const hasError = Boolean(overallError || dailyError || sessionsError);
  const totalSessionBadge = sessions?.total ?? displayedSessions.length;
  const activeScopeSub = `${formatPlaytimeDuration(game?.totalTime ?? 0, displayTime)} · ${t("playtimeSetup.sessionCount", {
    count: game?.totalSessions ?? yearSessionCount,
    value: formatNumber(game?.totalSessions ?? yearSessionCount),
  })}`;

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
  } else if (!gameId) {
    content = (
      <PlayTimeEmptyFocus>
        <PlayTimeMessage error>{t("playtimeScreens.missingGameId")}</PlayTimeMessage>
      </PlayTimeEmptyFocus>
    );
  } else {
    topBar = (
      <>
        <style>{playtimeReportsCss}</style>
        <div className={`${playtimeReportsClass}__header`}>
          <div className={`${playtimeReportsClass}__header-inner`}>
            <Focusable flow-children="row" className={`${playtimeReportsClass}__activity-header-row`}>
              <div className={`${playtimeReportsClass}__activity-identity`}>
                <div className={`${playtimeReportsClass}__activity-mini-cover`} aria-hidden="true">
                  <PlayTimeCover
                    gameId={gameId}
                    title={gameName}
                    coverUrls={miniCoverUrls}
                    onCoverMissing={requestMissingCover}
                  />
                </div>

                <div className={`${playtimeReportsClass}__activity-title-block`}>
                  <div className={`${playtimeReportsClass}__activity-title-row`}>
                    <span className={`${playtimeReportsClass}__activity-title`}>{gameName}</span>
                    <span className={`${playtimeReportsClass}__activity-badge ${source === "steam" ? `${playtimeReportsClass}__activity-badge--accent` : ""}`}>
                      {source === "steam" ? t("playtimeScreens.filterSourceSteam") : t("playtimeScreens.filterSourceNonSteam")}
                    </span>
                    {showDeviceShare ? (
                      <span className={`${playtimeReportsClass}__activity-badge ${playtimeReportsClass}__activity-badge--merged`}>
                        {t("playtimeScreens.multiDeviceBadge", { value: formatNumber(deviceSegments.length) })}
                      </span>
                    ) : null}
                  </div>
                  {subtitleParts.length > 0 ? (
                    <span className={`${playtimeReportsClass}__activity-subtitle`}>
                      {subtitleParts.join(" · ")}
                    </span>
                  ) : null}
                </div>
              </div>

              <Focusable flow-children="row" className={`${playtimeReportsClass}__period-nav`}>
                {hasPreviousYear ? (
                  <Focusable
                    data-activity-year="prev"
                    className={`${playtimeReportsClass}__period-btn`}
                    noFocusRing
                    onActivate={() => changeYear(-1)}
                    onClick={() => changeYear(-1)}
                    onOKActionDescription={t("playtimeScreens.previous")}
                  >
                    <SteamActionGlyph button={SteamActionButton.LeftTrigger} className={`${playtimeReportsClass}__period-glyph`} />
                    <span>{t("playtimeScreens.previous")}</span>
                  </Focusable>
                ) : (
                  <div
                    data-activity-year="prev"
                    aria-disabled="true"
                    className={`${playtimeReportsClass}__period-btn is-disabled`}
                  >
                    <SteamActionGlyph button={SteamActionButton.LeftTrigger} className={`${playtimeReportsClass}__period-glyph`} />
                    <span>{t("playtimeScreens.previous")}</span>
                  </div>
                )}
                <span className={`${playtimeReportsClass}__period-label`}>{String(year)}</span>
                {hasNextYear ? (
                  <Focusable
                    data-activity-year="next"
                    className={`${playtimeReportsClass}__period-btn`}
                    noFocusRing
                    onActivate={() => changeYear(1)}
                    onClick={() => changeYear(1)}
                    onOKActionDescription={t("playtimeScreens.next")}
                  >
                    <span>{t("playtimeScreens.next")}</span>
                    <SteamActionGlyph button={SteamActionButton.RightTrigger} className={`${playtimeReportsClass}__period-glyph`} />
                  </Focusable>
                ) : (
                  <div
                    data-activity-year="next"
                    aria-disabled="true"
                    className={`${playtimeReportsClass}__period-btn is-disabled`}
                  >
                    <span>{t("playtimeScreens.next")}</span>
                    <SteamActionGlyph button={SteamActionButton.RightTrigger} className={`${playtimeReportsClass}__period-glyph`} />
                  </div>
                )}
              </Focusable>
            </Focusable>
          </div>
        </div>
      </>
    );

    content = (
      <div className={`${playtimeReportsClass} ${playtimeReportsClass}__activity-scroll-host`}>
        {/* Subtle blurred hero backdrop masked cleanly above the monthly chart */}
        <div className={`${playtimeReportsClass}__hero-wash`} aria-hidden="true">
          {heroCoverUrl ? (
            <img
              key={`${gameId}-hero-${heroUrlIndex}`}
              className={`${playtimeReportsClass}__hero-wash-img`}
              src={heroCoverUrl}
              alt=""
              decoding="async"
              onError={() => {
                const next = heroUrlIndex + 1;
                setFailedHeroCover({ key: heroCoverKey, index: next });
                if (next >= heroCoverUrls.length) requestMissingCover();
              }}
            />
          ) : (
            <div className={`${playtimeReportsClass}__hero-wash-tint`} style={{ background: fallbackBg }} />
          )}
        </div>

        <Focusable flow-children="column" className={`${playtimeReportsClass}__body ${playtimeReportsClass}__activity-body`}>
          {/* SCOPE PILLS & KPI STRIP (Matches Reports) */}
          <div className={`${playtimeReportsClass}__scope-row`}>
            <Focusable
              flow-children="row"
              className={`${playtimeReportsClass}__scope-pills`}
              navEntryPreferPosition={NavEntryPositionPreferences.PREFERRED_CHILD}
            >
              <Focusable
                data-activity-scope="all"
                className={`${playtimeReportsClass}__scope-pill${snapshot.scope === "all" ? " is-selected" : ""}`}
                noFocusRing
                preferredFocus={snapshot.scope === "all"}
                onGamepadFocus={() => changeScope("all")}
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
                    {snapshot.scope === "all" ? activeScopeSub : t("playtimeScreens.allDevicesHint")}
                  </span>
                </span>
              </Focusable>
              <Focusable
                data-activity-scope="device"
                className={`${playtimeReportsClass}__scope-pill${snapshot.scope === "device" ? " is-selected" : ""}`}
                noFocusRing
                preferredFocus={snapshot.scope === "device"}
                onGamepadFocus={() => changeScope("device")}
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
                    {snapshot.scope === "device" ? activeScopeSub : t("playtimeScreens.thisDeviceHint")}
                  </span>
                </span>
              </Focusable>
            </Focusable>

            <div className={`${playtimeReportsClass}__kpi-strip`}>
              <div className={`${playtimeReportsClass}__kpi`}>
                <span className={`${playtimeReportsClass}__kpi-value`}>
                  {formatPlaytimeDuration(yearTotal, displayTime)}
                </span>
                <span className={`${playtimeReportsClass}__kpi-label`}>
                  {t("playtimeScreens.yearTotal", { year: String(year) })}
                </span>
              </div>
              <div className={`${playtimeReportsClass}__kpi`}>
                <span className={`${playtimeReportsClass}__kpi-value`}>
                  {formatPlaytimeDuration(game?.totalTime ?? 0, displayTime)}
                </span>
                <span className={`${playtimeReportsClass}__kpi-label`}>
                  {t("playtimeScreens.allTime")}
                </span>
              </div>
              <div className={`${playtimeReportsClass}__kpi`}>
                <span className={`${playtimeReportsClass}__kpi-value`}>
                  {formatNumber(yearSessionCount)}
                </span>
                <span className={`${playtimeReportsClass}__kpi-label`}>
                  {t("playtimeScreens.sessions")}
                </span>
              </div>
              <div className={`${playtimeReportsClass}__kpi`}>
                <span className={`${playtimeReportsClass}__kpi-value`}>
                  {formatPlaytimeDuration(avgSessionSeconds, displayTime)}
                </span>
                <span className={`${playtimeReportsClass}__kpi-label`}>
                  {t("playtimeScreens.avgSessionLabel")}
                </span>
              </div>
            </div>
          </div>

          {initialPending ? (
            <PlayTimeLoadingState />
          ) : hasError ? (
            <>
              {overallError ? (
                <Field label={t("playtimeScreens.gameActivity")} focusable={false} childrenLayout="below">
                  <PlayTimeMessage error>{overallError}</PlayTimeMessage>
                </Field>
              ) : null}
              {dailyError ? (
                <Field label={t("playtimeScreens.monthlyActivity")} focusable={false} childrenLayout="below">
                  <PlayTimeMessage error>{dailyError}</PlayTimeMessage>
                </Field>
              ) : null}
              {sessionsError ? (
                <Field label={t("playtimeScreens.sessions")} focusable={false} childrenLayout="below">
                  <PlayTimeMessage error>{sessionsError}</PlayTimeMessage>
                </Field>
              ) : null}
            </>
          ) : (
            <>
              {/* SEGMENTED SHARE BAR: Playtime by Device (multi-device All) or Weekday vs. Weekend */}
              {shareSegments.length > 0 && shareTotal > 0 ? (
                <div className={`${playtimeReportsClass}__usage-block`}>
                  <div className={`${playtimeReportsClass}__usage-eyebrow`}>
                    <span>
                      {showDeviceShare ? t("playtimeScreens.playtimeByDevice") : t("playtimeScreens.weekdayVsWeekend")} · {year}
                    </span>
                    {effectiveLongestSeconds > 0 ? (
                      <span>
                        {t("playtimeScreens.longestSession", {
                          value: formatPlaytimeDuration(effectiveLongestSeconds, displayTime),
                        })}
                      </span>
                    ) : null}
                  </div>
                  <div className={`${playtimeReportsClass}__usage-track`} aria-hidden="true">
                    {shareSegments.map((segment) => (
                      <div
                        key={segment.id}
                        className={`${playtimeReportsClass}__usage-seg`}
                        style={{
                          width: `${Math.max(1.5, (segment.seconds / shareTotal) * 100)}%`,
                          background: segment.color,
                        }}
                      />
                    ))}
                  </div>
                  <div className={`${playtimeReportsClass}__usage-legend`}>
                    {shareSegments.map((segment) => {
                      const pct = Math.max(1, Math.round((segment.seconds / shareTotal) * 100));
                      return (
                        <span key={segment.id} className={`${playtimeReportsClass}__usage-item`}>
                          <span className={`${playtimeReportsClass}__usage-dot`} style={{ background: segment.color }} />
                          <span className={`${playtimeReportsClass}__usage-name`}>{segment.name}</span>
                          <span className={`${playtimeReportsClass}__usage-num`}>
                            {formatPlaytimeDuration(segment.seconds, displayTime)} ({formatNumber(pct)}%)
                          </span>
                        </span>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {/* INTERACTIVE 12-MONTH ACTIVITY BAR CHART */}
              <div className={`${playtimeReportsClass}__daily-card`}>
                <div className={`${playtimeReportsClass}__daily-header`}>
                  <span>{t("playtimeScreens.monthlyActivity")} · {year}</span>
                  {detailMonthSummary ? (
                    <span className={`${playtimeReportsClass}__daily-detail`}>{detailMonthSummary}</span>
                  ) : null}
                </div>
                <Focusable flow-children="row" className={`${playtimeReportsClass}__month-bars`}>
                  {monthTotals.map((seconds, month) => {
                    const heightPercent = seconds > 0 && maxMonthSeconds > 0
                      ? Math.max(12, Math.round((seconds / maxMonthSeconds) * 100))
                      : 0;
                    const isFiltered = selectedMonth === month;
                    const isPreview = detailMonth === month && !isFiltered;
                    const monthSegments = monthDeviceSegments[month] ?? [];
                    return (
                      <Focusable
                        key={month}
                        data-activity-month={month}
                        aria-label={seconds > 0
                          ? t("playtimeScreens.monthSummary", {
                            month: monthYearLabel(month),
                            duration: formatPlaytimeDuration(seconds, displayTime),
                          })
                          : t("playtimeScreens.monthSummaryEmpty", { month: monthYearLabel(month) })}
                        className={`${playtimeReportsClass}__daily-col${isFiltered ? " is-month-filter" : ""}${isPreview ? " is-selected" : ""}`}
                        noFocusRing
                        onGamepadFocus={() => setFocusedMonth(month)}
                        onMouseEnter={() => setFocusedMonth(month)}
                        onActivate={() => toggleMonthFilter(month)}
                        onClick={() => toggleMonthFilter(month)}
                        onOKActionDescription={isFiltered
                          ? t("playtimeScreens.clearMonthFilter")
                          : t("playtimeScreens.filterMonthActionHint")}
                      >
                        <div className={`${playtimeReportsClass}__daily-track`} aria-hidden="true">
                          {monthSegments.length > 0 ? (
                            <div
                              className={`${playtimeReportsClass}__daily-stack`}
                              data-activity-month-stack={month}
                              data-activity-month-total={seconds}
                              style={{ height: `${heightPercent}%` }}
                            >
                              {monthSegments.map((segment) => (
                                <div
                                  key={segment.deviceId}
                                  className={`${playtimeReportsClass}__daily-seg`}
                                  data-activity-month-device={segment.deviceId}
                                  data-activity-month-seconds={segment.seconds}
                                  style={{ height: `${segment.percent}%`, background: segment.color }}
                                />
                              ))}
                            </div>
                          ) : (
                            <div
                              className={`${playtimeReportsClass}__daily-fill${seconds <= 0 ? " is-zero" : ""}`}
                              style={{ height: seconds > 0 ? `${heightPercent}%` : "2px" }}
                            />
                          )}
                        </div>
                        <span className={`${playtimeReportsClass}__daily-label`}>{shortMonthLabel(month)}</span>
                      </Focusable>
                    );
                  })}
                </Focusable>
              </div>

              {/* STEAMOS STORAGE SESSIONS LIST HEADER & ROWS */}
              <Focusable flow-children="column">
                <div className={`${playtimeReportsClass}__list-header`}>
                  <span className={`${playtimeReportsClass}__list-title`}>{t("playtimeScreens.sessions")}</span>
                  <span className={`${playtimeReportsClass}__list-count`}>{formatNumber(totalSessionBadge)}</span>
                  <div className={`${playtimeReportsClass}__list-rule`} aria-hidden="true" />
                  <Focusable flow-children="row" className={`${playtimeReportsClass}__list-controls`}>
                    {selectedMonth !== null ? (
                      <FocusableButton
                        data-activity-action="clear-month"
                        className={`${playtimeReportsClass}__filter-chip`}
                        onClick={() => {
                          setSelectedMonth(null);
                          setOffset(0);
                        }}
                        onOKActionDescription={t("playtimeScreens.clearMonthFilter")}
                      >
                        <span>{fullMonthLabel(selectedMonth)}</span>
                        <span aria-hidden="true">✕</span>
                      </FocusableButton>
                    ) : null}
                    <FocusableButton
                      data-activity-action="sort"
                      className={`${playtimeReportsClass}__header-btn`}
                      onClick={(event) => openSessionSortMenu(event.currentTarget)}
                      onOKActionDescription={t("playtimeScreens.sortActionHint")}
                    >
                      {sortArrowIcon}
                      <span>{t(sessionSortLabelKey(sessionSort))}</span>
                    </FocusableButton>
                  </Focusable>
                </div>

                {displayedSessions.length > 0 ? (
                  <Focusable flow-children="column" className={`${playtimeReportsClass}__session-list`}>
                    {displayedSessions.map((session, index) => {
                      const start = new Date(session.date);
                      const end = new Date(start.getTime() + session.duration * 1000);
                      const validDates = Number.isFinite(start.getTime()) && Number.isFinite(end.getTime());
                      const dow = validDates ? start.getDay() : -1;
                      const isWeekend = dow === 0 || dow === 6;
                      const isNegative = session.duration < 0;
                      const absDuration = Math.abs(session.duration);
                      const barWidth = `${Math.min(100, Math.max(4, Math.round((absDuration / maxRowDuration) * 100)))}%`;
                      const sharePct = !isNegative && yearTotal > 0 && session.duration > 0
                        ? Math.max(1, Math.round((session.duration / yearTotal) * 100))
                        : 0;
                      const deviceLabel = !session.deviceId
                        ? ""
                        : deviceNameById.get(session.deviceId)
                          ?? (resolvedLocalDeviceId && session.deviceId === resolvedLocalDeviceId
                            ? t("playtimeScreens.thisDevice")
                            : t("playtimeScreens.otherDevice"));
                      const dotColor = isNegative
                        ? "#e67e22"
                        : (session.deviceId ? deviceColorById.get(session.deviceId) : undefined) ?? WEEKDAY_COLOR;
                      const durationText = isNegative
                        ? `−${formatPlaytimeDuration(absDuration, displayTime)}`
                        : formatPlaytimeDuration(session.duration, displayTime);
                      const sessionLabel = validDates
                        ? isNegative
                          ? formatDateTime(start)
                          : `${formatDateTime(start)} – ${isSameLocalDay(start, end) ? formatTime(end) : formatDateTime(end)}`
                        : session.date;
                      const tileMonth = validDates ? formatDate(start, { month: "short" }) : "—";
                      const tileDay = validDates ? String(start.getDate()) : "—";
                      const weekdayText = validDates ? formatDate(start, { weekday: "short" }) : "";

                      return (
                        <Focusable
                          key={session.sessionId ?? `${session.date}-${session.duration}-${session.deviceId ?? ""}-${index}`}
                          data-activity-session-row={index === 0 ? "first" : "item"}
                          data-activity-session-id={session.sessionId ?? undefined}
                          className={`${playtimeReportsClass}__session-row`}
                          noFocusRing
                          onActivate={() => openSessionActions(session)}
                          onClick={() => openSessionActions(session)}
                          onOKActionDescription={session.sessionId
                            ? (session.migrated === "manually-changed" ? t("playtimeScreens.deleteAction") : t("playtimeScreens.editAction"))
                            : undefined}
                        >
                          <div className={`${playtimeReportsClass}__date-tile${isWeekend ? " is-weekend" : ""}`} aria-hidden="true">
                            <span className={`${playtimeReportsClass}__date-tile-month`}>{tileMonth}</span>
                            <span className={`${playtimeReportsClass}__date-tile-day`}>{tileDay}</span>
                          </div>

                          <div className={`${playtimeReportsClass}__session-main`}>
                            <div className={`${playtimeReportsClass}__session-top`}>
                              <span className={`${playtimeReportsClass}__session-range`}>{sessionLabel}</span>
                              {weekdayText ? (
                                <span className={`${playtimeReportsClass}__session-weekday`}>{weekdayText}</span>
                              ) : null}
                            </div>
                            <div className={`${playtimeReportsClass}__session-meta`}>
                              {deviceLabel ? (
                                <span className={`${playtimeReportsClass}__meta-item`}>
                                  <span className={`${playtimeReportsClass}__session-dot`} style={{ background: dotColor }} />
                                  {deviceLabel}
                                </span>
                              ) : null}
                              {session.migrated === "manually-changed" ? (
                                <span className={`${playtimeReportsClass}__tag-manual`}>
                                  {t("playtimeScreens.manual")}
                                </span>
                              ) : null}
                            </div>
                            <div className={`${playtimeReportsClass}__session-bar-track`} aria-hidden="true">
                              <div
                                className={`${playtimeReportsClass}__session-bar-fill${isNegative ? " is-negative" : isWeekend ? " is-weekend" : ""}`}
                                style={{ width: barWidth }}
                              />
                            </div>
                          </div>

                          <div className={`${playtimeReportsClass}__session-right`}>
                            <span className={`${playtimeReportsClass}__session-duration${isNegative ? " is-negative" : ""}`}>
                              {durationText}
                            </span>
                            {sharePct > 0 ? (
                              <span className={`${playtimeReportsClass}__session-share`}>
                                {t("playtimeScreens.yearShare", { value: formatNumber(sharePct) })}
                              </span>
                            ) : null}
                          </div>
                        </Focusable>
                      );
                    })}
                  </Focusable>
                ) : (
                  <PlayTimeMessage>
                    <span>
                      {selectedMonth !== null
                        ? t("playtimeScreens.noMonthSessions", { month: fullMonthLabel(selectedMonth) })
                        : t("playtimeScreens.noSessions")}
                    </span>
                    {selectedMonth !== null ? (
                      <DialogButton
                        className={`${playtimeReportsClass}__action-btn`}
                        onClick={() => {
                          setSelectedMonth(null);
                          setOffset(0);
                        }}
                      >
                        {t("playtimeScreens.clearMonthFilter")}
                      </DialogButton>
                    ) : null}
                  </PlayTimeMessage>
                )}

                {sessions && (displayedSessions.length > 0 || sessions.hasPrev || sessions.hasNext) ? (
                  <div style={{ marginTop: 12 }}>
                    <PeriodPager
                      label={displayedSessions.length
                        ? sessions.total !== undefined
                          ? `${formatNumber(sessions.offset + 1)}–${formatNumber(sessions.offset + displayedSessions.length)} / ${formatNumber(sessions.total)}`
                          : `${formatNumber(sessions.offset + 1)}–${formatNumber(sessions.offset + displayedSessions.length)}`
                        : formatNumber(0)}
                      hasPrevious={!loading && Boolean(sessions.hasPrev)}
                      hasNext={!loading && Boolean(sessions.hasNext)}
                      onPrevious={() => {
                        pendingPageScrollResetRef.current = true;
                        setOffset((value) => Math.max(0, value - SESSION_LIMIT));
                      }}
                      onNext={() => {
                        pendingPageScrollResetRef.current = true;
                        setOffset((value) => value + SESSION_LIMIT);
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
      title={t("playtimeScreens.gameActivity")}
      hideHeader={showChrome}
      topBar={topBar}
      shellRef={shellRef}
      onButtonDown={handleTriggerNavigation}
      onSecondaryButton={showChrome ? () => openSessionSortMenu() : undefined}
      onSecondaryActionDescription={showChrome ? t("playtimeScreens.sortActionHint") : undefined}
      onMenuButton={showChrome ? () => setRefreshCount((count) => count + 1) : undefined}
      onMenuActionDescription={showChrome ? t("playtimeScreens.refreshActionHint") : undefined}
    >
      {content}
    </PlayTimePageShell>
  );
}
