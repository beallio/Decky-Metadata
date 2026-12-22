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
import {
  dailyStatisticsForPeriod,
  syncStatus as fetchSyncStatus,
} from "../api";
import type { DailyStatistics, PlaytimeGame, PlaytimeScope, PlaytimeSession, PlaytimeSyncStatus } from "../api";
import {
  fetchAndCachePlayTimeCovers,
  getCachedPlayTimeCover,
  getPlayTimeCoverCacheSnapshot,
  subscribePlayTimeCoverCache,
  syncPlayTimeCoverCacheUser,
} from "../coverCache";
import { playtimeController } from "../controller";
import { deviceDisplayName } from "../deviceNames";
import { resolveAccentPalette } from "../../finished/colors";
import { finishedBadgeController } from "../../finished/controller";
import { shouldShowPlayTimeRowTag } from "../../finished/state";
import { formatPlaytimeDuration } from "../formatters";
import { playtimeDayRoute, playtimeGameRoute } from "../routes";
import { featureConflictNotice } from "../../pluginConflicts";
import { formatDate, formatNumber, formatTime, translateBackendError, useT } from "../../i18n";
import { nativeFocusedElement, takeNativeFocus } from "../../steam/nativeFocus";
import { TriggerPeriodNav } from "../components/TriggerPeriodNav";
import { FocusableButton } from "../../styles";
import { PlayTimeCover, PlayTimeCoverFinishedBadge, resolveLandscapeCoverUrls } from "../components/PlayTimeGameRow";
import { focusWhenRendered, useOwnedModals, type ModalHandle } from "../components/ownedModals";
import { createReturnStateStore, playtimeScrollTop } from "../components/returnState";
import {
  PlayTimeEmptyFocus,
  PlayTimeLoadingState,
  PlayTimeMessage,
  PlayTimePageShell,
} from "../components/PlayTimePageShell";
import {
  confirmDeletePlaytimeSession,
  SessionEditModal,
} from "../components/SessionEditModal";
import {
  playtimeReportsClass,
  playtimeReportsCss,
} from "../components/reportsStyles";
import {
  assignTimelineLanes,
  TIMELINE_BLOCK_HEIGHT,
  TIMELINE_LANE_PITCH,
  TIMELINE_MIN_BLOCK_MIN,
  TIMELINE_TRACK_PADDING,
} from "../components/timeline";
import { assignGameColors, useRankedGameColors } from "../gameColors";
import { playtimeSetupStore } from "../settings/store";

const ISO_DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const formatIsoDate = (date: Date): string =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

const parseIsoDay = (iso: string): Date => {
  if (ISO_DAY_PATTERN.test(iso)) {
    const [year, month, day] = iso.split("-").map(Number);
    return new Date(year!, month! - 1, day!);
  }
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
};

const shiftIsoDay = (iso: string, deltaDays: number): string => {
  const base = parseIsoDay(iso);
  base.setDate(base.getDate() + deltaDays);
  return formatIsoDate(base);
};

const TIMELINE_MIN_BLOCK_PCT = (TIMELINE_MIN_BLOCK_MIN / 1440) * 100;

type DailyReturnState = {
  account: string;
  // The route's own date keys and validates the entry; `date` is the day the user stepped to.
  routeDate: string;
  date: string;
  expandedGameIds: string[];
  focusKey: string;
  scrollTop: number;
};

const dailyReturnStore = createReturnStateStore<DailyReturnState>();

const dailyFocusKey = (gameId: string): string => `playtime-day-game-${gameId}`;

// Account and route date are re-validated so a return from another day or account never
// restores someone else's expansion.
const consumeDailyReturnState = (account: string, routeDate: string): DailyReturnState | null => {
  const candidate = dailyReturnStore.consume(playtimeDayRoute(routeDate));
  if (!candidate || candidate.account !== account || candidate.routeDate !== routeDate) return null;
  return candidate;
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

type DaySessionItem = {
  key: string;
  game: PlaytimeGame;
  color: string;
  session: PlaytimeSession;
  startMin: number;
  durMin: number;
  windowLabel: string;
};

type DayTimelineItem = DaySessionItem & { lane: number };

type DayGameGroup = {
  game: PlaytimeGame;
  color: string;
  totalTime: number;
  sessions: DaySessionItem[];
};

function formatClockWindow(session: PlaytimeSession): { startMin: number; durMin: number; windowLabel: string } {
  const start = new Date(session.date);
  if (!Number.isFinite(start.getTime())) {
    return { startMin: 0, durMin: Math.max(0, session.duration / 60), windowLabel: session.date };
  }
  const end = new Date(start.getTime() + Math.max(0, session.duration) * 1000);
  const startMin = start.getHours() * 60 + start.getMinutes() + start.getSeconds() / 60;
  const durMin = Math.max(0, session.duration / 60);
  return {
    startMin,
    durMin,
    windowLabel: `${formatTime(start)} – ${formatTime(end)}`,
  };
}

export type DailyReportPageProps = { date: string };

export function DailyReportPage({ date }: DailyReportPageProps): JSX.Element {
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
  const routeDate = ISO_DAY_PATTERN.test(date) ? date : formatIsoDate(new Date());
  const [initialReturn] = useState(() => consumeDailyReturnState(String(snapshot.currentUser ?? ""), routeDate));
  const [localDeviceId, setLocalDeviceId] = useState<string>(setupSnapshot.syncStatus?.device_id ?? "");
  const [localSyncStatus, setLocalSyncStatus] = useState<PlaytimeSyncStatus | null>(null);
  const [currentDate, setCurrentDate] = useState<string>(() => initialReturn?.date ?? routeDate);
  const [daily, setDaily] = useState<DailyStatistics | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [refreshCount, setRefreshCount] = useState(0);
  const [expandedGameIds, setExpandedGameIds] = useState<string[]>(() => initialReturn?.expandedGameIds ?? []);
  const [selectedSessionKey, setSelectedSessionKey] = useState<string | null>(null);
  const [pendingTimelineFocus, setPendingTimelineFocus] = useState<{
    sessionKey: string;
    sessionId: string | null;
  } | null>(null);
  const requestedCoversRef = useRef<Set<string>>(new Set());
  const shellRef = useRef<HTMLDivElement | null>(null);
  const pendingReturnRef = useRef(initialReturn);
  const didMountDateSyncRef = useRef(false);

  const available = snapshot.settingsLoaded && snapshot.settings.enabled && !snapshot.conflict.pluginName && Boolean(snapshot.currentUser);
  useEffect(() => {
    if (!available) return;
    void finishedBadgeController.refreshFromBackend();
  }, [available, snapshot.currentUser]);
  const syncStatus = setupSnapshot.syncStatus ?? localSyncStatus;
  const resolvedLocalDeviceId = syncStatus?.device_id || localDeviceId;
  const rankedColors = useRankedGameColors(available, `${snapshot.currentUser}:${refreshCount}`);

  useEffect(() => {
    // The first run must not overwrite the day restored from a return entry.
    if (!didMountDateSyncRef.current) {
      didMountDateSyncRef.current = true;
      return;
    }
    if (!ISO_DAY_PATTERN.test(date)) return;
    setExpandedGameIds([]);
    setCurrentDate(date);
  }, [date]);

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
    if (!available) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    const loadedKey = `${snapshot.currentUser}:${currentDate}`;
    setLoading(true);
    setError("");
    void dailyStatisticsForPeriod(
      { start_date: currentDate, end_date: currentDate },
      snapshot.scope,
    ).then((result) => {
      if (cancelled) return;
      setDaily(result);
      setLoadedFor(loadedKey);
      setLoading(false);
    }).catch((cause: unknown) => {
      if (cancelled) return;
      setDaily(null);
      setLoadedFor(null);
      setError(translateBackendError(cause));
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [available, currentDate, refreshCount, snapshot.currentUser, snapshot.scope]);

  const { dayTotal, gameGroups, timelineSessions, timelineLaneCount, longestSeconds } = useMemo(() => {
    const bucket = daily?.data.find((entry) => entry.date === currentDate) ?? daily?.data[0];
    if (!bucket) {
      return {
        dayTotal: 0,
        gameGroups: [] as DayGameGroup[],
        timelineSessions: [] as DayTimelineItem[],
        timelineLaneCount: 0,
        longestSeconds: 0,
      };
    }
    const sortedEntries = bucket.games
      .filter((entry) => entry.totalTime > 0 || entry.sessions.length > 0)
      .slice()
      .sort((left, right) => right.totalTime - left.totalTime || left.game.name.localeCompare(right.game.name));
    const groups: DayGameGroup[] = [];
    const timeline: DaySessionItem[] = [];
    let longest = 0;

    const colors = assignGameColors(sortedEntries.map((entry) => entry.game.id), rankedColors);
    sortedEntries.forEach((entry) => {
      const color = colors.get(entry.game.id)!;
      const items: DaySessionItem[] = entry.sessions.map((session, sIdx) => {
        if (session.duration > longest) longest = session.duration;
        const { startMin, durMin, windowLabel } = formatClockWindow(session);
        return {
          key: session.sessionId ?? `${entry.game.id}-${session.date}-${session.duration}-${sIdx}`,
          game: entry.game,
          color,
          session,
          startMin,
          durMin,
          windowLabel,
        };
      }).sort((left, right) => right.startMin - left.startMin);

      groups.push({
        game: entry.game,
        color,
        totalTime: entry.totalTime,
        sessions: items,
      });
      for (const item of items) {
        if (item.session.duration > 0) timeline.push(item);
      }
    });

    const lanes = assignTimelineLanes(timeline);
    return {
      dayTotal: bucket.total,
      gameGroups: groups,
      timelineSessions: lanes.items,
      timelineLaneCount: lanes.laneCount,
      longestSeconds: longest,
    };
  }, [daily, currentDate, rankedColors]);

  useEffect(() => {
    const restore = pendingReturnRef.current;
    if (!restore || loading || error || !available) return;
    const timer = setTimeout(() => {
      const root = shellRef.current;
      if (!root || typeof root.querySelector !== "function") return;
      pendingReturnRef.current = null;
      const scrollEl = root.querySelector<HTMLElement>(".decky-metadata-playtime-scroll");
      if (scrollEl && restore.scrollTop > 0) scrollEl.scrollTop = restore.scrollTop;
      const target = Array.from(root.querySelectorAll<HTMLElement>("[data-daily-focus-key]"))
        .find((candidate) => candidate.getAttribute("data-daily-focus-key") === restore.focusKey) ?? null;
      if (!target || !target.isConnected) return;
      const focused = nativeFocusedElement();
      if (focused && !root.contains(focused)) return;
      if (focused === target || target.contains(focused)) return;
      takeNativeFocus(target);
    }, 25);
    return () => clearTimeout(timer);
  }, [available, loading, error]);

  // Activation lands on the exact session: its Edit button, or the read-only row.
  useEffect(() => {
    if (!pendingTimelineFocus || loading) return;
    const root = shellRef.current;
    setPendingTimelineFocus(null);
    if (!root || typeof root.querySelectorAll !== "function") return;
    const { sessionKey, sessionId } = pendingTimelineFocus;
    const target = Array.from(root.querySelectorAll<HTMLElement>("[data-daily-session-edit], [data-daily-session-row]"))
      .find((element) => (sessionId
        ? element.getAttribute("data-daily-session-edit") === sessionId
        : element.getAttribute("data-daily-session-row") === sessionKey)) ?? null;
    if (!target || !target.isConnected) return;
    if (typeof target.scrollIntoView === "function") target.scrollIntoView({ block: "nearest" });
    takeNativeFocus(target);
  }, [pendingTimelineFocus, loading]);

  const coverKey = gameGroups.map((group) => `${group.game.id}\0${group.game.name}`).join("\n");
  useEffect(() => {
    if (!available || loading) return;
    const missing = gameGroups
      .filter((group) =>
        !getCachedPlayTimeCover(group.game.id) &&
        !requestedCoversRef.current.has(group.game.id) &&
        resolveLandscapeCoverUrls(group.game.id).length === 0,
      )
      .map((group) => ({ game_id: group.game.id, name: group.game.name, allow_online: true }));
    if (missing.length === 0) return;
    for (const item of missing) requestedCoversRef.current.add(item.game_id);
    void fetchAndCachePlayTimeCovers(missing).catch(() => undefined);
  }, [available, loading, coverKey]);

  const handleCoverMissing = (gameId: string, name: string) => {
    if (!available || getCachedPlayTimeCover(gameId) || requestedCoversRef.current.has(gameId)) return;
    requestedCoversRef.current.add(gameId);
    void fetchAndCachePlayTimeCovers([{ game_id: gameId, name, allow_online: true }]).catch(() => undefined);
  };

  const displayTime = snapshot.settings.displayTime;
  const parsedDate = parseIsoDay(currentDate);
  const fullDateTitle = formatDate(parsedDate, { weekday: "long", month: "short", day: "numeric", year: "numeric" });
  const shortDateLabel = formatDate(parsedDate, { month: "short", day: "numeric" });
  // Keep the loaded day's bounds while the next day loads, so the trigger glyphs do not flicker.
  const skipEmptyDays = snapshot.settings.skipEmptyDays;
  const hasPrevDay = Boolean(skipEmptyDays ? daily?.prevDay : daily?.hasPrev);
  const hasNextDay = Boolean(skipEmptyDays ? daily?.nextDay : daily?.hasNext);
  const totalSessions = gameGroups.reduce((sum, group) => sum + group.sessions.length, 0);
  const maxGameTime = Math.max(1, ...gameGroups.map((group) => group.totalTime));
  // Nothing is highlighted until controller focus or the pointer selects a session or game.
  const activeTimelineItem = timelineSessions.find((item) => item.key === selectedSessionKey) ?? null;

  const changeScope = (scope: PlaytimeScope) => {
    if (scope === snapshot.scope) return;
    void playtimeController.setScope(scope);
  };

  const stepDay = (deltaDays: number) => {
    if (loading) return;
    const target = skipEmptyDays
      ? (deltaDays < 0 ? daily?.prevDay : daily?.nextDay)
      : shiftIsoDay(currentDate, deltaDays);
    if (!target) return;
    setSelectedSessionKey(null);
    // Every day opens with its games collapsed.
    setExpandedGameIds([]);
    setCurrentDate(target);
  };

  // While a day step loads, the previous day stays on screen; its rows must not act under the new date.
  const showingStaleDay = loading && loadedFor !== `${snapshot.currentUser}:${currentDate}`;

  const toggleGameExpanded = (gameId: string) => {
    if (showingStaleDay) return;
    setExpandedGameIds((current) => (
      current.includes(gameId)
        ? current.filter((id) => id !== gameId)
        : [...current, gameId]
    ));
  };

  // Focusing a block only previews its detail; the drawer opens on activation.
  const selectTimelineSession = (item: DaySessionItem) => {
    setSelectedSessionKey(item.key);
  };

  // The outlined game follows focus; keep the selected session when it already belongs to this game.
  const selectGame = (group: { sessions: readonly DaySessionItem[] }) => {
    setSelectedSessionKey((key) => (group.sessions.some((item) => item.key === key) ? key : group.sessions[0]?.key ?? key));
  };

  const activateTimelineSession = (item: DaySessionItem) => {
    if (showingStaleDay) return;
    setSelectedSessionKey(item.key);
    setPendingTimelineFocus({ sessionKey: item.key, sessionId: item.session.sessionId ?? null });
    setExpandedGameIds((current) => (current.includes(item.game.id) ? current : [...current, item.game.id]));
  };

  // Position-absolute blocks across vertical lanes confuse Steam's spatial solver; step Left/Right
  // chronologically across every session and exit Up/Down cleanly to Scope pills or Games played.
  const handleTimelineDirection = (index: number, event: GamepadEvent) => {
    const button = event.detail?.button;
    const root = shellRef.current;
    if (button === GamepadButton.DIR_LEFT || button === GamepadButton.DIR_RIGHT) {
      event.preventDefault?.();
      event.stopPropagation?.();
      const target = timelineSessions[button === GamepadButton.DIR_LEFT ? index - 1 : index + 1];
      if (!target) return;
      setSelectedSessionKey(target.key);
      const escapedKey = target.key.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      const el = root?.querySelector<HTMLElement>(`[data-timeline-session="${escapedKey}"]`) ?? null;
      if (el) takeNativeFocus(el);
      return;
    }
    if (button === GamepadButton.DIR_UP) {
      event.preventDefault?.();
      event.stopPropagation?.();
      const scopeEl = root?.querySelector<HTMLElement>(`[data-daily-scope="${snapshot.scope}"]`)
        ?? root?.querySelector<HTMLElement>("[data-daily-scope]")
        ?? null;
      if (scopeEl) takeNativeFocus(scopeEl);
      return;
    }
    if (button === GamepadButton.DIR_DOWN) {
      event.preventDefault?.();
      event.stopPropagation?.();
      const firstGameEl = root?.querySelector<HTMLElement>("[data-daily-game-toggle]") ?? null;
      if (firstGameEl) takeNativeFocus(firstGameEl);
    }
  };

  // The edited or deleted row is replaced on refresh: land on its replacement, else its game's drawer.
  const refocusAfterSessionChange = (item: DaySessionItem, newSessionId?: string) => {
    focusWhenRendered(shellRef.current?.ownerDocument, `[data-daily-session-delete="${item.session.sessionId}"]`, [
      ...(newSessionId ? [`[data-daily-session-edit="${newSessionId}"]`] : []),
      `[data-daily-game-toggle="${item.game.id}"]`,
      "[data-daily-game-toggle]",
    ]);
  };

  const openSessionEditor = (item: DaySessionItem) => {
    if (showingStaleDay || !item.session.sessionId) return;
    const isRemote = Boolean(resolvedLocalDeviceId && item.session.deviceId && item.session.deviceId !== resolvedLocalDeviceId);
    let modal: ModalHandle | undefined;
    modal = showOwned(
      <SessionEditModal
        gameName={item.game.name}
        session={item.session}
        isRemote={isRemote}
        displayTime={displayTime}
        onSaved={(_replacedRemote, sessionId) => {
          setRefreshCount((count) => count + 1);
          if (sessionId) setSelectedSessionKey((key) => (key === item.key ? sessionId : key));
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

  const handleDeleteSession = (item: DaySessionItem) => {
    if (showingStaleDay || !item.session.sessionId) return;
    const isRemote = Boolean(resolvedLocalDeviceId && item.session.deviceId && item.session.deviceId !== resolvedLocalDeviceId);
    confirmDeletePlaytimeSession({
      session: item.session,
      gameName: item.game.name,
      isRemote,
      displayTime,
      t,
      onDeleted: () => {
        setRefreshCount((count) => count + 1);
        refocusAfterSessionChange(item);
      },
      onError: (msg) => setError(msg),
      show: showOwned,
    });
  };

  const showChrome = snapshot.settingsLoaded && available;
  // Only the first load for an account shows the spinner. Day steps and refreshes keep the
  // loaded day mounted until the next one arrives, so the page never flashes the Steam spinner
  // and a dialog opener survives focus hand-back.
  const hasLoaded = loadedFor?.startsWith(`${snapshot.currentUser}:`) ?? false;
  const showFullSpinner = showingStaleDay && !hasLoaded;

  const openGameActivity = (gameId: string) => {
    dailyReturnStore.remember(playtimeDayRoute(routeDate), {
      account: String(snapshot.currentUser ?? ""),
      routeDate,
      date: currentDate,
      expandedGameIds,
      focusKey: dailyFocusKey(gameId),
      scrollTop: playtimeScrollTop(shellRef.current),
    });
    Navigation.Navigate(playtimeGameRoute(gameId));
  };

  const handleButtonDown = showChrome
    ? (event: GamepadEvent) => {
      if (loading) return;
      if (event.detail.button === GamepadButton.TRIGGER_LEFT && hasPrevDay) {
        event.preventDefault();
        stepDay(-1);
      } else if (event.detail.button === GamepadButton.TRIGGER_RIGHT && hasNextDay) {
        event.preventDefault();
        stepDay(1);
      }
    }
    : undefined;

  const activeScopeSummary = `${formatPlaytimeDuration(dayTotal, displayTime)} · ${t("playtimeSetup.gameCount", {
    count: gameGroups.length,
    value: formatNumber(gameGroups.length),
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
  } else {
    topBar = (
      <>
        <style>{playtimeReportsCss}</style>
        <div className={`${playtimeReportsClass}__header`}>
          <div className={`${playtimeReportsClass}__header-inner`}>
            <Focusable flow-children="row" className={`${playtimeReportsClass}__activity-header-row`}>
              <div className={`${playtimeReportsClass}__activity-title-block`}>
                <span className={`${playtimeReportsClass}__activity-subtitle`}>{t("playtimeScreens.dailyReportTitle")}</span>
                <span className={`${playtimeReportsClass}__activity-title`}>{fullDateTitle}</span>
              </div>
              <TriggerPeriodNav
                dataAttribute="data-daily-nav"
                label={shortDateLabel}
                hasPrevious={hasPrevDay}
                hasNext={hasNextDay}
                onPrevious={() => stepDay(-1)}
                onNext={() => stepDay(1)}
              />
            </Focusable>
          </div>
        </div>
      </>
    );

    content = (
      <div className={playtimeReportsClass}>
        <Focusable flow-children="column" className={`${playtimeReportsClass}__body`}>
          {/* SCOPE PILLS + DAY KPIS */}
          <div className={`${playtimeReportsClass}__scope-row`}>
            <Focusable
              flow-children="row"
              className={`${playtimeReportsClass}__scope-pills`}
              navEntryPreferPosition={NavEntryPositionPreferences.PREFERRED_CHILD}
            >
              <Focusable
                data-daily-scope="all"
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
                    {snapshot.scope === "all" && hasLoaded ? activeScopeSummary : t("playtimeScreens.allDevicesHint")}
                  </span>
                </span>
              </Focusable>

              <Focusable
                data-daily-scope="device"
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
                    {snapshot.scope === "device" && hasLoaded ? activeScopeSummary : t("playtimeScreens.thisDeviceHint")}
                  </span>
                </span>
              </Focusable>
            </Focusable>

            {hasLoaded && !error ? (
              <div className={`${playtimeReportsClass}__kpi-strip`}>
                <div className={`${playtimeReportsClass}__kpi`}>
                  <span className={`${playtimeReportsClass}__kpi-value`}>{formatPlaytimeDuration(dayTotal, displayTime)}</span>
                  <span className={`${playtimeReportsClass}__kpi-label`}>{t("playtimeScreens.total")}</span>
                </div>
                <div className={`${playtimeReportsClass}__kpi`}>
                  <span className={`${playtimeReportsClass}__kpi-value`}>{formatNumber(gameGroups.length)}</span>
                  <span className={`${playtimeReportsClass}__kpi-label`}>{t("playtimeScreens.gamesHeading")}</span>
                </div>
                <div className={`${playtimeReportsClass}__kpi`}>
                  <span className={`${playtimeReportsClass}__kpi-value`}>{formatNumber(totalSessions)}</span>
                  <span className={`${playtimeReportsClass}__kpi-label`}>{t("playtimeScreens.sessions")}</span>
                </div>
                <div className={`${playtimeReportsClass}__kpi`}>
                  <span className={`${playtimeReportsClass}__kpi-value`}>{formatPlaytimeDuration(longestSeconds, displayTime)}</span>
                  <span className={`${playtimeReportsClass}__kpi-label`}>{t("playtimeScreens.longestLabel")}</span>
                </div>
              </div>
            ) : null}
          </div>

          {showFullSpinner ? <PlayTimeLoadingState /> : error ? (
            <PlayTimeMessage error>
              <span>{error}</span>
              <DialogButton className={`${playtimeReportsClass}__action-btn`} onClick={() => setRefreshCount((c) => c + 1)}>
                {t("settings.action.refresh")}
              </DialogButton>
            </PlayTimeMessage>
          ) : gameGroups.length === 0 ? (
            <PlayTimeMessage>{t("playtimeScreens.noDayActivity")}</PlayTimeMessage>
          ) : (
            <>
              {/* DAY BREAKDOWN SHARE BAR */}
              <div className={`${playtimeReportsClass}__usage-block`}>
                <div className={`${playtimeReportsClass}__usage-eyebrow`}>
                  <span>{`${t("playtimeScreens.dayBreakdownHeading")} · ${snapshot.scope === "all" ? t("playtimeScreens.allDevices") : t("playtimeScreens.thisDevice")}`}</span>
                  <span>{t("playtimeSetup.gameCount", { count: gameGroups.length, value: formatNumber(gameGroups.length) })}</span>
                </div>
                <div className={`${playtimeReportsClass}__usage-track`}>
                  {gameGroups.map((group) => (
                    <div
                      key={group.game.id}
                      className={`${playtimeReportsClass}__usage-seg`}
                      style={{
                        width: `${Math.max(2, (group.totalTime / Math.max(1, dayTotal)) * 100)}%`,
                        background: group.color,
                      }}
                    />
                  ))}
                </div>
                <div className={`${playtimeReportsClass}__usage-legend`}>
                  {gameGroups.map((group) => (
                    <span key={group.game.id} className={`${playtimeReportsClass}__usage-item`}>
                      <span className={`${playtimeReportsClass}__usage-dot`} style={{ background: group.color }} />
                      <span className={`${playtimeReportsClass}__usage-name`}>{group.game.name}</span>
                      <span className={`${playtimeReportsClass}__usage-num`}>
                        {formatPlaytimeDuration(group.totalTime, displayTime)}
                      </span>
                    </span>
                  ))}
                </div>
              </div>

              {/* 24-HOUR COLOR-CODED DAY TIMELINE (3C) */}
              {timelineSessions.length > 0 ? (
                <div className={`${playtimeReportsClass}__daily-card`}>
                  <div className={`${playtimeReportsClass}__daily-header`}>
                    <span>{t("playtimeScreens.dayTimelineHeading")}</span>
                    <span className={`${playtimeReportsClass}__daily-detail`}>
                      {activeTimelineItem
                        ? `${activeTimelineItem.game.name} · ${activeTimelineItem.windowLabel} (${formatPlaytimeDuration(activeTimelineItem.session.duration, displayTime)})`
                        : t("playtimeScreens.dayTimelineHint")}
                    </span>
                  </div>
                  <Focusable
                    flow-children="row"
                    navEntryPreferPosition={NavEntryPositionPreferences.PREFERRED_CHILD}
                    className={`${playtimeReportsClass}__timeline-track`}
                    style={{
                      height: `${Math.max(1, timelineLaneCount) * TIMELINE_LANE_PITCH + TIMELINE_TRACK_PADDING * 2}px`,
                    }}
                  >
                    {[4, 8, 12, 16, 20].map((hour) => (
                      <div
                        key={hour}
                        className={`${playtimeReportsClass}__timeline-gridline`}
                        style={{ left: `${(hour / 24) * 100}%` }}
                        aria-hidden="true"
                      />
                    ))}
                    {timelineSessions.map((item, index) => {
                      const leftPct = Math.max(0, Math.min(100 - TIMELINE_MIN_BLOCK_PCT, (item.startMin / 1440) * 100));
                      const widthPct = Math.min(100 - leftPct, Math.max(TIMELINE_MIN_BLOCK_PCT, (item.durMin / 1440) * 100));
                      const isSelected = activeTimelineItem?.key === item.key;
                      const isPreferred = item.key === (activeTimelineItem?.key ?? timelineSessions[0]?.key);
                      return (
                        <Focusable
                          key={item.key}
                          data-timeline-session={item.key}
                          className={`${playtimeReportsClass}__timeline-block${isSelected ? " is-selected" : ""}`}
                          style={{
                            left: `${leftPct}%`,
                            width: `${widthPct}%`,
                            top: `${TIMELINE_TRACK_PADDING + item.lane * TIMELINE_LANE_PITCH}px`,
                            height: `${TIMELINE_BLOCK_HEIGHT}px`,
                            background: item.color,
                          }}
                          noFocusRing
                          preferredFocus={isPreferred}
                          onGamepadFocus={() => selectTimelineSession(item)}
                          onGamepadDirection={(event) => handleTimelineDirection(index, event)}
                          onMouseEnter={() => selectTimelineSession(item)}
                          onActivate={() => activateTimelineSession(item)}
                          onClick={() => activateTimelineSession(item)}
                          onOKActionDescription={t("playtimeScreens.dayTimelineHint")}
                        >
                          <span aria-hidden="true" />
                        </Focusable>
                      );
                    })}
                  </Focusable>
                  <div className={`${playtimeReportsClass}__timeline-axis`} aria-hidden="true">
                    {[0, 4, 8, 12, 16, 20, 0].map((hour, index) => (
                      <span key={index}>{formatTime(new Date(2026, 0, 1, hour, 0, 0))}</span>
                    ))}
                  </div>
                </div>
              ) : null}

              {/* GAMES PLAYED WITH EXPANDABLE INLINE SESSION DRAWERS (3B) */}
              <Focusable flow-children="column">
                <div className={`${playtimeReportsClass}__list-header`}>
                  <span className={`${playtimeReportsClass}__list-title`}>{t("playtimeScreens.gamesPlayedHeading")}</span>
                  <span className={`${playtimeReportsClass}__list-count`}>{formatNumber(gameGroups.length)}</span>
                  <div className={`${playtimeReportsClass}__list-rule`} />
                </div>

                <Focusable flow-children="column" className={`${playtimeReportsClass}__game-list`} style={{ gap: 8 }}>
                  {gameGroups.map((group) => {
                    const isOpen = expandedGameIds.includes(group.game.id);
                    const isHighlighted = activeTimelineItem?.game.id === group.game.id;
                    const sharePct = dayTotal > 0 ? Math.max(1, Math.round((group.totalTime / dayTotal) * 100)) : 0;
                    const coverUrls = resolveLandscapeCoverUrls(
                      group.game.id,
                      resolvedCovers[group.game.id] ? [resolvedCovers[group.game.id]!] : undefined,
                    );
                    const windowsSummary = group.sessions.map((item) => item.windowLabel).join(", ");
                    const groupFinished = finishedBadgeController.isGameFinished(group.game.id);
                    const showGroupTag = shouldShowPlayTimeRowTag(finishedSnapshot.settings, groupFinished);
                    const groupPalette = showGroupTag
                      ? resolveAccentPalette(
                        finishedSnapshot.settings.accent,
                        finishedSnapshot.settings.customAccentColor,
                      )
                      : null;
                    const openDailyGameMenu = (opener: Element | null) => {
                      const currentlyFinished = finishedBadgeController.isGameFinished(group.game.id);
                      showContextMenu(
                        <Menu label={group.game.name}>
                          <MenuItem
                            onSelected={() => {
                              void finishedBadgeController.toggleGameFinished(group.game.id, group.game.name);
                            }}
                          >
                            {currentlyFinished
                              ? t("contextMenu.unmarkFinished")
                              : t("contextMenu.markFinished")}
                          </MenuItem>
                          <MenuItem onSelected={() => openGameActivity(group.game.id)}>
                            {t("playtimeScreens.gameActivityActionHint")}
                          </MenuItem>
                        </Menu>,
                        opener ?? undefined,
                      );
                    };
                    return (
                      <div
                        key={group.game.id}
                        data-daily-game-group={group.game.id}
                        className={`${playtimeReportsClass}__game-group${isHighlighted ? " is-highlighted" : ""}`}
                      >
                        <Focusable
                          data-daily-game-toggle={group.game.id}
                          className={`${playtimeReportsClass}__game-row`}
                          noFocusRing
                          onGamepadFocus={() => selectGame(group)}
                          onActivate={() => toggleGameExpanded(group.game.id)}
                          onClick={() => toggleGameExpanded(group.game.id)}
                          onMenuButton={(event) => openDailyGameMenu((event?.currentTarget as Element | null) ?? null)}
                          onMenuActionDescription={groupFinished
                            ? t("contextMenu.unmarkFinished")
                            : t("contextMenu.markFinished")}
                          onOKActionDescription={isOpen
                            ? t("playtimeScreens.hideSessionsAction")
                            : t("playtimeScreens.showSessionsAction")}
                        >
                          <div
                            className={`${playtimeReportsClass}__cover-wrap`}
                            style={{ width: 96, height: 45 }}
                            aria-hidden="true"
                          >
                            <PlayTimeCover
                              gameId={group.game.id}
                              title={group.game.name}
                              coverUrls={coverUrls}
                              onCoverMissing={handleCoverMissing}
                              lazy
                            />
                            <PlayTimeCoverFinishedBadge
                              finished={groupFinished}
                              settings={finishedSnapshot.settings}
                            />
                          </div>

                          <div className={`${playtimeReportsClass}__row-info`}>
                            <div className={`${playtimeReportsClass}__row-left`}>
                              <div className={`${playtimeReportsClass}__row-title-line`}>
                                <span className={`${playtimeReportsClass}__row-name`}>{group.game.name}</span>
                                {showGroupTag && groupPalette ? (
                                  <span
                                    className={`${playtimeReportsClass}__row-tag`}
                                    data-playtime-finished-tag="1"
                                    style={{ background: `rgba(${groupPalette.rgb}, 0.2)`, color: groupPalette.hex }}
                                  >
                                    {t("finished.coverLabel")}
                                  </span>
                                ) : null}
                              </div>
                              <div className={`${playtimeReportsClass}__row-meta`}>
                                <span className={`${playtimeReportsClass}__meta-item`}>
                                  {t("playtimeSetup.sessionCount", {
                                    count: group.sessions.length,
                                    value: formatNumber(group.sessions.length),
                                  })}
                                </span>
                                {windowsSummary ? (
                                  <span className={`${playtimeReportsClass}__meta-item`}>{windowsSummary}</span>
                                ) : null}
                              </div>
                              <div className={`${playtimeReportsClass}__row-bar-track`} aria-hidden="true">
                                <div
                                  className={`${playtimeReportsClass}__row-bar-fill`}
                                  style={{
                                    width: `${Math.max(4, Math.round((group.totalTime / maxGameTime) * 100))}%`,
                                    background: group.color,
                                  }}
                                />
                              </div>
                            </div>

                            <div className={`${playtimeReportsClass}__row-right`}>
                              <div className={`${playtimeReportsClass}__row-time-stack`}>
                                <span className={`${playtimeReportsClass}__row-duration`}>
                                  {formatPlaytimeDuration(group.totalTime, displayTime)}
                                </span>
                                <span className={`${playtimeReportsClass}__row-share`}>
                                  {t("playtimeScreens.dayShare", { value: formatNumber(sharePct) })} ·{" "}
                                  {isOpen ? `${t("playtimeScreens.hideSessionsAction")} ▴` : `${t("playtimeScreens.showSessionsAction")} ▾`}
                                </span>
                              </div>
                            </div>
                          </div>
                        </Focusable>

                        {isOpen ? (
                          <div className={`${playtimeReportsClass}__drawer`}>
                            {group.sessions.map((item) => {
                              const isRemote = Boolean(
                                resolvedLocalDeviceId && item.session.deviceId && item.session.deviceId !== resolvedLocalDeviceId,
                              );
                              const deviceLabel = deviceDisplayName(
                                syncStatus,
                                item.session.deviceId,
                                resolvedLocalDeviceId,
                                t,
                                isRemote ? t("playtimeScreens.otherDevice") : t("playtimeScreens.thisDevice"),
                              );
                              const rowSelected = activeTimelineItem?.key === item.key;
                              const rowClass = `${playtimeReportsClass}__drawer-row${rowSelected ? " is-selected" : ""}`;
                              const rowContent = (
                                <>
                                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                                    <span className={`${playtimeReportsClass}__usage-dot`} style={{ background: group.color, marginRight: 0 }} />
                                    <span style={{ fontSize: 13, fontWeight: 600, color: "#ffffff" }}>{item.windowLabel}</span>
                                    {deviceLabel ? (
                                      <span className={`${playtimeReportsClass}__activity-badge${isRemote ? ` ${playtimeReportsClass}__activity-badge--merged` : ""}`}>
                                        {deviceLabel}
                                      </span>
                                    ) : null}
                                  </div>
                                  <Focusable flow-children="row" className={`${playtimeReportsClass}__drawer-actions`}>
                                    <span style={{ fontSize: 13, fontWeight: 700, color: "#ffffff", marginRight: 4 }}>
                                      {formatPlaytimeDuration(item.session.duration, displayTime)}
                                    </span>
                                    {item.session.sessionId ? (
                                      <>
                                        <FocusableButton
                                          data-daily-session-edit={item.session.sessionId}
                                          className={`${playtimeReportsClass}__inline-btn`}
                                          onGamepadFocus={() => selectTimelineSession(item)}
                                          onClick={() => openSessionEditor(item)}
                                          onOKActionDescription={t("playtimeScreens.editAction")}
                                        >
                                          {t("playtimeScreens.editAction")}
                                        </FocusableButton>
                                        <FocusableButton
                                          data-daily-session-delete={item.session.sessionId}
                                          className={`${playtimeReportsClass}__inline-btn ${playtimeReportsClass}__inline-btn--danger`}
                                          onGamepadFocus={() => selectTimelineSession(item)}
                                          onClick={() => handleDeleteSession(item)}
                                          onOKActionDescription={t("playtimeScreens.deleteAction")}
                                        >
                                          {t("playtimeScreens.deleteAction")}
                                        </FocusableButton>
                                      </>
                                    ) : null}
                                  </Focusable>
                                </>
                              );
                              return item.session.sessionId ? (
                                <div key={item.key} data-daily-session-row={item.key} className={rowClass}>
                                  {rowContent}
                                </div>
                              ) : (
                                <Focusable
                                  key={item.key}
                                  data-daily-session-row={item.key}
                                  className={rowClass}
                                  noFocusRing
                                  onGamepadFocus={() => selectTimelineSession(item)}
                                  onOKActionDescription={item.windowLabel}
                                >
                                  {rowContent}
                                </Focusable>
                              );
                            })}
                            <Focusable flow-children="row" style={{ display: "flex", justifyContent: "flex-end", paddingTop: 2 }}>
                              <FocusableButton
                                data-daily-open-game={group.game.id}
                                data-daily-focus-key={dailyFocusKey(group.game.id)}
                                className={`${playtimeReportsClass}__inline-btn`}
                                onGamepadFocus={() => selectGame(group)}
                                onClick={() => openGameActivity(group.game.id)}
                                onOKActionDescription={t("playtimeScreens.gameActivityActionHint")}
                              >
                                {t("playtimeScreens.editorOpenActivityAction")}
                              </FocusableButton>
                            </Focusable>
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </Focusable>
              </Focusable>
            </>
          )}
        </Focusable>
      </div>
    );
  }

  return (
    <PlayTimePageShell
      title={t("playtimeScreens.dailyReportTitle")}
      scrollable
      hideHeader={showChrome}
      topBar={topBar}
      shellRef={shellRef}
      onCancel={() => {
        dailyReturnStore.clear(playtimeDayRoute(routeDate));
        Navigation.NavigateBack();
      }}
      onButtonDown={handleButtonDown}
      onMenuButton={showChrome ? () => setRefreshCount((count) => count + 1) : undefined}
      onMenuActionDescription={showChrome ? t("playtimeScreens.refreshActionHint") : undefined}
    >
      {content}
    </PlayTimePageShell>
  );
}
