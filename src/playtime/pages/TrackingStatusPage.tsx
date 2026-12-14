import {
  ButtonItem,
  ConfirmModal,
  DialogButton,
  DialogButtonPrimary,
  DialogControlsSection,
  DialogFooter,
  DialogHeader,
  DropdownItem,
  Field,
  Focusable,
  Menu,
  MenuItem,
  MenuSeparator,
  ModalRoot,
  TextField,
  showContextMenu,
} from "@decky/ui";
import { SettingsSectionHeader } from "../../components/SettingsSectionHeader";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  getAllTrackingConfigs,
  getGamesDictionary,
  perGameOverallStatistics,
  removeGameTrackingStatus,
  resolveCovers,
  setGameTrackingStatus,
} from "../api";
import type { PlaytimeGame, TrackingConfig, TrackingStatus } from "../api";
import { playtimeController } from "../controller";
import { formatPlaytimeDuration, type PlaytimeDisplayTime } from "../formatters";
import { featureConflictNotice } from "../../pluginConflicts";
import { formatNumber, translateBackendError, useT } from "../../i18n";
import { nativeFocusedElement, takeNativeFocus } from "../../steam/nativeFocus";
import { BusySpinner, FocusableButton } from "../../styles";
import { classifyGameSource, PlayTimeCover, resolveLandscapeCoverUrls } from "../components/PlayTimeGameRow";
import { focusWhenRendered, restoreFocusAfterModal, useOwnedModals } from "../components/ownedModals";
import { PlayTimeEmptyFocus, PlayTimeLoadingState, PlayTimeMessage, PlayTimePageShell } from "../components/PlayTimePageShell";
import { PlayTimeScrollPanel } from "../components/PlayTimeScrollPanel";
import { playtimeReportsClass, playtimeReportsCss } from "../components/reportsStyles";

type RuleMode = Exclude<TrackingStatus, "default">;
type RuleFilter = "all" | RuleMode;
type RuleSort = "name" | "status" | "playtime";
type SourceFilter = "all" | "steam" | "nonSteam";

const NEW_RULE_OPTIONS: readonly RuleMode[] = ["pause", "hidden", "ignore"];
const RULE_SORT_OPTIONS: readonly RuleSort[] = ["name", "status", "playtime"];
const SOURCE_OPTIONS: readonly SourceFilter[] = ["all", "steam", "nonSteam"];
const STATUS_ORDER: Record<RuleMode, number> = { pause: 0, hidden: 1, ignore: 2 };

const MODE_LABEL_KEYS: Record<RuleMode, string> = {
  pause: "playtimeScreens.trackingModePauseLabel",
  hidden: "playtimeScreens.trackingModeHiddenLabel",
  ignore: "playtimeScreens.trackingModeIgnoreLabel",
};

const MODE_DESC_KEYS: Record<RuleMode, string> = {
  pause: "playtimeScreens.trackingModePauseDesc",
  hidden: "playtimeScreens.trackingModeHiddenDesc",
  ignore: "playtimeScreens.trackingModeIgnoreDesc",
};

const MODE_SHORT_KEYS: Record<RuleMode, string> = {
  pause: "playtimeScreens.pause",
  hidden: "playtimeScreens.hidden",
  ignore: "playtimeScreens.ignore",
};

const SOURCE_LABEL_KEYS: Record<SourceFilter, string> = {
  all: "playtimeScreens.filterSourceAll",
  steam: "playtimeScreens.filterSourceSteam",
  nonSteam: "playtimeScreens.filterSourceNonSteam",
};

const SORT_LABEL_KEYS: Record<RuleSort, string> = {
  name: "playtimeSetup.sort_name",
  status: "playtimeScreens.trackingSortMode",
  playtime: "playtimeSetup.sort_mostPlayed",
};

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

const chevronDownIcon = (
  <svg width="11" height="11" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
    <path d="M2 4l4 4.5L10 4H2z" />
  </svg>
);

const trashIcon = (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 6h18" />
    <path d="M8 6V4h8v2" />
    <path d="M19 6l-1 14H6L5 6" />
    <path d="M10 11v6M14 11v6" />
  </svg>
);

function RuleGameFilterModal({
  initialSearch,
  initialSource,
  onApply,
  closeModal,
}: {
  initialSearch: string;
  initialSource: SourceFilter;
  onApply(search: string, source: SourceFilter): void;
  closeModal?: () => void;
}): JSX.Element {
  const t = useT();
  const [draftSearch, setDraftSearch] = useState(initialSearch);
  const [draftSource, setDraftSource] = useState<SourceFilter>(initialSource);

  const canReset = draftSearch.trim().length > 0 || draftSource !== "all";
  const sourceOptions = SOURCE_OPTIONS.map((option) => ({
    data: option,
    label: t(SOURCE_LABEL_KEYS[option]),
  }));

  const apply = () => {
    onApply(draftSearch.trim(), draftSource);
    closeModal?.();
  };

  return (
    <ConfirmModal
      strTitle={t("editor.artwork.filterButton")}
      strOKButtonText={t("editor.artwork.applyFilters")}
      strCancelButtonText={t("editor.artwork.cancelAction")}
      onOK={apply}
      onCancel={closeModal}
      onEscKeypress={closeModal}
    >
      <DialogControlsSection style={{ marginTop: 0 }}>
        <TextField
          label={t("playtimeScreens.filterSearchLabel")}
          description={t("playtimeScreens.filterSearchPlaceholder")}
          bShowClearAction
          value={draftSearch}
          onChange={(event) => {
            const next = event.currentTarget?.value ?? event.target?.value ?? "";
            setDraftSearch(next);
          }}
        />
        <DropdownItem
          label={t("playtimeScreens.filterSourceHeading")}
          selectedOption={draftSource}
          rgOptions={sourceOptions}
          onChange={(option) => setDraftSource(option.data as SourceFilter)}
        />
        <ButtonItem
          layout="inline"
          disabled={!canReset}
          onClick={() => {
            setDraftSearch("");
            setDraftSource("all");
          }}
        >
          {t("editor.artwork.resetFilters")}
        </ButtonItem>
      </DialogControlsSection>
    </ConfirmModal>
  );
}

function AddRuleModal({
  games,
  playtimeByGame,
  displayTime,
  resolvedCovers: initialCovers,
  onSave,
  closeModal,
}: {
  games: PlaytimeGame[];
  playtimeByGame: ReadonlyMap<string, number>;
  displayTime: PlaytimeDisplayTime;
  resolvedCovers: Readonly<Record<string, string>>;
  onSave(gameId: string, status: RuleMode): Promise<void>;
  closeModal?: () => void;
}): JSX.Element {
  const t = useT();
  const showOwned = useOwnedModals();
  const modalRef = useRef<HTMLDivElement | null>(null);
  const requestedCoversRef = useRef<Set<string>>(new Set());
  const pendingFilterFocusRef = useRef(false);
  const [step, setStep] = useState<1 | 2>(1);
  const [search, setSearch] = useState("");
  const [source, setSource] = useState<SourceFilter>("all");
  const [limit, setLimit] = useState(50);
  const [covers, setCovers] = useState<Record<string, string>>(() => ({ ...initialCovers }));
  const [selectedGame, setSelectedGame] = useState<PlaytimeGame | null>(null);
  const [status, setStatus] = useState<RuleMode>("pause");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const query = search.trim().toLowerCase();
  const activeFilterCount = (query.length > 0 ? 1 : 0) + (source !== "all" ? 1 : 0);
  const matches = useMemo(
    () => games.filter((game) => {
      if (source !== "all" && classifyGameSource(game.id) !== source) return false;
      if (query && !game.name.toLowerCase().includes(query)) return false;
      return true;
    }),
    [games, source, query],
  );

  // Resolve backend covers for visible eligible games (matches ReportsPage / ManualAdjustPage).
  const shownCoverKey = matches.slice(0, limit).map((game) => `${game.id}\0${game.name}`).join("\n");
  useEffect(() => {
    if (typeof resolveCovers !== "function") return;
    const missing = matches
      .slice(0, limit)
      .filter((game) => !covers[game.id] && !requestedCoversRef.current.has(game.id) && resolveLandscapeCoverUrls(game.id).length === 0)
      .map((game) => ({ game_id: game.id, name: game.name, allow_online: true }));
    if (missing.length === 0) return;
    for (const item of missing) requestedCoversRef.current.add(item.game_id);
    let cancelled = false;
    void resolveCovers(missing).then((result) => {
      if (cancelled || !result?.covers) return;
      const entries = Object.entries(result.covers).filter(([, url]) => typeof url === "string" && url.length > 0);
      if (entries.length === 0) return;
      setCovers((previous) => ({ ...previous, ...Object.fromEntries(entries) }));
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [shownCoverKey]);

  const handleCoverMissing = (gameId: string, name: string) => {
    if (typeof resolveCovers !== "function" || requestedCoversRef.current.has(gameId)) return;
    requestedCoversRef.current.add(gameId);
    void resolveCovers([{ game_id: gameId, name, allow_online: true }]).then((result) => {
      const url = result?.covers?.[gameId];
      if (typeof url === "string" && url.length > 0) {
        setCovers((previous) => (previous[gameId] === url ? previous : { ...previous, [gameId]: url }));
      }
    }).catch(() => undefined);
  };

  // Land focus on the first eligible game when Step 1 opens (or after filtering), and on the active mode on Step 2.
  useEffect(() => {
    const root = modalRef.current;
    const view = root?.ownerDocument?.defaultView;
    if (!root || !view || view.closed) return;
    const timer = view.setTimeout(() => {
      if (step === 2) {
        const target = root.querySelector<HTMLElement>(`[data-tracking-option="${status}"]`);
        if (target?.isConnected) takeNativeFocus(target);
        return;
      }
      const target = root.querySelector<HTMLElement>("[data-tracking-pick]")
        ?? root.querySelector<HTMLElement>('[data-tracking-action="clear-pick-filters"]')
        ?? root.querySelector<HTMLElement>('[data-tracking-action="pick-filter"]');
      if (target?.isConnected) takeNativeFocus(target);
    }, 30);
    return () => view.clearTimeout(timer);
  }, [step]);

  useEffect(() => {
    if (!pendingFilterFocusRef.current || step !== 1) return;
    pendingFilterFocusRef.current = false;
    const root = modalRef.current;
    const view = root?.ownerDocument?.defaultView;
    if (!root || !view || view.closed) return;
    const timer = view.setTimeout(() => {
      const target = root.querySelector<HTMLElement>("[data-tracking-pick]")
        ?? root.querySelector<HTMLElement>('[data-tracking-action="clear-pick-filters"]')
        ?? root.querySelector<HTMLElement>('[data-tracking-action="pick-filter"]');
      if (target?.isConnected) takeNativeFocus(target);
    }, 50);
    return () => view.clearTimeout(timer);
  }, [search, source, step, matches.length]);

  const applyFilters = (nextSearch: string, nextSource: SourceFilter) => {
    pendingFilterFocusRef.current = true;
    setSearch(nextSearch);
    setSource(nextSource);
    setLimit(50);
  };

  const openFilterModal = () => {
    if (busy) return;
    let handle: { Close: () => void } | undefined;
    handle = showOwned(
      <RuleGameFilterModal
        initialSearch={search}
        initialSource={source}
        onApply={applyFilters}
        closeModal={() => handle?.Close()}
      />,
    );
  };

  const handleBackOrClose = () => {
    if (busy) return;
    if (step === 2) {
      setStep(1);
      setError("");
      return;
    }
    closeModal?.();
  };

  const save = async () => {
    if (!selectedGame || busy) return;
    setBusy(true);
    setError("");
    try {
      await onSave(selectedGame.id, status);
      closeModal?.();
    } catch (cause: unknown) {
      setError(translateBackendError(cause));
    } finally {
      setBusy(false);
    }
  };

  const selectedSeconds = selectedGame ? (playtimeByGame.get(selectedGame.id) ?? 0) : 0;
  const selectedSourceLabel = selectedGame
    ? (classifyGameSource(selectedGame.id) === "steam"
      ? t("playtimeScreens.filterSourceSteam")
      : t("playtimeScreens.filterSourceNonSteam"))
    : "";

  return (
    <ModalRoot
      onCancel={handleBackOrClose}
      onEscKeypress={handleBackOrClose}
      bDisableBackgroundDismiss={busy}
    >
      <style>{playtimeReportsCss}</style>
      <div ref={modalRef} className={`${playtimeReportsClass}__manage-modal`}>
        <DialogHeader>{t("playtimeScreens.addGameRule")}</DialogHeader>

        {step === 1 ? (
          <Focusable
            flow-children="column"
            onSecondaryButton={openFilterModal}
            onSecondaryActionDescription={t("editor.artwork.filterActionHint")}
            style={{ display: "flex", flexDirection: "column", gap: 6, flex: "1 1 auto", minHeight: 0, minWidth: 0 }}
          >
            <div className={`${playtimeReportsClass}__list-header`}>
              <span className={`${playtimeReportsClass}__list-title`}>
                {t("playtimeScreens.eligibleGamesHeading")}
              </span>
              <span className={`${playtimeReportsClass}__list-count`}>{formatNumber(matches.length)}</span>
              <div className={`${playtimeReportsClass}__list-rule`} />
              <Focusable flow-children="row" className={`${playtimeReportsClass}__list-controls`}>
                <FocusableButton
                  data-tracking-action="pick-filter"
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
              </Focusable>
            </div>

            {activeFilterCount > 0 ? (
              <Focusable flow-children="row" className={`${playtimeReportsClass}__active-filters`}>
                {search.trim() ? (
                  <span className={`${playtimeReportsClass}__pill ${playtimeReportsClass}__pill--accent`}>
                    {t("playtimeScreens.searchChip", { query: search.trim() })}
                  </span>
                ) : null}
                {source !== "all" ? (
                  <span className={`${playtimeReportsClass}__pill ${playtimeReportsClass}__pill--accent`}>
                    {t(SOURCE_LABEL_KEYS[source])}
                  </span>
                ) : null}
                <FocusableButton
                  data-tracking-action="clear-pick-filters"
                  className={`${playtimeReportsClass}__pill ${playtimeReportsClass}__pill--accent ${playtimeReportsClass}__pill--clear`}
                  onClick={() => applyFilters("", "all")}
                  onOKActionDescription={t("playtimeScreens.clearFilters")}
                >
                  {t("playtimeScreens.clearFilters")}
                </FocusableButton>
              </Focusable>
            ) : null}

            {matches.length === 0 ? (
              <PlayTimeMessage>
                <div>{t("playtimeScreens.noMatchingGames")}</div>
                {activeFilterCount > 0 ? (
                  <DialogButton
                    className={`${playtimeReportsClass}__action-btn`}
                    onClick={() => applyFilters("", "all")}
                  >
                    {t("playtimeScreens.clearFilters")}
                  </DialogButton>
                ) : null}
              </PlayTimeMessage>
            ) : (
              <PlayTimeScrollPanel flow-children="column" className={`${playtimeReportsClass}__manage-scroll`}>
                <Focusable flow-children="column" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {matches.slice(0, limit).map((game, index) => {
                    const sourceLabel = classifyGameSource(game.id) === "steam"
                      ? t("playtimeScreens.filterSourceSteam")
                      : t("playtimeScreens.filterSourceNonSteam");
                    const seconds = playtimeByGame.get(game.id) ?? 0;
                    const timeLabel = seconds > 0
                      ? formatPlaytimeDuration(seconds, displayTime)
                      : t("playtimeScreens.trackingUnplayedLabel");
                    const coverUrls = resolveLandscapeCoverUrls(
                      game.id,
                      covers[game.id] ? [covers[game.id]] : undefined,
                    );
                    const pick = () => {
                      setSelectedGame(game);
                      setStatus("pause");
                      setError("");
                      setStep(2);
                    };
                    return (
                      <Focusable
                        key={game.id}
                        noFocusRing
                        {...{ "data-tracking-pick": game.id, "data-tracking-pick-index": index }}
                        className={`${playtimeReportsClass}__session-item`}
                        onActivate={pick}
                        onClick={pick}
                        onOKActionDescription={t("playtimeScreens.addGameRule")}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: 12, flex: "1 1 0", minWidth: 0 }}>
                          <div className={`${playtimeReportsClass}__cover-wrap ${playtimeReportsClass}__picker-thumb`}>
                            <PlayTimeCover
                              gameId={game.id}
                              title={game.name}
                              coverUrls={coverUrls}
                              onCoverMissing={handleCoverMissing}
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
                        <div className={`${playtimeReportsClass}__session-item-right`}>
                          <span className={`${playtimeReportsClass}__session-item-meta`}>{timeLabel}</span>
                          <span className={`${playtimeReportsClass}__session-item-affordance`} aria-hidden="true">›</span>
                        </div>
                      </Focusable>
                    );
                  })}
                  {matches.length > limit ? (
                    <DialogButton
                      key={`next-${limit}`}
                      data-tracking-pick-next={limit}
                      onClick={() => {
                        setLimit(limit + 50);
                        focusWhenRendered(
                          nativeFocusedElement()?.ownerDocument,
                          `[data-tracking-pick-next="${limit}"]`,
                          [`[data-tracking-pick-index="${limit}"]`],
                        );
                      }}
                    >
                      {t("playtimeScreens.next")}
                    </DialogButton>
                  ) : null}
                </Focusable>
              </PlayTimeScrollPanel>
            )}
          </Focusable>
        ) : selectedGame ? (
          <PlayTimeScrollPanel flow-children="column" className={`${playtimeReportsClass}__manage-scroll`}>
            <Focusable
              flow-children="column"
              style={{ display: "flex", flexDirection: "column", gap: 8, minWidth: 0 }}
            >
              <div className={`${playtimeReportsClass}__tracking-row ${playtimeReportsClass}__tracking-row--compact`}>
                <div className={`${playtimeReportsClass}__tracking-row-left`}>
                  <div className={`${playtimeReportsClass}__cover-wrap ${playtimeReportsClass}__picker-thumb`}>
                    <PlayTimeCover
                      gameId={selectedGame.id}
                      title={selectedGame.name}
                      coverUrls={resolveLandscapeCoverUrls(
                        selectedGame.id,
                        covers[selectedGame.id] ? [covers[selectedGame.id]] : undefined,
                      )}
                      onCoverMissing={handleCoverMissing}
                    />
                  </div>
                  <div className={`${playtimeReportsClass}__tracking-row-text`}>
                    <div className={`${playtimeReportsClass}__tracking-row-name`}>{selectedGame.name}</div>
                    <div className={`${playtimeReportsClass}__tracking-row-desc`}>
                      {selectedSeconds > 0
                        ? `${selectedSourceLabel} · ${t("playtimeScreens.trackingRecordedLabel", { duration: formatPlaytimeDuration(selectedSeconds, displayTime) })}`
                        : `${selectedSourceLabel} · ${t("playtimeScreens.trackingUnplayedLabel")}`}
                    </div>
                  </div>
                </div>
                <DialogButton
                  disabled={busy}
                  style={{ width: "auto", minWidth: 0, padding: "6px 14px", minHeight: 34 }}
                  onClick={() => {
                    setStep(1);
                    setError("");
                  }}
                >
                  {t("playtimeScreens.trackingChangeGameAction")}
                </DialogButton>
              </div>

              <SettingsSectionHeader>{t("playtimeScreens.trackingModeHeading")}</SettingsSectionHeader>
              <Focusable
                flow-children="column"
                role="radiogroup"
                aria-label={t("playtimeScreens.trackingModeHeading")}
                className={`${playtimeReportsClass}__tracking-mode-list`}
              >
                {NEW_RULE_OPTIONS.map((option) => {
                  const active = status === option;
                  const choose = () => { if (!busy) setStatus(option); };
                  return (
                    <Focusable
                      key={option}
                      noFocusRing
                      role="radio"
                      aria-checked={active}
                      {...{ "data-tracking-option": option }}
                      className={`${playtimeReportsClass}__tracking-mode-card ${active ? "is-active" : ""}`}
                      onActivate={choose}
                      onClick={choose}
                    >
                      <span className={`${playtimeReportsClass}__tracking-pip`} aria-hidden="true" />
                      <div>
                        <div className={`${playtimeReportsClass}__tracking-mode-title`}>
                          {t(MODE_LABEL_KEYS[option])}
                        </div>
                        <div className={`${playtimeReportsClass}__tracking-mode-desc`}>
                          {t(MODE_DESC_KEYS[option])}
                        </div>
                      </div>
                    </Focusable>
                  );
                })}
              </Focusable>
              {error ? <PlayTimeMessage error>{error}</PlayTimeMessage> : null}
            </Focusable>
          </PlayTimeScrollPanel>
        ) : null}

        <DialogFooter className={`${playtimeReportsClass}__modal-footer--flat`}>
          {step === 2 ? (
            <Focusable flow-children="row" className={`${playtimeReportsClass}__modal-footer-two`}>
              <DialogButtonPrimary
                {...{ "data-tracking-confirm": "" }}
                style={{ width: "100%" }}
                disabled={!selectedGame || busy}
                onClick={save}
              >
                {t("playtimeScreens.trackingAddRuleConfirm")}
              </DialogButtonPrimary>
              <DialogButton
                style={{ width: "100%" }}
                disabled={busy}
                onClick={() => { if (!busy) closeModal?.(); }}
              >
                {t("editor.artwork.cancelAction")}
              </DialogButton>
            </Focusable>
          ) : (
            <Focusable flow-children="row" className={`${playtimeReportsClass}__modal-footer-single`}>
              <DialogButton disabled={busy} onClick={() => { if (!busy) closeModal?.(); }}>
                {t("editor.artwork.cancelAction")}
              </DialogButton>
            </Focusable>
          )}
        </DialogFooter>
      </div>
    </ModalRoot>
  );
}

export function TrackingStatusPage(): JSX.Element {
  const t = useT();
  const snapshot = useSyncExternalStore(playtimeController.subscribe, playtimeController.getSnapshot);
  const showOwned = useOwnedModals();
  const shellRef = useRef<HTMLDivElement | null>(null);
  const initialFocusDoneRef = useRef(false);
  const [configs, setConfigs] = useState<TrackingConfig[]>([]);
  const [games, setGames] = useState<PlaytimeGame[]>([]);
  const [playtimeByGame, setPlaytimeByGame] = useState<Map<string, number>>(() => new Map());
  const [resolvedCovers, setResolvedCovers] = useState<Record<string, string>>({});
  const [filterMode, setFilterMode] = useState<RuleFilter>("all");
  const [sortBy, setSortBy] = useState<RuleSort>("name");
  const [loading, setLoading] = useState(true);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [refreshCount, setRefreshCount] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const requestedCoversRef = useRef<Set<string>>(new Set());

  const account = snapshot.currentUser ?? null;
  const available = snapshot.settingsLoaded
    && snapshot.settings.enabled
    && !snapshot.conflict.pluginName
    && Boolean(account);

  useEffect(() => {
    if (!available) {
      setLoading(false);
      setLoadedFor(null);
      setLoadFailed(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setLoadFailed(false);
    setError("");
    const overallPromise = typeof perGameOverallStatistics === "function"
      ? perGameOverallStatistics("all").catch(() => [])
      : Promise.resolve([]);
    void Promise.all([getAllTrackingConfigs(), getGamesDictionary(), overallPromise])
      .then(([rules, dictionary, overall]) => {
        if (cancelled) return;
        setConfigs(rules);
        const unique = new Map(dictionary.map(({ game }) => [game.id, game]));
        setGames([...unique.values()].sort((left, right) => left.name.localeCompare(right.name)));
        const totals = new Map<string, number>();
        for (const entry of overall) {
          if (entry?.game?.id && Number.isFinite(entry.totalTime)) {
            totals.set(entry.game.id, entry.totalTime);
          }
        }
        setPlaytimeByGame(totals);
        setLoadedFor(account);
        setLoading(false);
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        setError(translateBackendError(cause));
        setLoadFailed(true);
        setLoading(false);
      });
    return () => { cancelled = true; };
  }, [available, refreshCount, account]);

  useEffect(() => {
    if (initialFocusDoneRef.current || loading || !account || loadedFor !== account) return;
    initialFocusDoneRef.current = true;
    const root = shellRef.current;
    const view = root?.ownerDocument?.defaultView;
    if (!root || !view || view.closed) return;
    const timer = view.setTimeout(() => {
      const target = root.querySelector<HTMLElement>("[data-tracking-mode]")
        ?? root.querySelector<HTMLElement>("[data-tracking-add]");
      if (target?.isConnected) takeNativeFocus(target);
    }, 50);
    return () => view.clearTimeout(timer);
  }, [loading, loadedFor, account, configs.length]);

  const coverKey = configs.map((item) => `${item.gameId}\0${item.gameName ?? ""}`).join("\n");
  useEffect(() => {
    if (!available || loading || typeof resolveCovers !== "function") return;
    const missing = configs
      .filter((item) => !requestedCoversRef.current.has(item.gameId) && resolveLandscapeCoverUrls(item.gameId).length === 0)
      .map((item) => ({ game_id: item.gameId, name: item.gameName ?? item.gameId, allow_online: true }));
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
  }, [available, loading, coverKey]);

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

  const refresh = () => setRefreshCount((count) => count + 1);

  const performAction = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
      await playtimeController.refreshOverview();
    } catch (cause: unknown) {
      setError(translateBackendError(cause));
    } finally {
      setBusy(false);
    }
  };

  const confirmRemove = (config: TrackingConfig) => {
    const opener = nativeFocusedElement();
    const doc = opener?.ownerDocument;
    const displayName = config.gameName ?? t("common.unknown");
    showOwned(
      <ConfirmModal
        strTitle={t("playtimeScreens.removeRuleTitle")}
        strDescription={t("playtimeScreens.removeRuleNamedBody", { game: displayName })}
        strOKButtonText={t("playtimeScreens.removeRuleAction")}
        strCancelButtonText={t("editor.artwork.cancelAction")}
        bDestructiveWarning
        {...{ focusButton: "secondary" }}
        bOKDisabled={busy}
        bCancelDisabled={busy}
        onOK={() => {
          void performAction(async () => {
            const removed = await removeGameTrackingStatus(config.gameId);
            if (!removed) throw new Error(t("playtimeScreens.ruleFailure"));
            refresh();
            focusWhenRendered(doc, `[data-tracking-rule="${config.gameId}"]`, ["[data-tracking-mode]", "[data-tracking-add]"]);
          });
        }}
        onCancel={() => restoreFocusAfterModal(opener)}
      />,
    );
  };

  const confirmResetAll = () => {
    if (busy || configs.length === 0) return;
    const opener = nativeFocusedElement();
    const targets = configs.map((item) => item.gameId);
    showOwned(
      <ConfirmModal
        strTitle={t("playtimeScreens.trackingResetAllTitle")}
        strDescription={t("playtimeScreens.trackingResetAllBody", { count: targets.length, value: formatNumber(targets.length) })}
        strOKButtonText={t("playtimeScreens.trackingResetAllAction")}
        strCancelButtonText={t("editor.artwork.cancelAction")}
        bDestructiveWarning
        {...{ focusButton: "secondary" }}
        bOKDisabled={busy}
        bCancelDisabled={busy}
        onOK={() => {
          void performAction(async () => {
            for (const id of targets) {
              const removed = await removeGameTrackingStatus(id);
              if (!removed) throw new Error(t("playtimeScreens.ruleFailure"));
            }
            setFilterMode("all");
            refresh();
          });
        }}
        onCancel={() => restoreFocusAfterModal(opener)}
      />,
    );
  };

  const updateRule = (gameId: string, status: TrackingStatus) => {
    if (status === "default") {
      const config = configs.find((item) => item.gameId === gameId);
      if (config) confirmRemove(config);
      else refresh();
      return;
    }
    void performAction(async () => {
      const saved = await setGameTrackingStatus({ game_id: gameId, status });
      if (!saved) throw new Error(t("playtimeScreens.ruleFailure"));
      refresh();
    });
  };

  const addRule = async (gameId: string, status: RuleMode) => {
    const saved = await setGameTrackingStatus({ game_id: gameId, status });
    if (!saved) throw new Error(t("playtimeScreens.ruleFailure"));
    await playtimeController.refreshOverview();
    setFilterMode("all");
    refresh();
  };

  const configuredIds = useMemo(() => new Set(configs.map((item) => item.gameId)), [configs]);
  const candidates = useMemo(() => games.filter((game) => !configuredIds.has(game.id)), [games, configuredIds]);

  const counts = useMemo(() => ({
    all: configs.length,
    pause: configs.filter((item) => item.status === "pause").length,
    hidden: configs.filter((item) => item.status === "hidden").length,
    ignore: configs.filter((item) => item.status === "ignore").length,
  }), [configs]);

  const activeFilter: RuleFilter = filterMode === "all" || counts[filterMode] > 0 ? filterMode : "all";

  const openAddRule = () => {
    if (busy) return;
    if (!candidates.length) {
      setError(t("playtimeScreens.emptyCandidates"));
      return;
    }
    showOwned(
      <AddRuleModal
        games={candidates}
        playtimeByGame={playtimeByGame}
        displayTime={snapshot.settings.displayTime}
        resolvedCovers={resolvedCovers}
        onSave={addRule}
      />,
    );
  };

  const openRuleMenu = (config: TrackingConfig, target?: EventTarget | null) => {
    if (busy) return;
    showContextMenu(
      <Menu label={config.gameName ?? t("common.unknown")}>
        {NEW_RULE_OPTIONS.map((option) => {
          const selected = config.status === option;
          return (
            <MenuItem
              key={option}
              selected={selected}
              tone={selected ? "emphasis" : undefined}
              {...{ "data-tracking-menu-status": option }}
              onSelected={() => {
                if (!selected) updateRule(config.gameId, option);
              }}
            >
              <div className={`${playtimeReportsClass}__tracking-menu-item`}>
                <span>{selected ? `✓ ${t(MODE_LABEL_KEYS[option])}` : t(MODE_LABEL_KEYS[option])}</span>
                <span className={`${playtimeReportsClass}__tracking-menu-desc`}>{t(MODE_DESC_KEYS[option])}</span>
              </div>
            </MenuItem>
          );
        })}
        <MenuSeparator />
        <MenuItem
          {...{ "data-tracking-menu-status": "default" }}
          onSelected={() => updateRule(config.gameId, "default")}
        >
          <div className={`${playtimeReportsClass}__tracking-menu-item`}>
            <span>{t("playtimeScreens.trackingRemoveRuleMenu")}</span>
            <span className={`${playtimeReportsClass}__tracking-menu-desc`}>
              {t("playtimeScreens.trackingModeDefaultDesc")}
            </span>
          </div>
        </MenuItem>
      </Menu>,
      target ?? (typeof window !== "undefined" ? window : (globalThis as unknown as EventTarget)),
    );
  };

  const openFilterMenu = (target?: EventTarget | null) => {
    showContextMenu(
      <Menu label={t("editor.artwork.filterButton")}>
        <MenuItem
          selected={activeFilter === "all"}
          tone={activeFilter === "all" ? "emphasis" : undefined}
          {...{ "data-tracking-filter": "all" }}
          onSelected={() => setFilterMode("all")}
        >
          {`${activeFilter === "all" ? "✓ " : ""}${t("playtimeScreens.trackingFilterAll")} (${formatNumber(counts.all)})`}
        </MenuItem>
        {NEW_RULE_OPTIONS.map((mode) => (
          counts[mode] > 0 ? (
            <MenuItem
              key={mode}
              selected={activeFilter === mode}
              tone={activeFilter === mode ? "emphasis" : undefined}
              {...{ "data-tracking-filter": mode }}
              onSelected={() => setFilterMode(mode)}
            >
              {`${activeFilter === mode ? "✓ " : ""}${t(MODE_LABEL_KEYS[mode])} (${formatNumber(counts[mode])})`}
            </MenuItem>
          ) : null
        ))}
      </Menu>,
      target ?? (typeof window !== "undefined" ? window : (globalThis as unknown as EventTarget)),
    );
  };

  const openSortMenu = (target?: EventTarget | null) => {
    showContextMenu(
      <Menu label={t("playtimeSetup.sortBy")}>
        {RULE_SORT_OPTIONS.map((option) => (
          <MenuItem
            key={option}
            selected={sortBy === option}
            tone={sortBy === option ? "emphasis" : undefined}
            {...{ "data-tracking-sort": option }}
            onSelected={() => setSortBy(option)}
          >
            {sortBy === option ? `✓ ${t(SORT_LABEL_KEYS[option])}` : t(SORT_LABEL_KEYS[option])}
          </MenuItem>
        ))}
      </Menu>,
      target ?? (typeof window !== "undefined" ? window : (globalThis as unknown as EventTarget)),
    );
  };

  const openMoreMenu = (target?: EventTarget | null) => {
    showContextMenu(
      <Menu label={t("playtimeSetup.otherActions")}>
        {candidates.length > 0 ? (
          <MenuItem
            disabled={busy}
            {...{ "data-tracking-more": "add" }}
            onSelected={openAddRule}
          >
            {t("playtimeScreens.addGameRule")}
          </MenuItem>
        ) : null}
        <MenuItem
          disabled={busy}
          {...{ "data-tracking-more": "refresh" }}
          onSelected={refresh}
        >
          {t("settings.action.refresh")}
        </MenuItem>
        {configs.length > 0 ? <MenuSeparator /> : null}
        {configs.length > 0 ? (
          <MenuItem
            disabled={busy}
            tone="destructive"
            {...{ "data-tracking-more": "resetAll" }}
            onSelected={confirmResetAll}
          >
            {t("playtimeScreens.trackingResetAllAction")}
          </MenuItem>
        ) : null}
      </Menu>,
      target ?? (typeof window !== "undefined" ? window : (globalThis as unknown as EventTarget)),
    );
  };

  const visibleConfigs = useMemo(() => {
    const subset = activeFilter === "all"
      ? configs.slice()
      : configs.filter((item) => item.status === activeFilter);
    subset.sort((left, right) => {
      const leftName = left.gameName ?? left.gameId;
      const rightName = right.gameName ?? right.gameId;
      if (sortBy === "status") {
        const leftOrder = STATUS_ORDER[left.status as RuleMode] ?? 99;
        const rightOrder = STATUS_ORDER[right.status as RuleMode] ?? 99;
        return (leftOrder - rightOrder) || leftName.localeCompare(rightName);
      }
      if (sortBy === "playtime") {
        const leftTime = playtimeByGame.get(left.gameId) ?? 0;
        const rightTime = playtimeByGame.get(right.gameId) ?? 0;
        return (rightTime - leftTime) || leftName.localeCompare(rightName);
      }
      return leftName.localeCompare(rightName);
    });
    return subset;
  }, [configs, activeFilter, sortBy, playtimeByGame]);

  const rowSummary = (config: TrackingConfig): string => {
    const seconds = playtimeByGame.get(config.gameId) ?? 0;
    const duration = seconds > 0 ? formatPlaytimeDuration(seconds, snapshot.settings.displayTime) : "";
    const sourceLabel = classifyGameSource(config.gameId) === "steam"
      ? t("playtimeScreens.filterSourceSteam")
      : t("playtimeScreens.filterSourceNonSteam");
    let detail: string;
    if (config.status === "pause") {
      detail = duration
        ? t("playtimeScreens.trackingRowPauseWithTime", { duration })
        : t("playtimeScreens.trackingRowPauseNoTime");
    } else if (config.status === "hidden") {
      detail = duration
        ? t("playtimeScreens.trackingRowHiddenWithTime", { duration })
        : t("playtimeScreens.trackingRowHiddenNoTime");
    } else {
      detail = duration
        ? t("playtimeScreens.trackingRowIgnoreWithTime", { duration })
        : t("playtimeScreens.trackingRowIgnoreNoTime");
    }
    return `${detail} · ${sourceLabel}`;
  };

  const initialLoading = loading && loadedFor !== account;
  const showChrome = snapshot.settingsLoaded && available;
  const showInteractiveChrome = showChrome && !initialLoading && !(loadFailed && loadedFor !== account);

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
              <span className={`${playtimeReportsClass}__activity-title`}>
                {t("playtimeScreens.trackingRulesHeading")}
              </span>
            </div>
          </div>
        </div>
      </>
    );

    content = initialLoading ? (
      <PlayTimeLoadingState />
    ) : loadFailed && loadedFor !== account ? (
      <div className={`${playtimeReportsClass}__body`}>
        <PlayTimeMessage error>
          <div>{error}</div>
          <DialogButton className={`${playtimeReportsClass}__action-btn`} onClick={refresh}>
            {t("playtimeSetup.retry")}
          </DialogButton>
        </PlayTimeMessage>
      </div>
    ) : (
      <div className={playtimeReportsClass}>
        <Focusable flow-children="column" className={`${playtimeReportsClass}__body`}>
          {busy ? <BusySpinner /> : null}
          {error ? <PlayTimeMessage error>{error}</PlayTimeMessage> : null}

          <Focusable flow-children="column">
            <div className={`${playtimeReportsClass}__list-header`}>
              <span className={`${playtimeReportsClass}__list-title`}>
                {t("playtimeScreens.trackingExceptionsHeading")}
              </span>
              <span className={`${playtimeReportsClass}__list-count`}>{formatNumber(visibleConfigs.length)}</span>
              <div className={`${playtimeReportsClass}__list-rule`} />
              {counts.all > 0 ? (
                <Focusable flow-children="row" className={`${playtimeReportsClass}__list-controls`}>
                  <FocusableButton
                    data-tracking-action="filter"
                    className={`${playtimeReportsClass}__header-btn`}
                    onClick={(event) => openFilterMenu(event.currentTarget)}
                    onOKActionDescription={t("editor.artwork.filterActionHint")}
                  >
                    {filterIcon}
                    <span>
                      {activeFilter === "all"
                        ? t("editor.artwork.filterButton")
                        : t(MODE_SHORT_KEYS[activeFilter])}
                    </span>
                    {activeFilter !== "all" ? (
                      <span className={`${playtimeReportsClass}__header-badge`}>1</span>
                    ) : null}
                  </FocusableButton>
                  <FocusableButton
                    data-tracking-action="sort"
                    className={`${playtimeReportsClass}__header-btn`}
                    onClick={(event) => openSortMenu(event.currentTarget)}
                    onOKActionDescription={t("playtimeScreens.sortActionHint")}
                  >
                    {sortArrowIcon}
                    <span>{t(SORT_LABEL_KEYS[sortBy])}</span>
                    {sortLinesIcon}
                  </FocusableButton>
                </Focusable>
              ) : null}
            </div>

            {counts.all === 0 ? (
              <PlayTimeMessage>
                <div>{t("playtimeScreens.trackingNoExceptionsTitle")}</div>
                <div>{t("playtimeScreens.trackingNoExceptionsDesc")}</div>
              </PlayTimeMessage>
            ) : visibleConfigs.length === 0 ? (
              <PlayTimeMessage>
                <div>{t("playtimeScreens.trackingNoFilteredExceptions")}</div>
                <DialogButton
                  className={`${playtimeReportsClass}__action-btn`}
                  onClick={() => setFilterMode("all")}
                >
                  {t("playtimeScreens.trackingShowAllAction")}
                </DialogButton>
              </PlayTimeMessage>
            ) : (
              <Focusable flow-children="column">
                {visibleConfigs.map((config) => {
                  const mode = (NEW_RULE_OPTIONS.includes(config.status as RuleMode)
                    ? config.status
                    : "pause") as RuleMode;
                  const displayName = config.gameName ?? t("common.unknown");
                  const coverUrls = resolveLandscapeCoverUrls(
                    config.gameId,
                    resolvedCovers[config.gameId] ? [resolvedCovers[config.gameId]] : undefined,
                  );
                  return (
                    <Focusable
                      key={config.gameId}
                      flow-children="row"
                      noFocusRing
                      {...{ "data-tracking-rule": config.gameId }}
                      className={`${playtimeReportsClass}__tracking-row`}
                      onSecondaryButton={() => confirmRemove(config)}
                      onSecondaryActionDescription={t("playtimeScreens.removeRuleAction")}
                    >
                      <div className={`${playtimeReportsClass}__tracking-row-left`}>
                        <div className={`${playtimeReportsClass}__cover-wrap ${playtimeReportsClass}__picker-thumb`}>
                          <PlayTimeCover
                            gameId={config.gameId}
                            title={displayName}
                            coverUrls={coverUrls}
                            onCoverMissing={handleCoverMissing}
                            lazy
                          />
                        </div>
                        <div className={`${playtimeReportsClass}__tracking-row-text`}>
                          <div className={`${playtimeReportsClass}__tracking-row-name`}>{displayName}</div>
                          <div className={`${playtimeReportsClass}__tracking-row-desc`}>{rowSummary(config)}</div>
                        </div>
                      </div>
                      <div className={`${playtimeReportsClass}__tracking-row-actions`}>
                        <DialogButton
                          {...{ "data-tracking-mode": config.gameId }}
                          className={`${playtimeReportsClass}__tracking-dropdown`}
                          disabled={busy}
                          onClick={(event) => openRuleMenu(config, event.currentTarget)}
                        >
                          <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                            <span
                              className={`${playtimeReportsClass}__tracking-dot ${playtimeReportsClass}__tracking-dot--${mode}`}
                              aria-hidden="true"
                            />
                            {t(MODE_LABEL_KEYS[mode])}
                          </span>
                          {chevronDownIcon}
                        </DialogButton>
                        <DialogButton
                          {...{ "data-tracking-remove": config.gameId }}
                          className={`${playtimeReportsClass}__tracking-remove-btn`}
                          aria-label={t("playtimeScreens.removeRuleAction")}
                          disabled={busy}
                          onClick={() => confirmRemove(config)}
                        >
                          {trashIcon}
                        </DialogButton>
                      </div>
                    </Focusable>
                  );
                })}
              </Focusable>
            )}
          </Focusable>

          <DialogControlsSection>
            <SettingsSectionHeader>{t("playtimeScreens.trackingDefaultHeading")}</SettingsSectionHeader>
            <ButtonItem
              {...{ "data-tracking-add": "" }}
              label={t("playtimeScreens.addGameRule")}
              description={candidates.length > 0 ? t("playtimeScreens.addGameRuleHint") : t("playtimeScreens.emptyCandidates")}
              layout="inline"
              disabled={busy}
              onClick={openAddRule}
            >
              {t("playtimeScreens.addAction")}
            </ButtonItem>
            <Field
              label={configs.length > 0 ? t("playtimeScreens.trackingOtherGames") : t("playtimeScreens.trackingAllGames")}
              description={t("playtimeScreens.trackingDefaultHintSimple")}
              focusable={false}
            >
              <span className={`${playtimeReportsClass}__tracking-status-val`}>
                <span className={`${playtimeReportsClass}__tracking-dot ${playtimeReportsClass}__tracking-dot--default`} aria-hidden="true" />
                {t("playtimeSetup.trackNormally")}
              </span>
            </Field>
          </DialogControlsSection>

          <DialogControlsSection>
            <SettingsSectionHeader>{t("playtimeScreens.ruleModes")}</SettingsSectionHeader>
            {NEW_RULE_OPTIONS.map((mode) => (
              <Field
                key={mode}
                label={t(MODE_LABEL_KEYS[mode])}
                description={t(MODE_DESC_KEYS[mode])}
                focusable={false}
              >
                <div className={`${playtimeReportsClass}__tracking-effects`}>
                  <span
                    className={`${playtimeReportsClass}__tracking-effect-tag ${mode === "hidden" ? `${playtimeReportsClass}__tracking-effect-tag--on` : `${playtimeReportsClass}__tracking-effect-tag--off`}`}
                  >
                    {mode === "hidden" ? t("playtimeScreens.trackingRecordingOn") : t("playtimeScreens.trackingRecordingOff")}
                  </span>
                  <span
                    className={`${playtimeReportsClass}__tracking-effect-tag ${mode === "pause"
                      ? `${playtimeReportsClass}__tracking-effect-tag--on`
                      : mode === "hidden"
                        ? `${playtimeReportsClass}__tracking-effect-tag--hidden`
                        : `${playtimeReportsClass}__tracking-effect-tag--excluded`}`}
                  >
                    {mode === "pause"
                      ? t("playtimeScreens.trackingReportsShown")
                      : mode === "hidden"
                        ? t("playtimeScreens.trackingReportsHidden")
                        : t("playtimeScreens.trackingReportsExcluded")}
                  </span>
                </div>
              </Field>
            ))}
          </DialogControlsSection>
        </Focusable>
      </div>
    );
  }

  return (
    <PlayTimePageShell
      title={t("playtimeScreens.trackingRulesHeading")}
      shellRef={shellRef}
      hideHeader={showChrome}
      topBar={topBar}
      onOptionsButton={showInteractiveChrome && candidates.length > 0 ? openAddRule : undefined}
      onOptionsActionDescription={showInteractiveChrome && candidates.length > 0 ? t("playtimeScreens.addGameRule") : undefined}
      onMenuButton={showInteractiveChrome ? (event) => openMoreMenu(event?.currentTarget ?? null) : undefined}
      onMenuActionDescription={showInteractiveChrome ? t("playtimeSetup.otherActions") : undefined}
    >
      {content}
    </PlayTimePageShell>
  );
}
