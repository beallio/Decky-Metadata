import {
  ButtonItem,
  ConfirmModal,
  DialogButton,
  DialogControlsSection,
  DialogControlsSectionHeader,
  DialogHeader,
  DropdownItem,
  Field,
  Focusable,
  Navigation,
  ScrollPanelGroup,
  ToggleField,
  showModal,
} from "@decky/ui";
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
import { BusySpinner } from "../../styles";
import { space } from "../../tokens";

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
}: {
  candidates: GameAssociationCandidate[];
  initialAnchorId?: string;
  initialGame?: PlaytimeGame;
  onSaved(): void;
}): JSX.Element {
  const t = useT();
  const [anchorId, setAnchorId] = useState(initialAnchorId);
  const [component, setComponent] = useState<GameAssociationComponent | null>(null);
  const [members, setMembers] = useState<AssociationMember[]>(initialGame ? [{ gameId: initialGame.id, gameName: initialGame.name }] : []);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [parentId, setParentId] = useState(initialAnchorId);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!anchorId) {
      setComponent(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError("");
    void getGameAssociationComponent({ anchor_game_id: anchorId }).then((result) => {
      if (cancelled) return;
      if (result.success === false) {
        setError(translateBackendError(result.message));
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
  const confirm = () => {
    if (!component || !parentId || selected.length < 2) return;
    const parent = memberById.get(parentId);
    if (!parent) return;
    void confirmGameAssociationComponent({
      anchor_game_id: component.anchorGameId,
      proposed_parent_game_id: parent.gameId,
      proposed_parent_game_name: parent.gameName,
      expected_parent_game_id: component.expectedParentGameId,
      expected_fingerprint: component.fingerprint,
      selected_members: selected.map((member) => ({ game_id: member.gameId, game_name: member.gameName })),
    }).then((result) => {
      if (result.success === false) {
        setError(translateBackendError(result.message));
        return;
      }
      onSaved();
    }).catch((cause: unknown) => setError(translateBackendError(cause)));
  };
  const editorGames = candidates.map(({ game }) => game);
  if (initialGame && !editorGames.some((game) => game.id === initialGame.id)) editorGames.unshift(initialGame);
  const parentOptions = selected.map((member) => ({ data: member.gameId, label: member.gameName }));

  return <ConfirmModal
    strTitle={t("playtimeScreens.associations")}
    onOK={confirm}
    bOKDisabled={loading || !component || selected.length < 2 || !parentId}
  >
    <div style={{ maxHeight: "60vh", overflowY: "auto" }}>
      <DropdownItem
        label={t("playtimeScreens.selectGame")}
        selectedOption={anchorId}
        disabled={Boolean(initialAnchorId)}
        rgOptions={editorGames.map((game) => ({ data: game.id, label: game.name }))}
        onChange={(option) => {
          setAnchorId(String(option.data));
          setComponent(null);
          setSelectedIds(new Set());
          setParentId(String(option.data));
        }}
      />
      {loading ? <BusySpinner /> : null}
      {error ? <Field label={error} focusable={false} /> : null}
      {component ? <>
        <DropdownItem
          label={t("playtimeScreens.parent")}
          selectedOption={parentId}
          rgOptions={parentOptions}
          onChange={(option) => {
            const nextId = String(option.data);
            setSelectedIds((previous) => new Set(previous).add(nextId));
            setParentId(nextId);
          }}
        />
        <DialogControlsSection>
          <DialogControlsSectionHeader>{t("playtimeScreens.members")}</DialogControlsSectionHeader>
          {members.filter((member) => !existingIds.has(member.gameId)).map((member) => (
            <ToggleField
              key={member.gameId}
              label={member.gameName}
              checked={selectedIds.has(member.gameId)}
              onChange={(checked) => toggleMember(member.gameId, checked)}
            />
          ))}
          {selected.map((member) => <Field key={member.gameId} label={member.gameName} focusable={false} />)}
        </DialogControlsSection>
      </> : null}
    </div>
  </ConfirmModal>;
}

export function AssociationsPage(): JSX.Element {
  const t = useT();
  const snapshot = useSyncExternalStore(playtimeController.subscribe, playtimeController.getSnapshot);
  const [records, setRecords] = useState<GameAssociationRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshCount, setRefreshCount] = useState(0);
  const [error, setError] = useState("");
  const available = snapshot.settingsLoaded && snapshot.settings.enabled && !snapshot.conflict.pluginName;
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
  }, [available, refreshCount]);

  const refresh = () => setRefreshCount((count) => count + 1);
  const openEditor = (initialGame?: PlaytimeGame) => {
    setError("");
    void getAssociationCandidates().then((candidates) => {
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
    }).catch((cause: unknown) => setError(translateBackendError(cause)));
  };

  const detach = (record: GameAssociationRecord) => showModal(
    <ConfirmModal
      strTitle={t("playtimeScreens.detachTitle")}
      strDescription={t("playtimeScreens.detachBody")}
      bDestructiveWarning
      onOK={() => {
        void detachGameAssociationMember({ child_game_id: record.childGameId }).then((result) => {
          if (result.success === false) throw new Error(result.message);
          refresh();
        }).catch((cause: unknown) => setError(translateBackendError(cause)));
      }}
    />,
  );
  const dissolve = (group: AssociationGroup) => showModal(
    <ConfirmModal
      strTitle={t("playtimeScreens.dissolveTitle")}
      strDescription={t("playtimeScreens.dissolveBody")}
      bDestructiveWarning
      onOK={() => {
        void dissolveGameAssociationComponent({ anchor_game_id: group.parentGameId }).then((result) => {
          if (result.success === false) throw new Error(result.message);
          refresh();
        }).catch((cause: unknown) => setError(translateBackendError(cause)));
      }}
    />,
  );

  let content: JSX.Element;
  if (!snapshot.settingsLoaded) {
    content = snapshot.lastError ? <Field label={snapshot.lastError} focusable={false} /> : <BusySpinner />;
  } else if (!available) {
    content = <Field
      label={t("playtimeScreens.featureName")}
      description={snapshot.conflict.pluginName
        ? featureConflictNotice(snapshot.conflict, t("playtimeScreens.featureName"), snapshot.settings.enabled)
        : t("playtimeScreens.disabledNotice")}
      focusable={false}
    />;
  } else if (loading) {
    content = <BusySpinner />;
  } else {
    content = <>
      <DialogControlsSection>
        <DialogControlsSectionHeader>{t("playtimeScreens.associations")}</DialogControlsSectionHeader>
        <ButtonItem label={t("playtimeScreens.createGroup")} layout="inline" onClick={() => openEditor()} />
        <ButtonItem label={t("settings.action.refresh")} layout="inline" onClick={refresh} />
        {error ? <Field label={error} focusable={false} /> : null}
        {groups.length ? groups.map((group) => (
          <DialogControlsSection key={group.parentGameId}>
            <DialogControlsSectionHeader>{group.parentGameName}</DialogControlsSectionHeader>
            <Field label={t("playtimeScreens.parent")} description={group.parentGameName} focusable={false} />
            {group.children.map((record) => (
              <Field
                key={record.childGameId}
                label={record.childGameName}
                childrenLayout="inline"
                focusable={false}
              >
                <DialogButton onClick={() => detach(record)}>{t("playtimeScreens.detach")}</DialogButton>
              </Field>
            ))}
            <ButtonItem label={t("playtimeScreens.changeParent")} layout="inline" onClick={() => openEditor({ id: group.parentGameId, name: group.parentGameName })} />
            <ButtonItem label={t("playtimeScreens.dissolve")} layout="inline" onClick={() => dissolve(group)} />
          </DialogControlsSection>
        )) : !error ? <Field label={t("playtimeScreens.noAssociations")} focusable={false} /> : null}
      </DialogControlsSection>
    </>;
  }

  return (
    <Focusable style={{ height: "100%" }} onCancelButton={() => Navigation.NavigateBack()}>
      <DialogHeader>{t("playtimeScreens.associations")}</DialogHeader>
      <ScrollPanelGroup>
        <div style={{ display: "flex", flexDirection: "column", gap: space.md, padding: space.md }}>
          {content}
        </div>
      </ScrollPanelGroup>
    </Focusable>
  );
}
