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
  useRef: (initial: unknown) => {
    const index = hooks.cursor++;
    if (index >= hooks.slots.length) hooks.slots.push({ current: initial });
    return hooks.slots[index];
  },
}));
vi.mock("@decky/ui", () => ({
  DialogButton: "DialogButton",
  DialogControlsSection: "DialogControlsSection",
  DialogControlsSectionHeader: "DialogControlsSectionHeader",
  Field: "Field",
  Focusable: "Focusable",
  ModalRoot: "ModalRoot",
  TextField: "TextField",
}));
vi.mock("@decky/api", () => ({ callable: () => vi.fn(), openFilePicker: vi.fn() }));
vi.mock("../../../backend", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  clearSgdbGameOverride: vi.fn(),
  setSgdbGameOverride: vi.fn(),
  sgdbSearchGames: vi.fn(),
}));
vi.mock("../../../i18n", () => ({ useT: () => (key: string) => key, translateBackendError: String }));
vi.mock("../../../toast", () => ({ toastError: vi.fn(), toastSuccess: vi.fn() }));

import { clearSgdbGameOverride, setSgdbGameOverride, sgdbSearchGames } from "../../../backend";
import type { SgdbGame } from "../../../types";
import { ArtworkGameModal } from "./ArtworkGameModal";

type Node = { type?: unknown; props?: Record<string, any> };
const nodes = (node: unknown): Node[] => {
  if (node == null || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(nodes);
  const element = node as Node;
  return [element, ...nodes(element.props?.children)];
};
const game: SgdbGame = { id: 42, name: "A Game", source: "search" };

const renderModal = (
  closeModal: () => void,
  onGameChanged: (game: SgdbGame | null, isOverride: boolean) => void,
  isOverride = false,
  keepState = false,
) => {
  hooks.cursor = 0;
  if (!keepState) hooks.slots = [];
  return ArtworkGameModal({
    appId: 1,
    gameName: "Current App",
    currentGame: isOverride ? game : null,
    isOverride,
    onGameChanged,
    closeModal,
  }) as ReactElement;
};

beforeEach(() => {
  hooks.cursor = 0;
  hooks.slots = [];
  vi.mocked(sgdbSearchGames).mockReset();
  vi.mocked(setSgdbGameOverride).mockReset().mockResolvedValue(undefined);
  vi.mocked(clearSgdbGameOverride).mockReset().mockResolvedValue(undefined);
});

describe("ArtworkGameModal", () => {
  it("searches and shows game results", async () => {
    vi.mocked(sgdbSearchGames).mockResolvedValue([game]);
    const modal = renderModal(vi.fn(), vi.fn());
    const search = nodes(modal).find((node) => node.type === "DialogButton" && node.props?.children === "editor.search");
    await search?.props?.onClick();
    const updated = renderModal(vi.fn(), vi.fn(), false, true);
    expect(vi.mocked(sgdbSearchGames)).toHaveBeenCalledWith("Current App");
    expect(nodes(updated).some((node) => node.type === "Field" && node.props?.label === "A Game")).toBe(true);
  });

  it("saves a selected game and reports the override", async () => {
    const closeModal = vi.fn();
    const onGameChanged = vi.fn();
    vi.mocked(sgdbSearchGames).mockResolvedValue([game]);
    let modal = renderModal(closeModal, onGameChanged);
    await nodes(modal).find((node) => node.type === "DialogButton" && node.props?.children === "editor.search")?.props?.onClick();
    modal = renderModal(closeModal, onGameChanged, false, true);
    await nodes(modal).find((node) => node.type === "Field" && node.props?.label === "A Game")?.props?.onActivate();
    expect(setSgdbGameOverride).toHaveBeenCalledWith(1, 42, "A Game");
    expect(onGameChanged).toHaveBeenCalledWith({ ...game, source: "override" }, true);
    expect(closeModal).toHaveBeenCalledOnce();
  });

  it("clears an override to return to automatic matching", async () => {
    const closeModal = vi.fn();
    const onGameChanged = vi.fn();
    const modal = renderModal(closeModal, onGameChanged, true);
    await nodes(modal).find((node) => node.type === "DialogButton" && node.props?.children === "editor.artwork.resetGameButton")?.props?.onClick();
    expect(clearSgdbGameOverride).toHaveBeenCalledWith(1);
    expect(onGameChanged).toHaveBeenCalledWith(null, false);
    expect(closeModal).toHaveBeenCalledOnce();
  });
  it("ignores a second game selection while the first save is pending", async () => {
    let resolveSave!: () => void;
    vi.mocked(setSgdbGameOverride).mockReturnValue(new Promise((resolve) => { resolveSave = () => resolve({ sgdb_game_id: game.id, name: game.name }); }));
    vi.mocked(sgdbSearchGames).mockResolvedValue([game]);
    const closeModal = vi.fn();
    const onGameChanged = vi.fn();
    let modal = renderModal(closeModal, onGameChanged);
    await nodes(modal).find((node) => node.type === "DialogButton" && node.props?.children === "editor.search")?.props?.onClick();
    modal = renderModal(closeModal, onGameChanged, false, true);
    const result = nodes(modal).find((node) => node.type === "Field" && node.props?.label === "A Game");
    const firstSave = result?.props?.onActivate();
    modal = renderModal(closeModal, onGameChanged, false, true);
    await nodes(modal).find((node) => node.type === "Field" && node.props?.label === "A Game")?.props?.onActivate();
    expect(setSgdbGameOverride).toHaveBeenCalledOnce();
    resolveSave();
    await firstSave;
  });
});
