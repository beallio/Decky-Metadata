import { describe, expect, it, vi } from "vitest";

const hooks = vi.hoisted(() => ({ cursor: 0, slots: [] as unknown[] }));
vi.mock("react", () => ({
  useState: (initial: unknown) => {
    const index = hooks.cursor++;
    if (index >= hooks.slots.length) hooks.slots.push(initial);
    return [hooks.slots[index], (value: unknown) => { hooks.slots[index] = value; }];
  },
  useRef: (initial: unknown) => {
    const index = hooks.cursor++;
    if (index >= hooks.slots.length) hooks.slots.push({ current: initial });
    return hooks.slots[index];
  },
}));
vi.mock("@decky/ui", () => ({ DropdownItem: "DropdownItem", Field: "Field", TextField: "TextField" }));
vi.mock("../backend", () => ({ searchHltbGames: vi.fn() }));
vi.mock("../i18n", () => ({
  formatHours: String,
  translateBackendError: String,
  useT: () => (key: string) => key,
}));
vi.mock("../metadataEditorStyles", () => ({
  editorFocusTargetClassName: "focus",
  editorSearchButtonStyle: {},
  editorSearchRowStyle: {},
  editorSearchInputStyle: {},
}));
vi.mock("../styles", () => ({ fieldStyle: {}, FocusableButton: "FocusableButton" }));

import { searchHltbGames } from "../backend";
import { HltbGameSearch } from "./HltbGameSearch";

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
};

type Element = { type?: unknown; props?: Record<string, unknown> & { children?: unknown } };
const nodes = (node: unknown): Element[] => {
  if (node == null || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(nodes);
  const element = node as Element;
  return [element, ...nodes(element.props?.children)];
};
const render = () => {
  hooks.cursor = 0;
  return HltbGameSearch({ initialQuery: "Old title", disabled: false, onApply: vi.fn(async () => undefined) });
};

describe("HltbGameSearch", () => {
  it("hides and ignores results for a query changed during an in-flight search", async () => {
    const pending = deferred<{ game_id: number; game_name: string; main_seconds: number; count: number }[]>();
    vi.mocked(searchHltbGames).mockReturnValueOnce(pending.promise);
    hooks.slots = [];

    const initial = nodes(render());
    const searchButton = initial.find((node) => node.type === "FocusableButton")!;
    void (searchButton.props!.onClick as () => void)();
    const queryField = initial.find((node) => node.type === "TextField")!;
    (queryField.props!.onChange as (event: { target: { value: string } }) => void)({ target: { value: "New title" } });
    pending.resolve([{ game_id: 17, game_name: "Old title", main_seconds: 3600, count: 1 }]);
    await Promise.resolve();
    await Promise.resolve();

    expect(nodes(render()).some((node) => node.props?.label === "Old title")).toBe(false);
  });

  it("defaults to hide_dlc, offers all HLTB modifiers, and re-searches when changed after a search", async () => {
    vi.mocked(searchHltbGames).mockReset();
    hooks.slots = [];

    const initial = nodes(render());
    const dropdown = initial.find((node) => node.type === "DropdownItem")!;
    expect(dropdown).toBeDefined();
    expect(dropdown.props?.selectedOption).toBe("hide_dlc");
    expect((dropdown.props?.rgOptions as Array<{ data: string }>).map((o) => o.data)).toEqual([
      "hide_dlc",
      "",
      "only_dlc",
      "only_mods",
      "only_hacks",
    ]);

    // Changing modifier before searching updates state without firing a request.
    (dropdown.props!.onChange as (opt: { data: string }) => void)({ data: "only_mods" });
    expect(searchHltbGames).not.toHaveBeenCalled();

    // Searching sends the selected modifier.
    vi.mocked(searchHltbGames).mockResolvedValueOnce([]);
    const afterSelect = nodes(render());
    expect(afterSelect.find((node) => node.type === "DropdownItem")?.props?.selectedOption).toBe("only_mods");
    await (afterSelect.find((node) => node.type === "FocusableButton")!.props!.onClick as () => Promise<void>)();
    expect(searchHltbGames).toHaveBeenCalledWith("Old title", "only_mods");

    // Changing modifier after a search immediately re-runs the search with the new modifier.
    vi.mocked(searchHltbGames).mockResolvedValueOnce([
      { game_id: 25474, game_name: "Half-Life 2: Update", main_seconds: 46800, count: 500 },
    ]);
    const afterEmpty = nodes(render());
    const dropdownAfter = afterEmpty.find((node) => node.type === "DropdownItem")!;
    (dropdownAfter.props!.onChange as (opt: { data: string }) => void)({ data: "" });
    await Promise.resolve();
    await Promise.resolve();

    expect(searchHltbGames).toHaveBeenLastCalledWith("Old title", "");
    expect(nodes(render()).some((node) => node.props?.label === "Half-Life 2: Update")).toBe(true);
  });
});
