import {
  DialogButton,
  DialogControlsSection,
  DialogControlsSectionHeader,
  Field,
  Focusable,
  ModalRoot,
  TextField,
} from "@decky/ui";
import { useRef, useState } from "react";
import { useT } from "../../i18n";
import type { PlaytimeGame, PlaytimeScope } from "../api";
import { classifyGameSource } from "./PlayTimeGameRow";
import { playtimeReportsClass } from "./reportsStyles";

export type ReportSourceFilter = "all" | "steam" | "nonSteam";
export type ReportActivityFilter = "any" | "recent" | "multi";
export type ReportMinSecondsFilter = 0 | 1800 | 3600 | 10800;

export type ReportsFilterState = {
  search: string;
  source: ReportSourceFilter;
  activity: ReportActivityFilter;
  minSeconds: ReportMinSecondsFilter;
};

export const DEFAULT_REPORTS_FILTER: ReportsFilterState = {
  search: "",
  source: "all",
  activity: "any",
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
  if (filter.minSeconds > 0) count += 1;
  return count;
}

export function applyReportFilters<T extends FilterableReportGame>(
  games: readonly T[],
  filter: ReportsFilterState,
  recentIds: ReadonlySet<string>,
): T[] {
  const query = filter.search.trim().toLowerCase();
  return games.filter((item) => {
    if (query && !item.game.name.toLowerCase().includes(query)) return false;
    if (filter.source !== "all" && classifyGameSource(item.game.id) !== filter.source) return false;
    if (filter.activity === "recent" && !recentIds.has(item.game.id)) return false;
    if (filter.activity === "multi" && item.sessions < 2) return false;
    if (filter.minSeconds > 0 && item.totalTime < filter.minSeconds) return false;
    return true;
  });
}

export type ReportsFilterModalProps = {
  initialFilter: ReportsFilterState;
  initialScope: PlaytimeScope;
  onApply: (filter: ReportsFilterState, scope: PlaytimeScope) => void;
  closeModal?: () => void;
};

export function ReportsFilterModal({
  initialFilter,
  initialScope,
  onApply,
  closeModal,
}: ReportsFilterModalProps): JSX.Element {
  const t = useT();
  const [draft, setDraft] = useState<ReportsFilterState>(() => ({ ...initialFilter }));
  const [draftScope, setDraftScope] = useState<PlaytimeScope>(initialScope);
  const lastRowActivation = useRef<Record<string, number>>({});

  const radioRow = (key: string, label: string, selected: boolean, select: () => void) => {
    const activateOnce = () => {
      const now = Date.now();
      if (now - (lastRowActivation.current[key] ?? -Infinity) < 100) return;
      lastRowActivation.current[key] = now;
      select();
    };
    return (
      <Field
        key={key}
        label={label}
        focusable
        highlightOnFocus
        onClick={activateOnce}
        onActivate={activateOnce}
      >
        <span aria-hidden="true">{selected ? "●" : "○"}</span>
      </Field>
    );
  };

  const apply = () => {
    onApply({ ...draft, search: draft.search.trim() }, draftScope);
    closeModal?.();
  };

  const reset = () => {
    setDraft({ ...DEFAULT_REPORTS_FILTER });
    setDraftScope(initialScope);
  };

  return (
    <ModalRoot onCancel={closeModal} onEscKeypress={closeModal}>
      <div style={{ display: "flex", flexDirection: "column", gap: 12, maxHeight: "75vh", overflowY: "auto" }}>
        <div>
          <div style={{ fontSize: 22, fontWeight: 700, color: "#ffffff" }}>
            {t("playtimeScreens.filterModalTitle")}
          </div>
          <div style={{ fontSize: 13, color: "#8b929a", marginTop: 2 }}>
            {t("playtimeScreens.filterModalDescription")}
          </div>
        </div>

        <DialogControlsSection>
          <DialogControlsSectionHeader>{t("playtimeScreens.filterSearchLabel")}</DialogControlsSectionHeader>
          <TextField
            label={t("playtimeScreens.filterSearchLabel")}
            description={t("playtimeScreens.filterSearchPlaceholder")}
            value={draft.search}
            onChange={(event) => {
              const value = event.currentTarget?.value ?? event.target?.value ?? "";
              setDraft((previous) => ({ ...previous, search: value }));
            }}
          />
        </DialogControlsSection>

        <DialogControlsSection>
          <DialogControlsSectionHeader>{t("playtimeScreens.scope")}</DialogControlsSectionHeader>
          {radioRow("scope-all", t("playtimeScreens.allDevices"), draftScope === "all", () => setDraftScope("all"))}
          {radioRow("scope-device", t("playtimeScreens.thisDevice"), draftScope === "device", () => setDraftScope("device"))}
        </DialogControlsSection>

        <DialogControlsSection>
          <DialogControlsSectionHeader>{t("playtimeScreens.filterSourceHeading")}</DialogControlsSectionHeader>
          {radioRow("source-all", t("playtimeScreens.filterSourceAll"), draft.source === "all", () => setDraft((prev) => ({ ...prev, source: "all" })))}
          {radioRow("source-steam", t("playtimeScreens.filterSourceSteam"), draft.source === "steam", () => setDraft((prev) => ({ ...prev, source: "steam" })))}
          {radioRow("source-nonSteam", t("playtimeScreens.filterSourceNonSteam"), draft.source === "nonSteam", () => setDraft((prev) => ({ ...prev, source: "nonSteam" })))}
        </DialogControlsSection>

        <DialogControlsSection>
          <DialogControlsSectionHeader>{t("playtimeScreens.filterActivityHeading")}</DialogControlsSectionHeader>
          {radioRow("activity-any", t("playtimeScreens.filterActivityAll"), draft.activity === "any", () => setDraft((prev) => ({ ...prev, activity: "any" })))}
          {radioRow("activity-recent", t("playtimeScreens.filterActivityRecent"), draft.activity === "recent", () => setDraft((prev) => ({ ...prev, activity: "recent" })))}
          {radioRow("activity-multi", t("playtimeScreens.filterActivityMulti"), draft.activity === "multi", () => setDraft((prev) => ({ ...prev, activity: "multi" })))}
        </DialogControlsSection>

        <DialogControlsSection>
          <DialogControlsSectionHeader>{t("playtimeScreens.filterMinTimeHeading")}</DialogControlsSectionHeader>
          {radioRow("min-0", t("playtimeScreens.filterMinTimeAny"), draft.minSeconds === 0, () => setDraft((prev) => ({ ...prev, minSeconds: 0 })))}
          {radioRow("min-1800", t("playtimeScreens.filterMinTime30m"), draft.minSeconds === 1800, () => setDraft((prev) => ({ ...prev, minSeconds: 1800 })))}
          {radioRow("min-3600", t("playtimeScreens.filterMinTime1h"), draft.minSeconds === 3600, () => setDraft((prev) => ({ ...prev, minSeconds: 3600 })))}
          {radioRow("min-10800", t("playtimeScreens.filterMinTime3h"), draft.minSeconds === 10800, () => setDraft((prev) => ({ ...prev, minSeconds: 10800 })))}
        </DialogControlsSection>

        <Focusable flow-children="horizontal" style={{ display: "flex", justifyContent: "space-between", gap: 8, paddingTop: 4 }}>
          <DialogButton className={`${playtimeReportsClass}__action-btn`} onClick={reset}>
            {t("editor.artwork.resetFilters")}
          </DialogButton>
          <div style={{ display: "flex", gap: 8 }}>
            <DialogButton className={`${playtimeReportsClass}__action-btn`} onClick={closeModal}>
              {t("editor.artwork.cancelAction")}
            </DialogButton>
            <DialogButton className={`${playtimeReportsClass}__action-btn`} onClick={apply}>
              {t("editor.artwork.applyFilters")}
            </DialogButton>
          </div>
        </Focusable>
      </div>
    </ModalRoot>
  );
}
