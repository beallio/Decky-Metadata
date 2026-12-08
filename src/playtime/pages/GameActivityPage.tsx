import {
  ButtonItem,
  DialogControlsSection,
  DialogControlsSectionHeader,
  DropdownItem,
  Field,
  Focusable,
  GamepadButton,
} from "@decky/ui";
import type { GamepadEvent } from "@decky/ui";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { dailyStatisticsForPeriod, gameSessions, perGameOverallStatistics, syncStatus as fetchSyncStatus } from "../api";
import type { DailyStatistics, GameSessionsPage, PlaytimeOverallStats, PlaytimeScope } from "../api";
import { playtimeController } from "../controller";
import { formatPlaytimeDuration } from "../formatters";
import { featureConflictNotice } from "../../pluginConflicts";
import { formatDate, formatDateTime, formatNumber, formatTime, translateBackendError, useT } from "../../i18n";
import { FocusableButton, inlineStatusStyle } from "../../styles";
import { PlayTimeBarRow } from "../components/PlayTimeBarRow";
import { PeriodPager } from "../components/PeriodPager";
import { PlayTimeEmptyFocus, PlayTimeLoadingState, PlayTimePageShell } from "../components/PlayTimePageShell";
import { playtimeSetupStore } from "../settings/store";
import { colors, fontSize, fontWeight, space } from "../../tokens";

const SESSION_LIMIT = 50;
const dateKey = (date: Date): string => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

const sessionPagerStyle = {
  display: "flex",
  flexDirection: "row",
  alignItems: "center",
  justifyContent: "space-between",
  gap: space.md,
} as const;

const sessionPagerButtonStyle = {
  flex: "0 0 auto",
  width: "auto",
  minWidth: 120,
} as const;

const sessionPagerLabelStyle = {
  flex: 1,
  minWidth: 0,
  textAlign: "center",
  color: colors.text,
  fontSize: fontSize.lg,
  fontWeight: fontWeight.medium,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
} as const;

const isSameLocalDay = (left: Date, right: Date): boolean =>
  left.getFullYear() === right.getFullYear()
  && left.getMonth() === right.getMonth()
  && left.getDate() === right.getDate();

export type GameActivityPageProps = { gameId: string };

export function GameActivityPage({ gameId }: GameActivityPageProps): JSX.Element {
  const t = useT();
  const snapshot = useSyncExternalStore(playtimeController.subscribe, playtimeController.getSnapshot);
  const setupSnapshot = useSyncExternalStore(playtimeSetupStore.subscribe, playtimeSetupStore.getSnapshot);
  const [localDeviceId, setLocalDeviceId] = useState<string>(setupSnapshot.syncStatus?.device_id ?? "");
  const [year, setYear] = useState(new Date().getFullYear());
  const [offset, setOffset] = useState(0);
  const [refreshCount, setRefreshCount] = useState(0);
  const [daily, setDaily] = useState<DailyStatistics | null>(null);
  const [sessions, setSessions] = useState<GameSessionsPage | null>(null);
  const [overall, setOverall] = useState<PlaytimeOverallStats[]>([]);
  const [loading, setLoading] = useState(true);
  const [dailyLoading, setDailyLoading] = useState(true);
  const [totalLoading, setTotalLoading] = useState(true);
  const [overallError, setOverallError] = useState("");
  const [dailyError, setDailyError] = useState("");
  const [sessionsError, setSessionsError] = useState("");
  const available = snapshot.settingsLoaded && snapshot.settings.enabled && !snapshot.conflict.pluginName && Boolean(snapshot.currentUser);
  const range = useMemo(() => ({ start: new Date(year, 0, 1), end: new Date(year, 11, 31) }), [year]);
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
  }, [gameId, snapshot.currentUser, snapshot.scope]);
  useEffect(() => {
    setYear(new Date().getFullYear());
  }, [gameId]);

  useEffect(() => {
    if (!available || !gameId) {
      setTotalLoading(false);
      return;
    }
    let cancelled = false;
    setTotalLoading(true);
    setOverallError("");
    void perGameOverallStatistics(snapshot.scope).then((items) => {
      if (cancelled) return;
      setOverall(items);
      setTotalLoading(false);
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
    let cancelled = false;
    setDailyLoading(true);
    setDailyError("");
    void dailyStatisticsForPeriod({ start_date: dateKey(range.start), end_date: dateKey(range.end), game_id: gameId }, snapshot.scope).then((period) => {
      if (cancelled) return;
      setDaily(period);
      setDailyLoading(false);
    }).catch((cause: unknown) => {
      if (cancelled) return;
      setDailyError(translateBackendError(cause));
      setDailyLoading(false);
    });
    return () => { cancelled = true; };
  }, [available, gameId, range, refreshCount, snapshot.currentUser, snapshot.scope]);

  useEffect(() => {
    if (!available || !gameId) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setSessionsError("");
    void gameSessions(gameId, dateKey(range.start), dateKey(range.end), snapshot.scope, offset, SESSION_LIMIT).then((page) => {
      if (cancelled) return;
      setSessions(page);
      setLoading(false);
    }).catch((cause: unknown) => {
      if (cancelled) return;
      setSessionsError(translateBackendError(cause));
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [available, gameId, offset, range, refreshCount, snapshot.currentUser, snapshot.scope]);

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

  const handleTriggerNavigation = available && Boolean(gameId)
    ? (event: GamepadEvent) => {
      if (dailyLoading) return;
      if (event.detail.button === GamepadButton.TRIGGER_LEFT && Boolean(daily?.hasPrev)) {
        event.preventDefault();
        setYear((value) => value - 1);
        setOffset(0);
      } else if (event.detail.button === GamepadButton.TRIGGER_RIGHT && Boolean(daily?.hasNext)) {
        event.preventDefault();
        setYear((value) => value + 1);
        setOffset(0);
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
  } else if (!gameId) {
    content = (
      <PlayTimeEmptyFocus>
        <Field focusable={false} childrenLayout="below">
          <div style={inlineStatusStyle("error")}>{t("playtimeScreens.missingGameId")}</div>
        </Field>
      </PlayTimeEmptyFocus>
    );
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
        onChange={(option) => { setOffset(0); void playtimeController.setScope(option.data as PlaytimeScope); }}
      />
      <Field label={game?.game.name ?? gameId} focusable={false}>
        {formatPlaytimeDuration(game?.totalTime ?? 0, snapshot.settings.displayTime)}
      </Field>
      <PeriodPager
        label={String(year)}
        hasPrevious={!dailyLoading && Boolean(daily?.hasPrev)}
        hasNext={!dailyLoading && Boolean(daily?.hasNext)}
        onPrevious={() => { setYear((value) => value - 1); setOffset(0); }}
        onNext={() => { setYear((value) => value + 1); setOffset(0); }}
        bindTriggers={false}
      />
      {loading || dailyLoading || totalLoading ? <PlayTimeLoadingState /> : overallError || dailyError || sessionsError ? (
        <>
          {overallError ? <Field label={t("playtimeScreens.gameActivity")} focusable={false} childrenLayout="below"><div style={inlineStatusStyle("error")}>{overallError}</div></Field> : null}
          {dailyError ? <Field label={t("playtimeScreens.monthlyActivity")} focusable={false} childrenLayout="below"><div style={inlineStatusStyle("error")}>{dailyError}</div></Field> : null}
          {sessionsError ? <Field label={t("playtimeScreens.sessions")} focusable={false} childrenLayout="below"><div style={inlineStatusStyle("error")}>{sessionsError}</div></Field> : null}
        </>
      ) : (
        <>
          <DialogControlsSection>
            <DialogControlsSectionHeader>{t("playtimeScreens.monthlyActivity")}</DialogControlsSectionHeader>
            {activeMonths.length ? activeMonths.map(({ month, seconds }) => (
              <PlayTimeBarRow
                key={month}
                title={monthLabel(month)}
                seconds={seconds}
                maxSeconds={maxMonth}
                displayTime={snapshot.settings.displayTime}
                focusable
              />
            )) : <Field label={t("playtimeScreens.noPeriodActivity")} focusable={false} />}
          </DialogControlsSection>
          <DialogControlsSection>
            <DialogControlsSectionHeader>{t("playtimeScreens.sessions")}</DialogControlsSectionHeader>
            {sessionRows.length ? sessionRows.map((session) => {
              const start = new Date(session.date);
              const end = new Date(start.getTime() + session.duration * 1000);
              const validDates = Number.isFinite(start.getTime()) && Number.isFinite(end.getTime());
              const deviceLabel = !session.deviceId
                ? ""
                : resolvedLocalDeviceId && session.deviceId === resolvedLocalDeviceId
                  ? t("playtimeScreens.thisDevice")
                  : session.deviceId.slice(0, 8);
              const details = [
                session.duration < 0 ? `−${formatPlaytimeDuration(Math.abs(session.duration), snapshot.settings.displayTime)}` : formatPlaytimeDuration(session.duration, snapshot.settings.displayTime),
                deviceLabel,
                session.migrated === "manually-changed" ? t("playtimeScreens.manual") : "",
              ].filter(Boolean).join(" · ");
              const sessionLabel = validDates
                ? session.duration < 0
                  ? formatDateTime(start)
                  : `${formatDateTime(start)} – ${isSameLocalDay(start, end) ? formatTime(end) : formatDateTime(end)}`
                : session.date;
              return <Field
                key={`${session.date}-${session.duration}`}
                label={sessionLabel}
                description={details}
                focusable
                highlightOnFocus
              />;
            }) : <Field label={t("playtimeScreens.noSessions")} focusable={false} />}
          </DialogControlsSection>
        </>
      )}
      {sessions && (sessionRows.length > 0 || sessions.hasPrev || sessions.hasNext) ? (
        <Focusable flow-children="horizontal" style={sessionPagerStyle}>
          <FocusableButton style={sessionPagerButtonStyle} disabled={loading || !sessions.hasPrev} onClick={() => setOffset((value) => Math.max(0, value - SESSION_LIMIT))}>
            {t("playtimeScreens.previous")}
          </FocusableButton>
          <div style={sessionPagerLabelStyle}>
            {sessionRows.length ? `${formatNumber(sessions.offset + 1)}–${formatNumber(sessions.offset + sessionRows.length)}` : formatNumber(0)}
          </div>
          <FocusableButton style={sessionPagerButtonStyle} disabled={loading || !sessions.hasNext} onClick={() => setOffset((value) => value + SESSION_LIMIT)}>
            {t("playtimeScreens.next")}
          </FocusableButton>
        </Focusable>
      ) : null}
      <ButtonItem
        label={t("playtimeScreens.refreshData")}
        layout="inline"
        disabled={loading || dailyLoading || totalLoading}
        onClick={() => setRefreshCount((count) => count + 1)}
      >
        {t("settings.action.refresh")}
      </ButtonItem>
    </>;
  }

  return (
    <PlayTimePageShell title={t("playtimeScreens.gameActivity")} onButtonDown={handleTriggerNavigation}>
      {content}
    </PlayTimePageShell>
  );
}
