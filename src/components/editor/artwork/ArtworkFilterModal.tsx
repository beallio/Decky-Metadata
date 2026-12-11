import {
  DialogButton,
  DialogControlsSection,
  Field,
  Focusable,
  ModalRoot,
  ToggleField,
} from "@decky/ui";
import { SettingsSectionHeader } from "../../SettingsSectionHeader";
import { useRef, useState } from "react";
import {
  defaultSlotFilter,
  SGDB_DIMENSION_OPTIONS,
  SGDB_MIME_OPTIONS,
  SGDB_STYLE_OPTIONS,
} from "../../../artwork/controller";
import { useT } from "../../../i18n";
import type { ArtworkSlot, SgdbSlotFilter } from "../../../types";
import { artworkBrowserClass, mimeLabel } from "./artworkStyles";

export type ArtworkFilterModalProps = {
  slot: ArtworkSlot;
  initialFilter: SgdbSlotFilter;
  officialAvailable: boolean;
  initialOfficialOnly: boolean;
  onApply: (filter: SgdbSlotFilter, officialOnly: boolean) => Promise<boolean>;
  closeModal?: () => void;
};

const toggleArrayItem = (items: string[], value: string): string[] =>
  items.includes(value) ? items.filter((item) => item !== value) : [...items, value];

export function ArtworkFilterModal({
  slot,
  initialFilter,
  officialAvailable,
  initialOfficialOnly,
  onApply,
  closeModal,
}: ArtworkFilterModalProps) {
  const t = useT();
  const [draftFilter, setDraftFilter] = useState<SgdbSlotFilter>(() => ({
    dimensions: [...initialFilter.dimensions],
    styles: [...initialFilter.styles],
    mimes: [...initialFilter.mimes],
    types: [...initialFilter.types],
    nsfw: initialFilter.nsfw,
    humor: initialFilter.humor,
    epilepsy: initialFilter.epilepsy,
  }));
  const [draftOfficialOnly, setDraftOfficialOnly] = useState(initialOfficialOnly);
  const [saving, setSaving] = useState(false);
  const lastRowActivation = useRef<Record<string, number>>({});
  const dimensionOptions = SGDB_DIMENSION_OPTIONS[slot];
  const styleOptions = SGDB_STYLE_OPTIONS[slot];
  const mimeOptions = SGDB_MIME_OPTIONS[slot];

  const apply = async () => {
    setSaving(true);
    try {
      if (await onApply(draftFilter, draftOfficialOnly)) closeModal?.();
    } finally {
      setSaving(false);
    }
  };
  const reset = () => {
    setDraftFilter(defaultSlotFilter(slot));
    setDraftOfficialOnly(false);
  };

  const sections = [
    {
      label: t("editor.artwork.filterDimensions"),
      options: dimensionOptions,
      selected: draftFilter.dimensions,
      format: (value: string) => value,
      toggle: (value: string) =>
        setDraftFilter((prev) => ({ ...prev, dimensions: toggleArrayItem(prev.dimensions, value) })),
    },
    {
      label: t("editor.artwork.filterStyles"),
      options: styleOptions,
      selected: draftFilter.styles,
      format: (value: string) => value.replace("_", " "),
      toggle: (value: string) =>
        setDraftFilter((prev) => ({ ...prev, styles: toggleArrayItem(prev.styles, value) })),
    },
    {
      label: t("editor.artwork.filterFormats"),
      options: mimeOptions,
      selected: draftFilter.mimes,
      format: mimeLabel,
      toggle: (value: string) =>
        setDraftFilter((prev) => ({ ...prev, mimes: toggleArrayItem(prev.mimes, value) })),
    },
    {
      label: t("editor.artwork.filterTypes"),
      options: ["static", "animated"],
      selected: draftFilter.types,
      format: (value: string) => t(`editor.artwork.type.${value}`),
      toggle: (value: string) =>
        setDraftFilter((prev) => ({ ...prev, types: toggleArrayItem(prev.types, value) })),
    },
  ];

  const rowStyle = {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    width: "100%",
  };
  const row = (value: string, label: string, description: string | undefined, checked: boolean, activate: () => void, radio = false) => {
    const activateOnce = () => {
      const now = Date.now();
      if (now - (lastRowActivation.current[label] ?? -Infinity) < 100) return;
      lastRowActivation.current[label] = now;
      activate();
    };
    return (
      <Field
        key={value}
        label={label}
        description={description}
        focusable={true}
        highlightOnFocus={true}
        onClick={activateOnce}
        onActivate={activateOnce}
      >
        <div style={rowStyle} aria-hidden="true">{radio ? (checked ? "●" : "○") : checked ? "✓" : ""}</div>
      </Field>
    );
  };

  return (
    <ModalRoot onCancel={closeModal} onEscKeypress={closeModal}>
      <div style={{ display: "flex", flexDirection: "column", gap: 12, maxHeight: "75vh", overflowY: "auto" }}>
        <div>
          <div style={{ fontSize: 24, fontWeight: 700, color: "#ffffff" }}>
            {t("editor.artwork.filterModalTitle", { slot: t(`qam.artwork.slot.${slot}.label`) })}
          </div>
          <div>{t("editor.artwork.filterDescription")}</div>
        </div>
        {officialAvailable ? (
          <DialogControlsSection>
            <SettingsSectionHeader>{t("editor.artwork.sourceHeading")}</SettingsSectionHeader>
            {row("all", t("editor.artwork.sourceAll"), t("editor.artwork.sourceAllDescription"), !draftOfficialOnly, () => setDraftOfficialOnly(false), true)}
            {row("official", t("editor.artwork.sourceOfficial"), undefined, draftOfficialOnly, () => setDraftOfficialOnly(true), true)}
          </DialogControlsSection>
        ) : null}
        {sections.map(({ label, options, selected, format, toggle }) => options.length ? (
          <DialogControlsSection key={label}>
            <SettingsSectionHeader>{label}</SettingsSectionHeader>
            {options.map((value) => row(value, format(value), undefined, selected.includes(value), () => toggle(value)))}
          </DialogControlsSection>
        ) : null)}
        <DialogControlsSection>
          <SettingsSectionHeader>{t("editor.artwork.contentHeading")}</SettingsSectionHeader>
          <ToggleField
            label={t("editor.artwork.filterHumor")}
            checked={draftFilter.humor}
            onChange={(humor) => setDraftFilter((prev) => ({ ...prev, humor }))}
          />
          <ToggleField
            label={t("editor.artwork.filterNsfw")}
            checked={draftFilter.nsfw}
            onChange={(nsfw) => setDraftFilter((prev) => ({ ...prev, nsfw }))}
          />
          <ToggleField
            label={t("editor.artwork.filterEpilepsy")}
            checked={draftFilter.epilepsy}
            onChange={(epilepsy) => setDraftFilter((prev) => ({ ...prev, epilepsy }))}
          />
        </DialogControlsSection>
        <Focusable flow-children="horizontal" style={{ display: "flex", justifyContent: "space-between", gap: 8, paddingTop: 4 }}>
          <DialogButton className={`${artworkBrowserClass}__action-btn`} disabled={saving} onClick={reset}>{t("editor.artwork.resetFilters")}</DialogButton>
          <div style={{ display: "flex", gap: 8 }}>
            <DialogButton className={`${artworkBrowserClass}__action-btn`} disabled={saving} onClick={closeModal}>{t("editor.artwork.cancelAction")}</DialogButton>
            <DialogButton className={`${artworkBrowserClass}__action-btn`} disabled={saving} onClick={() => void apply()}>{t("editor.artwork.applyFilters")}</DialogButton>
          </div>
        </Focusable>
      </div>
    </ModalRoot>
  );
}
