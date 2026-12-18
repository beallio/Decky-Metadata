import {
  ButtonItem,
  ConfirmModal,
  DialogControlsSection,
  DropdownItem,
  TextField,
} from "@decky/ui";
import { useState, type CSSProperties } from "react";
import { isGameFinished } from "../../finished/state";
import { useT } from "../../i18n";
import type { PlaytimeGame, PlaytimeScope } from "../api";
import { classifyGameSource } from "./PlayTimeGameRow";
import { PlayTimeScrollPanel } from "./PlayTimeScrollPanel";

const FILTER_MODAL_SCROLL_CLASS = "decky-metadata-filter-modal-scroll";

const FILTER_MODAL_SCROLL_STYLE: CSSProperties = {
  maxHeight: "38vh",
  overflowY: "auto",
  marginTop: 12,
  padding: "12px 14px 12px 8px",
  borderTop: "1px solid rgba(255, 255, 255, 0.08)",
  borderBottom: "1px solid rgba(255, 255, 255, 0.08)",
  scrollPaddingTop: "56px",
  scrollPaddingBottom: "20px",
  boxSizing: "border-box",
};

export type ReportSourceFilter = "all" | "steam" | "nonSteam";
export type ReportActivityFilter = "any" | "recent" | "multi";
export type ReportFinishedFilter = "all" | "finished" | "unfinished";
export type ReportMinSecondsFilter = 0 | 1800 | 3600 | 10800;

export type ReportsFilterState = {
  search: string;
  source: ReportSourceFilter;
  activity: ReportActivityFilter;
  finished: ReportFinishedFilter;
  minSeconds: ReportMinSecondsFilter;
};

export const DEFAULT_REPORTS_FILTER: ReportsFilterState = {
  search: "",
  source: "all",
  activity: "any",
  finished: "all",
  minSeconds: 0,
};

export type FilterableReportGame = {
  game: PlaytimeGame;
  totalTime: number;
  sessions: number;
};

export function countActiveReportFilters(filter: ReportsFilterState): number {
  let count = 0;
  if (filter.search.trim().length > 0) count += 1;
  if (filter.source !== "all") count += 1;
  if (filter.activity !== "any") count += 1;
  if ((filter.finished ?? "all") !== "all") count += 1;
  if (filter.minSeconds > 0) count += 1;
  return count;
}

export function applyReportFilters<T extends FilterableReportGame>(
  games: readonly T[],
  filter: ReportsFilterState,
  recentIds: ReadonlySet<string>,
  checkFinished: (gameId: string) => boolean = isGameFinished,
): T[] {
  const query = filter.search.trim().toLowerCase();
  const finishedFilter = filter.finished ?? "all";
  return games.filter((item) => {
    if (query && !item.game.name.toLowerCase().includes(query)) return false;
    if (filter.source !== "all" && classifyGameSource(item.game.id) !== filter.source) return false;
    if (filter.activity === "recent" && !recentIds.has(item.game.id)) return false;
    if (filter.activity === "multi" && item.sessions < 2) return false;
    if (finishedFilter === "finished" && !checkFinished(item.game.id)) return false;
    if (finishedFilter === "unfinished" && checkFinished(item.game.id)) return false;
    if (filter.minSeconds > 0 && item.totalTime < filter.minSeconds) return false;
    return true;
  });
}

export function minSecondsLabelKey(minSeconds: ReportsFilterState["minSeconds"]): string {
  if (minSeconds === 1800) return "playtimeScreens.filterMinTime30m";
  if (minSeconds === 3600) return "playtimeScreens.filterMinTime1h";
  if (minSeconds === 10800) return "playtimeScreens.filterMinTime3h";
  return "playtimeScreens.filterMinTimeAny";
}

export type ReportsFilterModalProps = {
  initialFilter: ReportsFilterState;
  initialScope: PlaytimeScope;
  showScope?: boolean;
  onApply: (filter: ReportsFilterState, scope: PlaytimeScope) => void;
  closeModal?: () => void;
};

export function ReportsFilterModal({
  initialFilter,
  initialScope,
  showScope = true,
  onApply,
  closeModal,
}: ReportsFilterModalProps): JSX.Element {
  const t = useT();
  const [draft, setDraft] = useState<ReportsFilterState>(() => ({ ...initialFilter }));
  const [draftScope, setDraftScope] = useState<PlaytimeScope>(initialScope);

  const apply = () => {
    onApply({ ...draft, search: draft.search.trim() }, draftScope);
    closeModal?.();
  };

  const reset = () => {
    setDraft({ ...DEFAULT_REPORTS_FILTER });
    setDraftScope(initialScope);
  };

  const canReset = countActiveReportFilters(draft) > 0 || (showScope && draftScope !== initialScope);

  const scopeOptions: Array<{ data: PlaytimeScope; label: string }> = [
    { data: "all", label: t("playtimeScreens.allDevices") },
    { data: "device", label: t("playtimeScreens.thisDevice") },
  ];

  const sourceOptions: Array<{ data: ReportSourceFilter; label: string }> = [
    { data: "all", label: t("playtimeScreens.filterSourceAll") },
    { data: "steam", label: t("playtimeScreens.filterSourceSteam") },
    { data: "nonSteam", label: t("playtimeScreens.filterSourceNonSteam") },
  ];

  const activityOptions: Array<{ data: ReportActivityFilter; label: string }> = [
    { data: "any", label: t("playtimeScreens.filterActivityAll") },
    { data: "recent", label: t("playtimeScreens.filterActivityRecent") },
    { data: "multi", label: t("playtimeScreens.filterActivityMulti") },
  ];

  const finishedOptions: Array<{ data: ReportFinishedFilter; label: string }> = [
    { data: "all", label: t("playtimeScreens.filterFinishedAll") },
    { data: "finished", label: t("playtimeScreens.filterFinishedOnly") },
    { data: "unfinished", label: t("playtimeScreens.filterUnfinishedOnly") },
  ];

  const minTimeOptions: Array<{ data: ReportMinSecondsFilter; label: string }> = [
    { data: 0, label: t("playtimeScreens.filterMinTimeAny") },
    { data: 1800, label: t("playtimeScreens.filterMinTime30m") },
    { data: 3600, label: t("playtimeScreens.filterMinTime1h") },
    { data: 10800, label: t("playtimeScreens.filterMinTime3h") },
  ];

  return (
    <ConfirmModal
      strTitle={t("playtimeScreens.filterModalTitle")}
      strDescription={t("playtimeScreens.filterModalDescription")}
      strOKButtonText={t("editor.artwork.applyFilters")}
      strCancelButtonText={t("editor.artwork.cancelAction")}
      onOK={apply}
      onCancel={closeModal}
      onEscKeypress={closeModal}
    >
      <PlayTimeScrollPanel
        className={FILTER_MODAL_SCROLL_CLASS}
        flow-children="column"
        style={FILTER_MODAL_SCROLL_STYLE}
      >
        <DialogControlsSection style={{ marginTop: 0 }}>
          <div
            onFocusCapture={(event) => {
              let node: HTMLElement | null = event.currentTarget.parentElement;
              while (node) {
                if (node.classList?.contains(FILTER_MODAL_SCROLL_CLASS) || node.scrollTop > 0) {
                  node.scrollTop = 0;
                  if (node.classList?.contains(FILTER_MODAL_SCROLL_CLASS)) break;
                }
                node = node.parentElement;
              }
            }}
          >
            <TextField
              label={t("playtimeScreens.filterSearchLabel")}
              description={t("playtimeScreens.filterSearchPlaceholder")}
              bShowClearAction
              value={draft.search}
              onChange={(event) => {
                const value = event.currentTarget?.value ?? event.target?.value ?? "";
                setDraft((previous) => ({ ...previous, search: value }));
              }}
            />
          </div>
          {showScope ? (
            <DropdownItem
              label={t("playtimeScreens.scope")}
              selectedOption={draftScope}
              rgOptions={scopeOptions}
              onChange={(option) => setDraftScope(option.data as PlaytimeScope)}
            />
          ) : null}
          <DropdownItem
            label={t("playtimeScreens.filterSourceHeading")}
            selectedOption={draft.source}
            rgOptions={sourceOptions}
            onChange={(option) => setDraft((prev) => ({ ...prev, source: option.data as ReportSourceFilter }))}
          />
          <DropdownItem
            label={t("playtimeScreens.filterActivityHeading")}
            selectedOption={draft.activity}
            rgOptions={activityOptions}
            onChange={(option) => setDraft((prev) => ({ ...prev, activity: option.data as ReportActivityFilter }))}
          />
          <DropdownItem
            label={t("playtimeScreens.filterFinishedHeading")}
            selectedOption={draft.finished ?? "all"}
            rgOptions={finishedOptions}
            onChange={(option) => setDraft((prev) => ({ ...prev, finished: option.data as ReportFinishedFilter }))}
          />
          <DropdownItem
            label={t("playtimeScreens.filterMinTimeHeading")}
            selectedOption={draft.minSeconds}
            rgOptions={minTimeOptions}
            onChange={(option) => setDraft((prev) => ({ ...prev, minSeconds: option.data as ReportMinSecondsFilter }))}
          />
          <ButtonItem
            layout="inline"
            disabled={!canReset}
            onClick={reset}
          >
            {t("editor.artwork.resetFilters")}
          </ButtonItem>
        </DialogControlsSection>
      </PlayTimeScrollPanel>
    </ConfirmModal>
  );
}
