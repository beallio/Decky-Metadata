import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";

const hooks = vi.hoisted(() => ({ cursor: 0, slots: [] as unknown[] }));
vi.mock("react", () => ({
  useState: (initial: unknown) => {
    const index = hooks.cursor++;
    if (index >= hooks.slots.length) hooks.slots.push(typeof initial === "function" ? (initial as () => unknown)() : initial);
    return [hooks.slots[index], (value: unknown) => {
      hooks.slots[index] = typeof value === "function" ? (value as (previous: unknown) => unknown)(hooks.slots[index]) : value;
    }];
  },
}));
vi.mock("@decky/ui", () => ({
  DialogButton: "DialogButton",
  DialogControlsSection: "DialogControlsSection",
  DialogControlsSectionHeader: "DialogControlsSectionHeader",
  Field: "Field",
  Focusable: "Focusable",
  ModalRoot: "ModalRoot",
  ToggleField: "ToggleField",
}));
vi.mock("@decky/api", () => ({ callable: () => vi.fn(), openFilePicker: vi.fn() }));
vi.mock("../../../i18n", () => ({ useT: () => (key: string) => key }));

import { defaultSlotFilter } from "../../../artwork/controller";
import type { SgdbSlotFilter } from "../../../types";
import { ArtworkFilterModal } from "./ArtworkFilterModal";

type Node = { type?: unknown; props?: Record<string, any> };
const nodes = (node: unknown): Node[] => {
  if (node == null || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(nodes);
  const element = node as Node;
  return [element, ...nodes(element.props?.children)];
};

const renderModal = (
  onApply: (filter: SgdbSlotFilter, officialOnly: boolean) => Promise<boolean>,
  closeModal: () => void,
  officialAvailable = true,
  keepState = false,
) => {
  hooks.cursor = 0;
  if (!keepState) hooks.slots = [];
  return ArtworkFilterModal({
    slot: "cover",
    initialFilter: defaultSlotFilter("cover"),
    officialAvailable,
    initialOfficialOnly: false,
    onApply,
    closeModal,
  }) as ReactElement;
};

beforeEach(() => {
  hooks.cursor = 0;
  hooks.slots = [];
});

describe("ArtworkFilterModal", () => {
  it("hides the Source section when official artwork is unavailable", () => {
    const modal = renderModal(vi.fn(async () => true), vi.fn(), false);
    expect(nodes(modal).some((node) => node.type === "DialogControlsSectionHeader" && node.props?.children === "editor.artwork.sourceHeading")).toBe(false);
  });

  it("discards row and source changes when cancelled", () => {
    const onApply = vi.fn(async () => true);
    const closeModal = vi.fn();
    let modal = renderModal(onApply, closeModal);
    const dimension = nodes(modal).find((node) => node.type === "Field" && node.props?.label === "512x512");
    const source = nodes(modal).find((node) => node.type === "Field" && node.props?.label === "editor.artwork.sourceOfficial");
    dimension?.props?.onClick();
    source?.props?.onClick();
    modal = renderModal(onApply, closeModal, true, true);
    nodes(modal).find((node) => node.type === "DialogButton" && node.props?.children === "editor.artwork.cancelAction")?.props?.onClick();
    expect(onApply).not.toHaveBeenCalled();
    expect(closeModal).toHaveBeenCalledOnce();
  });

  it("applies the draft filter and official-only selection", async () => {
    const closeModal = vi.fn();
    const onApply = vi.fn(async () => true);
    let modal = renderModal(onApply, closeModal);
    nodes(modal).find((node) => node.type === "Field" && node.props?.label === "512x512")?.props?.onActivate();
    nodes(modal).find((node) => node.type === "Field" && node.props?.label === "editor.artwork.sourceOfficial")?.props?.onActivate();
    modal = renderModal(onApply, closeModal, true, true);
    const apply = nodes(modal).find((node) => node.type === "DialogButton" && node.props?.children === "editor.artwork.applyFilters");
    await apply?.props?.onClick();
    expect(onApply).toHaveBeenCalledWith(
      { ...defaultSlotFilter("cover"), dimensions: [...defaultSlotFilter("cover").dimensions, "512x512"] },
      true,
    );
    expect(closeModal).toHaveBeenCalledOnce();
  });
});
