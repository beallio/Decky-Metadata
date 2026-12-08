import {
  ButtonItem,
  ConfirmModal,
  DialogControlsSection,
  DialogControlsSectionHeader,
  DropdownItem,
  Field,
  ScrollPanel,
  ToggleField,
  showModal,
} from "@decky/ui";
import type { ComponentType, CSSProperties, ReactNode } from "react";
import { useEffect, useState, useSyncExternalStore } from "react";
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
  PlaytimeGame,
} from "../api";
import { playtimeController } from "../controller";
import { featureConflictNotice } from "../../pluginConflicts";
import { translateBackendError, useT } from "../../i18n";
import { BusySpinner, FocusableButton, inlineStatusStyle } from "../../styles";
import { PlayTimeEmptyFocus, PlayTimeLoadingState, PlayTimePageShell } from "../components/PlayTimePageShell";

type ModalScrollPanelProps = { children?: ReactNode; style?: CSSProperties };
const ModalScrollPanel = (ScrollPanel ?? "div") as ComponentType<ModalScrollPanelProps>;
const modalScrollStyle: CSSProperties = { maxHeight: "60vh", overflowY: "auto" };

type AssociationGroup = {
  parentGameId: string;
  parentGameName: string;
  children: GameAssociationRecord[];
};
type AssociationMember = { gameId: string; gameName: string };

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

function AssociationEditorModal({
  candidates,
  initialAnchorId = "",
  initialGame,
  onSaved,
  closeModal,
}: {
  candidates: GameAssociationCandidate[];
  initialAnchorId?: string;
  initialGame?: PlaytimeGame;
  onSaved(): void;
  closeModal?: () => void;
}): JSX.Element {
  const t = useT();
  const [anchorId, setAnchorId] = useState(initialAnchorId);
  const [component, setComponent] = useState<GameAssociationComponent | null>(null);
  const [members, setMembers] = useState<AssociationMember[]>(initialGame ? [{ gameId: initialGame.id, gameName: initialGame.name }] : []);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [parentId, setParentId] = useState(initialAnchorId);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!anchorId) {
      setComponent(null);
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
      if (initialGame) gameNames.set(initialGame.id, initialGame.name);
      const existing = result.data.existingMembers.map((member) => ({
        gameId: member.gameId,
        gameName: member.gameName || gameNames.get(member.gameId) || member.gameId,
      }));
      for (const candidate of candidates) gameNames.set(candidate.game.id, candidate.game.name);
      setComponent(result.data);
      setMembers([...existing, ...candidates
        .filter(({ game }) => !existing.some((member) => member.gameId === game.id))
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
  }, [anchorId, candidates, initialGame]);

  const existingIds = new Set(component?.existingMembers.map((member) => member.gameId) ?? []);
  const memberById = new Map(members.map((member) => [member.gameId, member]));
  const selected = members.filter((member) => selectedIds.has(member.gameId));
  const toggleMember = (gameId: string, checked: boolean) => {
    setSelectedIds((previous) => {
      const next = new Set(previous);
      if (checked) next.add(gameId);
      else next.delete(gameId);
      return next;
    });
  };
  const confirm = async () => {
    if (!component || !parentId || selected.length < 2 || saving) return;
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
  const editorGames = candidates.map(({ game }) => game);
  if (initialGame && !editorGames.some((game) => game.id === initialGame.id)) editorGames.unshift(initialGame);
  const parentOptions = selected.map((member) => ({ data: member.gameId, label: member.gameName }));

  return <ConfirmModal
    strTitle={initialAnchorId ? t("playtimeScreens.changeParent") : t("playtimeScreens.createGroup")}
    onOK={confirm}
    onCancel={() => { if (!saving) closeModal?.(); }}
    onEscKeypress={() => { if (!saving) closeModal?.(); }}
    bOKDisabled={loading || saving || !component || selected.length < 2 || !parentId}
    bCancelDisabled={saving}
    bDisableBackgroundDismiss={saving}
  >
    <ModalScrollPanel style={modalScrollStyle}>
      <DropdownItem
        label={t("playtimeScreens.selectGame")}
        strDefaultLabel={t("playtimeScreens.selectGame")}
        selectedOption={anchorId}
        disabled={Boolean(initialAnchorId) || loading || saving}
        rgOptions={editorGames.map((game) => ({ data: game.id, label: game.name }))}
        onChange={(option) => {
          setAnchorId(String(option.data));
          setComponent(null);
          setSelectedIds(new Set());
          setParentId(String(option.data));
        }}
      />
      {loading ? <BusySpinner /> : null}
      {error ? <Field focusable={false} childrenLayout="below"><div style={inlineStatusStyle("error")}>{error}</div></Field> : null}
      {component ? <>
        <DropdownItem
          label={t("playtimeScreens.parent")}
          selectedOption={parentId}
          disabled={saving}
          rgOptions={parentOptions}
          onChange={(option) => {
            const nextId = String(option.data);
            setSelectedIds((previous) => new Set(previous).add(nextId));
            setParentId(nextId);
          }}
        />
        <DialogControlsSection>
          <DialogControlsSectionHeader>{t("playtimeScreens.members")}</DialogControlsSectionHeader>
          {members.filter((member) => existingIds.has(member.gameId)).map((member) => (
            <Field key={member.gameId} label={member.gameName} focusable={false} />
          ))}
          {members.filter((member) => !existingIds.has(member.gameId)).map((member) => (
            <ToggleField
              key={member.gameId}
              label={member.gameName}
              checked={selectedIds.has(member.gameId)}
              disabled={saving}
              onChange={(checked) => toggleMember(member.gameId, checked)}
            />
          ))}
        </DialogControlsSection>
      </> : null}
    </ModalScrollPanel>
  </ConfirmModal>;
}

export function AssociationsPage(): JSX.Element {
  const t = useT();
  const snapshot = useSyncExternalStore(playtimeController.subscribe, playtimeController.getSnapshot);
  const [records, setRecords] = useState<GameAssociationRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshCount, setRefreshCount] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const available = snapshot.settingsLoaded && snapshot.settings.enabled && !snapshot.conflict.pluginName && Boolean(snapshot.currentUser);
  const groups = groupsFromRecords(records);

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
  const openEditor = (initialGame?: PlaytimeGame) => {
    if (busy) return;
    void performAction(async () => {
      const candidates = await getAssociationCandidates();
      if (!candidates.length && !initialGame) {
        setError(t("playtimeScreens.emptyCandidates"));
        return;
      }
      showModal(<AssociationEditorModal
        candidates={candidates}
        initialAnchorId={initialGame?.id}
        initialGame={initialGame}
        onSaved={refresh}
      />);
    });
  };

  const detach = (record: GameAssociationRecord) => showModal(
    <ConfirmModal
      strTitle={t("playtimeScreens.detachTitle")}
      strDescription={t("playtimeScreens.detachBody")}
      bDestructiveWarning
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
  const dissolve = (group: AssociationGroup) => showModal(
    <ConfirmModal
      strTitle={t("playtimeScreens.dissolveTitle")}
      strDescription={t("playtimeScreens.dissolveBody")}
      bDestructiveWarning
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
  } else if (loading) {
    content = <PlayTimeLoadingState />;
  } else {
    content = <>
      <DialogControlsSection>
        <DialogControlsSectionHeader>{t("playtimeScreens.groupsHeading")}</DialogControlsSectionHeader>
        <ButtonItem label={t("playtimeScreens.createGroup")} layout="inline" disabled={busy} onClick={() => openEditor()}>
          {t("playtimeScreens.createAction")}
        </ButtonItem>
        <ButtonItem label={t("playtimeScreens.refreshList")} layout="inline" disabled={busy} onClick={refresh}>
          {t("settings.action.refresh")}
        </ButtonItem>
        {busy ? <BusySpinner /> : null}
        {error ? <Field focusable={false} childrenLayout="below"><div style={inlineStatusStyle("error")}>{error}</div></Field> : null}
      </DialogControlsSection>
      {groups.length ? groups.map((group) => (
        <DialogControlsSection key={group.parentGameId}>
          <DialogControlsSectionHeader>{group.parentGameName}</DialogControlsSectionHeader>
          <Field label={t("playtimeScreens.parent")} focusable={false}>{group.parentGameName}</Field>
          {group.children.map((record) => (
            <Field
              key={record.childGameId}
              label={record.childGameName}
              childrenLayout="inline"
              focusable={false}
            >
              <FocusableButton disabled={busy} onClick={() => detach(record)}>{t("playtimeScreens.detach")}</FocusableButton>
            </Field>
          ))}
          <ButtonItem label={t("playtimeScreens.groupParent")} layout="inline" disabled={busy} onClick={() => openEditor({ id: group.parentGameId, name: group.parentGameName })}>
            {t("playtimeScreens.changeParent")}
          </ButtonItem>
          <ButtonItem label={t("playtimeScreens.removeGroup")} layout="inline" disabled={busy} onClick={() => dissolve(group)}>
            {t("playtimeScreens.dissolve")}
          </ButtonItem>
        </DialogControlsSection>
      )) : !error && !loading ? <Field label={t("playtimeScreens.noAssociations")} focusable={false} /> : null}
      {error && !groups.length ? <ButtonItem label={t("playtimeScreens.refreshList")} layout="inline" disabled={busy} onClick={refresh}>
        {t("settings.action.refresh")}
      </ButtonItem> : null}
    </>;
  }

  return (
    <PlayTimePageShell title={t("playtimeScreens.associations")}>
      {content}
    </PlayTimePageShell>
  );
}
