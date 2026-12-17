import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as ReactModule from "react";
import type { PlaytimeImportScan } from "../api";

const harness = vi.hoisted(() => ({
  cursor: 0,
  slots: [] as unknown[],
  importRun: vi.fn(),
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof ReactModule>();
  return {
    ...actual,
    useState: (initial: unknown) => {
      const index = harness.cursor++;
      if (!(index in harness.slots)) harness.slots[index] = typeof initial === "function" ? (initial as () => unknown)() : initial;
      return [harness.slots[index], (next: unknown) => {
        harness.slots[index] = typeof next === "function" ? (next as (current: unknown) => unknown)(harness.slots[index]) : next;
      }];
    },
  };
});
vi.mock("@decky/ui", () => ({
  ConfirmModal: "ConfirmModal",
  DialogControlsSection: "DialogControlsSection",
  DropdownItem: "DropdownItem",
  Field: "Field",
  ProgressBarWithInfo: "ProgressBarWithInfo",
  ToggleField: "ToggleField",
}));
vi.mock("../api", () => ({ importRun: harness.importRun }));
vi.mock("../../components/SettingsSectionHeader", () => ({ SettingsSectionHeader: "SettingsSectionHeader" }));
vi.mock("../components/PlayTimeScrollPanel", () => ({
  PLAYTIME_MODAL_SCROLL_STYLE: {},
  PlayTimeScrollPanel: "PlayTimeScrollPanel",
}));
vi.mock("../../i18n", () => ({
  formatNumber: (value: number) => String(value),
  translateBackendError: (error: unknown) => error instanceof Error ? error.message : String(error),
  useT: () => (key: string, values?: Record<string, unknown>) => values
    ? `${key} ${Object.values(values).join(" ")}`
    : key,
}));
vi.mock("../../styles", () => ({ inlineStatusStyle: (status: string) => ({ status }) }));
vi.mock("../formatters", () => ({ formatPlaytimeDate: (value: unknown) => value ? String(value) : "" }));

import { ImportWizardModal } from "./ImportWizardModal";

type Node = { type?: unknown; props?: Record<string, any> & { children?: unknown } };
const nodes = (value: unknown): Node[] => {
  if (value == null || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap(nodes);
  const element = value as Node;
  const childTree = typeof element.type === "function"
    ? (element.type as (props: Record<string, unknown>) => unknown)(element.props ?? {})
    : element.props?.children;
  return [element, ...nodes(childTree)];
};
const account = (steam_id: string, sessions = 2): PlaytimeImportScan["accounts"][number] => ({
  steam_id,
  sessions,
  games: 1,
  last_played: null,
  already_imported: false,
});
const scanWith = (accounts: string[], legacy: PlaytimeImportScan["legacy"] = null): PlaytimeImportScan => ({
  available: true,
  accounts: accounts.map((steam_id) => account(steam_id)),
  legacy,
});
const renderWizard = (scan: PlaytimeImportScan, currentUser: string | null, onComplete = vi.fn(async () => undefined)) => {
  harness.cursor = 0;
  return ImportWizardModal({ scan, currentUser, onComplete, closeModal: vi.fn() });
};
const confirmModal = (tree: unknown) => nodes(tree).find((node) => node.type === "ConfirmModal")!;
const accountToggle = (tree: unknown, label: string) => nodes(tree)
  .find((node) => node.type === "ToggleField" && node.props?.label === label)!;

beforeEach(() => {
  vi.clearAllMocks();
  harness.cursor = 0;
  harness.slots = [];
});

describe("ImportWizardModal account selection", () => {
  it("keeps the chosen accounts after a failed import and retries only those accounts", async () => {
    const [current, other] = ["76561198000000001", "76561198000000002"];
    const scan = scanWith([current, other]);
    const onComplete = vi.fn(async () => undefined);
    harness.importRun.mockRejectedValueOnce(new Error("disk full"));

    let tree = renderWizard(scan, current, onComplete);
    accountToggle(tree, other).props?.onChange(false);
    tree = renderWizard(scan, current, onComplete);
    expect(accountToggle(tree, current).props?.checked).toBe(true);
    expect(accountToggle(tree, other).props?.checked).toBe(false);

    await confirmModal(tree).props?.onOK();
    expect(harness.importRun).toHaveBeenLastCalledWith({ accounts: [current], legacy_target: null });

    tree = renderWizard(scan, current, onComplete);
    expect(nodes(tree).some((node) => node.type === "div" && node.props?.children === "disk full")).toBe(true);
    expect(accountToggle(tree, current).props?.checked).toBe(true);
    expect(accountToggle(tree, other).props?.checked).toBe(false);
    expect(confirmModal(tree).props?.bOKDisabled).toBe(false);

    harness.importRun.mockResolvedValueOnce({
      sources: [{ source: "account", target: current, rows: 7, status: "imported" }],
    });
    await confirmModal(tree).props?.onOK();

    expect(harness.importRun).toHaveBeenLastCalledWith({ accounts: [current], legacy_target: null });
    expect(onComplete).toHaveBeenCalledOnce();
  });

  it("leaves unassigned legacy data without a target until the user picks one", async () => {
    const [current, other] = ["76561198000000001", "76561198000000002"];
    const scan = scanWith([current, other], { present: true, sessions: 3, games: 1, claimed_by: null });
    const tree = renderWizard(scan, current);
    const target = nodes(tree).find((node) => node.type === "DropdownItem" && node.props?.label === "playtimeSetup.legacyTarget")!;

    expect(target.props?.selectedOption).toBe("");
    expect(target.props?.rgOptions.map((option: { data: string }) => option.data)).toEqual(["", current, other]);

    await confirmModal(tree).props?.onOK();
    expect(harness.importRun).toHaveBeenLastCalledWith({ accounts: [current, other], legacy_target: null });
  });

  it("imports unassigned legacy data into the account the user explicitly picks", async () => {
    const [current, other] = ["76561198000000001", "76561198000000002"];
    const scan = scanWith([current, other], { present: true, sessions: 3, games: 1, claimed_by: null });

    let tree = renderWizard(scan, current);
    nodes(tree).find((node) => node.type === "DropdownItem" && node.props?.label === "playtimeSetup.legacyTarget")!
      .props?.onChange({ data: other });
    tree = renderWizard(scan, current);
    expect(nodes(tree).find((node) => node.type === "DropdownItem" && node.props?.label === "playtimeSetup.legacyTarget")!
      .props?.selectedOption).toBe(other);

    await confirmModal(tree).props?.onOK();
    expect(harness.importRun).toHaveBeenLastCalledWith({ accounts: [current, other], legacy_target: other });
  });

  it("finishes an interrupted legacy import already claimed by an account", async () => {
    const claimed = "76561198000000001";
    const scan = scanWith([], { present: true, sessions: 3, games: 1, claimed_by: claimed });
    const tree = renderWizard(scan, claimed);

    expect(confirmModal(tree).props?.bOKDisabled).toBe(false);

    await confirmModal(tree).props?.onOK();
    expect(harness.importRun).toHaveBeenLastCalledWith({ accounts: [], legacy_target: claimed });
  });

  it("leaves unassigned legacy data without a target when the current account is unknown", () => {
    const scan = scanWith(["76561198000000001"], { present: true, sessions: 1, games: 1, claimed_by: null });
    const tree = renderWizard(scan, null);
    const target = nodes(tree).find((node) => node.type === "DropdownItem" && node.props?.label === "playtimeSetup.legacyTarget")!;

    expect(target.props?.selectedOption).toBe("");
    expect(target.props?.rgOptions.map((option: { data: string }) => option.data)).toEqual(["", "76561198000000001"]);
  });
});
