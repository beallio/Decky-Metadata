import {
  ButtonItem,
  ConfirmModal,
  DialogButton,
  DialogButtonPrimary,
  DialogControlsSection,
  DialogFooter,
  DialogHeader,
  Field,
  Focusable,
  ModalRoot,
} from "@decky/ui";
import { SettingsSectionHeader } from "../../components/SettingsSectionHeader";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  confirmGameAssociationComponent,
  detachGameAssociationMember,
  dissolveGameAssociationComponent,
  getAllGameAssociations,
  getAssociationCandidates,
  getGameAssociationComponent,
  resolveCovers,
} from "../api";
import type {
  GameAssociationCandidate,
  GameAssociationComponent,
  GameAssociationRecord,
} from "../api";
import { playtimeController } from "../controller";
import { nativeFocusedElement, takeNativeFocus } from "../../steam/nativeFocus";
import { featureConflictNotice } from "../../pluginConflicts";
import { formatNumber, translateBackendError, useT } from "../../i18n";
import { formatPlaytimeDuration, type PlaytimeDisplayTime } from "../formatters";
import { BusySpinner, FocusableButton } from "../../styles";
import {
  GAME_PICKER_SOURCE_LABEL_KEYS,
  GamePickerFilterModal,
  type GamePickerSourceFilter,
} from "../components/GamePickerFilterModal";
import { classifyGameSource, PlayTimeCover, resolveLandscapeCoverUrls } from "../components/PlayTimeGameRow";
import { focusWhenRendered, useOwnedModals } from "../components/ownedModals";
import { PlayTimeEmptyFocus, PlayTimeLoadingState, PlayTimeMessage, PlayTimePageShell } from "../components/PlayTimePageShell";
import { PlayTimeScrollPanel } from "../components/PlayTimeScrollPanel";
import { playtimeReportsClass, playtimeReportsCss } from "../components/reportsStyles";

type AssociationGroup = {
  parentGameId: string;
  parentGameName: string;
  children: GameAssociationRecord[];
};
type AssociationMember = { gameId: string; gameName: string };
type AssociationEditorMode = "create" | "add" | "changeParent";

const filterIcon = (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
    <path d="M3 5h18l-7 8v6l-4-2v-4L3 5Z" />
  </svg>
);

const checkIcon = (
  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 8.5l3.2 3.2L13 4.5" />
  </svg>
);

function groupsFromRecords(records: GameAssociationRecord[]): AssociationGroup[] {
  const groups = new Map<string, AssociationGroup>();
  for (const record of records) {
    const group = groups.get(record.parentGameId) ?? {
      parentGameId: record.parentGameId,
      parentGameName: record.parentGameName,
      children: [],
    };
    group.children.push(record);
    groups.set(record.parentGameId, group);
  }
  return [...groups.values()].sort((left, right) => left.parentGameName.localeCompare(right.parentGameName));
}

function contributionLabel(duration: number, combined: number, displayTime: PlaytimeDisplayTime): string {
  const share = combined > 0 ? Math.round((duration / combined) * 100) : 0;
  return `${formatPlaytimeDuration(duration, displayTime)} · ${formatNumber(share)}%`;
}

function AssociationEditorModal({
  candidates,
  mode,
  group,
  blockedIds,
  displayTime,
  onSaved,
  closeModal,
}: {
  candidates: GameAssociationCandidate[];
  mode: AssociationEditorMode;
  group?: AssociationGroup;
  blockedIds: ReadonlySet<string>;
  displayTime: PlaytimeDisplayTime;
  onSaved(): void;
  closeModal?: () => void;
}): JSX.Element {
  const t = useT();
  const showOwned = useOwnedModals();
  const modalRef = useRef<HTMLDivElement | null>(null);
  const requestedCoversRef = useRef<Set<string>>(new Set());
  const autoFocusedRef = useRef(false);
  const pendingFilterFocusRef = useRef(false);
  const [anchorId, setAnchorId] = useState(group?.parentGameId ?? "");
  const [component, setComponent] = useState<GameAssociationComponent | null>(null);
  const [members, setMembers] = useState<AssociationMember[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [parentId, setParentId] = useState(group?.parentGameId ?? "");
  const [search, setSearch] = useState("");
  const [source, setSource] = useState<GamePickerSourceFilter>("all");
  const [limit, setLimit] = useState(50);
  const [covers, setCovers] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!anchorId) {
      setComponent(null);
      setMembers([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError("");
    void getGameAssociationComponent(anchorId).then((result) => {
      if (cancelled) return;
      if (result.success === false) {
        setError(translateBackendError(result.error.message));
        setComponent(null);
        setLoading(false);
        return;
      }
      const gameNames = new Map(candidates.map(({ game }) => [game.id, game.name]));
      const existing = result.data.existingMembers.map((member) => ({
        gameId: member.gameId,
        gameName: member.gameName || gameNames.get(member.gameId) || member.gameId,
      }));
      setComponent(result.data);
      setMembers([...existing, ...candidates
        .filter(({ game }) => !existing.some((member) => member.gameId === game.id) && !blockedIds.has(game.id))
        .map(({ game }) => ({ gameId: game.id, gameName: game.name }))]);
      setSelectedIds(new Set(existing.map((member) => member.gameId)));
      setParentId(result.data.expectedParentGameId ?? anchorId);
      setLoading(false);
    }).catch((cause: unknown) => {
      if (cancelled) return;
      setError(translateBackendError(cause));
      setComponent(null);
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [anchorId, candidates, blockedIds]);

  const isCreateStep1 = mode === "create" && !anchorId;
  const query = search.trim().toLowerCase();
  const activeFilterCount = (query.length > 0 ? 1 : 0) + (source !== "all" ? 1 : 0);

  const existingIds = new Set(component?.existingMembers.map((member) => member.gameId) ?? []);
  const memberById = new Map(members.map((member) => [member.gameId, member]));
  const existingMembers = members.filter((member) => existingIds.has(member.gameId));
  const selected = members.filter((member) => selectedIds.has(member.gameId));
  const linkable = members.filter((member) => !existingIds.has(member.gameId));
  const durationById = new Map(candidates.map(({ game, duration }) => [game.id, duration]));
  const candidateNameById = new Map(candidates.map(({ game }) => [game.id, game.name]));
  const combined = selected.reduce((sum, member) => sum + (durationById.get(member.gameId) ?? 0), 0);
  const parentChanged = parentId !== component?.expectedParentGameId;
  const newMemberSelected = selected.some((member) => !existingIds.has(member.gameId));
  const canSave = Boolean(component) && !loading && !saving && selectedIds.has(parentId) && (
    mode === "add" ? newMemberSelected : mode === "create" ? selected.length >= 2 : parentChanged
  );

  const step1Matches = useMemo(
    () => candidates.filter(({ game }) => {
      if (blockedIds.has(game.id)) return false;
      if (source !== "all" && classifyGameSource(game.id) !== source) return false;
      if (query && !game.name.toLowerCase().includes(query)) return false;
      return true;
    }),
    [candidates, blockedIds, source, query],
  );

  const filteredLinkable = useMemo(
    () => linkable.filter((member) => {
      if (source !== "all" && classifyGameSource(member.gameId) !== source) return false;
      if (query && !member.gameName.toLowerCase().includes(query)) return false;
      return true;
    }),
    [linkable, source, query],
  );

  const visibleCoverGames = useMemo(() => {
    const byId = new Map<string, string>();
    if (isCreateStep1) {
      for (const item of step1Matches.slice(0, limit)) byId.set(item.game.id, item.game.name);
    } else {
      if (anchorId) byId.set(anchorId, group?.parentGameName ?? candidateNameById.get(anchorId) ?? anchorId);
      for (const member of existingMembers) byId.set(member.gameId, member.gameName);
      for (const member of filteredLinkable.slice(0, limit)) byId.set(member.gameId, member.gameName);
    }
    return [...byId.entries()].map(([id, name]) => ({ id, name }));
  }, [isCreateStep1, step1Matches, limit, anchorId, group?.parentGameName, existingMembers, filteredLinkable]);

  const visibleCoverKey = visibleCoverGames.map((game) => `${game.id}\0${game.name}`).join("\n");
  useEffect(() => {
    if (typeof resolveCovers !== "function") return;
    const missing = visibleCoverGames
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
  }, [visibleCoverKey]);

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

  // Land initial focus on Step 1's first candidate game.
  useEffect(() => {
    if (!isCreateStep1) return;
    const root = modalRef.current;
    const view = root?.ownerDocument?.defaultView;
    if (!root || !view || view.closed) return;
    const timer = view.setTimeout(() => {
      const target = root.querySelector<HTMLElement>("[data-assoc-pick]")
        ?? root.querySelector<HTMLElement>('[data-assoc-action="clear-filters"]')
        ?? root.querySelector<HTMLElement>('[data-assoc-action="filter"]');
      if (target?.isConnected) takeNativeFocus(target);
    }, 30);
    return () => view.clearTimeout(timer);
  }, [isCreateStep1]);

  // Steam can settle on footer buttons while members load; move focus to the primary editable
  // list once the component arrives.
  useEffect(() => {
    if (!component || isCreateStep1 || autoFocusedRef.current) return;
    autoFocusedRef.current = true;
    const root = modalRef.current;
    const view = root?.ownerDocument?.defaultView;
    if (!root || !view || view.closed) return;
    const move = () => {
      const target = mode === "changeParent"
        ? (root.querySelector<HTMLElement>(`[data-assoc-parent="${parentId}"]`)
          ?? root.querySelector<HTMLElement>("[data-assoc-parent]"))
        : (root.querySelector<HTMLElement>("[data-assoc-member]")
          ?? root.querySelector<HTMLElement>('[data-assoc-action="clear-filters"]')
          ?? root.querySelector<HTMLElement>('[data-assoc-action="filter"]'));
      if (target?.isConnected) takeNativeFocus(target);
    };
    move();
    const timer = view.setTimeout(move, 30);
    return () => view.clearTimeout(timer);
  }, [component, isCreateStep1, mode]);

  // Re-focus the list after applying or clearing filters.
  useEffect(() => {
    if (!pendingFilterFocusRef.current) return;
    pendingFilterFocusRef.current = false;
    const root = modalRef.current;
    const view = root?.ownerDocument?.defaultView;
    if (!root || !view || view.closed) return;
    const timer = view.setTimeout(() => {
      const target = isCreateStep1
        ? (root.querySelector<HTMLElement>("[data-assoc-pick]")
          ?? root.querySelector<HTMLElement>('[data-assoc-action="clear-filters"]')
          ?? root.querySelector<HTMLElement>('[data-assoc-action="filter"]'))
        : (root.querySelector<HTMLElement>("[data-assoc-member]")
          ?? root.querySelector<HTMLElement>('[data-assoc-action="clear-filters"]')
          ?? root.querySelector<HTMLElement>('[data-assoc-action="filter"]'));
      if (target?.isConnected) takeNativeFocus(target);
    }, 50);
    return () => view.clearTimeout(timer);
  }, [search, source, isCreateStep1, step1Matches.length, filteredLinkable.length]);

  const applyFilters = (nextSearch: string, nextSource: GamePickerSourceFilter) => {
    pendingFilterFocusRef.current = true;
    setSearch(nextSearch);
    setSource(nextSource);
    setLimit(50);
  };

  const openFilterModal = () => {
    if (saving) return;
    let handle: { Close: () => void } | undefined;
    handle = showOwned(
      <GamePickerFilterModal
        initialSearch={search}
        initialSource={source}
        onApply={applyFilters}
        closeModal={() => handle?.Close()}
      />,
    );
  };

  const pickMainGame = (gameId: string) => {
    autoFocusedRef.current = false;
    setAnchorId(gameId);
    setParentId(gameId);
    setSelectedIds(new Set([gameId]));
    setSearch("");
    setSource("all");
    setLimit(50);
    setError("");
  };

  const backToStep1 = () => {
    if (saving) return;
    autoFocusedRef.current = false;
    setAnchorId("");
    setComponent(null);
    setMembers([]);
    setSelectedIds(new Set());
    setParentId("");
    setSearch("");
    setSource("all");
    setLimit(50);
    setError("");
  };

  const handleBackOrClose = () => {
    if (saving) return;
    if (mode === "create" && anchorId) {
      backToStep1();
      return;
    }
    closeModal?.();
  };

  const toggleMember = (gameId: string, checked: boolean) => {
    if (saving) return;
    setSelectedIds((previous) => {
      const next = new Set(previous);
      if (checked) next.add(gameId);
      else next.delete(gameId);
      return next;
    });
  };

  const confirm = async () => {
    if (!canSave || !component || saving) return;
    const parent = memberById.get(parentId);
    if (!parent) return;
    setSaving(true);
    setError("");
    try {
      const result = await confirmGameAssociationComponent({
        anchor_game_id: component.anchorGameId,
        proposed_parent_game_id: parent.gameId,
        proposed_parent_game_name: parent.gameName,
        expected_parent_game_id: component.expectedParentGameId,
        expected_fingerprint: component.fingerprint,
        selected_members: selected.map((member) => ({ game_id: member.gameId, game_name: member.gameName })),
      });
      if (result.success === false) {
        setError(translateBackendError(result.error.message));
        return;
      }
      onSaved();
      closeModal?.();
    } catch (cause: unknown) {
      setError(translateBackendError(cause));
    } finally {
      setSaving(false);
    }
  };

  const title = mode === "changeParent"
    ? t("playtimeScreens.changeParent")
    : mode === "add" ? t("playtimeSetup.addMembers") : t("playtimeScreens.createGroup");
  const confirmLabel = mode === "changeParent"
    ? t("playtimeScreens.changeParent")
    : mode === "add" ? t("playtimeScreens.addAction") : t("playtimeScreens.createAction");

  const sourceLabelFor = (gameId: string) => (
    classifyGameSource(gameId) === "steam"
      ? t("playtimeScreens.filterSourceSteam")
      : t("playtimeScreens.filterSourceNonSteam")
  );
  const coverUrlsFor = (gameId: string) => resolveLandscapeCoverUrls(
    gameId,
    covers[gameId] ? [covers[gameId]] : undefined,
  );
  const anchorDisplayName = group?.parentGameName
    ?? memberById.get(anchorId)?.gameName
    ?? candidateNameById.get(anchorId)
    ?? anchorId;

  const renderFilterHeader = (heading: string, count: number) => (
    <>
      <div className={`${playtimeReportsClass}__list-header`}>
        <span className={`${playtimeReportsClass}__list-title`}>{heading}</span>
        <span className={`${playtimeReportsClass}__list-count`}>{formatNumber(count)}</span>
        <div className={`${playtimeReportsClass}__list-rule`} />
        <Focusable flow-children="row" className={`${playtimeReportsClass}__list-controls`}>
          <FocusableButton
            data-assoc-action="filter"
            className={`${playtimeReportsClass}__header-btn`}
            disabled={saving}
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
              {t(GAME_PICKER_SOURCE_LABEL_KEYS[source])}
            </span>
          ) : null}
          <FocusableButton
            data-assoc-action="clear-filters"
            className={`${playtimeReportsClass}__pill ${playtimeReportsClass}__pill--accent ${playtimeReportsClass}__pill--clear`}
            onClick={() => applyFilters("", "all")}
            onOKActionDescription={t("playtimeScreens.clearFilters")}
          >
            {t("playtimeScreens.clearFilters")}
          </FocusableButton>
        </Focusable>
      ) : null}
    </>
  );

  return (
    <ModalRoot
      onCancel={handleBackOrClose}
      onEscKeypress={handleBackOrClose}
      bDisableBackgroundDismiss={saving}
    >
      <style>{playtimeReportsCss}</style>
      <div ref={modalRef} className={`${playtimeReportsClass}__manage-modal`}>
        <DialogHeader>{title}</DialogHeader>

        {isCreateStep1 ? (
          <Focusable
            flow-children="column"
            onSecondaryButton={openFilterModal}
            onSecondaryActionDescription={t("editor.artwork.filterActionHint")}
            style={{ display: "flex", flexDirection: "column", gap: 6, flex: "1 1 auto", minHeight: 0, minWidth: 0 }}
          >
            {renderFilterHeader(t("playtimeScreens.parent"), step1Matches.length)}
            {step1Matches.length === 0 ? (
              <PlayTimeMessage>
                <div>{activeFilterCount > 0 ? t("playtimeScreens.noMatchingGames") : t("playtimeScreens.emptyCandidates")}</div>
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
                  {step1Matches.slice(0, limit).map(({ game, duration }, index) => {
                    const timeLabel = duration > 0
                      ? formatPlaytimeDuration(duration, displayTime)
                      : t("playtimeScreens.trackingUnplayedLabel");
                    const pick = () => pickMainGame(game.id);
                    return (
                      <Focusable
                        key={game.id}
                        noFocusRing
                        {...{ "data-assoc-pick": game.id, "data-assoc-pick-index": index }}
                        className={`${playtimeReportsClass}__session-item`}
                        onActivate={pick}
                        onClick={pick}
                        onOKActionDescription={t("playtimeScreens.selectGame")}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: 12, flex: "1 1 0", minWidth: 0 }}>
                          <div className={`${playtimeReportsClass}__cover-wrap ${playtimeReportsClass}__picker-thumb`}>
                            <PlayTimeCover
                              gameId={game.id}
                              title={game.name}
                              coverUrls={coverUrlsFor(game.id)}
                              onCoverMissing={handleCoverMissing}
                              lazy
                            />
                          </div>
                          <div className={`${playtimeReportsClass}__session-item-main`}>
                            <div className={`${playtimeReportsClass}__session-item-title`}>{game.name}</div>
                            <div className={`${playtimeReportsClass}__session-item-meta`}>
                              <span>{sourceLabelFor(game.id)}</span>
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
                  {step1Matches.length > limit ? (
                    <DialogButton
                      key={`pick-next-${limit}`}
                      data-assoc-pick-next={limit}
                      onClick={() => {
                        setLimit(limit + 50);
                        focusWhenRendered(
                          nativeFocusedElement()?.ownerDocument,
                          `[data-assoc-pick-next="${limit}"]`,
                          [`[data-assoc-pick-index="${limit}"]`],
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
        ) : (
          <Focusable
            flow-children="column"
            onSecondaryButton={mode !== "changeParent" ? openFilterModal : undefined}
            onSecondaryActionDescription={mode !== "changeParent" ? t("editor.artwork.filterActionHint") : undefined}
            style={{ display: "flex", flexDirection: "column", gap: 8, flex: "1 1 auto", minHeight: 0, minWidth: 0 }}
          >
            <div className={`${playtimeReportsClass}__tracking-row ${playtimeReportsClass}__tracking-row--compact`}>
              <div className={`${playtimeReportsClass}__tracking-row-left`}>
                <div className={`${playtimeReportsClass}__cover-wrap ${playtimeReportsClass}__picker-thumb`}>
                  <PlayTimeCover
                    gameId={anchorId}
                    title={anchorDisplayName}
                    coverUrls={coverUrlsFor(anchorId)}
                    onCoverMissing={handleCoverMissing}
                  />
                </div>
                <div className={`${playtimeReportsClass}__tracking-row-text`}>
                  <div className={`${playtimeReportsClass}__tracking-row-name`}>{anchorDisplayName}</div>
                  <div className={`${playtimeReportsClass}__tracking-row-desc`}>
                    {t("playtimeScreens.parent")}
                    {component ? ` · ${t("playtimeSetup.gameCount", { count: selected.length, value: formatNumber(selected.length) })}` : ""}
                  </div>
                </div>
              </div>
              <div className={`${playtimeReportsClass}__tracking-row-actions`}>
                {component ? (
                  <div className={`${playtimeReportsClass}__assoc-kpi`}>
                    <span className={`${playtimeReportsClass}__assoc-kpi-label`}>
                      {t("playtimeSetup.combinedTime")}
                    </span>
                    <span data-assoc-combined="" className={`${playtimeReportsClass}__assoc-kpi-value`}>
                      {formatPlaytimeDuration(combined, displayTime)}
                    </span>
                  </div>
                ) : null}
                {mode === "create" ? (
                  <DialogButton
                    data-assoc-action="change-parent"
                    disabled={saving}
                    style={{ width: "auto", minWidth: 0, padding: "6px 14px", minHeight: 34 }}
                    onClick={backToStep1}
                  >
                    {t("playtimeScreens.trackingChangeGameAction")}
                  </DialogButton>
                ) : null}
              </div>
            </div>

            {loading ? <BusySpinner /> : null}
            {error ? <PlayTimeMessage error>{error}</PlayTimeMessage> : null}

            {component && mode === "changeParent" ? (
              <>
                <SettingsSectionHeader>{t("playtimeScreens.parent")}</SettingsSectionHeader>
                <PlayTimeScrollPanel flow-children="column" className={`${playtimeReportsClass}__manage-scroll`}>
                  <Focusable
                    flow-children="column"
                    role="radiogroup"
                    aria-label={t("playtimeScreens.parent")}
                    className={`${playtimeReportsClass}__tracking-mode-list`}
                  >
                    {existingMembers.map((member) => {
                      const active = parentId === member.gameId;
                      const choose = () => { if (!saving) setParentId(member.gameId); };
                      return (
                        <Focusable
                          key={member.gameId}
                          noFocusRing
                          role="radio"
                          aria-checked={active}
                          {...{ "data-assoc-parent": member.gameId }}
                          className={`${playtimeReportsClass}__tracking-mode-card ${playtimeReportsClass}__tracking-mode-card--media ${active ? "is-active" : ""}`}
                          onActivate={choose}
                          onClick={choose}
                        >
                          <span className={`${playtimeReportsClass}__tracking-pip`} aria-hidden="true" />
                          <div className={`${playtimeReportsClass}__cover-wrap ${playtimeReportsClass}__picker-thumb`}>
                            <PlayTimeCover
                              gameId={member.gameId}
                              title={member.gameName}
                              coverUrls={coverUrlsFor(member.gameId)}
                              onCoverMissing={handleCoverMissing}
                            />
                          </div>
                          <div className={`${playtimeReportsClass}__tracking-row-text`}>
                            <div className={`${playtimeReportsClass}__tracking-mode-title`}>{member.gameName}</div>
                            <div className={`${playtimeReportsClass}__tracking-mode-desc`}>
                              {sourceLabelFor(member.gameId)} · {contributionLabel(durationById.get(member.gameId) ?? 0, combined, displayTime)}
                            </div>
                          </div>
                        </Focusable>
                      );
                    })}
                  </Focusable>
                </PlayTimeScrollPanel>
              </>
            ) : null}

            {component && mode !== "changeParent" ? (
              <>
                {renderFilterHeader(
                  mode === "add" ? t("playtimeScreens.eligibleGamesHeading") : t("playtimeScreens.members"),
                  filteredLinkable.length,
                )}
                <PlayTimeScrollPanel flow-children="column" className={`${playtimeReportsClass}__manage-scroll`}>
                  <Focusable flow-children="column" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    {linkable.length === 0 ? (
                      <PlayTimeMessage>{t("playtimeScreens.emptyCandidates")}</PlayTimeMessage>
                    ) : filteredLinkable.length === 0 ? (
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
                      <>
                        {filteredLinkable.slice(0, limit).map((member, index) => {
                          const checked = selectedIds.has(member.gameId);
                          const duration = durationById.get(member.gameId) ?? 0;
                          const durationText = checked
                            ? contributionLabel(duration, combined, displayTime)
                            : formatPlaytimeDuration(duration, displayTime);
                          const toggle = () => toggleMember(member.gameId, !checked);
                          return (
                            <Focusable
                              key={member.gameId}
                              noFocusRing
                              role="checkbox"
                              aria-checked={checked}
                              {...{ "data-assoc-member": member.gameId, "data-assoc-member-index": index }}
                              className={`${playtimeReportsClass}__session-item ${checked ? "is-selected" : ""}`}
                              onActivate={toggle}
                              onClick={toggle}
                            >
                              <div style={{ display: "flex", alignItems: "center", gap: 12, flex: "1 1 0", minWidth: 0 }}>
                                <span
                                  className={`${playtimeReportsClass}__assoc-checkbox ${checked ? "is-checked" : ""}`}
                                  aria-hidden="true"
                                >
                                  {checked ? checkIcon : null}
                                </span>
                                <div className={`${playtimeReportsClass}__cover-wrap ${playtimeReportsClass}__picker-thumb`}>
                                  <PlayTimeCover
                                    gameId={member.gameId}
                                    title={member.gameName}
                                    coverUrls={coverUrlsFor(member.gameId)}
                                    onCoverMissing={handleCoverMissing}
                                    lazy
                                  />
                                </div>
                                <div className={`${playtimeReportsClass}__session-item-main`}>
                                  <div className={`${playtimeReportsClass}__session-item-title`}>{member.gameName}</div>
                                  <div className={`${playtimeReportsClass}__session-item-meta`}>
                                    <span>{sourceLabelFor(member.gameId)}</span>
                                  </div>
                                </div>
                              </div>
                              <div className={`${playtimeReportsClass}__session-item-right`}>
                                <span data-assoc-member-meta={member.gameId} className={`${playtimeReportsClass}__session-item-meta`}>
                                  {durationText}
                                </span>
                              </div>
                            </Focusable>
                          );
                        })}
                        {filteredLinkable.length > limit ? (
                          <DialogButton
                            key={`member-next-${limit}`}
                            data-assoc-member-next={limit}
                            onClick={() => {
                              setLimit(limit + 50);
                              focusWhenRendered(
                                nativeFocusedElement()?.ownerDocument,
                                `[data-assoc-member-next="${limit}"]`,
                                [`[data-assoc-member-index="${limit}"]`],
                              );
                            }}
                          >
                            {t("playtimeScreens.next")}
                          </DialogButton>
                        ) : null}
                      </>
                    )}

                    {mode === "add" && existingMembers.length > 0 ? (
                      <>
                        <SettingsSectionHeader>{t("playtimeScreens.members")}</SettingsSectionHeader>
                        {existingMembers.map((member) => (
                          <Focusable
                            key={`existing-${member.gameId}`}
                            noFocusRing
                            {...{ "data-assoc-existing": member.gameId }}
                            className={`${playtimeReportsClass}__assoc-existing-row`}
                          >
                            <div style={{ display: "flex", alignItems: "center", gap: 12, flex: "1 1 0", minWidth: 0 }}>
                              <div className={`${playtimeReportsClass}__cover-wrap ${playtimeReportsClass}__picker-thumb`}>
                                <PlayTimeCover
                                  gameId={member.gameId}
                                  title={member.gameName}
                                  coverUrls={coverUrlsFor(member.gameId)}
                                  onCoverMissing={handleCoverMissing}
                                  lazy
                                />
                              </div>
                              <div className={`${playtimeReportsClass}__session-item-main`}>
                                <div className={`${playtimeReportsClass}__session-item-title`}>{member.gameName}</div>
                                <div className={`${playtimeReportsClass}__session-item-meta`}>
                                  <span>{member.gameId === parentId ? t("playtimeScreens.parent") : sourceLabelFor(member.gameId)}</span>
                                </div>
                              </div>
                            </div>
                            <div className={`${playtimeReportsClass}__session-item-right`}>
                              <span className={`${playtimeReportsClass}__session-item-meta`}>
                                {contributionLabel(durationById.get(member.gameId) ?? 0, combined, displayTime)}
                              </span>
                            </div>
                          </Focusable>
                        ))}
                      </>
                    ) : null}
                  </Focusable>
                </PlayTimeScrollPanel>
              </>
            ) : null}
          </Focusable>
        )}

        <DialogFooter className={`${playtimeReportsClass}__modal-footer--flat`}>
          {isCreateStep1 ? (
            <Focusable flow-children="row" className={`${playtimeReportsClass}__modal-footer-single`}>
              <DialogButton disabled={saving} onClick={() => { if (!saving) closeModal?.(); }}>
                {t("editor.artwork.cancelAction")}
              </DialogButton>
            </Focusable>
          ) : (
            <Focusable flow-children="row" className={`${playtimeReportsClass}__modal-footer-two`}>
              <DialogButtonPrimary
                {...{ "data-assoc-confirm": "" }}
                style={{ width: "100%" }}
                disabled={!canSave}
                onClick={confirm}
              >
                {confirmLabel}
              </DialogButtonPrimary>
              <DialogButton
                style={{ width: "100%" }}
                disabled={saving}
                onClick={() => { if (!saving) closeModal?.(); }}
              >
                {t("editor.artwork.cancelAction")}
              </DialogButton>
            </Focusable>
          )}
        </DialogFooter>
      </div>
    </ModalRoot>
  );
}

export function AssociationsPage(): JSX.Element {
  const t = useT();
  const snapshot = useSyncExternalStore(playtimeController.subscribe, playtimeController.getSnapshot);
  const showOwned = useOwnedModals();
  const [records, setRecords] = useState<GameAssociationRecord[]>([]);
  const [candidates, setCandidates] = useState<GameAssociationCandidate[]>([]);
  const [candidatesReady, setCandidatesReady] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshCount, setRefreshCount] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const available = snapshot.settingsLoaded && snapshot.settings.enabled && !snapshot.conflict.pluginName && Boolean(snapshot.currentUser);
  const groups = groupsFromRecords(records);
  const groupedIds = useMemo(
    () => new Set(records.flatMap((record) => [record.parentGameId, record.childGameId])),
    [records],
  );
  const ungroupedCandidates = candidates.filter(({ game }) => !groupedIds.has(game.id));
  const durationById = new Map(candidates.map(({ game, duration }) => [game.id, duration]));
  const displayTime = snapshot.settings.displayTime;

  useEffect(() => {
    if (!available) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError("");
    void getAllGameAssociations().then((result) => {
      if (cancelled) return;
      setRecords(result);
      setLoading(false);
    }).catch((cause: unknown) => {
      if (cancelled) return;
      setError(translateBackendError(cause));
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [available, refreshCount, snapshot.currentUser]);

  useEffect(() => {
    if (!available) {
      setCandidates([]);
      setCandidatesReady(true);
      return;
    }
    let cancelled = false;
    setCandidatesReady(false);
    void getAssociationCandidates().then((result) => {
      if (cancelled) return;
      setCandidates(result);
      setCandidatesReady(true);
    }).catch((cause: unknown) => {
      if (cancelled) return;
      setCandidates([]);
      setCandidatesReady(true);
      setError(translateBackendError(cause));
    });
    return () => { cancelled = true; };
  }, [available, refreshCount, snapshot.currentUser]);

  const refresh = () => setRefreshCount((count) => count + 1);
  const performAction = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (cause: unknown) {
      setError(translateBackendError(cause));
    } finally {
      setBusy(false);
    }
  };
  const openEditor = (mode: AssociationEditorMode, group?: AssociationGroup) => {
    if (busy) return;
    if (mode !== "changeParent" && !candidatesReady) return;
    if (mode !== "changeParent" && !ungroupedCandidates.length) {
      setError(t("playtimeScreens.emptyCandidates"));
      return;
    }
    setError("");
    showOwned(<AssociationEditorModal
      candidates={candidates}
      mode={mode}
      group={group}
      blockedIds={groupedIds}
      displayTime={displayTime}
      onSaved={refresh}
    />);
  };

  const detach = (record: GameAssociationRecord) => showOwned(
    <ConfirmModal
      strTitle={t("playtimeScreens.detachTitle")}
      strDescription={t("playtimeScreens.detachBody")}
      bDestructiveWarning
      {...{ focusButton: "secondary" }}
      bOKDisabled={busy}
      bCancelDisabled={busy}
      onOK={() => {
        void performAction(async () => {
          const result = await detachGameAssociationMember(record.childGameId);
          if (result.success === false) throw new Error(result.error.message);
          refresh();
        });
      }}
    />,
  );
  const dissolve = (group: AssociationGroup) => showOwned(
    <ConfirmModal
      strTitle={t("playtimeScreens.dissolveTitle")}
      strDescription={t("playtimeScreens.dissolveBody")}
      bDestructiveWarning
      {...{ focusButton: "secondary" }}
      bOKDisabled={busy}
      bCancelDisabled={busy}
      onOK={() => {
        void performAction(async () => {
          const result = await dissolveGameAssociationComponent(group.parentGameId);
          if (result.success === false) throw new Error(result.error.message);
          refresh();
        });
      }}
    />,
  );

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
  } else if (loading) {
    content = <PlayTimeLoadingState />;
  } else {
    content = <>
      <DialogControlsSection>
        <SettingsSectionHeader>{t("playtimeSetup.linkedGames")}</SettingsSectionHeader>
        <PlayTimeMessage>{t("playtimeSetup.mergeHint")}</PlayTimeMessage>
        <ButtonItem label={t("playtimeScreens.createGroup")} layout="inline" disabled={busy || !candidatesReady} onClick={() => openEditor("create")}>
          {t("playtimeScreens.createAction")}
        </ButtonItem>
        <ButtonItem label={t("playtimeScreens.refreshList")} layout="inline" disabled={busy} onClick={refresh}>
          {t("settings.action.refresh")}
        </ButtonItem>
        {busy ? <BusySpinner /> : null}
        {error ? <PlayTimeMessage error>{error}</PlayTimeMessage> : null}
      </DialogControlsSection>
      {groups.length ? groups.map((group) => {
        const members: AssociationMember[] = [
          { gameId: group.parentGameId, gameName: group.parentGameName },
          ...group.children.map((record) => ({ gameId: record.childGameId, gameName: record.childGameName })),
        ];
        const combined = members.reduce((sum, member) => sum + (durationById.get(member.gameId) ?? 0), 0);
        return <DialogControlsSection key={group.parentGameId}>
          <SettingsSectionHeader>{group.parentGameName}</SettingsSectionHeader>
          <Field label={t("playtimeSetup.combinedTime")} focusable={false}>
            {formatPlaytimeDuration(combined, displayTime)}
          </Field>
          <Field
            label={t("playtimeScreens.parent")}
            description={contributionLabel(durationById.get(group.parentGameId) ?? 0, combined, displayTime)}
            focusable={false}
          >
            {group.parentGameName}
          </Field>
          {group.children.map((record) => (
            <Field
              key={record.childGameId}
              label={record.childGameName}
              description={contributionLabel(durationById.get(record.childGameId) ?? 0, combined, displayTime)}
              childrenLayout="inline"
              focusable={false}
            >
              <FocusableButton disabled={busy} onClick={() => detach(record)}>{t("playtimeScreens.detach")}</FocusableButton>
            </Field>
          ))}
          <ButtonItem
            label={t("playtimeSetup.addMembers")}
            layout="inline"
            disabled={busy || !candidatesReady || !ungroupedCandidates.length}
            onClick={() => openEditor("add", group)}
          >
            {t("playtimeScreens.addAction")}
          </ButtonItem>
          <ButtonItem label={t("playtimeScreens.groupParent")} layout="inline" disabled={busy} onClick={() => openEditor("changeParent", group)}>
            {t("playtimeScreens.changeParent")}
          </ButtonItem>
          <ButtonItem label={t("playtimeScreens.removeGroup")} layout="inline" disabled={busy} onClick={() => dissolve(group)}>
            {t("playtimeScreens.dissolve")}
          </ButtonItem>
        </DialogControlsSection>;
      }) : !error && !loading ? <PlayTimeMessage>{t("playtimeScreens.noAssociations")}</PlayTimeMessage> : null}
      {error && !groups.length ? <>
        <ButtonItem label={t("playtimeScreens.refreshList")} layout="inline" disabled={busy} onClick={refresh}>
          {t("settings.action.refresh")}
        </ButtonItem>
      </> : null}
    </>;
  }

  return (
    <PlayTimePageShell title={t("playtimeScreens.associations")}>
      {content}
    </PlayTimePageShell>
  );
}
