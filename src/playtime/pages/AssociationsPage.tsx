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
  Menu,
  MenuItem,
  MenuSeparator,
  ModalRoot,
  ToggleField,
  showContextMenu,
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
  syncStatus as fetchSyncStatus,
} from "../api";
import type {
  GameAssociationCandidate,
  GameAssociationComponent,
  GameAssociationRecord,
  PlaytimeSyncStatus,
} from "../api";
import { playtimeController } from "../controller";
import { deviceDisplayName } from "../deviceNames";
import { playtimeSetupStore } from "../settings/store";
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
import { focusWhenRendered, restoreFocusAfterModal, useOwnedModals } from "../components/ownedModals";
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
type GroupSort = "combined" | "name" | "members";

const GROUP_SORT_OPTIONS: readonly GroupSort[] = ["combined", "name", "members"];
const MEMBER_SEGMENT_COLORS = ["#1a9fff", "#a45cff", "#ffc53d", "#5ba32b", "#ff6b8b", "#2dd4bf"] as const;
// Matches backend MAX_ONLINE_LOOKUPS_PER_CALL so batch cover lookups never silently drop games 9+.
const COVER_BATCH_SIZE = 8;

function requestCoverBatches(
  items: ReadonlyArray<{ game_id: string; name: string; allow_online: boolean }>,
  requestedRef: { current: Set<string> },
  isAlive: () => boolean,
  onCovers: (entries: Record<string, string>) => void,
): void {
  if (typeof resolveCovers !== "function" || items.length === 0) return;
  const pending: Array<{ game_id: string; name: string; allow_online: boolean }> = [];
  for (const item of items) {
    if (requestedRef.current.has(item.game_id)) continue;
    requestedRef.current.add(item.game_id);
    pending.push(item);
  }
  if (pending.length === 0) return;
  void (async () => {
    for (let offset = 0; offset < pending.length; offset += COVER_BATCH_SIZE) {
      if (!isAlive()) return;
      const chunk = pending.slice(offset, offset + COVER_BATCH_SIZE);
      try {
        const result = await resolveCovers(chunk);
        if (!isAlive() || !result?.covers) continue;
        const entries = Object.entries(result.covers).filter(([, url]) => typeof url === "string" && url.length > 0);
        if (entries.length > 0) onCovers(Object.fromEntries(entries));
      } catch {
        // Keep other chunks moving even if one lookup fails.
      }
    }
  })();
}

function needsProactiveCoverLookup(gameId: string): boolean {
  return resolveLandscapeCoverUrls(gameId).length === 0 || classifyGameSource(gameId) === "nonSteam";
}

const SORT_LABEL_KEYS: Record<GroupSort, string> = {
  combined: "playtimeScreens.linkedSortCombined",
  name: "playtimeSetup.sort_name",
  members: "playtimeScreens.linkedSortMostGames",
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

const expandChevronIcon = (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m6 9 6 6 6-6" />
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

function sharePercentText(duration: number, combined: number): string {
  if (combined <= 0 || duration <= 0) return `${formatNumber(0)}%`;
  const pct = Math.round((duration / combined) * 100);
  return pct === 0 ? `<${formatNumber(1)}%` : `${formatNumber(pct)}%`;
}

function contributionLabel(duration: number, combined: number, displayTime: PlaytimeDisplayTime): string {
  const share = combined > 0 ? Math.round((duration / combined) * 100) : 0;
  return `${formatPlaytimeDuration(duration, displayTime)} · ${formatNumber(share)}%`;
}

function AssociationEditorModal({
  candidates,
  mode,
  group,
  initialParentId,
  initialCovers,
  blockedIds,
  displayTime,
  syncStatus,
  localDeviceId,
  onSaved,
  closeModal,
}: {
  candidates: GameAssociationCandidate[];
  mode: AssociationEditorMode;
  group?: AssociationGroup;
  initialParentId?: string;
  initialCovers?: Record<string, string>;
  blockedIds: ReadonlySet<string>;
  displayTime: PlaytimeDisplayTime;
  syncStatus: PlaytimeSyncStatus | null;
  localDeviceId: string;
  onSaved(parentGameId: string): void;
  closeModal?: () => void;
}): JSX.Element {
  const t = useT();
  const showOwned = useOwnedModals();
  const modalRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(true);
  const requestedCoversRef = useRef<Set<string>>(new Set());
  const autoFocusedRef = useRef(false);
  const pendingFilterFocusRef = useRef(false);
  const [anchorId, setAnchorId] = useState(group?.parentGameId ?? "");
  const [component, setComponent] = useState<GameAssociationComponent | null>(null);
  const [members, setMembers] = useState<AssociationMember[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [parentId, setParentId] = useState(initialParentId ?? group?.parentGameId ?? "");
  const [search, setSearch] = useState("");
  const [source, setSource] = useState<GamePickerSourceFilter>("all");
  const [limit, setLimit] = useState(50);
  const [covers, setCovers] = useState<Record<string, string>>(() => ({ ...(initialCovers ?? {}) }));
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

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
      const preferredParent = initialParentId && existing.some((member) => member.gameId === initialParentId)
        ? initialParentId
        : (result.data.expectedParentGameId ?? anchorId);
      setParentId(preferredParent);
      setLoading(false);
    }).catch((cause: unknown) => {
      if (cancelled) return;
      setError(translateBackendError(cause));
      setComponent(null);
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [anchorId, candidates, blockedIds, initialParentId]);

  const isCreateStep1 = mode === "create" && !anchorId;
  const query = search.trim().toLowerCase();
  const activeFilterCount = (query.length > 0 ? 1 : 0) + (source !== "all" ? 1 : 0);

  const existingIds = new Set(component?.existingMembers.map((member) => member.gameId) ?? []);
  const memberById = new Map(members.map((member) => [member.gameId, member]));
  const existingMembers = members.filter((member) => existingIds.has(member.gameId));
  const selected = members.filter((member) => selectedIds.has(member.gameId));
  const linkable = members.filter((member) => !existingIds.has(member.gameId));
  const durationById = new Map(candidates.map(({ game, duration }) => [game.id, duration]));
  const devicesById = new Map(candidates.map(({ game, devices }) => [game.id, devices]));
  const showDeviceSources = Boolean(
    syncStatus && syncStatus.mode !== "none" && localDeviceId
    && candidates.some(({ devices }) => devices.some((id) => id !== localDeviceId)),
  );
  const deviceSourceFor = (gameId: string): string => {
    if (!showDeviceSources) return "";
    return (devicesById.get(gameId) ?? []).map((deviceId) => deviceDisplayName(
      syncStatus,
      deviceId,
      localDeviceId,
      t,
      deviceId === localDeviceId ? t("playtimeScreens.thisDevice") : t("playtimeScreens.otherDevice"),
    )).join(", ");
  };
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
      if (mode !== "changeParent") {
        for (const member of filteredLinkable.slice(0, limit)) byId.set(member.gameId, member.gameName);
      }
    }
    return [...byId.entries()].map(([id, name]) => ({ id, name }));
  }, [isCreateStep1, step1Matches, limit, anchorId, group?.parentGameName, existingMembers, filteredLinkable, mode]);

  const mergeModalCovers = (entries: Record<string, string>) => {
    setCovers((previous) => {
      const next = { ...previous };
      let changed = false;
      for (const [id, url] of Object.entries(entries)) {
        if (next[id] !== url) {
          next[id] = url;
          changed = true;
        }
      }
      return changed ? next : previous;
    });
  };

  const visibleCoverKey = visibleCoverGames.map((game) => `${game.id}\0${game.name}`).join("\n");
  useEffect(() => {
    const missing = visibleCoverGames
      .filter((game) => !covers[game.id] && !requestedCoversRef.current.has(game.id) && needsProactiveCoverLookup(game.id))
      .map((game) => ({ game_id: game.id, name: game.name, allow_online: true }));
    requestCoverBatches(missing, requestedCoversRef, () => mountedRef.current, mergeModalCovers);
  }, [visibleCoverKey]);

  const handleCoverMissing = (gameId: string, name: string) => {
    requestCoverBatches(
      [{ game_id: gameId, name, allow_online: true }],
      requestedCoversRef,
      () => mountedRef.current,
      mergeModalCovers,
    );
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
      onSaved(parent.gameId);
      closeModal?.();
    } catch (cause: unknown) {
      setError(translateBackendError(cause));
    } finally {
      setSaving(false);
    }
  };

  const title = mode === "changeParent"
    ? t("playtimeScreens.linkedChangeMainAction")
    : mode === "add" ? t("playtimeSetup.addMembers") : t("playtimeScreens.linkGamesAction");
  const confirmLabel = mode === "changeParent"
    ? t("playtimeScreens.linkedChangeMainAction")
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
            {renderFilterHeader(t("playtimeScreens.linkedMainBadge"), step1Matches.length)}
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
                              {deviceSourceFor(game.id) ? (
                                <span data-assoc-device-source={game.id}>{deviceSourceFor(game.id)}</span>
                              ) : null}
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
                    {t("playtimeScreens.linkedMainBadge")}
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
                <SettingsSectionHeader>{t("playtimeScreens.linkedMainBadge")}</SettingsSectionHeader>
                <PlayTimeScrollPanel flow-children="column" className={`${playtimeReportsClass}__manage-scroll`}>
                  <Focusable
                    flow-children="column"
                    role="radiogroup"
                    aria-label={t("playtimeScreens.linkedMainBadge")}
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
                              {deviceSourceFor(member.gameId) ? (
                                <> · <span data-assoc-device-source={member.gameId}>{deviceSourceFor(member.gameId)}</span></>
                              ) : null}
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
                                    {deviceSourceFor(member.gameId) ? (
                                      <span data-assoc-device-source={member.gameId}>{deviceSourceFor(member.gameId)}</span>
                                    ) : null}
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
                                  <span>{member.gameId === parentId ? t("playtimeScreens.linkedMainBadge") : sourceLabelFor(member.gameId)}</span>
                                  {deviceSourceFor(member.gameId) ? (
                                    <span data-assoc-device-source={member.gameId}>{deviceSourceFor(member.gameId)}</span>
                                  ) : null}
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
  const setupSnapshot = useSyncExternalStore(playtimeSetupStore.subscribe, playtimeSetupStore.getSnapshot);
  const showOwned = useOwnedModals();
  const shellRef = useRef<HTMLDivElement | null>(null);
  const [localDeviceId, setLocalDeviceId] = useState<string>(setupSnapshot.syncStatus?.device_id ?? "");
  const [localSyncStatus, setLocalSyncStatus] = useState<PlaytimeSyncStatus | null>(null);
  const mountedRef = useRef(true);
  const initialFocusDoneRef = useRef(false);
  const keepErrorOnNextLoadRef = useRef(false);
  const requestedCoversRef = useRef<Set<string>>(new Set());
  const [records, setRecords] = useState<GameAssociationRecord[]>([]);
  const [candidates, setCandidates] = useState<GameAssociationCandidate[]>([]);
  const [candidatesReady, setCandidatesReady] = useState(false);
  const [resolvedCovers, setResolvedCovers] = useState<Record<string, string>>({});
  const [expandedGroupIds, setExpandedGroupIds] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [refreshCount, setRefreshCount] = useState(0);
  const [search, setSearch] = useState("");
  const [source, setSource] = useState<GamePickerSourceFilter>("all");
  const [sortBy, setSortBy] = useState<GroupSort>("combined");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const account = snapshot.currentUser ?? null;
  const available = snapshot.settingsLoaded
    && snapshot.settings.enabled
    && !snapshot.conflict.pluginName
    && Boolean(account);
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
  }, [available, resolvedLocalDeviceId, account]);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    requestedCoversRef.current = new Set();
    keepErrorOnNextLoadRef.current = false;
    setResolvedCovers({});
    setExpandedGroupIds([]);
  }, [account]);
  const groups = useMemo(() => groupsFromRecords(records), [records]);
  const groupedIds = useMemo(
    () => new Set(records.flatMap((record) => [record.parentGameId, record.childGameId])),
    [records],
  );
  const ungroupedCandidates = useMemo(
    () => candidates.filter(({ game }) => !groupedIds.has(game.id)),
    [candidates, groupedIds],
  );
  const durationById = useMemo(
    () => new Map(candidates.map(({ game, duration }) => [game.id, duration])),
    [candidates],
  );
  const displayTime = snapshot.settings.displayTime;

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
    if (keepErrorOnNextLoadRef.current) {
      keepErrorOnNextLoadRef.current = false;
    } else {
      setError("");
    }
    void getAllGameAssociations().then((result) => {
      if (cancelled) return;
      setRecords(result);
      setLoadedFor(account);
      setLoading(false);
    }).catch((cause: unknown) => {
      if (cancelled) return;
      setError(translateBackendError(cause));
      setLoadFailed(true);
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [available, refreshCount, account]);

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
  }, [available, refreshCount, account]);

  // Land native gamepad focus once the initial page data arrives.
  useEffect(() => {
    if (initialFocusDoneRef.current || loading || !account || loadedFor !== account) return;
    initialFocusDoneRef.current = true;
    const root = shellRef.current;
    const view = root?.ownerDocument?.defaultView;
    if (!root || !view || view.closed) return;
    const timer = view.setTimeout(() => {
      const target = root.querySelector<HTMLElement>("[data-assoc-group-toggle]")
        ?? root.querySelector<HTMLElement>("[data-assoc-create]");
      if (target?.isConnected) takeNativeFocus(target);
    }, 50);
    return () => view.clearTimeout(timer);
  }, [loading, loadedFor, account, groups.length]);

  const mergeResolvedCovers = (entries: Record<string, string>) => {
    setResolvedCovers((previous) => {
      const next = { ...previous };
      let changed = false;
      for (const [id, url] of Object.entries(entries)) {
        if (next[id] !== url) {
          next[id] = url;
          changed = true;
        }
      }
      return changed ? next : previous;
    });
  };

  // Resolve covers for linked group headers immediately and for member rows as groups expand,
  // using the same resolveLandscapeCoverUrls + resolveCovers pipeline as Reports/Daily/Manage.
  const coverTargets = useMemo(() => {
    const byId = new Map<string, string>();
    for (const group of groups) {
      byId.set(group.parentGameId, group.parentGameName);
      if (expandedGroupIds.includes(group.parentGameId)) {
        for (const child of group.children) byId.set(child.childGameId, child.childGameName);
      }
    }
    return [...byId.entries()].map(([id, name]) => ({ id, name }));
  }, [groups, expandedGroupIds]);

  const memberCoverKey = coverTargets.map((item) => `${item.id}\0${item.name}`).join("\n");

  useEffect(() => {
    if (!available || loading) return;
    const missing = coverTargets
      .filter((item) => !resolvedCovers[item.id] && !requestedCoversRef.current.has(item.id) && needsProactiveCoverLookup(item.id))
      .map((item) => ({ game_id: item.id, name: item.name, allow_online: true }));
    requestCoverBatches(missing, requestedCoversRef, () => mountedRef.current, mergeResolvedCovers);
  }, [available, loading, memberCoverKey]);

  const handleCoverMissing = (gameId: string, name: string) => {
    if (!available) return;
    requestCoverBatches(
      [{ game_id: gameId, name, allow_online: true }],
      requestedCoversRef,
      () => mountedRef.current,
      mergeResolvedCovers,
    );
  };

  const toggleGroupExpanded = (parentGameId: string) => {
    setExpandedGroupIds((current) => (
      current.includes(parentGameId)
        ? current.filter((id) => id !== parentGameId)
        : [...current, parentGameId]
    ));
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

  const handleEditorSaved = (parentGameId: string, previousParentId?: string) => {
    if (previousParentId && previousParentId !== parentGameId) {
      setExpandedGroupIds((current) => (
        current.includes(previousParentId)
          ? [...current.filter((id) => id !== previousParentId && id !== parentGameId), parentGameId]
          : current
      ));
    }
    void playtimeController.refreshOverview();
    refresh();
  };

  const openEditor = (mode: AssociationEditorMode, group?: AssociationGroup, initialParentId?: string) => {
    if (busy || !candidatesReady) return;
    if (mode !== "changeParent" && !ungroupedCandidates.length) {
      setError(t("playtimeScreens.emptyCandidates"));
      return;
    }
    setError("");
    const previousParentId = mode === "changeParent" ? group?.parentGameId : undefined;
    const doc = mode === "changeParent"
      ? (nativeFocusedElement()?.ownerDocument ?? shellRef.current?.ownerDocument)
      : undefined;
    showOwned(<AssociationEditorModal
      candidates={candidates}
      mode={mode}
      group={group}
      initialParentId={initialParentId}
      initialCovers={resolvedCovers}
      blockedIds={groupedIds}
      displayTime={displayTime}
      syncStatus={syncStatus}
      localDeviceId={resolvedLocalDeviceId}
      onSaved={(parentGameId) => {
        handleEditorSaved(parentGameId, previousParentId);
        if (previousParentId && parentGameId !== previousParentId) {
          focusWhenRendered(doc, `[data-assoc-group="${previousParentId}"]`, [
            `[data-assoc-group-toggle="${parentGameId}"]`,
            `[data-assoc-manage="${parentGameId}"]`,
            "[data-assoc-create]",
          ]);
        }
      }}
    />);
  };

  const detach = (group: AssociationGroup, record: GameAssociationRecord) => {
    const opener = nativeFocusedElement();
    const doc = opener?.ownerDocument;
    const dissolves = group.children.length <= 1;
    showOwned(
      <ConfirmModal
        strTitle={t("playtimeScreens.linkedDetachNamedTitle", { game: record.childGameName })}
        strDescription={dissolves
          ? t("playtimeScreens.linkedDetachDissolvesBody", { game: record.childGameName })
          : t("playtimeScreens.linkedDetachNamedBody", { game: record.childGameName })}
        strOKButtonText={t("playtimeScreens.detach")}
        strCancelButtonText={t("editor.artwork.cancelAction")}
        bDestructiveWarning
        {...{ focusButton: "secondary" }}
        bOKDisabled={busy}
        bCancelDisabled={busy}
        onOK={() => {
          void performAction(async () => {
            const result = await detachGameAssociationMember(record.childGameId);
            if (result.success === false) throw new Error(result.error.message);
            refresh();
            focusWhenRendered(doc, `[data-assoc-detach="${record.childGameId}"]`, [
              `[data-assoc-manage="${group.parentGameId}"]`,
              "[data-assoc-manage]",
              "[data-assoc-create]",
            ]);
          });
        }}
        onCancel={() => restoreFocusAfterModal(opener)}
      />,
    );
  };

  const dissolve = (group: AssociationGroup) => {
    const opener = nativeFocusedElement();
    const doc = opener?.ownerDocument;
    showOwned(
      <ConfirmModal
        strTitle={t("playtimeScreens.linkedDissolveNamedTitle", { game: group.parentGameName })}
        strDescription={t("playtimeScreens.linkedDissolveNamedBody")}
        strOKButtonText={t("playtimeScreens.linkedDissolveAction")}
        strCancelButtonText={t("editor.artwork.cancelAction")}
        bDestructiveWarning
        {...{ focusButton: "secondary" }}
        bOKDisabled={busy}
        bCancelDisabled={busy}
        onOK={() => {
          void performAction(async () => {
            const result = await dissolveGameAssociationComponent(group.parentGameId);
            if (result.success === false) throw new Error(result.error.message);
            refresh();
            focusWhenRendered(doc, `[data-assoc-group="${group.parentGameId}"]`, [
              "[data-assoc-manage]",
              "[data-assoc-create]",
            ]);
          });
        }}
        onCancel={() => restoreFocusAfterModal(opener)}
      />,
    );
  };

  const dissolveAll = () => {
    if (busy || groups.length === 0) return;
    const opener = nativeFocusedElement();
    const targets = groups.map((group) => group.parentGameId);
    showOwned(
      <ConfirmModal
        strTitle={t("playtimeScreens.linkedDissolveAllTitle")}
        strDescription={t("playtimeScreens.linkedDissolveAllBody", { count: formatNumber(targets.length) })}
        strOKButtonText={t("playtimeScreens.linkedDissolveAllAction")}
        strCancelButtonText={t("editor.artwork.cancelAction")}
        bDestructiveWarning
        {...{ focusButton: "secondary" }}
        bOKDisabled={busy}
        bCancelDisabled={busy}
        onOK={() => {
          void performAction(async () => {
            const dissolvedIds = new Set<string>();
            let failed = false;
            let failure: unknown = null;
            try {
              for (const parentId of targets) {
                const result = await dissolveGameAssociationComponent(parentId);
                if (result.success === false) throw new Error(result.error.message);
                dissolvedIds.add(parentId);
              }
            } catch (cause) {
              failed = true;
              failure = cause;
            } finally {
              if (dissolvedIds.size > 0) {
                // Drop dissolved groups immediately so a retry never re-targets them.
                setRecords((previous) => previous.filter((record) => !dissolvedIds.has(record.parentGameId)));
              }
              if (failed) keepErrorOnNextLoadRef.current = true;
              refresh();
            }
            if (failed) throw failure;
            setSearch("");
            setSource("all");
          });
        }}
        onCancel={() => restoreFocusAfterModal(opener)}
      />,
    );
  };

  const openFilterModal = () => {
    if (busy) return;
    let handle: { Close: () => void } | undefined;
    handle = showOwned(
      <GamePickerFilterModal
        initialSearch={search}
        initialSource={source}
        onApply={(nextSearch, nextSource) => {
          setSearch(nextSearch);
          setSource(nextSource);
        }}
        closeModal={() => handle?.Close()}
      />,
    );
  };

  const menuTarget = (target?: EventTarget | null) =>
    target ?? (typeof window !== "undefined" ? window : (globalThis as unknown as EventTarget));

  const openGroupMenu = (group: AssociationGroup, target?: EventTarget | null) => {
    if (busy) return;
    const canAdd = candidatesReady && ungroupedCandidates.length > 0;
    showContextMenu(
      <Menu label={group.parentGameName}>
        <MenuItem
          disabled={!canAdd}
          {...{ "data-assoc-group-action": "add" }}
          onSelected={() => openEditor("add", group)}
        >
          <div className={`${playtimeReportsClass}__tracking-menu-item`}>
            <span>{t("playtimeSetup.addMembers")}</span>
            <span className={`${playtimeReportsClass}__tracking-menu-desc`}>
              {canAdd ? t("playtimeScreens.linkedAddGamesDesc") : t("playtimeScreens.emptyCandidates")}
            </span>
          </div>
        </MenuItem>
        <MenuItem
          disabled={busy || !candidatesReady}
          {...{ "data-assoc-group-action": "changeParent" }}
          onSelected={() => openEditor("changeParent", group)}
        >
          <div className={`${playtimeReportsClass}__tracking-menu-item`}>
            <span>{t("playtimeScreens.linkedChangeMainAction")}</span>
            <span className={`${playtimeReportsClass}__tracking-menu-desc`}>
              {t("playtimeScreens.linkedChangeMainDesc")}
            </span>
          </div>
        </MenuItem>
        <MenuSeparator />
        <MenuItem
          tone="destructive"
          {...{ "data-assoc-group-action": "dissolve" }}
          onSelected={() => dissolve(group)}
        >
          <div className={`${playtimeReportsClass}__tracking-menu-item`}>
            <span>{t("playtimeScreens.linkedDissolveAction")}</span>
            <span className={`${playtimeReportsClass}__tracking-menu-desc`}>
              {t("playtimeScreens.linkedDissolveDesc")}
            </span>
          </div>
        </MenuItem>
      </Menu>,
      menuTarget(target),
    );
  };

  const openMemberMenu = (group: AssociationGroup, record: GameAssociationRecord, target?: EventTarget | null) => {
    if (busy) return;
    showContextMenu(
      <Menu label={record.childGameName}>
        <MenuItem
          disabled={busy || !candidatesReady}
          {...{ "data-assoc-member-action": "makeMain" }}
          onSelected={() => openEditor("changeParent", group, record.childGameId)}
        >
          <div className={`${playtimeReportsClass}__tracking-menu-item`}>
            <span>{t("playtimeScreens.linkedMakeMainAction")}</span>
            <span className={`${playtimeReportsClass}__tracking-menu-desc`}>
              {t("playtimeScreens.linkedMakeMainDesc", { game: record.childGameName })}
            </span>
          </div>
        </MenuItem>
        <MenuSeparator />
        <MenuItem
          tone="destructive"
          {...{ "data-assoc-member-action": "detach" }}
          onSelected={() => detach(group, record)}
        >
          <div className={`${playtimeReportsClass}__tracking-menu-item`}>
            <span>{t("playtimeScreens.detach")}</span>
            <span className={`${playtimeReportsClass}__tracking-menu-desc`}>
              {group.children.length <= 1
                ? t("playtimeScreens.linkedDetachDissolvesBody", { game: record.childGameName })
                : t("playtimeScreens.linkedDetachNamedBody", { game: record.childGameName })}
            </span>
          </div>
        </MenuItem>
      </Menu>,
      menuTarget(target),
    );
  };

  const openSortMenu = (target?: EventTarget | null) => {
    showContextMenu(
      <Menu label={t("playtimeSetup.sortBy")}>
        {GROUP_SORT_OPTIONS.map((option) => (
          <MenuItem
            key={option}
            selected={sortBy === option}
            tone={sortBy === option ? "emphasis" : undefined}
            {...{ "data-assoc-sort": option }}
            onSelected={() => setSortBy(option)}
          >
            {sortBy === option ? `✓ ${t(SORT_LABEL_KEYS[option])}` : t(SORT_LABEL_KEYS[option])}
          </MenuItem>
        ))}
      </Menu>,
      menuTarget(target),
    );
  };

  const openMoreMenu = (target?: EventTarget | null) => {
    const anyCollapsed = groups.some((group) => !expandedGroupIds.includes(group.parentGameId));
    const anyExpanded = groups.some((group) => expandedGroupIds.includes(group.parentGameId));
    showContextMenu(
      <Menu label={t("playtimeSetup.otherActions")}>
        {candidatesReady && ungroupedCandidates.length > 0 ? (
          <MenuItem
            disabled={busy}
            {...{ "data-assoc-more": "create" }}
            onSelected={() => openEditor("create")}
          >
            {t("playtimeScreens.linkGamesAction")}
          </MenuItem>
        ) : null}
        {anyCollapsed ? (
          <MenuItem
            disabled={busy}
            {...{ "data-assoc-more": "expandAll" }}
            onSelected={() => setExpandedGroupIds(groups.map((group) => group.parentGameId))}
          >
            {t("playtimeScreens.linkedExpandAllAction")}
          </MenuItem>
        ) : null}
        {anyExpanded ? (
          <MenuItem
            disabled={busy}
            {...{ "data-assoc-more": "collapseAll" }}
            onSelected={() => setExpandedGroupIds([])}
          >
            {t("playtimeScreens.linkedCollapseAllAction")}
          </MenuItem>
        ) : null}
        <MenuItem
          disabled={busy}
          {...{ "data-assoc-more": "refresh" }}
          onSelected={refresh}
        >
          {t("settings.action.refresh")}
        </MenuItem>
        {groups.length > 0 ? <MenuSeparator /> : null}
        {groups.length > 0 ? (
          <MenuItem
            disabled={busy}
            tone="destructive"
            {...{ "data-assoc-more": "dissolveAll" }}
            onSelected={dissolveAll}
          >
            {t("playtimeScreens.linkedDissolveAllAction")}
          </MenuItem>
        ) : null}
      </Menu>,
      menuTarget(target),
    );
  };

  const query = search.trim().toLowerCase();
  const activeFilterCount = (query.length > 0 ? 1 : 0) + (source !== "all" ? 1 : 0);

  const visibleGroups = useMemo(() => {
    const decorated = groups.map((group) => {
      const sortedChildren = [...group.children].sort((left, right) => {
        const diff = (durationById.get(right.childGameId) ?? 0) - (durationById.get(left.childGameId) ?? 0);
        return diff || left.childGameName.localeCompare(right.childGameName);
      });
      const members: AssociationMember[] = [
        { gameId: group.parentGameId, gameName: group.parentGameName },
        ...sortedChildren.map((record) => ({ gameId: record.childGameId, gameName: record.childGameName })),
      ];
      const combined = members.reduce((sum, member) => sum + (durationById.get(member.gameId) ?? 0), 0);
      return { group: { ...group, children: sortedChildren }, members, combined };
    });

    const filtered = decorated.filter(({ members }) => {
      if (source !== "all" && !members.some((member) => classifyGameSource(member.gameId) === source)) return false;
      if (query && !members.some((member) => member.gameName.toLowerCase().includes(query))) return false;
      return true;
    });

    filtered.sort((left, right) => {
      if (sortBy === "name") return left.group.parentGameName.localeCompare(right.group.parentGameName);
      if (sortBy === "members") {
        return (right.members.length - left.members.length)
          || (right.combined - left.combined)
          || left.group.parentGameName.localeCompare(right.group.parentGameName);
      }
      return (right.combined - left.combined) || left.group.parentGameName.localeCompare(right.group.parentGameName);
    });
    return filtered;
  }, [groups, durationById, source, query, sortBy]);

  const sourceLabelFor = (gameId: string) => (
    classifyGameSource(gameId) === "steam"
      ? t("playtimeScreens.filterSourceSteam")
      : t("playtimeScreens.filterSourceNonSteam")
  );

  const sourceMixLabel = (members: readonly AssociationMember[]) => {
    const hasSteam = members.some((member) => classifyGameSource(member.gameId) === "steam");
    const hasNonSteam = members.some((member) => classifyGameSource(member.gameId) !== "steam");
    if (hasSteam && hasNonSteam) return t("playtimeScreens.linkedSourceMixBoth");
    return hasSteam ? t("playtimeScreens.filterSourceSteam") : t("playtimeScreens.filterSourceNonSteam");
  };

  const coverUrlsFor = (gameId: string) => resolveLandscapeCoverUrls(
    gameId,
    resolvedCovers[gameId] ? [resolvedCovers[gameId]] : undefined,
  );

  const initialLoading = loading && loadedFor !== account;
  const showChrome = snapshot.settingsLoaded && available;
  const showInteractiveChrome = showChrome && !initialLoading && !(loadFailed && loadedFor !== account);
  const canCreateShortcut = showInteractiveChrome && candidatesReady && ungroupedCandidates.length > 0 && !busy;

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
                {t("playtimeSetup.linkedGames")}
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
          <p className={`${playtimeReportsClass}__assoc-intro`}>
            {t("playtimeScreens.linkedGamesIntro")}
          </p>

          {busy ? <BusySpinner /> : null}
          {error ? <PlayTimeMessage error>{error}</PlayTimeMessage> : null}

          <DialogControlsSection>
            <ButtonItem
              {...{ "data-assoc-create": "" }}
              label={t("playtimeScreens.linkGamesAction")}
              description={ungroupedCandidates.length >= 2
                ? t("playtimeScreens.linkGamesHint", { count: formatNumber(ungroupedCandidates.length) })
                : t("playtimeScreens.linkGamesNeedTwo")}
              layout="inline"
              disabled={busy || !candidatesReady}
              onClick={() => openEditor("create")}
            >
              {t("playtimeScreens.linkGamesAction")}
            </ButtonItem>
            <ToggleField
              {...{ "data-assoc-merge-toggle": "" }}
              label={t("playtimeSetup.mergedPlaytime")}
              description={snapshot.settings.isMergedPlaytimeEnabled
                ? t("playtimeSetup.mergeHint")
                : t("playtimeScreens.linkedMergeOffHint")}
              checked={Boolean(snapshot.settings.isMergedPlaytimeEnabled)}
              disabled={busy}
              onChange={(checked) => {
                void playtimeController.setSettings({
                  ...snapshot.settings,
                  isMergedPlaytimeEnabled: checked,
                });
              }}
            />
          </DialogControlsSection>

          <Focusable flow-children="column">
            <div className={`${playtimeReportsClass}__list-header`}>
              <span className={`${playtimeReportsClass}__list-title`}>
                {t("playtimeScreens.linkedGroupsHeading")}
              </span>
              <span className={`${playtimeReportsClass}__list-count`}>{formatNumber(visibleGroups.length)}</span>
              <div className={`${playtimeReportsClass}__list-rule`} />
              <Focusable flow-children="row" className={`${playtimeReportsClass}__list-controls`}>
                {groups.length > 0 ? (
                  <>
                    <FocusableButton
                      data-assoc-action="filter"
                      className={`${playtimeReportsClass}__header-btn`}
                      disabled={busy}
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
                      data-assoc-action="sort"
                      className={`${playtimeReportsClass}__header-btn`}
                      disabled={busy}
                      onClick={(event) => openSortMenu(event.currentTarget)}
                      onOKActionDescription={t("playtimeScreens.sortActionHint")}
                    >
                      {sortArrowIcon}
                      <span>{t(SORT_LABEL_KEYS[sortBy])}</span>
                      {sortLinesIcon}
                    </FocusableButton>
                  </>
                ) : null}
                <FocusableButton
                  data-assoc-action="more"
                  className={`${playtimeReportsClass}__header-btn`}
                  disabled={busy}
                  onClick={(event) => openMoreMenu(event.currentTarget)}
                  onOKActionDescription={t("playtimeSetup.otherActions")}
                >
                  <span>•••</span>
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
                  onClick={() => {
                    setSearch("");
                    setSource("all");
                  }}
                  onOKActionDescription={t("playtimeScreens.clearFilters")}
                >
                  {t("playtimeScreens.clearFilters")}
                </FocusableButton>
              </Focusable>
            ) : null}

            {groups.length === 0 ? (
              <PlayTimeMessage>
                <div>{t("playtimeScreens.linkedNoGroupsTitle")}</div>
                <div>{t("playtimeScreens.linkedNoGroupsDesc")}</div>
              </PlayTimeMessage>
            ) : visibleGroups.length === 0 ? (
              <PlayTimeMessage>
                <div>{t("playtimeScreens.linkedNoMatchingGroups")}</div>
                <DialogButton
                  className={`${playtimeReportsClass}__action-btn`}
                  onClick={() => {
                    setSearch("");
                    setSource("all");
                  }}
                >
                  {t("playtimeScreens.clearFilters")}
                </DialogButton>
              </PlayTimeMessage>
            ) : (
              <Focusable flow-children="column" className={`${playtimeReportsClass}__assoc-groups`}>
                {visibleGroups.map(({ group, members, combined }) => {
                  const isOpen = expandedGroupIds.includes(group.parentGameId);
                  return (
                    <Focusable
                      key={group.parentGameId}
                      flow-children="column"
                      noFocusRing
                      {...{ "data-assoc-group": group.parentGameId }}
                      className={`${playtimeReportsClass}__assoc-card${isOpen ? "" : " is-collapsed"}`}
                    >
                      <Focusable
                        flow-children="row"
                        noFocusRing
                        className={`${playtimeReportsClass}__assoc-card-header-row`}
                      >
                        <Focusable
                          noFocusRing
                          aria-expanded={isOpen}
                          {...{ "data-assoc-group-toggle": group.parentGameId }}
                          className={`${playtimeReportsClass}__assoc-card-toggle`}
                          onActivate={() => toggleGroupExpanded(group.parentGameId)}
                          onClick={() => toggleGroupExpanded(group.parentGameId)}
                          onOKActionDescription={isOpen
                            ? t("playtimeScreens.linkedCollapseAction")
                            : t("playtimeScreens.linkedExpandAction")}
                          onSecondaryButton={(event) => openGroupMenu(group, event?.currentTarget ?? null)}
                          onSecondaryActionDescription={t("playtimeScreens.linkedManageAction")}
                        >
                          <div className={`${playtimeReportsClass}__assoc-card-identity`}>
                            <div className={`${playtimeReportsClass}__cover-wrap ${playtimeReportsClass}__assoc-cover-lg`}>
                              <PlayTimeCover
                                gameId={group.parentGameId}
                                title={group.parentGameName}
                                coverUrls={coverUrlsFor(group.parentGameId)}
                                onCoverMissing={handleCoverMissing}
                              />
                            </div>
                            <div className={`${playtimeReportsClass}__tracking-row-text`}>
                              <div className={`${playtimeReportsClass}__assoc-title-row`}>
                                <span className={`${playtimeReportsClass}__assoc-title`}>{group.parentGameName}</span>
                                <span className={`${playtimeReportsClass}__assoc-badge ${playtimeReportsClass}__assoc-badge--main`}>
                                  {t("playtimeScreens.linkedMainBadge")}
                                </span>
                                {snapshot.settings.isMergedPlaytimeEnabled ? (
                                  <span className={`${playtimeReportsClass}__assoc-badge ${playtimeReportsClass}__assoc-badge--merged`}>
                                    {t("playtimeScreens.linkedMergedBadge")}
                                  </span>
                                ) : null}
                              </div>
                              <div className={`${playtimeReportsClass}__assoc-meta`}>
                                {`${t("playtimeSetup.gameCount", { count: members.length, value: formatNumber(members.length) })} · ${sourceMixLabel(members)}`}
                              </div>
                            </div>
                          </div>

                          <div className={`${playtimeReportsClass}__assoc-card-right`}>
                            <div className={`${playtimeReportsClass}__assoc-kpi`}>
                              <span
                                data-assoc-group-combined={group.parentGameId}
                                className={`${playtimeReportsClass}__assoc-kpi-value`}
                              >
                                {formatPlaytimeDuration(combined, displayTime)}
                              </span>
                              <span className={`${playtimeReportsClass}__assoc-kpi-label`}>
                                {t("playtimeScreens.linkedCombinedLabel")}
                              </span>
                            </div>
                            <span
                              className={`${playtimeReportsClass}__assoc-chevron${isOpen ? " is-open" : ""}`}
                              aria-hidden="true"
                            >
                              {expandChevronIcon}
                            </span>
                          </div>
                        </Focusable>

                        <div className={`${playtimeReportsClass}__assoc-card-manage-slot`}>
                          <DialogButton
                            {...{ "data-assoc-manage": group.parentGameId }}
                            className={`${playtimeReportsClass}__assoc-manage-btn`}
                            disabled={busy}
                            onClick={(event) => openGroupMenu(group, event.currentTarget)}
                          >
                            <span>{t("playtimeScreens.linkedManageAction")}</span>
                            {chevronDownIcon}
                          </DialogButton>
                        </div>
                      </Focusable>

                      <div className={`${playtimeReportsClass}__assoc-share-strip${isOpen ? "" : ` ${playtimeReportsClass}__assoc-share-strip--compact`}`}>
                        <div className={`${playtimeReportsClass}__assoc-share-bar`} aria-hidden="true">
                          {members.map((member, index) => {
                            const duration = durationById.get(member.gameId) ?? 0;
                            const flex = combined > 0 ? Math.max(duration, combined * 0.015) : 1;
                            return (
                              <span
                                key={member.gameId}
                                className={`${playtimeReportsClass}__assoc-share-seg`}
                                style={{
                                  flex,
                                  background: MEMBER_SEGMENT_COLORS[index % MEMBER_SEGMENT_COLORS.length],
                                }}
                              />
                            );
                          })}
                        </div>
                        {isOpen ? (
                          <div className={`${playtimeReportsClass}__assoc-share-legend`}>
                            {members.map((member, index) => {
                              const duration = durationById.get(member.gameId) ?? 0;
                              return (
                                <span key={member.gameId} className={`${playtimeReportsClass}__assoc-legend-item`}>
                                  <span
                                    className={`${playtimeReportsClass}__assoc-dot`}
                                    style={{ background: MEMBER_SEGMENT_COLORS[index % MEMBER_SEGMENT_COLORS.length] }}
                                    aria-hidden="true"
                                  />
                                  <span className={`${playtimeReportsClass}__assoc-legend-name`}>{member.gameName}</span>
                                  <span className={`${playtimeReportsClass}__assoc-legend-val`}>
                                    {sharePercentText(duration, combined)}
                                  </span>
                                </span>
                              );
                            })}
                          </div>
                        ) : null}
                      </div>

                      {isOpen ? (
                        <Focusable flow-children="column" className={`${playtimeReportsClass}__assoc-members`}>
                          {members.map((member, index) => {
                            const isMain = member.gameId === group.parentGameId;
                            const childRecord = isMain
                              ? undefined
                              : group.children.find((record) => record.childGameId === member.gameId);
                            const duration = durationById.get(member.gameId) ?? 0;
                            const share = sharePercentText(duration, combined);
                            const color = MEMBER_SEGMENT_COLORS[index % MEMBER_SEGMENT_COLORS.length];
                            return (
                              <Focusable
                                key={member.gameId}
                                flow-children="row"
                                noFocusRing
                                {...{ "data-assoc-member-row": member.gameId }}
                                className={`${playtimeReportsClass}__assoc-member-row`}
                                onSecondaryButton={childRecord
                                  ? (event) => openMemberMenu(group, childRecord, event?.currentTarget ?? null)
                                  : (event) => openGroupMenu(group, event?.currentTarget ?? null)}
                                onSecondaryActionDescription={t("playtimeScreens.linkedManageAction")}
                              >
                                <div className={`${playtimeReportsClass}__assoc-member-left`}>
                                  <span
                                    className={`${playtimeReportsClass}__assoc-dot`}
                                    style={{ background: color }}
                                    aria-hidden="true"
                                  />
                                  <div className={`${playtimeReportsClass}__cover-wrap ${playtimeReportsClass}__assoc-cover-sm`}>
                                    <PlayTimeCover
                                      gameId={member.gameId}
                                      title={member.gameName}
                                      coverUrls={coverUrlsFor(member.gameId)}
                                      onCoverMissing={handleCoverMissing}
                                    />
                                  </div>
                                  <div className={`${playtimeReportsClass}__assoc-member-text`}>
                                    <div className={`${playtimeReportsClass}__assoc-member-name`}>
                                      <span className={`${playtimeReportsClass}__assoc-member-name-text`}>{member.gameName}</span>
                                      <span
                                        className={`${playtimeReportsClass}__assoc-badge ${isMain
                                          ? `${playtimeReportsClass}__assoc-badge--main`
                                          : `${playtimeReportsClass}__assoc-badge--linked`}`}
                                      >
                                        {isMain ? t("playtimeScreens.linkedMainShort") : t("playtimeScreens.linkedMemberShort")}
                                      </span>
                                    </div>
                                    <div className={`${playtimeReportsClass}__assoc-member-sub`}>
                                      {isMain
                                        ? `${sourceLabelFor(member.gameId)} · ${t("playtimeScreens.linkedReceivesCombined")}`
                                        : sourceLabelFor(member.gameId)}
                                    </div>
                                  </div>
                                </div>

                                <div className={`${playtimeReportsClass}__assoc-member-right`}>
                                  <div className={`${playtimeReportsClass}__assoc-member-metric`}>
                                    <span
                                      data-assoc-member-time={member.gameId}
                                      className={`${playtimeReportsClass}__assoc-member-time`}
                                    >
                                      {formatPlaytimeDuration(duration, displayTime)}
                                    </span>
                                    <span
                                      data-assoc-member-share={member.gameId}
                                      className={`${playtimeReportsClass}__assoc-member-share`}
                                    >
                                      {t("playtimeScreens.linkedShareLabel", { share })}
                                    </span>
                                  </div>
                                  {isMain ? (
                                    <DialogButton
                                      {...{ "data-assoc-swap": group.parentGameId }}
                                      className={`${playtimeReportsClass}__assoc-member-btn`}
                                      disabled={busy || !candidatesReady}
                                      onClick={() => openEditor("changeParent", group)}
                                    >
                                      {t("playtimeScreens.linkedSwapAction")}
                                    </DialogButton>
                                  ) : childRecord ? (
                                    <DialogButton
                                      {...{ "data-assoc-detach": childRecord.childGameId }}
                                      className={`${playtimeReportsClass}__assoc-member-btn`}
                                      disabled={busy}
                                      onClick={() => detach(group, childRecord)}
                                    >
                                      {t("playtimeScreens.detach")}
                                    </DialogButton>
                                  ) : null}
                                </div>
                              </Focusable>
                            );
                          })}
                        </Focusable>
                      ) : null}
                    </Focusable>
                  );
                })}
              </Focusable>
            )}
          </Focusable>

          <DialogControlsSection>
            <SettingsSectionHeader>{t("playtimeScreens.linkedHowItWorksHeading")}</SettingsSectionHeader>
            <Field
              {...{ "data-assoc-help": "sessions" }}
              label={t("playtimeScreens.linkedSessionsSafeTitle")}
              description={t("playtimeScreens.linkedSessionsSafeDesc")}
              focusable
              highlightOnFocus
            >
              <span className={`${playtimeReportsClass}__assoc-help-value`}>
                {t("playtimeScreens.linkedCountSummary", { count: formatNumber(groupedIds.size) })}
              </span>
            </Field>
            <Field
              {...{ "data-assoc-help": "oneGroup" }}
              label={t("playtimeScreens.linkedOneGroupTitle")}
              description={t("playtimeScreens.linkedOneGroupDesc")}
              focusable
              highlightOnFocus
            >
              <span className={`${playtimeReportsClass}__assoc-help-value`}>
                {t("playtimeScreens.linkedUnlinkedSummary", { count: formatNumber(ungroupedCandidates.length) })}
              </span>
            </Field>
          </DialogControlsSection>
        </Focusable>
      </div>
    );
  }

  return (
    <PlayTimePageShell
      title={t("playtimeSetup.linkedGames")}
      shellRef={shellRef}
      hideHeader={showChrome}
      topBar={topBar}
      onOptionsButton={canCreateShortcut ? () => openEditor("create") : undefined}
      onOptionsActionDescription={canCreateShortcut ? t("playtimeScreens.linkGamesAction") : undefined}
      onMenuButton={showInteractiveChrome ? (event) => openMoreMenu(event?.currentTarget ?? null) : undefined}
      onMenuActionDescription={showInteractiveChrome ? t("playtimeSetup.otherActions") : undefined}
    >
      {content}
    </PlayTimePageShell>
  );
}
