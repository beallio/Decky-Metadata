import { beforeEach, describe, expect, it, vi } from "vitest";

const hooks = vi.hoisted(() => ({ values: [] as unknown[], cursor: 0, effects: [] as (() => void)[] }));
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useState: (initial: unknown) => {
    const index = hooks.cursor++;
    if (index >= hooks.values.length) hooks.values.push(initial);
    return [hooks.values[index], (value: unknown) => { hooks.values[index] = value; }];
  },
  useEffect: (effect: () => void) => hooks.effects.push(effect),
  useMemo: (factory: () => unknown) => factory(),
}));
vi.mock("../../backend", () => ({ getSteamTextLanguage: vi.fn(), setSteamTextLanguage: vi.fn() }));
vi.mock("../../toast", () => ({ toastError: vi.fn() }));
vi.mock("../../log", () => ({ warn: vi.fn() }));
vi.mock("@decky/ui", () => ({
  ButtonItem: "ButtonItem",
  DialogControlsSection: "DialogControlsSection",
  DialogControlsSectionHeader: "DialogControlsSectionHeader",
  DropdownItem: "DropdownItem",
  Field: "Field",
  PanelSectionRow: "PanelSectionRow",
  ProgressBarWithInfo: "ProgressBarWithInfo",
  ToggleField: "ToggleField",
}));
vi.mock("../../styles", () => ({
  ButtonLabel: "ButtonLabel",
  compactTextStyle: {},
  rowStackStyle: {},
}));
vi.mock("../../tokens", () => ({ space: { md: 8 } }));
// Components are invoked as plain functions here, so the i18n hook is replaced by non-React `t`.
vi.mock("../../i18n", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, useT: () => actual.t };
});

import { getSteamTextLanguage, setSteamTextLanguage } from "../../backend";
import { toastError } from "../../toast";
import { MetadataMaintenanceBody, MetadataScanBody } from "./MetadataSection";

const refreshDelisted = vi.fn();
const render = (overrides: Record<string, unknown> = {}) => {
  hooks.cursor = 0;
  hooks.effects = [];
  const props = {
    detectedCount: 3,
    savedCount: 2,
    missingCount: 1,
    scanBusy: false,
    scanMessage: "",
    scanCompleted: 0,
    scanTotal: 0,
    cacheBusy: false,
    delistedCountText: "Delisted games: 24",
    delistedDateText: "Last updated: 9/29/2026",
    delistedBusy: false,
    onRefreshMetadata: vi.fn(),
    onClearCache: vi.fn(),
    onRefreshDelisted: refreshDelisted,
    autoMatch: true,
    onAutoMatchChange: vi.fn(),
    ...overrides,
  };
  return [
    MetadataScanBody(props as Parameters<typeof MetadataScanBody>[0]),
    MetadataMaintenanceBody(props as Parameters<typeof MetadataMaintenanceBody>[0]),
  ];
};

const nodes = (node: any): any[] => {
  if (node == null || typeof node === "boolean") return [];
  if (Array.isArray(node)) return node.flatMap(nodes);
  if (typeof node !== "object") return [];
  return [node, ...nodes(node.props?.children)];
};
const text = (node: any): string => {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(text).join("");
  return `${text(node.props?.label)}${text(node.props?.description)}${text(node.props?.children)}`;
};

const refreshButton = (tree: any) => nodes(tree).find(node =>
  node.type === "ButtonItem" && node.props?.onClick === refreshDelisted
);

describe("Metadata settings", () => {
  beforeEach(() => {
    hooks.values = [];
    vi.clearAllMocks();
  });

  it("loads the saved Steam text language, saves changes and restores the last choice on failure", async () => {
    vi.mocked(getSteamTextLanguage).mockResolvedValueOnce("german");
    vi.mocked(setSteamTextLanguage).mockResolvedValueOnce("japanese").mockRejectedValueOnce(new Error("offline"));
    const dropdown = () => nodes(render()).find(node => node.type === "DropdownItem").props;

    const initial = dropdown();
    expect(initial.label).toBe("Steam text language");
    expect(initial.disabled).toBe(true);
    expect(initial.rgOptions[0]).toEqual({ data: "auto", label: "Use Steam language" });
    expect(initial.rgOptions).toContainEqual({ data: "japanese", label: "Japanese" });
    hooks.effects.forEach((effect) => effect());
    await Promise.resolve();
    expect(dropdown()).toMatchObject({ selectedOption: "german", disabled: false });

    const saving = dropdown().onChange({ data: "japanese" });
    expect(dropdown()).toMatchObject({ selectedOption: "japanese", disabled: true });
    await saving;
    expect(setSteamTextLanguage).toHaveBeenLastCalledWith("japanese");
    expect(text(dropdown().renderButtonValue())).toBe("Japanese");

    await dropdown().onChange({ data: "auto" });
    expect(setSteamTextLanguage).toHaveBeenLastCalledWith("auto");
    expect(dropdown()).toMatchObject({ selectedOption: "japanese", disabled: false });
    expect(toastError).toHaveBeenCalledWith("Metadata", "offline");
  });

  it("shows the saved index count and date and refreshes that index", () => {
    const tree = render();
    expect(text(tree)).toContain("Metadata cache");
    expect(text(tree)).toContain("Delisted Steam games");
    expect(text(tree)).toContain("Delisted games: 24");
    expect(text(tree)).toContain("Last updated: 9/29/2026");
    expect(refreshButton(tree).props.disabled).toBe(false);
    refreshButton(tree).props.onClick();
    expect(refreshDelisted).toHaveBeenCalledOnce();
  });

  it("keeps delisted index details in the refresh action description", () => {
    const withDate = refreshButton(render());
    expect(text(withDate.props.description)).toContain("Delisted games: 24");
    expect(text(withDate.props.description)).toContain("Last updated: 9/29/2026");

    const withoutDate = refreshButton(render({ delistedDateText: "" }));
    expect(text(withoutDate.props.description)).toContain("Delisted games: 24");
    expect(text(withoutDate.props.description)).not.toContain("Last updated:");
  });

  it("shows an unavailable index without an old date and disables a busy refresh", () => {
    const tree = render({
      delistedCountText: "Delisted Steam games not downloaded yet",
      delistedDateText: "",
      delistedBusy: true,
    });
    expect(text(tree)).toContain("Delisted Steam games not downloaded yet");
    expect(text(tree)).not.toContain("Last updated:");
    expect(refreshButton(tree).props.disabled).toBe(true);
    expect(text(refreshButton(tree))).toContain("Refreshing...");
  });
  it("passes a count of 0 as text, because Steam's Field hides a falsy value", () => {
    const counts = nodes(render({ detectedCount: 0, savedCount: 0, missingCount: 0 }))
      .filter(node => node.type === "Field")
      .map(node => node.props.children);

    expect(counts).toEqual(["0", "0", "0"]);
  });

  it("makes the Settings metadata stat rows focusable and highlightable like Versions, while keeping QAM rows non-focusable", () => {
    const settingsFields = nodes(render({ inline: true })[0]).filter(node => node.type === "Field");
    expect(settingsFields).toHaveLength(3);
    expect(settingsFields.every(field => field.props.focusable === true && field.props.highlightOnFocus === true)).toBe(true);

    const qamFields = nodes(render({ inline: false })[0]).filter(node => node.type === "Field");
    expect(qamFields).toHaveLength(3);
    expect(qamFields.every(field => !field.props.focusable)).toBe(true);
  });
  it("shows scan progress from the completed and total counts", () => {
    const tree = render({
      scanBusy: true,
      scanMessage: "Scanning metadata",
      scanCompleted: 2,
      scanTotal: 4,
    });
    const progress = nodes(tree).find(node => node.type === "ProgressBarWithInfo");

    expect(progress.props.nProgress).toBe(50);
    expect(progress.props.sOperationText).toBe("Scanning metadata");
    expect(progress.props.childrenLayout).toBe("below");
    expect(progress.props.childrenContainerWidth).toBe("max");
    expect(progress.props.className).toBe("decky-metadata-scan-progress");

    const qamRows = nodes(tree[0]).filter(node => node.type === "PanelSectionRow");
    expect(qamRows.some(row => row.props?.children?.type === "ProgressBarWithInfo")).toBe(true);
  });
  it("disables the automatic matching toggle until its saved value loads", () => {
    const toggle = (autoMatch: boolean | null) =>
      nodes(render({ autoMatch })).find(node => node.type === "ToggleField").props;

    expect(toggle(null)).toMatchObject({ checked: false, disabled: true });
    expect(toggle(false)).toMatchObject({ checked: false, disabled: false });
    expect(toggle(true)).toMatchObject({ checked: true, disabled: false });
  });

  it("disables Clear cache while a metadata scan is busy", () => {
    const onClearCache = vi.fn();
    const clearButton = nodes(render({ scanBusy: true, onClearCache })).find(node =>
      node.type === "ButtonItem" && node.props?.onClick === onClearCache
    );

    expect(clearButton.props.disabled).toBe(true);
  });

  it.each([false, true])("keeps Refresh metadata and Clear cache off until the fresh game list loads (inline %s)", (inline) => {
    const onRefreshMetadata = vi.fn();
    const onClearCache = vi.fn();
    const actions = (listReady: boolean) => {
      const tree = render({ inline, listReady, onRefreshMetadata, onClearCache });
      const disabled = (onClick: unknown) => nodes(tree).find(node => node.props?.onClick === onClick)?.props.disabled;
      return [disabled(onRefreshMetadata), disabled(onClearCache)];
    };

    expect(actions(false)).toEqual([true, true]);
    expect(actions(true)).toEqual([false, false]);
  });
});
