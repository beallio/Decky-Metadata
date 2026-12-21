import {
  ButtonItem,
  ConfirmModal,
  DialogBodyText,
  DialogButton,
  DialogButtonPrimary,
  DialogControlsSection,
  DialogFooter,
  DialogHeader,
  Field,
  Focusable,
  GamepadButton,
  Menu,
  MenuItem,
  ModalRoot,
  NavEntryPositionPreferences,
  TextField,
  ToggleField,
  showContextMenu,
  showModal,
} from "@decky/ui";
import type { GamepadEvent } from "@decky/ui";
import { SettingsSectionHeader } from "../../components/SettingsSectionHeader";
import { SteamActionButton, SteamActionGlyph } from "../../steam/steamGlyph";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  applyManualTimeCorrection,
  cleanupShortSessions,
  deleteGame,
  gameSessions,
  fetchPlaytimeInformation,
  getAllGameAssociations,
  getAllTrackingConfigs,
  getGamesDictionary,
  perGameOverallStatistics,
  resolveCovers,
  statisticsForLastTwoWeeks,
  syncStatus as fetchSyncStatus,
} from "../api";
import type { PlaytimeGame, PlaytimeOverallStats, PlaytimeSession, PlaytimeSyncStatus } from "../api";
import { playtimeController } from "../controller";
import { deviceDisplayName } from "../deviceNames";
import { formatPlaytimeDate, formatPlaytimeDuration, type PlaytimeDisplayTime } from "../formatters";
import { featureConflictNotice } from "../../pluginConflicts";
import { formatNumber, translateBackendError, useT } from "../../i18n";
import { isNativeNonSteamShortcut, isNativeSteamGame, steamInternals } from "../../steam/core";
import { nativeFocusedElement, takeNativeFocus } from "../../steam/nativeFocus";
import { FocusableButton, inlineStatusStyle } from "../../styles";
import { currentRouteHistoryKey } from "../../settingsRoute";
import { DurationControls } from "../components/DurationControls";
import { classifyGameSource, PlayTimeCover, PlayTimeGameRow, resolveLandscapeCoverUrls } from "../components/PlayTimeGameRow";
import { PlayTimeEmptyFocus, PlayTimeLoadingState, PlayTimeMessage, PlayTimePageShell } from "../components/PlayTimePageShell";
import { focusWhenRendered, restoreFocusAfterModal, useOwnedModals } from "../components/ownedModals";
import { PlayTimeScrollPanel } from "../components/PlayTimeScrollPanel";
import {
  confirmDeletePlaytimeSession,
  formatSessionWindowLabel,
  SessionEditModal,
} from "../components/SessionEditModal";
import {
  applyReportFilters,
  countActiveReportFilters,
  DEFAULT_REPORTS_FILTER,
  minSecondsLabelKey,
  ReportsFilterModal,
  type ReportsFilterState,
} from "../components/ReportsFilterModal";
import { assignGameColors, rankedGameColors } from "../gameColors";
import {
  playtimeReportsClass,
  playtimeReportsCss,
} from "../components/reportsStyles";
import { playtimeAdjustRoute } from "../routes";
import { playtimeSetupStore } from "../settings/store";

type ManageSortOption = "mostPlayed" | "recentlyLaunched" | "name";
type ManageModalTab = "adjust" | "sessions";

const MANAGE_SORT_OPTIONS: readonly ManageSortOption[] = ["mostPlayed", "recentlyLaunched", "name"];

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

// Steam history entries whose route-opened Manage window was already shown. Returning to one does
// not reopen it unless the page unmounted while the window was still open (then it is restored once).
const routeModalEntries = new Set<string>();
const MAX_ROUTE_MODAL_ENTRIES = 50;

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

const MANAGE_FOCUS_PREFIX = "playtime-manage-";

/** The picker reorders rows, so hand gamepad focus back to the same game by id. */
function manageRowElement(root: Element | null | undefined, gameId: string): HTMLElement | null {
  if (!root || !gameId) return null;
  return root.querySelector<HTMLElement>(`[data-playtime-focus-key="${MANAGE_FOCUS_PREFIX}${gameId}"]`);
}

/** The sort menu takes focus with it; return to the same game once its nodes are gone. */
function focusManageRow(root: Element | null | undefined, gameId: string): void {
  if (!root || !gameId) return;
  const view = root.ownerDocument.defaultView;
  if (!view || view.closed) return;
  view.setTimeout(() => {
    const target = manageRowElement(root, gameId);
    if (target?.isConnected) takeNativeFocus(target);
  }, 50);
}

const CLEANUP_DISPLAY_TIME: PlaytimeDisplayTime = { showTimeInHours: true, showSeconds: true };

type ShortSessionCleanupResult = { count: number; seconds: number; token: string };

function cleanupChanged(cause: unknown): boolean {
  const code = cause && typeof cause === "object" && "code" in cause ? String(cause.code ?? "") : "";
  const detail = cause instanceof Error ? cause.message : String(cause);
  return `${code} ${detail}`.includes("playtime_cleanup_changed");
}

/**
 * Previews a short-session cleanup, asks before removing anything, then applies that preview's token.
 * A stale token means synced sessions changed; nothing was removed and the player can preview again.
 */
function useShortSessionCleanup(onApplied: (result: ShortSessionCleanupResult, message: string) => void | Promise<void>) {
  const t = useT();
  const showOwned = useOwnedModals();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const busyRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const release = () => {
    busyRef.current = false;
    if (mountedRef.current) setBusy(false);
  };

  const fail = (cause: unknown) => {
    if (!mountedRef.current) return;
    setError(cleanupChanged(cause)
      ? t("playtimeScreens.cleanupChanged")
      : translateBackendError(cause));
  };

  const start = (gameId: string | null, gameName = "") => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setNotice("");
    setError("");
    const opener = nativeFocusedElement();
    void cleanupShortSessions(gameId, null).then((preview) => {
      if (!mountedRef.current) return;
      if (preview.count === 0) {
        setNotice(t("playtimeScreens.cleanupEmpty"));
        release();
        return;
      }
      const seconds = formatPlaytimeDuration(preview.seconds, CLEANUP_DISPLAY_TIME);
      let applying = false;
      let confirm: { Close: () => void } | undefined;
      confirm = showOwned(
        <ConfirmModal
          {...{ focusButton: "secondary" }}
          strTitle={gameId
            ? t("playtimeScreens.cleanupGameTitle", { game: gameName })
            : t("playtimeScreens.cleanupAllTitle")}
          strDescription={t("playtimeScreens.cleanupWarning", { count: preview.count, seconds })}
          strOKButtonText={t("playtimeScreens.cleanupConfirm")}
          strCancelButtonText={t("editor.artwork.cancelAction")}
          bDestructiveWarning
          onOK={async () => {
            if (applying) return;
            applying = true;
            try {
              const result = await cleanupShortSessions(gameId, preview.token);
              if (!mountedRef.current) return;
              confirm?.Close();
              const message = t("playtimeScreens.cleanupDone", {
                count: result.count,
                seconds: formatPlaytimeDuration(result.seconds, CLEANUP_DISPLAY_TIME),
              });
              setNotice(message);
              await onApplied(result, message);
              await playtimeController.refreshOverview();
              restoreFocusAfterModal(opener);
            } catch (cause) {
              confirm?.Close();
              fail(cause);
              if (mountedRef.current) restoreFocusAfterModal(opener);
            } finally {
              release();
            }
          }}
          onCancel={() => {
            confirm?.Close();
            release();
            restoreFocusAfterModal(opener);
          }}
          onEscKeypress={() => {
            confirm?.Close();
            release();
            restoreFocusAfterModal(opener);
          }}
        />,
      );
    }).catch((cause) => {
      fail(cause);
      release();
    });
  };

  const reset = () => {
    setNotice("");
    setError("");
  };

  return { busy, notice, error, start, reset };
}

export type ManageGamePlaytimeModalProps = {
  game: PlaytimeGame;
  currentTotalSeconds: number;
  totalSessions: number;
  displayTime: PlaytimeDisplayTime;
  localDeviceId: string;
  syncStatus?: PlaytimeSyncStatus | null;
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
  syncStatus,
  onChanged,
  closeModal,
  onClosed,
}: ManageGamePlaytimeModalProps): JSX.Element {
  const t = useT();
  useEffect(() => () => onClosed?.(), []);
  const showOwned = useOwnedModals();
  const cleanup = useShortSessionCleanup(async (_result, message) => {
    closeModal?.();
    await onChanged(message);
  });
  const [activeTab, setActiveTab] = useState<ManageModalTab>("adjust");
  const [baseSeconds, setBaseSeconds] = useState(Math.max(0, Math.round(currentTotalSeconds)));
  const [draftSeconds, setDraftSeconds] = useState(Math.max(0, Math.round(currentTotalSeconds)));
  const [exactMode, setExactMode] = useState(false);
  const [sessions, setSessions] = useState<PlaytimeSession[]>([]);
  const [sessionsTotal, setSessionsTotal] = useState(totalSessions);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [sessionsLoadedFor, setSessionsLoadedFor] = useState<string | null>(null);
  const [sessionsError, setSessionsError] = useState("");
  const [sessionsRefresh, setSessionsRefresh] = useState(0);
  const [sessionsHasMore, setSessionsHasMore] = useState(false);
  const [loadingMoreSessions, setLoadingMoreSessions] = useState(false);
  // Rows already read from the backend; differs from `sessions.length` once duplicates are dropped.
  const sessionsOffsetRef = useRef(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pendingSessionFocusRef = useRef<string | null>(null);

  // Prefetch recorded sessions as soon as the modal opens so L1/R1 tab switches never stall or
  // cancel an in-flight load.
  useEffect(() => {
    let cancelled = false;
    setSessionsLoading(true);
    setSessionsError("");
    void gameSessions(game.id, null, null, "all", 0, 50, "newest")
      .then((page) => {
        if (cancelled) return;
        setSessions(page.sessions ?? []);
        sessionsOffsetRef.current = page.sessions?.length ?? 0;
        setSessionsHasMore(Boolean(page.hasNext));
        setSessionsTotal(page.total ?? page.sessions?.length ?? 0);
        setSessionsLoadedFor(game.id);
        setSessionsError("");
        setSessionsLoading(false);
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        setSessionsError(translateBackendError(cause));
        setSessionsLoading(false);
      });
    return () => { cancelled = true; };
  }, [game.id, sessionsRefresh]);

  // Whole seconds end to end: nudges must not round the recorded remainder away.
  const deltaSeconds = draftSeconds - baseSeconds;

  const modalRootRef = useRef<HTMLDivElement>(null);

  // Move focus cleanly to +5m on initial open so controller users start on a safe nudge.
  useEffect(() => {
    const view = modalRootRef.current?.ownerDocument?.defaultView;
    if (!view || view.closed) return;
    const timer = view.setTimeout(() => {
      const root = modalRootRef.current;
      if (!root) return;
      const focused = nativeFocusedElement();
      if (focused && root.contains(focused)) return;
      const target = root.querySelector<HTMLElement>('[data-adjust-nudge="5"]')
        ?? root.querySelector<HTMLElement>("[data-adjust-nudge]");
      if (target?.isConnected) takeNativeFocus(target);
    }, 25);
    return () => view.clearTimeout(timer);
  }, []);

  // Reset the modal scroll pane on tab switches and when the sessions tab finishes loading, never from a background prefetch.
  useEffect(() => {
    if (activeTab !== "sessions") return;
    const scrollEl = modalRootRef.current?.querySelector<HTMLElement>(`.${playtimeReportsClass}__manage-scroll`);
    if (scrollEl) scrollEl.scrollTop = 0;
  }, [activeTab, sessionsLoadedFor]);

  // Move focus to the first older session row after Load older appends rows.
  useEffect(() => {
    const sessionId = pendingSessionFocusRef.current;
    if (!sessionId) return;
    pendingSessionFocusRef.current = null;
    const doc = modalRootRef.current?.ownerDocument;
    takeNativeFocus(doc?.querySelector(`[data-manage-session-edit="${sessionId}"], [data-manage-session-delete="${sessionId}"]`) ?? null);
  }, [sessions]);

  const switchTab = (next: ManageModalTab, fromTabBar = false) => {
    if (next === activeTab) return;
    const focused = nativeFocusedElement();
    const keepOnTabBar = fromTabBar || Boolean(focused?.closest?.("[data-manage-tab]"));
    setActiveTab(next);
    setError("");
    if (next === "sessions" && sessionsLoadedFor !== game.id && sessionsError && !sessionsLoading) {
      setSessionsRefresh((count) => count + 1);
    }
    const scrollEl = modalRootRef.current?.querySelector<HTMLElement>(`.${playtimeReportsClass}__manage-scroll`);
    if (scrollEl) scrollEl.scrollTop = 0;
    const view = modalRootRef.current?.ownerDocument?.defaultView;
    if (!view || view.closed) return;
    view.setTimeout(() => {
      const root = modalRootRef.current;
      if (!root) return;
      if (keepOnTabBar) {
        const tabEl = root.querySelector<HTMLElement>(`[data-manage-tab="${next}"]`);
        if (tabEl?.isConnected) takeNativeFocus(tabEl);
        const nextScroll = root.querySelector<HTMLElement>(`.${playtimeReportsClass}__manage-scroll`);
        if (nextScroll) nextScroll.scrollTop = 0;
        return;
      }
      const target = next === "adjust"
        ? root.querySelector<HTMLElement>('[data-adjust-nudge="5"]')
          ?? root.querySelector<HTMLElement>("[data-adjust-nudge]")
        : root.querySelector<HTMLElement>("[data-manage-session-edit], [data-manage-session-delete]")
          ?? root.querySelector<HTMLElement>('[data-manage-tab="sessions"]')
          ?? root.querySelector<HTMLElement>('[data-manage-action="close"]');
      if (target?.isConnected) takeNativeFocus(target);
      const nextScroll = root.querySelector<HTMLElement>(`.${playtimeReportsClass}__manage-scroll`);
      if (nextScroll) nextScroll.scrollTop = 0;
    }, 20);
  };

  const handleModalButtonDown = (event: GamepadEvent) => {
    const button = event.detail?.button;
    if (button === GamepadButton.BUMPER_LEFT || button === GamepadButton.BUMPER_RIGHT) {
      event.preventDefault?.();
      event.stopPropagation?.();
      switchTab(activeTab === "adjust" ? "sessions" : "adjust");
    }
  };

  const loadMoreSessions = async () => {
    if (loadingMoreSessions) return;
    // Park focus on a recorded row that survives the reload; fall back to Close, which is always there.
    const root = modalRootRef.current;
    const rowButtons = root?.querySelectorAll("[data-manage-session-edit]");
    takeNativeFocus(rowButtons?.[rowButtons.length - 1] ?? root?.querySelector('[data-manage-action="close"]') ?? null);
    setLoadingMoreSessions(true);
    setSessionsError("");
    try {
      const request = olderSessionsRequest(sessions.length, sessionsOffsetRef.current);
      const page = await gameSessions(game.id, null, null, "all", request.offset, request.limit, "newest");
      const received = page.sessions ?? [];
      const seen = new Set(sessions.map((item) => item.sessionId));
      const firstNew = request.replace
        ? received[sessions.length]
        : received.find((item) => item.sessionId && !seen.has(item.sessionId));
      pendingSessionFocusRef.current = firstNew?.sessionId ?? null;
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
      setSessionsError(translateBackendError(cause));
    } finally {
      setLoadingMoreSessions(false);
    }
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
    // Native ConfirmModal, Cancel focused first: a stray A press never deletes a game's history.
    confirmHandle = showOwned(
      <ConfirmModal
        {...{ focusButton: "secondary" }}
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

  // The edited or deleted row is replaced on refresh: land on its replacement, else the first remaining row.
  const refocusAfterSessionChange = (item: PlaytimeSession, newSessionId?: string) => {
    focusWhenRendered(
      modalRootRef.current?.ownerDocument,
      `[data-manage-session-edit="${item.sessionId}"], [data-manage-session-delete="${item.sessionId}"]`,
      [
        ...(newSessionId ? [`[data-manage-session-edit="${newSessionId}"]`] : []),
        "[data-manage-session-edit]",
        "[data-manage-session-delete]",
        '[data-manage-action="load-more-sessions"]',
        '[data-adjust-action="delete-game"]',
        "button.DialogButton",
      ],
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
        onSaved={async (replacedRemote, sessionId) => {
          setSessionsRefresh((count) => count + 1);
          refocusAfterSessionChange(item, sessionId);
          const refreshed = await perGameOverallStatistics("all").catch(() => null);
          const updated = refreshed?.find((entry) => entry.game.id === game.id);
          if (updated) {
            const nextSec = Math.max(0, Math.round(updated.totalTime));
            setBaseSeconds(nextSec);
            setDraftSeconds(nextSec);
          }
          await onChanged(replacedRemote ? t("playtimeScreens.sessionUpdatedSynced") : t("playtimeScreens.sessionUpdated"));
        }}
        onDeleted={async () => {
          setSessionsRefresh((count) => count + 1);
          refocusAfterSessionChange(item);
          const nextSec = Math.max(0, Math.round(baseSeconds - item.duration));
          setBaseSeconds(nextSec);
          setDraftSeconds(nextSec);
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
        refocusAfterSessionChange(item);
        const nextSec = Math.max(0, Math.round(baseSeconds - item.duration));
        setBaseSeconds(nextSec);
        setDraftSeconds(nextSec);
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
    <ModalRoot onCancel={closeModal} onEscKeypress={closeModal}>
      <style>{playtimeReportsCss}</style>
      <Focusable
        ref={modalRootRef}
        flow-children="column"
        noFocusRing
        onButtonDown={handleModalButtonDown}
        className={`${playtimeReportsClass}__manage-modal`}
      >
        <DialogHeader>{game.name}</DialogHeader>
        <DialogBodyText className={`${playtimeReportsClass}__modal-subtitle`}>
          {activeTab === "sessions"
            ? t("playtimeScreens.sessionsSyncNotice")
            : t("playtimeScreens.adjustSyncNotice")}
        </DialogBodyText>

        {/* Pinned zero-slide tab bar with native L1/R1 glyphs (avoids full-screen <Tabs> off-screen slide & double scroll). */}
        <Focusable
          flow-children="row"
          navEntryPreferPosition={NavEntryPositionPreferences?.PREFERRED_CHILD}
          className={`${playtimeReportsClass}__modal-tabs`}
        >
          <span
            className={`${playtimeReportsClass}__bumper`}
            aria-hidden="true"
            onClick={() => switchTab(activeTab === "adjust" ? "sessions" : "adjust")}
          >
            <SteamActionGlyph button={SteamActionButton.LeftBumper} />
          </span>
          <div className={`${playtimeReportsClass}__modal-tabs-center`}>
            <Focusable
              data-manage-tab="adjust"
              noFocusRing
              preferredFocus={activeTab === "adjust"}
              className={`${playtimeReportsClass}__tab${activeTab === "adjust" ? " is-active" : ""}`}
              onActivate={() => switchTab("adjust", true)}
              onClick={() => switchTab("adjust", true)}
              onOKActionDescription={t("playtimeScreens.adjustTotalTab")}
            >
              {t("playtimeScreens.adjustTotalTab")}
            </Focusable>
            <Focusable
              data-manage-tab="sessions"
              noFocusRing
              preferredFocus={activeTab === "sessions"}
              className={`${playtimeReportsClass}__tab${activeTab === "sessions" ? " is-active" : ""}`}
              onActivate={() => switchTab("sessions", true)}
              onClick={() => switchTab("sessions", true)}
              onOKActionDescription={t("playtimeScreens.sessionsTab")}
            >
              {`${t("playtimeScreens.sessionsTab")} (${formatNumber(sessionsTotal)})`}
            </Focusable>
          </div>
          <span
            className={`${playtimeReportsClass}__bumper`}
            aria-hidden="true"
            onClick={() => switchTab(activeTab === "adjust" ? "sessions" : "adjust")}
          >
            <SteamActionGlyph button={SteamActionButton.RightBumper} />
          </span>
        </Focusable>

        {/* Single scrollable body; key={activeTab} gives each tab a clean scrollTop=0 container while header, tabs and footer stay pinned. */}
        <PlayTimeScrollPanel
          key={activeTab}
          flow-children="column"
          className={`${playtimeReportsClass}__manage-scroll`}
        >
          {activeTab === "adjust" ? (
            <>
              <DialogControlsSection style={{ marginTop: 0 }}>
                <div className={`${playtimeReportsClass}__adj-summary`}>
                  <div>
                    <div className={`${playtimeReportsClass}__adj-summary-label`}>
                      {t("playtimeScreens.currentTotal")}
                    </div>
                    <div className={`${playtimeReportsClass}__adj-summary-value`}>
                      {formatPlaytimeDuration(baseSeconds, displayTime)}
                    </div>
                  </div>
                  <div
                    className={`${playtimeReportsClass}__adj-summary-delta${deltaSeconds > 0 ? " is-positive" : deltaSeconds < 0 ? " is-negative" : ""}`}
                  >
                    {deltaLabel}
                  </div>
                  <div className={`${playtimeReportsClass}__adj-summary-right`}>
                    <div className={`${playtimeReportsClass}__adj-summary-label`}>
                      {t("playtimeScreens.newTotal")}
                    </div>
                    <div className={`${playtimeReportsClass}__adj-summary-value`}>
                      {formatPlaytimeDuration(draftSeconds, displayTime)}
                    </div>
                  </div>
                </div>
              </DialogControlsSection>

              <DialogControlsSection>
                <DurationControls
                  seconds={draftSeconds}
                  onChange={(next) => {
                    setDraftSeconds(next);
                    setError("");
                  }}
                  nudgeAttribute="data-adjust-nudge"
                  exact={exactMode}
                  showSectionHeaders
                  disabled={busy}
                />
              </DialogControlsSection>

              <DialogControlsSection>
                <SettingsSectionHeader>{t("playtimeScreens.inputOptionsHeading")}</SettingsSectionHeader>
                <ToggleField
                  {...{ "data-adjust-action": "toggle-exact" }}
                  label={t("playtimeScreens.typeExactTime")}
                  description={t("playtimeScreens.typeExactTimeHint")}
                  checked={exactMode}
                  disabled={busy}
                  onChange={(checked) => setExactMode(checked)}
                />
                <ButtonItem
                  {...{ "data-adjust-action": "reset" }}
                  layout="inline"
                  label={t("playtimeScreens.resetAction")}
                  description={t("playtimeScreens.resetDraftHint", {
                    duration: formatPlaytimeDuration(baseSeconds, displayTime),
                  })}
                  disabled={deltaSeconds === 0 || busy}
                  onClick={() => setDraftSeconds(baseSeconds)}
                >
                  {t("playtimeScreens.resetAction")}
                </ButtonItem>
              </DialogControlsSection>

              {error ? <PlayTimeMessage error>{error}</PlayTimeMessage> : null}
            </>
          ) : (
            <>
              <DialogControlsSection style={{ marginTop: 0 }}>
                <SettingsSectionHeader>{t("playtimeScreens.recordedSessionsHeading")}</SettingsSectionHeader>
                {sessionsError ? <PlayTimeMessage error>{sessionsError}</PlayTimeMessage> : null}
                {sessionsLoading && sessionsLoadedFor !== game.id ? (
                  <PlayTimeMessage>{t("playtimeSetup.loading")}</PlayTimeMessage>
                ) : sessions.length > 0 ? (
                  <Focusable flow-children="column" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    {sessions.map((item, index) => {
                      const isRemote = Boolean(localDeviceId && item.deviceId && item.deviceId !== localDeviceId);
                      const deviceLabel = deviceDisplayName(
                        syncStatus,
                        item.deviceId,
                        localDeviceId,
                        t,
                        isRemote ? t("playtimeScreens.otherDevice") : t("playtimeScreens.thisDevice"),
                      );
                      const isManual = item.migrated === "manually-changed";
                      const isNegative = item.duration < 0;
                      const absSeconds = Math.abs(item.duration);
                      const isShortSession = !isManual && item.duration >= 0 && item.duration < 60;
                      const rowDisplayTime = absSeconds > 0 && absSeconds < 60
                        ? { ...displayTime, showSeconds: true }
                        : displayTime;
                      const durationText = isNegative
                        ? `−${formatPlaytimeDuration(absSeconds, rowDisplayTime)}`
                        : formatPlaytimeDuration(item.duration, rowDisplayTime);
                      const key = item.sessionId ?? `${item.date}-${item.duration}-${index}`;
                      const rowContent = (
                        <>
                          <div className={`${playtimeReportsClass}__session-item-main`}>
                            <div className={`${playtimeReportsClass}__session-item-title`}>
                              {formatSessionWindowLabel(item.date, item.duration)}
                            </div>
                            <div className={`${playtimeReportsClass}__session-item-meta`}>
                              {deviceLabel ? <span>{deviceLabel}</span> : null}
                              {deviceLabel && (isManual || isShortSession) ? <span aria-hidden="true">·</span> : null}
                              {isManual ? (
                                <span className={`${playtimeReportsClass}__session-tag`}>
                                  {t("playtimeScreens.manual")}
                                </span>
                              ) : null}
                              {isShortSession ? (
                                <span className={`${playtimeReportsClass}__session-tag ${playtimeReportsClass}__session-tag--short`}>
                                  {t("playtimeScreens.shortSessionTag")}
                                </span>
                              ) : null}
                            </div>
                          </div>
                          <div className={`${playtimeReportsClass}__session-item-right`}>
                            <span className={`${playtimeReportsClass}__session-item-duration`}>
                              {durationText}
                            </span>
                            {item.sessionId ? (
                              <span className={`${playtimeReportsClass}__session-item-affordance`} aria-hidden="true">
                                {isManual ? "×" : "›"}
                              </span>
                            ) : null}
                          </div>
                        </>
                      );
                      if (!item.sessionId) {
                        return (
                          <div key={key} className={`${playtimeReportsClass}__session-item`}>
                            {rowContent}
                          </div>
                        );
                      }
                      return isManual ? (
                        <Focusable
                          key={key}
                          noFocusRing
                          {...{ "data-manage-session-delete": item.sessionId }}
                          className={`${playtimeReportsClass}__session-item`}
                          onActivate={() => deleteSingleSession(item)}
                          onClick={() => deleteSingleSession(item)}
                          onOKActionDescription={t("playtimeScreens.deleteCorrectionAction")}
                        >
                          {rowContent}
                        </Focusable>
                      ) : (
                        <Focusable
                          key={key}
                          noFocusRing
                          {...{ "data-manage-session-edit": item.sessionId }}
                          className={`${playtimeReportsClass}__session-item`}
                          onActivate={() => openSessionEditor(item)}
                          onClick={() => openSessionEditor(item)}
                          onOKActionDescription={t("playtimeScreens.editSessionTitle")}
                        >
                          {rowContent}
                        </Focusable>
                      );
                    })}
                  </Focusable>
                ) : sessionsError ? null : (
                  <PlayTimeMessage>{t("playtimeScreens.editorNoSessionsRecorded")}</PlayTimeMessage>
                )}

                {sessionsHasMore && !sessionsLoading ? (
                  <Focusable flow-children="row" style={{ display: "flex", justifyContent: "center", paddingTop: 6 }}>
                    <DialogButton
                      {...{ "data-manage-action": "load-more-sessions" }}
                      style={{ width: "auto", minWidth: 0 }}
                      disabled={loadingMoreSessions}
                      onClick={() => { void loadMoreSessions(); }}
                    >
                      {t("playtimeScreens.loadMoreSessions")}
                    </DialogButton>
                  </Focusable>
                ) : null}
              </DialogControlsSection>

              {!(sessionsLoading && sessionsLoadedFor !== game.id) ? (
                <DialogControlsSection>
                  <SettingsSectionHeader>{t("playtimeScreens.maintenanceHeading")}</SettingsSectionHeader>
                  <ButtonItem
                    {...{ "data-manage-action": "cleanup-game" }}
                    layout="inline"
                    label={t("playtimeScreens.cleanupGame")}
                    description={t("playtimeScreens.cleanupGameHint")}
                    disabled={cleanup.busy}
                    onClick={() => cleanup.start(game.id, game.name)}
                  >
                    {t("playtimeScreens.cleanupConfirm")}
                  </ButtonItem>
                  {sessions.length > 0 ? (
                    <div className={`${playtimeReportsClass}__adj-danger-field`}>
                      <ButtonItem
                        {...{ "data-adjust-action": "delete-game" }}
                        layout="inline"
                        label={t("playtimeScreens.deleteGameHistory")}
                        description={t("playtimeScreens.deleteGameHistoryHint")}
                        disabled={busy}
                        onClick={confirmDeleteEntireGame}
                      >
                        {t("playtimeScreens.deleteAction")}
                      </ButtonItem>
                    </div>
                  ) : null}
                </DialogControlsSection>
              ) : null}

              {error ? <PlayTimeMessage error>{error}</PlayTimeMessage> : null}
              {cleanup.notice ? <div style={inlineStatusStyle("success")}>{cleanup.notice}</div> : null}
              {cleanup.error ? <PlayTimeMessage error>{cleanup.error}</PlayTimeMessage> : null}
            </>
          )}
        </PlayTimeScrollPanel>

        {/* Pinned footer stays outside the scroll panel so Apply/Cancel/Close never drift. */}
        <DialogFooter className={`${playtimeReportsClass}__modal-footer`}>
          {activeTab === "adjust" ? (
            <Focusable
              flow-children="row"
              className={`${playtimeReportsClass}__modal-footer-two`}
            >
              <DialogButtonPrimary
                {...{ "data-adjust-action": "apply" }}
                style={{ width: "100%" }}
                disabled={deltaSeconds === 0 || busy}
                onClick={() => { void applyTime(); }}
              >
                {t("playtimeScreens.applyAdjustment")}
              </DialogButtonPrimary>
              <DialogButton
                style={{ width: "100%" }}
                disabled={busy}
                onClick={closeModal}
              >
                {t("editor.artwork.cancelAction")}
              </DialogButton>
            </Focusable>
          ) : (
            <Focusable
              flow-children="row"
              className={`${playtimeReportsClass}__modal-footer-single`}
            >
              <DialogButton
                {...{ "data-manage-action": "close" }}
                disabled={busy}
                onClick={closeModal}
              >
                {t("playtimeScreens.closeAction")}
              </DialogButton>
            </Focusable>
          )}
        </DialogFooter>
      </Focusable>
    </ModalRoot>
  );
}

function LibraryGamePicker({ games, onSelect, closeModal }: {
  games: PlaytimeGame[];
  onSelect: (game: PlaytimeGame) => void;
  closeModal?: () => void;
}) {
  const t = useT();
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(50);
  const query = search.trim().toLowerCase();
  const matches = useMemo(() => query ? games.filter((game) => game.name.toLowerCase().includes(query)) : games, [games, query]);

  return (
    <ModalRoot onCancel={closeModal} onEscKeypress={closeModal}>
      <style>{playtimeReportsCss}</style>
      <div className={`${playtimeReportsClass}__manage-modal`}>
        <DialogHeader>{t("playtimeScreens.addUnplayedGameTitle")}</DialogHeader>
        <DialogBodyText className={`${playtimeReportsClass}__modal-subtitle`}>
          {t("playtimeScreens.addUnplayedGameHint")}
        </DialogBodyText>
        <Focusable
          flow-children="column"
          style={{ display: "flex", flexDirection: "column", gap: 6, flex: "1 1 auto", minHeight: 0, minWidth: 0 }}
        >
          <TextField
            label={t("playtimeScreens.filterSearchLabel")}
            value={search}
            onChange={(event) => {
              setSearch(event.currentTarget.value);
              setLimit(50);
            }}
          />
          <SettingsSectionHeader>
            {`${t("playtimeScreens.eligibleGamesHeading")} · ${formatNumber(matches.length)}`}
          </SettingsSectionHeader>
          {matches.length === 0 ? <PlayTimeMessage>{t("playtimeScreens.noMatchingGames")}</PlayTimeMessage> : (
            <PlayTimeScrollPanel flow-children="column" className={`${playtimeReportsClass}__manage-scroll`}>
              <Focusable flow-children="column" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {matches.slice(0, limit).map((game, index) => {
                  const sourceLabel = classifyGameSource(game.id) === "steam"
                    ? t("playtimeScreens.filterSourceSteam")
                    : t("playtimeScreens.filterSourceNonSteam");
                  const activate = () => {
                    closeModal?.();
                    onSelect(game);
                  };
                  return (
                    <Focusable
                      key={game.id}
                      noFocusRing
                      {...{ "data-library-game": game.id, "data-library-index": index }}
                      className={`${playtimeReportsClass}__session-item`}
                      onActivate={activate}
                      onClick={activate}
                      onOKActionDescription={t("playtimeScreens.addUnplayedGame")}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 12, flex: "1 1 0", minWidth: 0 }}>
                        <div className={`${playtimeReportsClass}__cover-wrap ${playtimeReportsClass}__picker-thumb`}>
                          <PlayTimeCover
                            gameId={game.id}
                            title={game.name}
                            coverUrls={resolveLandscapeCoverUrls(game.id)}
                            lazy
                          />
                        </div>
                        <div className={`${playtimeReportsClass}__session-item-main`}>
                          <div className={`${playtimeReportsClass}__session-item-title`}>{game.name}</div>
                          <div className={`${playtimeReportsClass}__session-item-meta`}>
                            <span>{sourceLabel}</span>
                          </div>
                        </div>
                      </div>
                      <span className={`${playtimeReportsClass}__session-item-affordance`} aria-hidden="true">›</span>
                    </Focusable>
                  );
                })}
                {matches.length > limit && (
                  <DialogButton
                    key={`next-${limit}`}
                    data-library-next={limit}
                    onClick={() => {
                      setLimit(limit + 50);
                      focusWhenRendered(nativeFocusedElement()?.ownerDocument, `[data-library-next="${limit}"]`, [`[data-library-index="${limit}"]`]);
                    }}
                  >
                    {t("playtimeScreens.next")}
                  </DialogButton>
                )}
              </Focusable>
            </PlayTimeScrollPanel>
          )}
        </Focusable>
        <DialogFooter className={`${playtimeReportsClass}__modal-footer`}>
          <Focusable flow-children="row" className={`${playtimeReportsClass}__modal-footer-single`}>
            <DialogButton onClick={closeModal}>{t("editor.artwork.cancelAction")}</DialogButton>
          </Focusable>
        </DialogFooter>
      </div>
    </ModalRoot>
  );
}

export type ManualAdjustPageProps = { initialGameId?: string };

export function ManualAdjustPage({ initialGameId = "" }: ManualAdjustPageProps = {}): JSX.Element {
  const t = useT();
  const snapshot = useSyncExternalStore(playtimeController.subscribe, playtimeController.getSnapshot);
  const setupSnapshot = useSyncExternalStore(playtimeSetupStore.subscribe, playtimeSetupStore.getSnapshot);
  const [localDeviceId, setLocalDeviceId] = useState<string>(setupSnapshot.syncStatus?.device_id ?? "");
  const [localSyncStatus, setLocalSyncStatus] = useState<PlaytimeSyncStatus | null>(null);
  const [games, setGames] = useState<PlaytimeGame[]>([]);
  const [overall, setOverall] = useState<PlaytimeOverallStats[]>([]);
  const [recentIds, setRecentIds] = useState<Set<string>>(() => new Set());
  const [resolvedCovers, setResolvedCovers] = useState<Record<string, string>>({});
  const [filters, setFilters] = useState<ReportsFilterState>(() => ({ ...DEFAULT_REPORTS_FILTER }));
  const [sortBy, setSortBy] = useState<ManageSortOption>("mostPlayed");
  const [loading, setLoading] = useState(true);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [refreshCount, setRefreshCount] = useState(0);
  const [error, setError] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const openedInitialRef = useRef<string>("");
  const showOwned = useOwnedModals();
  const cleanup = useShortSessionCleanup(async () => {
    setRefreshCount((count) => count + 1);
  });
  const startCleanup = (gameId: string | null, gameName?: string) => {
    setStatusMessage("");
    cleanup.start(gameId, gameName);
  };
  const addedGame = useRef("");
  const requestedCoversRef = useRef<Set<string>>(new Set());
  // Last game row the user focused, so a sort menu opened from the toolbar can return to it.
  const focusedGameRef = useRef("");
  // The page's own window: rows live in Big Picture's document, not the plugin's.
  const shellRef = useRef<HTMLDivElement | null>(null);
  // The Manage window this page opened, if it is still showing.
  const openModalRef = useRef<{ handle: { Close: () => void }; historyEntry: string | null } | null>(null);
  // Big Picture starts on the search field; the first game gets focus once, on the initial load only.
  const initialFocusDoneRef = useRef(false);
  const pendingFilterFocusRef = useRef(false);

  const available = snapshot.settingsLoaded && snapshot.settings.enabled && !snapshot.conflict.pluginName && Boolean(snapshot.currentUser);
  const account = String(snapshot.currentUser ?? "");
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
    if (!available) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError("");
    void Promise.all([
      fetchPlaytimeInformation("all"), perGameOverallStatistics("all"),
      getGamesDictionary(), getAllTrackingConfigs(), getAllGameAssociations(),
      typeof statisticsForLastTwoWeeks === "function"
        ? statisticsForLastTwoWeeks("all").catch(() => [])
        : Promise.resolve([]),
    ]).then(([information, items, dictionary, configs, associations, recent]) => {
      if (cancelled) return;
      // Both reports exclude hidden/ignored identities. Absence from totals alone never means zero.
      const unique = new Map<string, PlaytimeGame>();
      for (const entry of information) {
        if (entry.lastPlayedDate == null && entry.totalTime === 0) unique.set(entry.game.id, entry.game);
      }
      // Only Steam games unknown to PlayTime may bypass the canonical report above.
      const known = new Set(dictionary.map(({ game }) => game.id));
      for (const { gameId, status } of configs) {
        if (status === "hidden" || status === "ignore") known.add(gameId);
      }
      for (const { parentGameId, childGameId } of associations) {
        known.add(parentGameId);
        known.add(childGameId);
      }
      const apps = steamInternals().appStore?.allApps;
      if (Array.isArray(apps)) {
        for (const app of apps) {
          if (!app?.appid || !app.display_name || ("visible_in_game_list" in app && !app.visible_in_game_list)) continue;
          const id = String(app.appid);
          if (!known.has(id) && (isNativeSteamGame(app) || isNativeNonSteamShortcut(app))) {
            unique.set(id, { id, name: app.display_name });
          }
        }
      }
      for (const item of items) unique.set(item.game.id, item.game);
      const sortedGames = [...unique.values()].sort((left, right) => left.name.localeCompare(right.name));
      setGames(sortedGames);
      setOverall(items);
      setRecentIds(new Set((recent ?? []).map((entry) => entry.game.id)));
      setLoadedFor(account);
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
    // Rows stay mounted while a reload runs; their totals are stale until it lands, and Apply sends an absolute total.
    if (loading) return;
    const entry = overall.find((item) => item.game.id === targetGame.id);
    let modal: { Close: () => void } | undefined;
    modal = showModal(
      <ManageGamePlaytimeModal
        game={targetGame}
        currentTotalSeconds={entry?.totalTime ?? 0}
        totalSessions={entry?.totalSessions ?? 0}
        displayTime={snapshot.settings.displayTime}
        localDeviceId={resolvedLocalDeviceId}
        syncStatus={syncStatus}
        onChanged={(message) => {
          if (!entry) {
            addedGame.current = targetGame.id;
            setFilters({ ...DEFAULT_REPORTS_FILTER });
          }
          cleanup.reset();
          setStatusMessage(message);
          setRefreshCount((count) => count + 1);
        }}
        closeModal={() => modal?.Close()}
        onClosed={() => {
          if (openModalRef.current?.handle === modal) openModalRef.current = null;
          // Steam lost gamepad focus when the dialog closed over a page that is still showing.
          // The totals may have reordered the list, so prefer the same game's row over the old node.
          restoreFocusAfterModal(manageRowElement(shellRef.current, targetGame.id) ?? opener);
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
  const unplayedGames = useMemo(
    () => games.filter((game) => !trackedIds.has(game.id)),
    [games, trackedIds],
  );
  const barColorByGameId = useMemo(() => {
    const ranked = rankedGameColors(overall);
    const byTime = overall.slice().sort((left, right) => right.totalTime - left.totalTime);
    return assignGameColors(byTime.map((item) => item.game.id), ranked);
  }, [overall]);
  const totalTime = useMemo(
    () => overall.reduce((sum, item) => sum + Math.max(0, item.totalTime), 0),
    [overall],
  );
  const maxGameTime = useMemo(
    () => overall.reduce((max, item) => (item.totalTime > max ? item.totalTime : max), 0),
    [overall],
  );
  const activeFilterCount = countActiveReportFilters(filters);

  const filteredOverall = useMemo(() => {
    const filterable = overall.map((item) => ({
      ...item,
      sessions: item.totalSessions,
    }));
    const list = applyReportFilters(filterable, filters, recentIds);
    return list.slice().sort((left, right) => {
      if (sortBy === "name") return left.game.name.localeCompare(right.game.name);
      if (sortBy === "recentlyLaunched") {
        return (right.lastSession?.date ?? "").localeCompare(left.lastSession?.date ?? "")
          || left.game.name.localeCompare(right.game.name);
      }
      return (right.totalTime - left.totalTime) || left.game.name.localeCompare(right.game.name);
    });
  }, [overall, filters, recentIds, sortBy]);

  useEffect(() => {
    if (initialFocusDoneRef.current || loading || !account || loadedFor !== account) return;
    initialFocusDoneRef.current = true;
    // A route-opened Manage window owns focus; the page row must not steal it back.
    if (initialGameId) return;
    const first = filteredOverall[0];
    if (first) focusManageRow(shellRef.current, first.game.id);
  }, [loading, loadedFor, account, initialGameId, filteredOverall]);

  useEffect(() => {
    if (loading || !addedGame.current) return;
    focusManageRow(shellRef.current, addedGame.current);
    addedGame.current = "";
  }, [loading, overall]);

  useEffect(() => {
    if (!pendingFilterFocusRef.current) return;
    pendingFilterFocusRef.current = false;
    const root = shellRef.current;
    if (!root) return;
    const view = root.ownerDocument?.defaultView;
    if (!view || view.closed) return;
    const timer = view.setTimeout(() => {
      const first = filteredOverall[0];
      const target = (first ? manageRowElement(root, first.game.id) : null)
        ?? root.querySelector<HTMLElement>('[data-manage-action="clear-filters"]')
        ?? root.querySelector<HTMLElement>('[data-manage-action="filter"]');
      if (target?.isConnected) takeNativeFocus(target);
    }, 50);
    return () => view.clearTimeout(timer);
  }, [filters, filteredOverall]);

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

  const applyManageFilters = (nextFilter: ReportsFilterState) => {
    pendingFilterFocusRef.current = true;
    setFilters(nextFilter);
  };

  const openFilterModal = () => {
    let modal: { Close: () => void } | undefined;
    modal = showOwned(
      <ReportsFilterModal
        initialFilter={filters}
        initialScope="all"
        showScope={false}
        onApply={(nextFilter) => applyManageFilters(nextFilter)}
        closeModal={() => modal?.Close()}
      />,
    );
  };

  const openSortMenu = (target?: EventTarget | null) => {
    const focusedKey = nativeFocusedElement()?.closest?.("[data-playtime-focus-key]")?.getAttribute("data-playtime-focus-key") ?? "";
    const originGameId = focusedKey.startsWith(MANAGE_FOCUS_PREFIX)
      ? focusedKey.slice(MANAGE_FOCUS_PREFIX.length)
      : focusedGameRef.current;
    showContextMenu(
      <Menu label={t("playtimeSetup.sortBy")}>
        {MANAGE_SORT_OPTIONS.map((option) => (
          <MenuItem
            key={option}
            selected={option === sortBy}
            tone={option === sortBy ? "emphasis" : undefined}
            onSelected={() => {
              setSortBy(option);
              focusManageRow(shellRef.current, originGameId);
            }}
          >
            {option === sortBy ? `✓ ${t(`playtimeSetup.sort_${option}`)}` : t(`playtimeSetup.sort_${option}`)}
          </MenuItem>
        ))}
      </Menu>,
      target ?? (typeof window !== "undefined" ? window : (globalThis as unknown as EventTarget)),
    );
  };

  const openLibraryPicker = () => {
    const opener = nativeFocusedElement();
    showOwned(<LibraryGamePicker games={unplayedGames} onSelect={(game) => openManageModal(game, null, opener)} />);
  };

  const openMoreMenu = (target?: EventTarget | null) => {
    showContextMenu(
      <Menu label={t("playtimeSetup.otherActions")}>
        {unplayedGames.length > 0 ? (
          <MenuItem
            disabled={loading || loadedFor !== account || !!error}
            onSelected={openLibraryPicker}
          >
            {t("playtimeScreens.addUnplayedGame")}
          </MenuItem>
        ) : null}
        <MenuItem
          disabled={loading || loadedFor !== account || cleanup.busy}
          onSelected={() => startCleanup(null)}
        >
          {t("playtimeScreens.cleanupAll")}
        </MenuItem>
        <MenuItem onSelected={() => setRefreshCount((count) => count + 1)}>
          {t("settings.action.refresh")}
        </MenuItem>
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
            <div className={`${playtimeReportsClass}__activity-header-row`}>
              <span className={`${playtimeReportsClass}__activity-title`}>{t("playtimeScreens.managePlaytime")}</span>
            </div>
          </div>
        </div>
      </>
    );

    content = loading && loadedFor !== account ? <PlayTimeLoadingState /> : error && overall.length === 0 ? (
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
          {cleanup.notice ? <div style={inlineStatusStyle("success")}>{cleanup.notice}</div> : null}
          {error ? <PlayTimeMessage error>{error}</PlayTimeMessage> : null}
          {cleanup.error ? <PlayTimeMessage error>{cleanup.error}</PlayTimeMessage> : null}

          <Focusable flow-children="column">
            <div className={`${playtimeReportsClass}__list-header`}>
              <span className={`${playtimeReportsClass}__list-title`}>{t("playtimeScreens.trackedGames")}</span>
              <span className={`${playtimeReportsClass}__list-count`}>{formatNumber(filteredOverall.length)}</span>
              <div className={`${playtimeReportsClass}__list-rule`} />
              <Focusable flow-children="row" className={`${playtimeReportsClass}__list-controls`}>
                <FocusableButton
                  data-manage-action="filter"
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
                  data-manage-action="sort"
                  className={`${playtimeReportsClass}__header-btn`}
                  onClick={(event) => openSortMenu(event.currentTarget)}
                  onOKActionDescription={t("playtimeScreens.sortActionHint")}
                >
                  {sortArrowIcon}
                  <span>{t(`playtimeSetup.sort_${sortBy}`)}</span>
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
                  data-manage-action="clear-filters"
                  className={`${playtimeReportsClass}__pill ${playtimeReportsClass}__pill--accent ${playtimeReportsClass}__pill--clear`}
                  onClick={() => applyManageFilters({ ...DEFAULT_REPORTS_FILTER })}
                  onOKActionDescription={t("playtimeScreens.clearFilters")}
                >
                  {t("playtimeScreens.clearFilters")}
                </FocusableButton>
              </Focusable>
            ) : null}

            <Focusable flow-children="column" className={`${playtimeReportsClass}__game-list`}>
              {filteredOverall.length > 0 ? filteredOverall.map((item, index) => (
                <PlayTimeGameRow
                  key={item.game.id}
                  gameId={item.game.id}
                  title={item.game.name}
                  seconds={item.totalTime}
                  maxSeconds={maxGameTime}
                  totalPeriodSeconds={totalTime}
                  sharePeriod="allTime"
                  sessions={item.totalSessions}
                  lastPlayedLabel={item.lastSession?.date ? formatPlaytimeDate(item.lastSession.date) : undefined}
                  displayTime={snapshot.settings.displayTime}
                  coverScale={snapshot.settings.coverScale}
                  recent={recentIds.has(item.game.id)}
                  barColor={barColorByGameId.get(item.game.id)}
                  resolvedCoverUrl={resolvedCovers[item.game.id]}
                  onCoverMissing={handleCoverMissing}
                  focusKey={`${MANAGE_FOCUS_PREFIX}${item.game.id}`}
                  initialFocus={index === 0}
                  actionDescription={t("playtimeScreens.adjustTimeHeading")}
                  onFocus={() => { focusedGameRef.current = item.game.id; }}
                  onActivate={(opener) => {
                    focusedGameRef.current = item.game.id;
                    openManageModal(item.game, null, opener);
                  }}
                />
              )) : activeFilterCount > 0 && overall.length > 0 ? (
                <PlayTimeMessage>
                  <div>{t("playtimeScreens.noMatchingGames")}</div>
                  <DialogButton
                    className={`${playtimeReportsClass}__action-btn`}
                    onClick={() => applyManageFilters({ ...DEFAULT_REPORTS_FILTER })}
                  >
                    {t("playtimeScreens.clearFilters")}
                  </DialogButton>
                </PlayTimeMessage>
              ) : (
                <PlayTimeMessage>
                  <div>{t("playtimeScreens.noGameActivity")}</div>
                </PlayTimeMessage>
              )}
            </Focusable>
          </Focusable>

          <DialogControlsSection>
            <SettingsSectionHeader>{t("playtimeScreens.maintenanceHeading")}</SettingsSectionHeader>
            {unplayedGames.length > 0 ? (
              <ButtonItem
                {...{ "data-manage-action": "add-unplayed" }}
                layout="inline"
                label={t("playtimeScreens.addUnplayedGame")}
                description={t("playtimeScreens.addUnplayedGameHint")}
                disabled={loading || loadedFor !== account || !!error}
                onClick={openLibraryPicker}
              >
                {t("playtimeScreens.addAction")}
              </ButtonItem>
            ) : null}
            <ButtonItem
              {...{ "data-manage-action": "cleanup-all" }}
              layout="inline"
              label={t("playtimeScreens.cleanupAll")}
              description={t("playtimeScreens.cleanupAllHint")}
              disabled={loading || loadedFor !== account || cleanup.busy}
              onClick={() => startCleanup(null)}
            >
              {t("playtimeScreens.cleanupConfirm")}
            </ButtonItem>
          </DialogControlsSection>
        </Focusable>
      </div>
    );
  }

  return (
    <PlayTimePageShell
      title={t("playtimeScreens.manualAdjust")}
      scrollable
      shellRef={shellRef}
      hideHeader={showChrome}
      topBar={topBar}
      onSecondaryButton={showChrome ? openFilterModal : undefined}
      onSecondaryActionDescription={showChrome ? t("editor.artwork.filterActionHint") : undefined}
      onOptionsButton={showChrome ? (event) => openSortMenu(event?.currentTarget ?? null) : undefined}
      onOptionsActionDescription={showChrome ? t("playtimeScreens.sortActionHint") : undefined}
      onMenuButton={showChrome ? (event) => openMoreMenu(event?.currentTarget ?? null) : undefined}
      onMenuActionDescription={showChrome ? t("playtimeSetup.otherActions") : undefined}
    >
      {content}
    </PlayTimePageShell>
  );
}
