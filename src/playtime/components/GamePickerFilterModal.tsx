import {
  ButtonItem,
  ConfirmModal,
  DialogControlsSection,
  DropdownItem,
  TextField,
} from "@decky/ui";
import { useState } from "react";
import { useT } from "../../i18n";

export type GamePickerSourceFilter = "all" | "steam" | "nonSteam";

export const GAME_PICKER_SOURCE_OPTIONS: readonly GamePickerSourceFilter[] = ["all", "steam", "nonSteam"];

export const GAME_PICKER_SOURCE_LABEL_KEYS: Record<GamePickerSourceFilter, string> = {
  all: "playtimeScreens.filterSourceAll",
  steam: "playtimeScreens.filterSourceSteam",
  nonSteam: "playtimeScreens.filterSourceNonSteam",
};

export function GamePickerFilterModal({
  initialSearch,
  initialSource,
  onApply,
  closeModal,
}: {
  initialSearch: string;
  initialSource: GamePickerSourceFilter;
  onApply(search: string, source: GamePickerSourceFilter): void;
  closeModal?: () => void;
}): JSX.Element {
  const t = useT();
  const [draftSearch, setDraftSearch] = useState(initialSearch);
  const [draftSource, setDraftSource] = useState<GamePickerSourceFilter>(initialSource);

  const canReset = draftSearch.trim().length > 0 || draftSource !== "all";
  const sourceOptions = GAME_PICKER_SOURCE_OPTIONS.map((option) => ({
    data: option,
    label: t(GAME_PICKER_SOURCE_LABEL_KEYS[option]),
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
          onChange={(option) => setDraftSource(option.data as GamePickerSourceFilter)}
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
