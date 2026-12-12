import {
  ConfirmModal,
  DialogButton,
  Field,
  Focusable,
  GamepadButton,
  Menu,
  MenuItem,
  TextField,
  showContextMenu,
  showModal,
} from "@decky/ui";
import type { GamepadEvent } from "@decky/ui";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import {
  applyManualTimeCorrection,
  deleteGame,
  gameSessions,
  getGamesDictionary,
  perGameOverallStatistics,
  resolveCovers,
  syncStatus as fetchSyncStatus,
} from "../api";
import type { PlaytimeGame, PlaytimeOverallStats, PlaytimeSession } from "../api";
import { playtimeController } from "../controller";
import { formatPlaytimeDate, formatPlaytimeDuration, type PlaytimeDisplayTime } from "../formatters";
import { featureConflictNotice } from "../../pluginConflicts";
import { formatNumber, translateBackendError, useT } from "../../i18n";
import { SteamActionButton, SteamActionGlyph } from "../../steam/steamGlyph";
import { nativeFocusedElement, takeNativeFocus } from "../../steam/nativeFocus";
import { inlineStatusStyle } from "../../styles";
import { currentRouteHistoryKey } from "../../settingsRoute";
import { PlayTimeGameRow, resolveLandscapeCoverUrls } from "../components/PlayTimeGameRow";
import { PlayTimeEmptyFocus, PlayTimeLoadingState, PlayTimeMessage, PlayTimePageShell } from "../components/PlayTimePageShell";
import { restoreFocusAfterModal, useOwnedModals } from "../components/ownedModals";
import { PlayTimeScrollPanel } from "../components/PlayTimeScrollPanel";
import {
  confirmDeletePlaytimeSession,
  formatSessionWindowLabel,
  SessionEditModal,
} from "../components/SessionEditModal";
import {
  playtimeReportsClass,
  playtimeReportsCss,
} from "../components/reportsStyles";
import { assignGameColors, rankedGameColors } from "../gameColors";
import { playtimeAdjustRoute } from "../routes";
import { playtimeSetupStore } from "../settings/store";

type ManageSortOption = "mostPlayed" | "recentlyLaunched" | "name";
type ManageModalTab = "adjust" | "sessions";

const MANAGE_SORT_OPTIONS: readonly ManageSortOption[] = ["mostPlayed", "recentlyLaunched", "name"];
const QUICK_NUDGES_MIN = [-60, -15, -5, 5, 15, 60] as const;

// Largest page `playtime_game_sessions` returns (backend `stats.rs`).
const MAX_SESSIONS_PAGE = 5000;

/** Adds older sessions that are not already shown (offset paging can repeat rows after sync). */
export function appendUnseenSessions(current: PlaytimeSession[], older: readonly PlaytimeSession[]): PlaytimeSession[] {
  const shown = new Set(current.map((item) => item.sessionId));
  return [...current, ...older.filter((item) => !item.sessionId || !shown.has(item.sessionId))];
}

/** Next Load older request: re-read the whole prefix while it fits in one backend page, else page by offset. */
export function olderSessionsRequest(shown: number, readOffset: number): { offset: number; limit: number; replace: boolean } {
  const wanted = shown + 50;
  return wanted <= MAX_SESSIONS_PAGE
    ? { offset: 0, limit: wanted, replace: true }
    : { offset: readOffset, limit: 50, replace: false };
}

const MODAL_SCROLL_STYLE: CSSProperties = {
  maxHeight: "48vh",
  overflowY: "auto",
  marginTop: 8,
  padding: "10px 8px",
  borderTop: "1px solid rgba(255, 255, 255, 0.08)",
  borderBottom: "1px solid rgba(255, 255, 255, 0.08)",
  boxSizing: "border-box",
};

// Steam history entries whose route-opened Manage window was already shown. Returning to one does
// not reopen it unless the page unmounted while the window was still open (then it is restored once).
const routeModalEntries = new Set<string>();
const MAX_ROUTE_MODAL_ENTRIES = 50;

const sortArrowIcon = (
  <svg width="10" height="10" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
    <path d="M1.5 3.5h9L6 9.5 1.5 3.5Z" />
  </svg>
);

export type ManageGamePlaytimeModalProps = {
  game: PlaytimeGame;
  currentTotalSeconds: number;
  totalSessions: number;
  displayTime: PlaytimeDisplayTime;
  localDeviceId: string;
  onChanged: (statusMessage: string) => void | Promise<void>;
  closeModal?: () => void;
  /** Called when the window unmounts, however it was closed. */
  onClosed?: () => void;
};

export function ManageGamePlaytimeModal({
  game,
  currentTotalSeconds,
  totalSessions,
  displayTime,
  localDeviceId,
  onChanged,
  closeModal,
  onClosed,
}: ManageGamePlaytimeModalProps): JSX.Element {
  const t = useT();
  useEffect(() => () => onClosed?.(), []);
  const showOwned = useOwnedModals();
  const [activeTab, setActiveTab] = useState<ManageModalTab>("adjust");
  const initialMinutes = Math.max(0, Math.round(currentTotalSeconds / 60));
  const [baseSeconds, setBaseSeconds] = useState(Math.max(0, Math.round(currentTotalSeconds)));
  const [draftMinutes, setDraftMinutes] = useState(initialMinutes);
  const [exactMode, setExactMode] = useState(false);
  const [sessions, setSessions] = useState<PlaytimeSession[]>([]);
  const [sessionsTotal, setSessionsTotal] = useState(totalSessions);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [sessionsRefresh, setSessionsRefresh] = useState(0);
  const [sessionsHasMore, setSessionsHasMore] = useState(false);
  const [loadingMoreSessions, setLoadingMoreSessions] = useState(false);
  // Rows already read from the backend; differs from `sessions.length` once duplicates are dropped.
  const sessionsOffsetRef = useRef(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (activeTab !== "sessions") return;
    let cancelled = false;
    setSessionsLoading(true);
    setError("");
    void gameSessions(game.id, null, null, "all", 0, 50, "newest")
      .then((page) => {
        if (cancelled) return;
        setSessions(page.sessions ?? []);
        sessionsOffsetRef.current = page.sessions?.length ?? 0;
        setSessionsHasMore(Boolean(page.hasNext));
        setSessionsTotal(page.total ?? page.sessions?.length ?? 0);
        setSessionsLoading(false);
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        setError(translateBackendError(cause));
        setSessionsLoading(false);
      });
    return () => { cancelled = true; };
  }, [activeTab, game.id, sessionsRefresh]);

  // Keep the exact recorded total until the user actually changes it.
  const draftSeconds = draftMinutes === Math.round(baseSeconds / 60) ? baseSeconds : draftMinutes * 60;
  const deltaSeconds = draftSeconds - baseSeconds;
  const hours = Math.floor(draftMinutes / 60);
  const minutes = draftMinutes % 60;

  const modalRootRef = useRef<HTMLDivElement>(null);
  // Handlers can outlive a render (fast double press), so track the tab outside the closure.
  const activeTabRef = useRef<ManageModalTab>(activeTab);
  activeTabRef.current = activeTab;

  const cycleTab = () => {
    const next: ManageModalTab = activeTabRef.current === "adjust" ? "sessions" : "adjust";
    activeTabRef.current = next;
    // Park focus on the surviving tab pill first; otherwise Steam moves it from the unmounted
    // control to the nearest one, which was "Delete game history".
    const root = modalRootRef.current;
    const focused = nativeFocusedElement();
    if (root && focused && root.contains(focused)) {
      takeNativeFocus(root.querySelector(`[data-manage-tab="${next}"]`));
    }
    setActiveTab(next);
    setError("");
  };

  const loadMoreSessions = async () => {
    if (loadingMoreSessions) return;
    // Park focus on a safe control that survives the reload; the button disappears on the last page.
    const root = modalRootRef.current;
    const editButtons = root?.querySelectorAll("[data-manage-session-edit]");
    takeNativeFocus(editButtons?.[editButtons.length - 1] ?? root?.querySelector('[data-manage-tab="sessions"]') ?? null);
    setLoadingMoreSessions(true);
    try {
      const request = olderSessionsRequest(sessions.length, sessionsOffsetRef.current);
      const page = await gameSessions(game.id, null, null, "all", request.offset, request.limit, "newest");
      const received = page.sessions ?? [];
      if (request.replace) {
        // Re-read from the newest session so sync changes cannot skip or repeat rows between pages.
        setSessions(received);
        sessionsOffsetRef.current = received.length;
        setSessionsTotal(page.total ?? received.length);
      } else {
        // Past the backend's one-page limit, page by offset, drop rows already shown, and always
        // advance past what was read so newer synced rows cannot stall paging.
        // shortcut: a sync delete during this paging can skip one older row; add a backend cursor if that matters.
        setSessions((current) => appendUnseenSessions(current, received));
        sessionsOffsetRef.current = request.offset + received.length;
      }
      setSessionsHasMore(Boolean(page.hasNext) && received.length > 0);
    } catch (cause) {
      setError(translateBackendError(cause));
    } finally {
      setLoadingMoreSessions(false);
    }
  };

  const handleModalButtonDown = (event: GamepadEvent) => {
    const button = event.detail.button;
    if (button === GamepadButton.BUMPER_LEFT || button === GamepadButton.BUMPER_RIGHT) {
      event.preventDefault();
      event.stopPropagation?.();
      cycleTab();
    }
  };

  const nudge = (deltaMin: number) => {
    setDraftMinutes((current) => Math.max(0, current + deltaMin));
    setError("");
  };

  const applyTime = async () => {
    if (deltaSeconds === 0 || busy) return;
    setBusy(true);
    setError("");
    try {
      await applyManualTimeCorrection([{ game, time: draftSeconds }]);
      await playtimeController.refreshOverview();
      closeModal?.();
      await onChanged(t("playtimeScreens.adjustmentSaved"));
    } catch (cause) {
      setError(translateBackendError(cause));
      setBusy(false);
    }
  };

  const confirmDeleteEntireGame = () => {
    const sessionsLabel = t("playtimeSetup.sessionCount", {
      count: sessionsTotal,
      value: formatNumber(sessionsTotal),
    });
    let confirmHandle: { Close: () => void } | undefined;
    confirmHandle = showOwned(
      <ConfirmModal
        strTitle={t("playtimeScreens.deleteGameTitle", { game: game.name })}
        strDescription={t("playtimeScreens.deleteGameBody", {
          duration: formatPlaytimeDuration(baseSeconds, displayTime),
          sessions: sessionsLabel,
        })}
        strOKButtonText={t("playtimeScreens.deleteAction")}
        strCancelButtonText={t("editor.artwork.cancelAction")}
        bDestructiveWarning
        onOK={async () => {
          try {
            await deleteGame(game.id);
            await playtimeController.refreshOverview();
            confirmHandle?.Close();
            closeModal?.();
            await onChanged(t("playtimeScreens.gameHistoryDeleted", { game: game.name }));
          } catch (cause) {
            setError(translateBackendError(cause));
          }
        }}
        onCancel={() => confirmHandle?.Close()}
        onEscKeypress={() => confirmHandle?.Close()}
      />,
    );
  };

  const openSessionEditor = (item: PlaytimeSession) => {
    const isRemote = Boolean(localDeviceId && item.deviceId && item.deviceId !== localDeviceId);
    let sessionModal: { Close: () => void } | undefined;
    sessionModal = showOwned(
      <SessionEditModal
        gameName={game.name}
        session={item}
        isRemote={isRemote}
        displayTime={displayTime}
        onSaved={async (replacedRemote) => {
          setSessionsRefresh((count) => count + 1);
          const refreshed = await perGameOverallStatistics("all").catch(() => null);
          const updated = refreshed?.find((entry) => entry.game.id === game.id);
          if (updated) {
            const nextSec = Math.max(0, Math.round(updated.totalTime));
            setBaseSeconds(nextSec);
            setDraftMinutes(Math.round(nextSec / 60));
          }
          await onChanged(replacedRemote ? t("playtimeScreens.sessionUpdatedSynced") : t("playtimeScreens.sessionUpdated"));
        }}
        onDeleted={async () => {
          setSessionsRefresh((count) => count + 1);
          const nextSec = Math.max(0, Math.round(baseSeconds - item.duration));
          setBaseSeconds(nextSec);
          setDraftMinutes(Math.round(nextSec / 60));
          await onChanged(isRemote ? t("playtimeScreens.sessionDeletedSynced") : t("playtimeScreens.sessionDeleted"));
        }}
        closeModal={() => sessionModal?.Close()}
      />,
    );
  };

  const deleteSingleSession = (item: PlaytimeSession) => {
    const isRemote = Boolean(localDeviceId && item.deviceId && item.deviceId !== localDeviceId);
    confirmDeletePlaytimeSession({
      session: item,
      gameName: game.name,
      isRemote,
      displayTime,
      t,
      onDeleted: async () => {
        setSessionsRefresh((count) => count + 1);
        const nextSec = Math.max(0, Math.round(baseSeconds - item.duration));
        setBaseSeconds(nextSec);
        setDraftMinutes(Math.round(nextSec / 60));
        await onChanged(isRemote ? t("playtimeScreens.sessionDeletedSynced") : t("playtimeScreens.sessionDeleted"));
      },
      onError: (msg) => setError(msg),
      show: showOwned,
    });
  };

  const deltaLabel = deltaSeconds === 0
    ? t("playtimeScreens.noChange")
    : `${deltaSeconds > 0 ? "+" : "−"}${formatPlaytimeDuration(Math.abs(deltaSeconds), displayTime)}`;

  return (
    <ConfirmModal
      strTitle={game.name}
      strOKButtonText={activeTab === "adjust" ? t("playtimeScreens.applyAction") : t("playtimeScreens.closeAction")}
      strCancelButtonText={t("editor.artwork.cancelAction")}
      bOKDisabled={activeTab === "adjust" ? (deltaSeconds === 0 || busy) : busy}
      bCancelDisabled={busy}
      onOK={() => {
        if (activeTab === "adjust") void applyTime();
        else closeModal?.();
      }}
      onCancel={() => closeModal?.()}
      onEscKeypress={() => closeModal?.()}
    >
      <style>{playtimeReportsCss}</style>
      <Focusable ref={modalRootRef} flow-children="column" onButtonDown={handleModalButtonDown}>
        {/* L1 / R1 Bumper-Controlled Pill Switcher */}
        <Focusable flow-children="row" className={`${playtimeReportsClass}__modal-bumper-bar`}>
          <span
            className={`${playtimeReportsClass}__bumper`}
            aria-label={t("editor.artwork.bumperLeft")}
            onClick={cycleTab}
          >
            <SteamActionGlyph button={SteamActionButton.LeftBumper} />
          </span>
          <Focusable
            data-manage-tab="adjust"
            className={`${playtimeReportsClass}__tab${activeTab === "adjust" ? " is-active" : ""}`}
            noFocusRing
            onActivate={() => setActiveTab("adjust")}
            onClick={() => setActiveTab("adjust")}
          >
            {t("playtimeScreens.adjustTotalTab")}
          </Focusable>
          <Focusable
            data-manage-tab="sessions"
            className={`${playtimeReportsClass}__tab${activeTab === "sessions" ? " is-active" : ""}`}
            noFocusRing
            onActivate={() => setActiveTab("sessions")}
            onClick={() => setActiveTab("sessions")}
          >
            {`${t("playtimeScreens.sessionsTab")} (${formatNumber(sessionsTotal)})`}
          </Focusable>
          <span
            className={`${playtimeReportsClass}__bumper`}
            aria-label={t("editor.artwork.bumperRight")}
            onClick={cycleTab}
          >
            <SteamActionGlyph button={SteamActionButton.RightBumper} />
          </span>
        </Focusable>

        <PlayTimeScrollPanel flow-children="column" style={MODAL_SCROLL_STYLE}>
          {activeTab === "adjust" ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div className={`${playtimeReportsClass}__adj-summary`}>
                <div>
                  <div style={{ fontSize: 10, fontWeight: 700, textTransform: "uppercase", color: "#8b929a" }}>
                    {t("playtimeScreens.currentTotal")}
                  </div>
                  <div style={{ fontSize: 17, fontWeight: 700, color: "#ffffff" }}>
                    {formatPlaytimeDuration(baseSeconds, displayTime)}
                  </div>
                </div>
                <div
                  style={{
                    padding: "3px 9px",
                    borderRadius: 999,
                    fontSize: 11,
                    fontWeight: 800,
                    background: deltaSeconds > 0
                      ? "rgba(91, 163, 43, 0.25)"
                      : deltaSeconds < 0
                        ? "rgba(224, 82, 82, 0.25)"
                        : "rgba(255, 255, 255, 0.08)",
                    color: deltaSeconds > 0 ? "#9de06b" : deltaSeconds < 0 ? "#ff9c9c" : "#dcdedf",
                  }}
                >
                  {deltaLabel}
                </div>
                <div style={{ textAlign: "right" }}>
                  <div style={{ fontSize: 10, fontWeight: 700, textTransform: "uppercase", color: "#8b929a" }}>
                    {t("playtimeScreens.newTotal")}
                  </div>
                  <div style={{ fontSize: 17, fontWeight: 700, color: "#ffffff" }}>
                    {formatPlaytimeDuration(draftSeconds, displayTime)}
                  </div>
                </div>
              </div>

              <Focusable flow-children="row" className={`${playtimeReportsClass}__adj-nudges`}>
                {QUICK_NUDGES_MIN.map((deltaMin) => {
                  const label = deltaMin < 0
                    ? (Math.abs(deltaMin) >= 60 ? `−${Math.abs(deltaMin) / 60}h` : `−${Math.abs(deltaMin)}m`)
                    : (deltaMin >= 60 ? `+${deltaMin / 60}h` : `+${deltaMin}m`);
                  return (
                    <Focusable
                      key={deltaMin}
                      data-adjust-nudge={deltaMin}
                      className={`${playtimeReportsClass}__inline-btn`}
                      noFocusRing
                      onActivate={() => nudge(deltaMin)}
                      onClick={() => nudge(deltaMin)}
                    >
                      {label}
                    </Focusable>
                  );
                })}
              </Focusable>

              {!exactMode ? (
                <Focusable flow-children="row" className={`${playtimeReportsClass}__adj-steppers`}>
                  <div className={`${playtimeReportsClass}__stepper-box`}>
                    <div style={{ fontSize: 10, fontWeight: 700, textTransform: "uppercase", color: "#8b929a", textAlign: "center" }}>
                      {t("playtimeScreens.hours")}
                    </div>
                    <Focusable flow-children="row" className={`${playtimeReportsClass}__stepper-row`}>
                      <Focusable
                        className={`${playtimeReportsClass}__inline-btn`}
                        noFocusRing
                        onActivate={() => nudge(-60)}
                        onClick={() => nudge(-60)}
                      >−</Focusable>
                      <span style={{ fontSize: 18, fontWeight: 700, color: "#ffffff" }}>{hours}</span>
                      <Focusable
                        className={`${playtimeReportsClass}__inline-btn`}
                        noFocusRing
                        onActivate={() => nudge(60)}
                        onClick={() => nudge(60)}
                      >+</Focusable>
                    </Focusable>
                  </div>
                  <div className={`${playtimeReportsClass}__stepper-box`}>
                    <div style={{ fontSize: 10, fontWeight: 700, textTransform: "uppercase", color: "#8b929a", textAlign: "center" }}>
                      {t("playtimeScreens.minutes")}
                    </div>
                    <Focusable flow-children="row" className={`${playtimeReportsClass}__stepper-row`}>
                      <Focusable
                        className={`${playtimeReportsClass}__inline-btn`}
                        noFocusRing
                        onActivate={() => nudge(-1)}
                        onClick={() => nudge(-1)}
                      >−</Focusable>
                      <span style={{ fontSize: 18, fontWeight: 700, color: "#ffffff" }}>{minutes}</span>
                      <Focusable
                        className={`${playtimeReportsClass}__inline-btn`}
                        noFocusRing
                        onActivate={() => nudge(1)}
                        onClick={() => nudge(1)}
                      >+</Focusable>
                    </Focusable>
                  </div>
                </Focusable>
              ) : (
                <Focusable flow-children="row" className={`${playtimeReportsClass}__adj-steppers`}>
                  <TextField
                    label={t("playtimeScreens.hours")}
                    mustBeNumeric
                    disabled={busy}
                    value={String(hours)}
                    onChange={(event) => {
                      const nextHours = Math.max(0, Number(event.currentTarget.value || "0") || 0);
                      setDraftMinutes(nextHours * 60 + minutes);
                    }}
                  />
                  <TextField
                    label={t("playtimeScreens.minutes")}
                    mustBeNumeric
                    disabled={busy}
                    value={String(minutes)}
                    onChange={(event) => {
                      const nextMins = Math.max(0, Math.min(59, Number(event.currentTarget.value || "0") || 0));
                      setDraftMinutes(hours * 60 + nextMins);
                    }}
                  />
                </Focusable>
              )}

              <Focusable flow-children="row" style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                <div style={{ display: "flex", gap: 8 }}>
                  <Focusable
                    data-adjust-action="toggle-exact"
                    className={`${playtimeReportsClass}__inline-btn`}
                    noFocusRing
                    onActivate={() => setExactMode((value) => !value)}
                    onClick={() => setExactMode((value) => !value)}
                  >
                    {exactMode ? t("playtimeScreens.useSteppers") : t("playtimeScreens.typeExactTime")}
                  </Focusable>
                  <Focusable
                    data-adjust-action="reset"
                    className={`${playtimeReportsClass}__inline-btn`}
                    noFocusRing
                    onActivate={() => setDraftMinutes(Math.round(baseSeconds / 60))}
                    onClick={() => setDraftMinutes(Math.round(baseSeconds / 60))}
                  >
                    {t("playtimeScreens.resetAction")}
                  </Focusable>
                </div>
                <Focusable
                  data-adjust-action="delete-game"
                  className={`${playtimeReportsClass}__inline-btn ${playtimeReportsClass}__inline-btn--danger`}
                  noFocusRing
                  onActivate={confirmDeleteEntireGame}
                  onClick={confirmDeleteEntireGame}
                >
                  {t("playtimeScreens.deleteGameHistory")}
                </Focusable>
              </Focusable>
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div className={`${playtimeReportsClass}__notice-banner`}>
                {t("playtimeScreens.sessionsSyncNotice")}
              </div>
              {sessionsLoading ? (
                <PlayTimeLoadingState />
              ) : sessions.length > 0 ? (
                <Focusable flow-children="column" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {sessions.map((item, index) => {
                    const isRemote = Boolean(localDeviceId && item.deviceId && item.deviceId !== localDeviceId);
                    const deviceLabel = !item.deviceId
                      ? ""
                      : isRemote
                        ? t("playtimeScreens.otherDevice")
                        : t("playtimeScreens.thisDevice");
                    const isManual = item.migrated === "manually-changed";
                    const isNegative = item.duration < 0;
                    const durationText = isNegative
                      ? `−${formatPlaytimeDuration(Math.abs(item.duration), displayTime)}`
                      : formatPlaytimeDuration(item.duration, displayTime);
                    return (
                      <div
                        key={item.sessionId ?? `${item.date}-${item.duration}-${index}`}
                        className={`${playtimeReportsClass}__drawer-row`}
                      >
                        <div style={{ flex: "1 1 180px", minWidth: 0 }}>
                          <div style={{ fontSize: 13, fontWeight: 600, color: "#ffffff" }}>
                            {formatSessionWindowLabel(item.date, item.duration)}
                          </div>
                          <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 3, flexWrap: "wrap" }}>
                            {deviceLabel ? (
                              <span className={`${playtimeReportsClass}__activity-badge${isRemote ? ` ${playtimeReportsClass}__activity-badge--merged` : ""}`}>
                                {deviceLabel}
                              </span>
                            ) : null}
                            {isManual ? (
                              <span className={`${playtimeReportsClass}__tag-manual`}>
                                {t("playtimeScreens.manual")}
                              </span>
                            ) : null}
                          </div>
                        </div>
                        <div style={{ fontSize: 13, fontWeight: 700, color: isNegative ? "#ffad66" : "#ffffff" }}>
                          {durationText}
                        </div>
                        {item.sessionId ? (
                          <Focusable flow-children="row" className={`${playtimeReportsClass}__drawer-actions`}>
                            {!isManual ? (
                              <Focusable
                                data-manage-session-edit={item.sessionId}
                                className={`${playtimeReportsClass}__inline-btn`}
                                noFocusRing
                                onActivate={() => openSessionEditor(item)}
                                onClick={() => openSessionEditor(item)}
                              >
                                {t("playtimeScreens.editAction")}
                              </Focusable>
                            ) : null}
                            <Focusable
                              data-manage-session-delete={item.sessionId}
                              className={`${playtimeReportsClass}__inline-btn ${playtimeReportsClass}__inline-btn--danger`}
                              noFocusRing
                              onActivate={() => deleteSingleSession(item)}
                              onClick={() => deleteSingleSession(item)}
                            >
                              {t("playtimeScreens.deleteAction")}
                            </Focusable>
                          </Focusable>
                        ) : null}
                      </div>
                    );
                  })}
                </Focusable>
              ) : (
                <PlayTimeMessage>{t("playtimeScreens.editorNoSessionsRecorded")}</PlayTimeMessage>
              )}
              {sessionsHasMore && !sessionsLoading ? (
                <Focusable flow-children="row" style={{ display: "flex", justifyContent: "center" }}>
                  <Focusable
                    data-manage-action="load-more-sessions"
                    className={`${playtimeReportsClass}__inline-btn`}
                    noFocusRing
                    onActivate={() => { void loadMoreSessions(); }}
                    onClick={() => { void loadMoreSessions(); }}
                  >
                    {t("playtimeScreens.loadMoreSessions")}
                  </Focusable>
                </Focusable>
              ) : null}
              <Focusable flow-children="row" style={{ display: "flex", justifyContent: "flex-start" }}>
                <Focusable
                  data-adjust-action="delete-game"
                  className={`${playtimeReportsClass}__inline-btn ${playtimeReportsClass}__inline-btn--danger`}
                  noFocusRing
                  onActivate={confirmDeleteEntireGame}
                  onClick={confirmDeleteEntireGame}
                >
                  {t("playtimeScreens.deleteGameHistory")}
                </Focusable>
              </Focusable>
            </div>
          )}

          {error ? <PlayTimeMessage error>{error}</PlayTimeMessage> : null}
        </PlayTimeScrollPanel>
      </Focusable>
    </ConfirmModal>
  );
}

export type ManualAdjustPageProps = { initialGameId?: string };

export function ManualAdjustPage({ initialGameId = "" }: ManualAdjustPageProps = {}): JSX.Element {
  const t = useT();
  const snapshot = useSyncExternalStore(playtimeController.subscribe, playtimeController.getSnapshot);
  const setupSnapshot = useSyncExternalStore(playtimeSetupStore.subscribe, playtimeSetupStore.getSnapshot);
  const [localDeviceId, setLocalDeviceId] = useState<string>(setupSnapshot.syncStatus?.device_id ?? "");
  const [games, setGames] = useState<PlaytimeGame[]>([]);
  const [overall, setOverall] = useState<PlaytimeOverallStats[]>([]);
  const [resolvedCovers, setResolvedCovers] = useState<Record<string, string>>({});
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<ManageSortOption>("mostPlayed");
  const [loading, setLoading] = useState(true);
  const [refreshCount, setRefreshCount] = useState(0);
  const [error, setError] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const openedInitialRef = useRef<string>("");
  const requestedCoversRef = useRef<Set<string>>(new Set());
  // The Manage window this page opened, if it is still showing.
  const openModalRef = useRef<{ handle: { Close: () => void }; historyEntry: string | null } | null>(null);

  const available = snapshot.settingsLoaded && snapshot.settings.enabled && !snapshot.conflict.pluginName && Boolean(snapshot.currentUser);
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
    if (!available) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError("");
    void Promise.all([getGamesDictionary(), perGameOverallStatistics("all")]).then(([dictionary, items]) => {
      if (cancelled) return;
      const unique = new Map<string, PlaytimeGame>();
      for (const entry of dictionary) unique.set(entry.game.id, entry.game);
      for (const item of items) unique.set(item.game.id, item.game);
      const sortedGames = [...unique.values()].sort((left, right) => left.name.localeCompare(right.name));
      setGames(sortedGames);
      setOverall(items);
      setLoading(false);
    }).catch((cause: unknown) => {
      if (cancelled) return;
      setError(translateBackendError(cause));
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [available, refreshCount, snapshot.currentUser]);

  // `opener` is the row the user pressed; the route-opened window has none, so closing it leaves focus alone.
  const openManageModal = (
    targetGame: PlaytimeGame,
    historyEntry: string | null = null,
    opener: Element | null = null,
  ) => {
    const entry = overall.find((item) => item.game.id === targetGame.id);
    let modal: { Close: () => void } | undefined;
    modal = showModal(
      <ManageGamePlaytimeModal
        game={targetGame}
        currentTotalSeconds={entry?.totalTime ?? 0}
        totalSessions={entry?.totalSessions ?? 0}
        displayTime={snapshot.settings.displayTime}
        localDeviceId={resolvedLocalDeviceId}
        onChanged={(message) => {
          setStatusMessage(message);
          setRefreshCount((count) => count + 1);
        }}
        closeModal={() => modal?.Close()}
        onClosed={() => {
          if (openModalRef.current?.handle === modal) openModalRef.current = null;
          // Steam lost gamepad focus when the dialog closed over a page that is still showing.
          restoreFocusAfterModal(opener);
        }}
      />,
    );
    openModalRef.current = { handle: modal, historyEntry };
  };

  useEffect(() => {
    if (!initialGameId || loading || !available || openedInitialRef.current === initialGameId) return;
    const matched = games.find((game) => game.id === initialGameId);
    if (!matched) return;
    openedInitialRef.current = initialGameId;
    const historyEntry = currentRouteHistoryKey(playtimeAdjustRoute(initialGameId));
    if (historyEntry) {
      if (routeModalEntries.has(historyEntry)) return;
      routeModalEntries.add(historyEntry);
      for (const oldest of routeModalEntries) {
        if (routeModalEntries.size <= MAX_ROUTE_MODAL_ENTRIES) break;
        routeModalEntries.delete(oldest);
      }
    }
    openManageModal(matched, historyEntry);
  }, [available, games, initialGameId, loading]);

  // Close the window with the page so it never floats over another page; a window still open here
  // is restored once if the user comes back to the same history entry.
  useEffect(() => () => {
    const open = openModalRef.current;
    if (!open) return;
    openModalRef.current = null;
    if (open.historyEntry) routeModalEntries.delete(open.historyEntry);
    open.handle.Close();
  }, []);

  const trackedIds = useMemo(() => new Set(overall.map((item) => item.game.id)), [overall]);
  const rankedColors = useMemo(() => rankedGameColors(overall), [overall]);
  const unplayedGames = useMemo(
    () => games.filter((game) => !trackedIds.has(game.id)),
    [games, trackedIds],
  );

  const filteredOverall = useMemo(() => {
    const query = search.trim().toLowerCase();
    const list = overall.filter((item) => !query || item.game.name.toLowerCase().includes(query));
    return list.slice().sort((left, right) => {
      if (sortBy === "name") return left.game.name.localeCompare(right.game.name);
      if (sortBy === "recentlyLaunched") {
        return (right.lastSession?.date ?? "").localeCompare(left.lastSession?.date ?? "")
          || left.game.name.localeCompare(right.game.name);
      }
      return (right.totalTime - left.totalTime) || left.game.name.localeCompare(right.game.name);
    });
  }, [overall, search, sortBy]);

  // Most-played visible games keep their ranked color; colliding ones take a free color.
  const manageColors = useMemo(
    () => assignGameColors(
      filteredOverall.slice().sort((left, right) => right.totalTime - left.totalTime).map((item) => item.game.id),
      rankedColors,
    ),
    [filteredOverall, rankedColors],
  );

  const totalAllTime = useMemo(
    () => overall.reduce((sum, item) => sum + Math.max(0, item.totalTime), 0),
    [overall],
  );
  const maxGameTime = Math.max(0, ...filteredOverall.map((item) => item.totalTime));
  const shownCoverKey = filteredOverall.slice(0, 50).map((item) => `${item.game.id}\0${item.game.name}`).join("\n");

  useEffect(() => {
    if (!available || loading || typeof resolveCovers !== "function") return;
    const missing = filteredOverall
      .slice(0, 50)
      .filter((item) => !requestedCoversRef.current.has(item.game.id) && resolveLandscapeCoverUrls(item.game.id).length === 0)
      .map((item) => ({ game_id: item.game.id, name: item.game.name, allow_online: true }));
    if (missing.length === 0) return;
    for (const item of missing) requestedCoversRef.current.add(item.game_id);
    let cancelled = false;
    void resolveCovers(missing).then((result) => {
      if (cancelled || !result?.covers) return;
      const entries = Object.entries(result.covers).filter(([, url]) => typeof url === "string" && url.length > 0);
      if (entries.length === 0) return;
      setResolvedCovers((previous) => ({ ...previous, ...Object.fromEntries(entries) }));
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [available, loading, shownCoverKey]);

  const openSortMenu = (target?: EventTarget | null) => {
    showContextMenu(
      <Menu label={t("playtimeSetup.sortBy")}>
        {MANAGE_SORT_OPTIONS.map((option) => (
          <MenuItem
            key={option}
            selected={option === sortBy}
            tone={option === sortBy ? "emphasis" : undefined}
            onSelected={() => setSortBy(option)}
          >
            {option === sortBy ? `✓ ${t(`playtimeSetup.sort_${option}`)}` : t(`playtimeSetup.sort_${option}`)}
          </MenuItem>
        ))}
      </Menu>,
      target ?? (typeof window !== "undefined" ? window : (globalThis as unknown as EventTarget)),
    );
  };

  const openAddUnplayedMenu = (target?: EventTarget | null) => {
    if (unplayedGames.length === 0) return;
    showContextMenu(
      <Menu label={t("playtimeScreens.addUnplayedGameTitle")}>
        {unplayedGames.map((game) => (
          <MenuItem key={game.id} onSelected={() => openManageModal(game)}>
            {game.name}
          </MenuItem>
        ))}
      </Menu>,
      target ?? (typeof window !== "undefined" ? window : (globalThis as unknown as EventTarget)),
    );
  };

  const showChrome = snapshot.settingsLoaded && available;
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
                <span className={`${playtimeReportsClass}__activity-title`}>{t("playtimeScreens.managePlaytime")}</span>
                <span className={`${playtimeReportsClass}__activity-subtitle`}>{t("playtimeScreens.managePlaytimeSubtitle")}</span>
              </div>
              {unplayedGames.length > 0 ? (
                <Focusable
                  data-manage-action="add-unplayed"
                  className={`${playtimeReportsClass}__header-btn`}
                  noFocusRing
                  onActivate={(event) => openAddUnplayedMenu(event?.currentTarget ?? null)}
                  onClick={(event) => openAddUnplayedMenu(event.currentTarget)}
                >
                  <span>{`+ ${t("playtimeScreens.addUnplayedGame")}`}</span>
                </Focusable>
              ) : null}
            </Focusable>
          </div>
        </div>
      </>
    );

    content = loading ? <PlayTimeLoadingState /> : error && overall.length === 0 ? (
      <div className={`${playtimeReportsClass}__body`}>
        <PlayTimeMessage error>
          <div>{error}</div>
          <DialogButton className={`${playtimeReportsClass}__action-btn`} onClick={() => setRefreshCount((c) => c + 1)}>
            {t("settings.action.refresh")}
          </DialogButton>
        </PlayTimeMessage>
      </div>
    ) : (
      <div className={playtimeReportsClass}>
        <Focusable flow-children="column" className={`${playtimeReportsClass}__body`}>
          {statusMessage ? (
            <div style={inlineStatusStyle("success")}>{statusMessage}</div>
          ) : null}
          {error ? <PlayTimeMessage error>{error}</PlayTimeMessage> : null}

          <TextField
            label={t("playtimeScreens.filterSearchLabel")}
            value={search}
            onChange={(event) => setSearch(event.currentTarget.value)}
          />

          <Focusable flow-children="column">
            <div className={`${playtimeReportsClass}__list-header`}>
              <span className={`${playtimeReportsClass}__list-title`}>{t("playtimeScreens.trackedGames")}</span>
              <span className={`${playtimeReportsClass}__list-count`}>{formatNumber(filteredOverall.length)}</span>
              <div className={`${playtimeReportsClass}__list-rule`} />
              <Focusable flow-children="row" className={`${playtimeReportsClass}__list-controls`}>
                <Focusable
                  data-manage-action="sort"
                  className={`${playtimeReportsClass}__header-btn`}
                  noFocusRing
                  onActivate={(event) => openSortMenu(event?.currentTarget ?? null)}
                  onClick={(event) => openSortMenu(event.currentTarget)}
                >
                  {sortArrowIcon}
                  <span>{t(`playtimeSetup.sort_${sortBy}`)}</span>
                </Focusable>
              </Focusable>
            </div>

            <Focusable flow-children="column" className={`${playtimeReportsClass}__game-list`}>
              {filteredOverall.length > 0 ? filteredOverall.map((item, index) => (
                <PlayTimeGameRow
                  key={item.game.id}
                  gameId={item.game.id}
                  title={item.game.name}
                  seconds={item.totalTime}
                  maxSeconds={maxGameTime}
                  totalPeriodSeconds={totalAllTime}
                  sessions={item.totalSessions}
                  lastPlayedLabel={item.lastSession?.date ? formatPlaytimeDate(item.lastSession.date) : undefined}
                  displayTime={snapshot.settings.displayTime}
                  coverScale={snapshot.settings.coverScale}
                  barColor={manageColors.get(item.game.id)}
                  resolvedCoverUrl={resolvedCovers[item.game.id]}
                  focusKey={`playtime-manage-${item.game.id}`}
                  initialFocus={index === 0}
                  actionDescription={t("playtimeScreens.adjustTimeHeading")}
                  onActivate={(opener) => openManageModal(item.game, null, opener)}
                />
              )) : (
                <PlayTimeMessage>
                  <div>{search.trim() ? t("playtimeScreens.noMatchingGames") : t("playtimeScreens.noGameActivity")}</div>
                  {search.trim() ? (
                    <DialogButton className={`${playtimeReportsClass}__action-btn`} onClick={() => setSearch("")}>
                      {t("playtimeScreens.clearFilters")}
                    </DialogButton>
                  ) : null}
                </PlayTimeMessage>
              )}
            </Focusable>
          </Focusable>
        </Focusable>
      </div>
    );
  }

  return (
    <PlayTimePageShell
      title={t("playtimeScreens.manualAdjust")}
      scrollable
      hideHeader={showChrome}
      topBar={topBar}
      onOptionsButton={showChrome ? (event) => openSortMenu(event?.currentTarget ?? null) : undefined}
      onOptionsActionDescription={showChrome ? t("playtimeScreens.sortActionHint") : undefined}
      onMenuButton={showChrome ? () => setRefreshCount((count) => count + 1) : undefined}
      onMenuActionDescription={showChrome ? t("playtimeScreens.refreshActionHint") : undefined}
    >
      {content}
    </PlayTimePageShell>
  );
}
