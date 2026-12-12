import {
  ButtonItem,
  ConfirmModal,
  DialogControlsSection,
  DropdownItem,
  Field,
  ToggleField,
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
import { useOwnedModals } from "../components/ownedModals";
import { PlayTimeEmptyFocus, PlayTimeLoadingState, PlayTimeMessage, PlayTimePageShell } from "../components/PlayTimePageShell";
import { PLAYTIME_MODAL_SCROLL_STYLE, PlayTimeScrollPanel } from "../components/PlayTimeScrollPanel";

type AssociationGroup = {
  parentGameId: string;
  parentGameName: string;
  children: GameAssociationRecord[];
};
type AssociationMember = { gameId: string; gameName: string };
type AssociationEditorMode = "create" | "add" | "changeParent";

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
  const [anchorId, setAnchorId] = useState(group?.parentGameId ?? "");
  const [component, setComponent] = useState<GameAssociationComponent | null>(null);
  const [members, setMembers] = useState<AssociationMember[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [parentId, setParentId] = useState(group?.parentGameId ?? "");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const focusRef = useRef<HTMLDivElement>(null);
  const autoFocusedRef = useRef(false);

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

  // Steam can settle on Confirm while the members are still loading; move into the editable
  // controls once they arrive, unless focus already reached them.
  useEffect(() => {
    if (!component || mode === "create" || autoFocusedRef.current) return;
    autoFocusedRef.current = true;
    const root = focusRef.current;
    if (!root) return;
    const move = () => {
      const focused = nativeFocusedElement();
      if (focused && root.contains(focused)) return;
      for (const candidate of Array.from(root.querySelectorAll<HTMLElement>("*"))) {
        if (takeNativeFocus(candidate)) return;
      }
    };
    move();
    const timer = setTimeout(move, 25);
    return () => clearTimeout(timer);
  }, [component, mode]);

  const existingIds = new Set(component?.existingMembers.map((member) => member.gameId) ?? []);
  const memberById = new Map(members.map((member) => [member.gameId, member]));
  const selected = members.filter((member) => selectedIds.has(member.gameId));
  const linkable = members.filter((member) => !existingIds.has(member.gameId));
  const durationById = new Map(candidates.map(({ game, duration }) => [game.id, duration]));
  const combined = selected.reduce((sum, member) => sum + (durationById.get(member.gameId) ?? 0), 0);
  const parentChanged = parentId !== component?.expectedParentGameId;
  const newMemberSelected = selected.some((member) => !existingIds.has(member.gameId));
  const canSave = Boolean(component) && !loading && !saving && selectedIds.has(parentId) && (
    mode === "add" ? newMemberSelected : mode === "create" ? selected.length >= 2 : parentChanged
  );
  const toggleMember = (gameId: string, checked: boolean) => {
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

  return <ConfirmModal
    strTitle={title}
    onOK={confirm}
    onCancel={() => { if (!saving) closeModal?.(); }}
    onEscKeypress={() => { if (!saving) closeModal?.(); }}
    bOKDisabled={!canSave}
    bCancelDisabled={saving}
    bDisableBackgroundDismiss={saving}
  >
    <PlayTimeScrollPanel style={PLAYTIME_MODAL_SCROLL_STYLE}>
      {mode === "create" ? (
        <DropdownItem
          label={t("playtimeScreens.selectGame")}
          strDefaultLabel={t("playtimeScreens.selectGame")}
          selectedOption={anchorId}
          disabled={loading || saving}
          rgOptions={candidates
            .filter(({ game }) => !blockedIds.has(game.id))
            .map(({ game }) => ({ data: game.id, label: game.name }))}
          onChange={(option) => {
            const nextId = String(option.data);
            setAnchorId(nextId);
            setParentId(nextId);
            setSelectedIds(new Set([nextId]));
          }}
        />
      ) : (
        <Field label={t("playtimeScreens.selectGame")} focusable={false}>
          {group?.parentGameName ?? anchorId}
        </Field>
      )}
      {loading ? <BusySpinner /> : null}
      {error ? <PlayTimeMessage error>{error}</PlayTimeMessage> : null}
      {component ? <>
        {mode === "changeParent" ? (
          <div ref={focusRef}>
            <DropdownItem
              label={t("playtimeScreens.parent")}
              selectedOption={parentId}
              disabled={saving}
              rgOptions={members
                .filter((member) => existingIds.has(member.gameId))
                .map((member) => ({ data: member.gameId, label: member.gameName }))}
              onChange={(option) => setParentId(String(option.data))}
            />
          </div>
        ) : null}
        <DialogControlsSection>
          <SettingsSectionHeader>{t("playtimeScreens.members")}</SettingsSectionHeader>
          <Field label={t("playtimeSetup.combinedTime")} focusable={false}>
            {formatPlaytimeDuration(combined, displayTime)}
          </Field>
          {members.filter((member) => existingIds.has(member.gameId)).map((member) => (
            <Field
              key={member.gameId}
              label={member.gameName}
              description={contributionLabel(durationById.get(member.gameId) ?? 0, combined, displayTime)}
              focusable={false}
            />
          ))}
          {mode !== "changeParent" ? (
            <div ref={focusRef}>
              {linkable.map((member) => (
                <ToggleField
                  key={member.gameId}
                  label={member.gameName}
                  description={selectedIds.has(member.gameId)
                    ? contributionLabel(durationById.get(member.gameId) ?? 0, combined, displayTime)
                    : formatPlaytimeDuration(durationById.get(member.gameId) ?? 0, displayTime)}
                  checked={selectedIds.has(member.gameId)}
                  disabled={saving}
                  onChange={(checked) => toggleMember(member.gameId, checked)}
                />
              ))}
            </div>
          ) : null}
          {mode !== "changeParent" && linkable.length === 0
            ? <PlayTimeMessage>{t("playtimeScreens.emptyCandidates")}</PlayTimeMessage>
            : null}
        </DialogControlsSection>
      </> : null}
    </PlayTimeScrollPanel>
  </ConfirmModal>;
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
