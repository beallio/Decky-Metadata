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
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import {
  allTimeSummary,
  dailyStatisticsForPeriod,
  gameSessions,
  perGameOverallStatistics,
  syncStatus as fetchSyncStatus,
} from "../api";
import {
  fetchAndCachePlayTimeCovers,
  getPlayTimeCoverCacheSnapshot,
  subscribePlayTimeCoverCache,
  syncPlayTimeCoverCacheUser,
} from "../coverCache";
import type {
  DailyStatistics,
  GameSessionSort,
  GameSessionsPage,
  PlaytimeOverallStats,
  PlaytimeScope,
  PlaytimeSession,
  PlaytimeSyncStatus,
} from "../api";
import { playtimeController } from "../controller";
import { deviceDisplayName } from "../deviceNames";
import { resolveAccentPalette } from "../../finished/colors";
import { finishedBadgeController } from "../../finished/controller";
import { formatPlaytimeDate, formatPlaytimeDuration } from "../formatters";
import { playtimeDayRoute, playtimeGameRoute } from "../routes";
import { featureConflictNotice } from "../../pluginConflicts";
import { formatDate, formatDateTime, formatNumber, formatTime, translateBackendError, useT } from "../../i18n";
import { nativeFocusedElement, takeNativeFocus } from "../../steam/nativeFocus";
import { SteamActionButton, SteamActionGlyph } from "../../steam/steamGlyph";
import { TriggerPeriodNav } from "../components/TriggerPeriodNav";
import { createReturnStateStore } from "../components/returnState";
import { reportLabel, reportRange } from "./ReportsPage";
import { FocusableButton } from "../../styles";
import { PeriodPager } from "../components/PeriodPager";
import {
  classifyGameSource,
  fallbackTileGradient,
  PlayTimeCover,
  renderFinishedGlyph,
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

type ActivityView = "yearly" | "monthly" | "weekly";
const ACTIVITY_VIEWS: readonly ActivityView[] = ["yearly", "monthly", "weekly"];
// Opening a day's report and pressing B comes back to the same view and period.
const activityReturnStore = createReturnStateStore<{ gameId: string; view: ActivityView; periodOffset: number }>();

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

const resolveNativeGameName = (gameId: string): string | null => {
  if (!/^\d+$/.test(gameId)) return null;
  const numericId = Number(gameId);
  if (!Number.isSafeInteger(numericId) || numericId <= 0) return null;
  try {
    const appStore = (globalThis as {
      appStore?: {
        GetAppOverviewByAppID?: (appId: number) => {
          display_name?: string;
          localized_name?: string;
          name?: string;
        } | null | undefined;
      };
    }).appStore;
    const overview = appStore?.GetAppOverviewByAppID?.(numericId);
    const title = overview?.display_name || overview?.localized_name || overview?.name;
    return typeof title === "string" && title.trim() ? title.trim() : null;
  } catch {
    return null;
  }
};

export type GameActivityPageProps = { gameId: string };
type OverallEntry = { key: string; items: PlaytimeOverallStats[]; firstSessions: Record<string, string> };

export function GameActivityPage({ gameId }: GameActivityPageProps): JSX.Element {
  const t = useT();
  const snapshot = useSyncExternalStore(playtimeController.subscribe, playtimeController.getSnapshot);
  syncPlayTimeCoverCacheUser(snapshot.currentUser);
  const resolvedCovers = useSyncExternalStore(subscribePlayTimeCoverCache, getPlayTimeCoverCacheSnapshot);
  const finishedSnapshot = useSyncExternalStore(
    (listener) => finishedBadgeController.subscribe(listener),
    () => finishedBadgeController.getSnapshot(),
  );
  useSyncExternalStore(
    (listener) => finishedBadgeController.subscribeFinishedState(listener),
    () => finishedBadgeController.getFinishedRevision(),
  );
  const showOwned = useOwnedModals();
  const setupSnapshot = useSyncExternalStore(playtimeSetupStore.subscribe, playtimeSetupStore.getSnapshot);
  const [localDeviceId, setLocalDeviceId] = useState<string>(setupSnapshot.syncStatus?.device_id ?? "");
  const [localSyncStatus, setLocalSyncStatus] = useState<PlaytimeSyncStatus | null>(null);
  const [initialReturn] = useState(() => {
    const saved = activityReturnStore.consume(playtimeGameRoute(gameId));
    return saved?.gameId === gameId ? saved : null;
  });
  const [view, setView] = useState<ActivityView>(() => initialReturn?.view ?? "yearly");
  const [periodOffset, setPeriodOffset] = useState(() => initialReturn?.periodOffset ?? 0);
  // Yearly only: A on a month filters the session list to that month.
  const [selectedMonth, setSelectedMonth] = useState<number | null>(null);
  const [focusedBucket, setFocusedBucket] = useState<number | null>(null);
  const [sessionSort, setSessionSort] = useState<GameSessionSort>("newest");
  const [offset, setOffset] = useState(0);
  const [refreshCount, setRefreshCount] = useState(0);
  // Each payload records the account and scope it was loaded for, so a scope switch never shows the other scope's values.
  const [dailyState, setDaily] = useState<{ key: string; period: DailyStatistics } | null>(null);
  const [sessionsState, setSessions] = useState<{ key: string; page: GameSessionsPage } | null>(null);
  const [overall, setOverall] = useState<OverallEntry | null>(null);
  const [togglingFinished, setTogglingFinished] = useState(false);
  const [loading, setLoading] = useState(true);
  const [dailyLoading, setDailyLoading] = useState(true);
  const [overallError, setOverallError] = useState("");
  const [dailyError, setDailyError] = useState("");
  const [sessionsError, setSessionsError] = useState("");
  const shellRef = useRef<HTMLDivElement | null>(null);
  const pendingPageScrollResetRef = useRef(false);
  const dailyCacheRef = useRef<Map<string, DailyStatistics>>(new Map());
  const sessionsCacheRef = useRef<Map<string, GameSessionsPage>>(new Map());
  const overallCacheRef = useRef<Map<string, OverallEntry>>(new Map());
  const requestedCoverRef = useRef<string>("");
  const shownGameIdRef = useRef(gameId);
  // L1/R1 can fire twice before a re-render; read the latest view, not the render's closure.
  const activeViewRef = useRef<ActivityView>(view);
  activeViewRef.current = view;

  const available = snapshot.settingsLoaded && snapshot.settings.enabled && !snapshot.conflict.pluginName && Boolean(snapshot.currentUser);
  const scopeKey = `${snapshot.currentUser ?? ""}|${snapshot.scope}`;
  useEffect(() => {
    if (!available) return;
    void finishedBadgeController.refreshFromBackend();
  }, [available, snapshot.currentUser]);
  const gameFinished = Boolean(gameId) && finishedBadgeController.isGameFinished(gameId);
  const finishedPalette = resolveAccentPalette(
    finishedSnapshot.settings.accent,
    finishedSnapshot.settings.customAccentColor,
  );
  const finishedBtnStyle = {
    "--dm-pt-fin-accent": finishedPalette.hex,
    "--dm-pt-fin-rgb": finishedPalette.rgb,
    "--dm-pt-fin-fg": finishedPalette.fg,
  } as CSSProperties;
  const year = new Date().getFullYear() + periodOffset;
  const weekStartsOn = snapshot.settings.weekStartsOn;
  const range = useMemo(() => (view === "yearly"
    ? { start: new Date(year, 0, 1), end: new Date(year, 11, 31) }
    : reportRange(view, periodOffset, weekStartsOn)), [view, year, periodOffset, weekStartsOn]);
  const periodLabel = view === "yearly" ? String(year) : reportLabel(view, range);
  // Yearly buckets are months; Monthly and Weekly buckets are days.
  const bucketDates = useMemo(() => {
    if (view === "yearly") return Array.from({ length: 12 }, (_, month) => new Date(year, month, 1));
    const count = Math.round((range.end.getTime() - range.start.getTime()) / 86_400_000) + 1;
    return Array.from({ length: count }, (_, index) => new Date(
      range.start.getFullYear(),
      range.start.getMonth(),
      range.start.getDate() + index,
    ));
  }, [view, year, range]);
  const sessionRange = useMemo(() => (
    view === "yearly" && selectedMonth !== null
      ? { start: new Date(year, selectedMonth, 1), end: new Date(year, selectedMonth + 1, 0) }
      : range
  ), [view, selectedMonth, year, range]);
  const syncStatus = setupSnapshot.syncStatus ?? localSyncStatus;
  const resolvedLocalDeviceId = syncStatus?.device_id || localDeviceId;

  useEffect(() => {
    if (!available || resolvedLocalDeviceId || typeof fetchSyncStatus !== "function") return;
    let cancelled = false;
    void fetchSyncStatus().then((status) => {
      if (cancelled || !status) return;
      setLocalSyncStatus(status);
      if (status.device_id) setLocalDeviceId(status.device_id);
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [available, resolvedLocalDeviceId, snapshot.currentUser]);

  useEffect(() => {
    setOffset(0);
    setSelectedMonth(null);
    setFocusedBucket(null);
  }, [gameId, snapshot.currentUser, snapshot.scope]);

  useEffect(() => {
    // The first run must not overwrite the view restored from a return entry.
    if (shownGameIdRef.current === gameId) return;
    shownGameIdRef.current = gameId;
    setPeriodOffset(0);
    requestedCoverRef.current = "";
  }, [gameId]);

  useEffect(() => {
    if (!available || !gameId) return;
    const cacheKey = `${scopeKey}|${refreshCount}`;
    const cached = overallCacheRef.current.get(cacheKey);
    setOverallError("");
    if (cached) {
      setOverall(cached);
      return;
    }
    let cancelled = false;
    const summaryPromise = typeof allTimeSummary === "function"
      ? allTimeSummary(snapshot.scope).catch(() => null)
      : Promise.resolve(null);
    void Promise.all([perGameOverallStatistics(snapshot.scope), summaryPromise]).then(([items, summary]) => {
      if (cancelled) return;
      const entry = { key: scopeKey, items, firstSessions: summary?.first_sessions ?? {} };
      overallCacheRef.current.set(cacheKey, entry);
      setOverall(entry);
    }).catch((cause: unknown) => {
      if (cancelled) return;
      setOverallError(translateBackendError(cause));
    });
    return () => { cancelled = true; };
  }, [available, gameId, refreshCount, scopeKey]);

  useEffect(() => {
    if (!available || !gameId) {
      setDailyLoading(false);
      return;
    }
    const cacheKey = `${scopeKey}|${gameId}|${dateKey(range.start)}|${dateKey(range.end)}|${refreshCount}`;
    const cached = dailyCacheRef.current.get(cacheKey);
    if (cached) {
      setDaily({ key: scopeKey, period: cached });
      setDailyError("");
      setDailyLoading(false);
      return;
    }
    let cancelled = false;
    setDailyLoading(true);
    setDailyError("");
    void dailyStatisticsForPeriod(
      { start_date: dateKey(range.start), end_date: dateKey(range.end), game_id: gameId },
      snapshot.scope,
    ).then((period) => {
      if (cancelled) return;
      dailyCacheRef.current.set(cacheKey, period);
      setDaily({ key: scopeKey, period });
      setDailyLoading(false);
    }).catch((cause: unknown) => {
      if (cancelled) return;
      setDailyError(translateBackendError(cause));
      setDailyLoading(false);
    });
    return () => { cancelled = true; };
  }, [available, gameId, range, refreshCount, scopeKey]);

  useEffect(() => {
    if (!available || !gameId) {
      setLoading(false);
      return;
    }
    const startText = dateKey(sessionRange.start);
    const endText = dateKey(sessionRange.end);
    const cacheKey = `${scopeKey}|${gameId}|${startText}|${endText}|${sessionSort}|${offset}|${refreshCount}`;
    const cached = sessionsCacheRef.current.get(cacheKey);
    setSessionsError("");
    if (cached) {
      setSessions({ key: scopeKey, page: cached });
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    const request = sessionSort === "newest"
      ? gameSessions(gameId, startText, endText, snapshot.scope, offset, SESSION_LIMIT)
      : gameSessions(gameId, startText, endText, snapshot.scope, offset, SESSION_LIMIT, sessionSort);
    void request.then((page) => {
      if (cancelled) return;
      sessionsCacheRef.current.set(cacheKey, page);
      setSessions({ key: scopeKey, page });
      setLoading(false);
    }).catch((cause: unknown) => {
      if (cancelled) return;
      setSessionsError(translateBackendError(cause));
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [available, gameId, offset, sessionRange, sessionSort, refreshCount, scopeKey]);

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

  const scopedOverall = overall?.key === scopeKey ? overall : null;
  const daily = dailyState?.key === scopeKey ? dailyState.period : null;
  const sessions = sessionsState?.key === scopeKey ? sessionsState.page : null;
  // A linked shortcut opens its group's report: match the game or one of its linked names.
  const matchesGame = (item: PlaytimeOverallStats) => item.game.id === gameId
    || Boolean(item.linkedNames && Object.prototype.hasOwnProperty.call(item.linkedNames, gameId));
  const game = scopedOverall?.items.find(matchesGame);
  const firstSessionDate = scopedOverall?.firstSessions[game?.game.id ?? gameId] ?? null;
  // The name does not depend on scope, so keep it while the other scope loads.
  const nameGame = game ?? overall?.items.find(matchesGame);
  const savedName = nameGame?.game.id === gameId ? nameGame.game.name : nameGame?.linkedNames?.[gameId];
  const gameName = savedName || resolveNativeGameName(gameId) || nameGame?.game.name || gameId;
  const source = classifyGameSource(gameId);
  const fallbackBg = fallbackTileGradient(`${gameId}:${gameName}`);
  const resolvedCoverUrl = resolvedCovers[gameId];

  const miniCoverUrls = resolveLandscapeCoverUrls(gameId, resolvedCoverUrl ? [resolvedCoverUrl] : undefined);

  const heroCoverUrls = resolveHeroCoverUrls(gameId, resolvedCoverUrl ? [resolvedCoverUrl] : undefined);
  const heroCoverKey = `${gameId}\0${heroCoverUrls.join("\0")}`;
  const [failedHeroCover, setFailedHeroCover] = useState<{ key: string; index: number }>({ key: heroCoverKey, index: 0 });
  const heroUrlIndex = failedHeroCover.key === heroCoverKey ? failedHeroCover.index : 0;
  const heroCoverUrl = heroCoverUrls[heroUrlIndex];

  useEffect(() => {
    if (!available || !gameId || resolvedCoverUrl) return;
    if (resolveLandscapeCoverUrls(gameId).length > 0) return;
    const requestKey = `${gameId}\0${gameName}`;
    if (requestedCoverRef.current === requestKey) return;
    requestedCoverRef.current = requestKey;
    void fetchAndCachePlayTimeCovers([{ game_id: gameId, name: gameName, allow_online: true }]).catch(() => undefined);
  }, [available, gameId, gameName, resolvedCoverUrl]);

  const requestMissingCover = () => {
    if (!available || !gameId || resolvedCoverUrl) return;
    const requestKey = `${gameId}\0${gameName}`;
    if (requestedCoverRef.current === requestKey) return;
    requestedCoverRef.current = requestKey;
    void fetchAndCachePlayTimeCovers([{ game_id: gameId, name: gameName, allow_online: true }]).catch(() => undefined);
  };

  const {
    bucketTotals,
    bucketSessionCounts,
    periodTotal,
    periodSessionCount,
    weekdaySeconds,
    weekendSeconds,
    longestSessionSeconds,
    dailyDeviceTotals,
    bucketDeviceTotals,
  } = useMemo(() => {
    const bucketCount = bucketDates.length;
    const dayBuckets = new Map(bucketDates.map((date, index) => [dateKey(date), index]));
    const totals = Array.from({ length: bucketCount }, () => 0);
    const counts = Array.from({ length: bucketCount }, () => 0);
    let weekday = 0;
    let weekend = 0;
    let longest = 0;
    const byDevice = new Map<string, number>();
    const byMonthDevice = Array.from({ length: bucketCount }, () => new Map<string, number>());

    for (const day of daily?.data ?? []) {
      const month = view === "yearly" ? Number(day.date.slice(5, 7)) - 1 : dayBuckets.get(day.date) ?? -1;
      if (month >= 0 && month < bucketCount) {
        totals[month] += day.total;
      }
      const dow = parseCalendarDate(day.date).getDay();
      if (dow === 0 || dow === 6) {
        weekend += day.total;
      } else {
        weekday += day.total;
      }
      for (const entry of day.games) {
        if (month >= 0 && month < bucketCount) {
          counts[month] += entry.sessions.length;
        }
        for (const item of entry.sessions) {
          if (item.duration > longest) longest = item.duration;
          if (item.deviceId && item.duration > 0) {
            byDevice.set(item.deviceId, (byDevice.get(item.deviceId) ?? 0) + item.duration);
            if (month >= 0 && month < bucketCount) {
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
      bucketTotals: totals,
      bucketSessionCounts: counts,
      periodTotal: totalSum,
      periodSessionCount: sessionSum,
      weekdaySeconds: weekday,
      weekendSeconds: weekend,
      longestSessionSeconds: longest,
      dailyDeviceTotals: byDevice,
      bucketDeviceTotals: byMonthDevice,
    };
  }, [daily, view, bucketDates]);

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
      const fallback = isLocal
        ? t("playtimeScreens.thisDevice")
        : remoteCount > 1
          ? t("playtimeScreens.otherDeviceNumbered", { number: remoteNumber })
          : t("playtimeScreens.otherDevice");
      return {
        id: deviceId,
        name: deviceDisplayName(syncStatus, deviceId, resolvedLocalDeviceId, t, fallback),
        seconds,
        color: PLAYTIME_USAGE_PALETTE[index % PLAYTIME_USAGE_PALETTE.length]!,
      };
    });
  }, [effectiveDeviceTotals, resolvedLocalDeviceId, syncStatus, t]);

  const deviceColorById = useMemo(
    () => new Map(deviceSegments.map((segment) => [segment.id, segment.color])),
    [deviceSegments],
  );
  const deviceNameById = useMemo(
    () => new Map(deviceSegments.map((segment) => [segment.id, segment.name])),
    [deviceSegments],
  );

  // Bars with device attribution stack local/remote contributions; unattributed time keeps the bar total intact.
  const bucketDeviceSegments = useMemo(() => bucketDeviceTotals.map((byDevice, bucket) => {
    const total = bucketTotals[bucket] ?? 0;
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
  }), [deviceColorById, deviceSegments, bucketDeviceTotals, bucketTotals]);

  const maxBucketSeconds = Math.max(0, ...bucketTotals);
  // Until focus picks a bar, show the latest one with playtime, as Reports does.
  const latestActiveBucket = bucketTotals.reduce<number | null>((latest, seconds, index) => (seconds > 0 ? index : latest), null);

  const effectiveLongestSeconds = useMemo(() => {
    if (longestSessionSeconds > 0) return longestSessionSeconds;
    return rawSessionRows.reduce((best, item) => (item.duration > best ? item.duration : best), 0);
  }, [longestSessionSeconds, rawSessionRows]);

  const maxRowDuration = useMemo(
    () => Math.max(1, ...displayedSessions.map((item) => Math.abs(item.duration))),
    [displayedSessions],
  );

  const displayTime = snapshot.settings.displayTime;
  const avgSessionSeconds = periodSessionCount > 0 ? Math.round(periodTotal / periodSessionCount) : 0;
  const showDeviceShare = snapshot.scope === "all" && deviceSegments.length > 1;
  const shareSegments = useMemo(() => {
    if (periodTotal <= 0) return [];
    if (showDeviceShare) return deviceSegments;
    const segments: Array<{ id: string; name: string; seconds: number; color: string }> = [];
    if (weekdaySeconds > 0) {
      segments.push({ id: "weekdays", name: t("playtimeScreens.weekdays"), seconds: weekdaySeconds, color: WEEKDAY_COLOR });
    }
    if (weekendSeconds > 0) {
      segments.push({ id: "weekends", name: t("playtimeScreens.weekends"), seconds: weekendSeconds, color: WEEKEND_COLOR });
    }
    return segments;
  }, [periodTotal, showDeviceShare, deviceSegments, weekdaySeconds, weekendSeconds, t]);

  const shareTotal = shareSegments.reduce((sum, segment) => sum + segment.seconds, 0);

  const stepPeriod = (delta: number) => {
    if (dailyLoading) return;
    setPeriodOffset((value) => value + delta);
    setSelectedMonth(null);
    setFocusedBucket(null);
    setOffset(0);
  };

  const changeView = (next: ActivityView) => {
    if (next === activeViewRef.current) return;
    activeViewRef.current = next;
    setView(next);
    setPeriodOffset(0);
    setSelectedMonth(null);
    setFocusedBucket(null);
    setOffset(0);
  };

  const cycleView = (delta: number) => {
    const index = ACTIVITY_VIEWS.indexOf(activeViewRef.current);
    const next = ACTIVITY_VIEWS[(index + delta + ACTIVITY_VIEWS.length) % ACTIVITY_VIEWS.length]!;
    // A focused view tab follows L1/R1, as on Reports.
    const root = shellRef.current;
    const focused = nativeFocusedElement();
    if (root && typeof root.querySelector === "function" && focused && root.contains(focused) && focused.closest?.("[data-activity-view]")) {
      const nextTab = root.querySelector<HTMLElement>(`[data-activity-view="${next}"]`);
      if (nextTab) takeNativeFocus(nextTab);
    }
    changeView(next);
  };

  const openDay = (date: Date) => {
    activityReturnStore.remember(playtimeGameRoute(gameId), { gameId, view, periodOffset });
    Navigation.Navigate(playtimeDayRoute(dateKey(date)));
  };

  const changeScope = (nextScope: PlaytimeScope) => {
    if (nextScope === snapshot.scope) return;
    setOffset(0);
    setSelectedMonth(null);
    setFocusedBucket(null);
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

  const handleButtonDown = showChrome
    ? (event: GamepadEvent) => {
      const button = event.detail.button;
      if (button === GamepadButton.BUMPER_LEFT || button === GamepadButton.BUMPER_RIGHT) {
        event.preventDefault();
        event.stopPropagation?.();
        cycleView(button === GamepadButton.BUMPER_LEFT ? -1 : 1);
        return;
      }
      if (dailyLoading) return;
      if (button === GamepadButton.TRIGGER_LEFT && Boolean(daily?.hasPrev)) {
        event.preventDefault();
        stepPeriod(-1);
      } else if (button === GamepadButton.TRIGGER_RIGHT && Boolean(daily?.hasNext)) {
        event.preventDefault();
        stepPeriod(1);
      }
    }
    : undefined;

  const fullMonthLabel = (month: number) => formatDate(new Date(year, month, 1), { month: "long" });
  const bucketShortLabel = (bucket: number) => {
    const date = bucketDates[bucket]!;
    if (view === "yearly") return formatDate(date, { month: "short" });
    return view === "monthly" ? formatNumber(date.getDate()) : formatDate(date, { weekday: "short" });
  };
  const bucketLongLabel = (bucket: number) => (view === "yearly"
    ? formatDate(bucketDates[bucket]!, { month: "short", year: "numeric" })
    : formatDate(bucketDates[bucket]!, { weekday: "short", month: "short", day: "numeric" }));

  const detailBucket = focusedBucket ?? selectedMonth ?? latestActiveBucket;
  const detailSummary = detailBucket !== null && detailBucket < bucketTotals.length
    ? bucketTotals[detailBucket]! > 0
      ? `${t("playtimeScreens.monthSummary", {
        month: bucketLongLabel(detailBucket),
        duration: formatPlaytimeDuration(bucketTotals[detailBucket]!, displayTime),
      })} · ${t("playtimeSetup.sessionCount", {
        count: bucketSessionCounts[detailBucket]!,
        value: formatNumber(bucketSessionCounts[detailBucket]!),
      })}`
      : t("playtimeScreens.monthSummaryEmpty", { month: bucketLongLabel(detailBucket) })
    : "";

  const subtitleParts = [
    game?.lastSession?.date
      ? t("playtimeScreens.lastPlayedMeta", { date: formatPlaytimeDate(game.lastSession.date) })
      : "",
    firstSessionDate
      ? t("playtimeScreens.firstRecordedMeta", { date: formatPlaytimeDate(firstSessionDate) })
      : "",
  ].filter(Boolean);

  // Keep the loaded period's bounds while the next period loads, so the trigger glyphs do not flicker.
  const hasPreviousPeriod = Boolean(daily?.hasPrev);
  const hasNextPeriod = Boolean(daily?.hasNext);
  const hasError = Boolean(overallError || dailyError || sessionsError);
  // All Time totals come from a slower library-wide query; do not hold the per-game chart and sessions behind them.
  const scopePending = !hasError && !(daily && sessions);
  const totalSessionBadge = sessions?.total ?? displayedSessions.length;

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

              <FocusableButton
                data-activity-action="toggle-finished"
                className={`${playtimeReportsClass}__activity-fin-btn${gameFinished ? " is-finished" : ""}`}
                style={finishedBtnStyle}
                disabled={togglingFinished}
                onClick={() => {
                  if (togglingFinished) return;
                  setTogglingFinished(true);
                  void finishedBadgeController
                    .toggleGameFinished(gameId, gameName)
                    .finally(() => setTogglingFinished(false));
                }}
                onOKActionDescription={gameFinished
                  ? t("contextMenu.unmarkFinished")
                  : t("contextMenu.markFinished")}
              >
                {gameFinished ? (
                  renderFinishedGlyph(
                    finishedSnapshot.settings.icon === "none" ? "check" : finishedSnapshot.settings.icon,
                  )
                ) : (
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true">
                    <path d="M12 5v14M5 12h14" />
                  </svg>
                )}
                <span>
                  {gameFinished ? t("finished.coverLabel") : t("contextMenu.markFinished")}
                </span>
              </FocusableButton>
            </Focusable>

            <Focusable
              flow-children="row"
              className={`${playtimeReportsClass}__tabs-bar ${playtimeReportsClass}__activity-tabs-bar`}
              navEntryPreferPosition={NavEntryPositionPreferences.PREFERRED_CHILD}
            >
              <div className={`${playtimeReportsClass}__tabs-cluster`}>
                <span
                  className={`${playtimeReportsClass}__bumper`}
                  aria-label={t("editor.artwork.bumperLeft")}
                  onClick={() => cycleView(-1)}
                >
                  <SteamActionGlyph button={SteamActionButton.LeftBumper} />
                </span>
                <Focusable
                  flow-children="row"
                  className={`${playtimeReportsClass}__tab-list`}
                  navEntryPreferPosition={NavEntryPositionPreferences.PREFERRED_CHILD}
                >
                  {ACTIVITY_VIEWS.map((item) => (
                    <Focusable
                      key={item}
                      data-activity-view={item}
                      className={`${playtimeReportsClass}__tab${item === view ? " is-active" : ""}`}
                      preferredFocus={item === view}
                      noFocusRing
                      onGamepadFocus={() => changeView(item)}
                      onActivate={() => changeView(item)}
                      onClick={() => changeView(item)}
                    >
                      {t(item === "yearly"
                        ? "playtimeScreens.yearly"
                        : item === "monthly"
                          ? "playtimeScreens.monthly"
                          : "playtimeScreens.weekly")}
                    </Focusable>
                  ))}
                </Focusable>
                <span
                  className={`${playtimeReportsClass}__bumper`}
                  aria-label={t("editor.artwork.bumperRight")}
                  onClick={() => cycleView(1)}
                >
                  <SteamActionGlyph button={SteamActionButton.RightBumper} />
                </span>
              </div>
              <TriggerPeriodNav
                dataAttribute="data-activity-period"
                label={periodLabel}
                hasPrevious={hasPreviousPeriod}
                hasNext={hasNextPeriod}
                onPrevious={() => stepPeriod(-1)}
                onNext={() => stepPeriod(1)}
              />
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
              decoding={heroCoverUrl.startsWith("data:") ? "sync" : "async"}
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
                    {t("playtimeScreens.allDevicesHint")}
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
                    {t("playtimeScreens.thisDeviceHint")}
                  </span>
                </span>
              </Focusable>
            </Focusable>

            <div className={`${playtimeReportsClass}__kpi-strip`} style={scopePending ? { visibility: "hidden" } : undefined}>
              <div className={`${playtimeReportsClass}__kpi`}>
                <span className={`${playtimeReportsClass}__kpi-value`}>
                  {formatPlaytimeDuration(periodTotal, displayTime)}
                </span>
                <span className={`${playtimeReportsClass}__kpi-label`}>
                  {view === "yearly" ? t("playtimeScreens.yearTotal", { year: String(year) }) : t("playtimeScreens.total")}
                </span>
              </div>
              <div className={`${playtimeReportsClass}__kpi`}>
                <span className={`${playtimeReportsClass}__kpi-value`} style={scopedOverall ? undefined : { visibility: "hidden" }}>
                  {formatPlaytimeDuration(game?.totalTime ?? 0, displayTime)}
                </span>
                <span className={`${playtimeReportsClass}__kpi-label`}>
                  {t("playtimeScreens.allTime")}
                </span>
              </div>
              <div className={`${playtimeReportsClass}__kpi`}>
                <span className={`${playtimeReportsClass}__kpi-value`}>
                  {formatNumber(periodSessionCount)}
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

          {scopePending ? (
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
                      {showDeviceShare ? t("playtimeScreens.playtimeByDevice") : t("playtimeScreens.weekdayVsWeekend")} · {periodLabel}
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

              {/* ACTIVITY BAR CHART: months (Yearly) or days (Monthly, Weekly) */}
              <div className={`${playtimeReportsClass}__daily-card`}>
                <div className={`${playtimeReportsClass}__daily-header`}>
                  <span>{view === "yearly" ? t("playtimeScreens.monthlyActivity") : t("playtimeScreens.byDay")} · {periodLabel}</span>
                  {detailSummary ? (
                    <span className={`${playtimeReportsClass}__daily-detail`}>{detailSummary}</span>
                  ) : null}
                </div>
                <Focusable
                  flow-children="row"
                  className={view === "yearly"
                    ? `${playtimeReportsClass}__month-bars`
                    : `${playtimeReportsClass}__daily-bars${view === "monthly" ? " is-monthly" : ""}`}
                  style={view === "yearly" ? undefined : { gridTemplateColumns: `repeat(${bucketDates.length}, minmax(0, 1fr))` }}
                >
                  {bucketTotals.map((seconds, month) => {
                    const heightPercent = seconds > 0 && maxBucketSeconds > 0
                      ? Math.max(12, Math.round((seconds / maxBucketSeconds) * 100))
                      : 0;
                    const isFiltered = view === "yearly" && selectedMonth === month;
                    const isPreview = detailBucket === month && !isFiltered;
                    const monthSegments = bucketDeviceSegments[month] ?? [];
                    const dayOfWeek = bucketDates[month]!.getDay();
                    const isWeekend = view !== "yearly" && (dayOfWeek === 0 || dayOfWeek === 6);
                    // Yearly bars filter sessions; day bars open that day's report.
                    const activate = view === "yearly"
                      ? () => toggleMonthFilter(month)
                      : seconds > 0 ? () => openDay(bucketDates[month]!) : undefined;
                    return (
                      <Focusable
                        key={month}
                        data-activity-month={month}
                        aria-label={seconds > 0
                          ? t("playtimeScreens.monthSummary", {
                            month: bucketLongLabel(month),
                            duration: formatPlaytimeDuration(seconds, displayTime),
                          })
                          : t("playtimeScreens.monthSummaryEmpty", { month: bucketLongLabel(month) })}
                        className={`${playtimeReportsClass}__daily-col${isFiltered ? " is-month-filter" : ""}${isPreview ? " is-selected" : ""}${isWeekend ? " is-weekend" : ""}`}
                        noFocusRing
                        onGamepadFocus={() => setFocusedBucket(month)}
                        onMouseEnter={() => setFocusedBucket(month)}
                        onActivate={activate}
                        onClick={activate}
                        onOKActionDescription={view !== "yearly"
                          ? (seconds > 0 ? t("playtimeScreens.openDailyReportHint") : undefined)
                          : isFiltered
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
                        <span className={`${playtimeReportsClass}__daily-label`}>{bucketShortLabel(month)}</span>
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
                      const sharePct = !isNegative && periodTotal > 0 && session.duration > 0
                        ? Math.max(1, Math.round((session.duration / periodTotal) * 100))
                        : 0;
                      const deviceLabel = !session.deviceId
                        ? ""
                        : deviceNameById.get(session.deviceId)
                          ?? deviceDisplayName(
                            syncStatus,
                            session.deviceId,
                            resolvedLocalDeviceId,
                            t,
                            resolvedLocalDeviceId && session.deviceId === resolvedLocalDeviceId
                              ? t("playtimeScreens.thisDevice")
                              : t("playtimeScreens.otherDevice"),
                          );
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
                                {view === "yearly"
                                  ? t("playtimeScreens.yearShare", { value: formatNumber(sharePct) })
                                  : view === "monthly"
                                    ? t("playtimeScreens.monthlyShare", { value: formatNumber(sharePct) })
                                    : t("playtimeScreens.weeklyShare", { value: formatNumber(sharePct) })}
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
                      {view !== "yearly"
                        ? t("playtimeScreens.noMonthSessions", { month: periodLabel })
                        : selectedMonth !== null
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
      onButtonDown={handleButtonDown}
      onSecondaryButton={showChrome ? () => openSessionSortMenu() : undefined}
      onSecondaryActionDescription={showChrome ? t("playtimeScreens.sortActionHint") : undefined}
      onMenuButton={showChrome ? () => setRefreshCount((count) => count + 1) : undefined}
      onMenuActionDescription={showChrome ? t("playtimeScreens.refreshActionHint") : undefined}
    >
      {content}
    </PlayTimePageShell>
  );
}
