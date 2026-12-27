import { describe, expect, it, vi } from "vitest";

vi.mock("@decky/ui", () => ({
  DialogControlsSection: "DialogControlsSection",
  DialogControlsSectionHeader: "DialogControlsSectionHeader",
  DropdownItem: "DropdownItem",
  Field: "Field",
  ToggleField: "ToggleField",
}));
vi.mock("../../styles", () => ({
  compactTextStyle: {},
  inlineStatusStyle: () => ({}),
}));
// Components are invoked as plain functions here, so the i18n hook is replaced by non-React `t`.
vi.mock("../../i18n", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, useT: () => actual.t };
});

import { CompatibilityBody } from "./CompatibilitySection";
import type { CompatibilityDefaultScope, DeckCompatibilityCategory } from "../../types";

type Node = { type?: unknown; props?: { children?: unknown; [key: string]: unknown } };

const nodes = (node: unknown): Node[] => {
  if (node == null || typeof node === "boolean") return [];
  if (Array.isArray(node)) return node.flatMap(nodes);
  if (typeof node !== "object") return [];
  const element = node as Node;
  return [element, ...nodes(element.props?.children)];
};


const onCompatibilityDefaultScopeChange = vi.fn();
const onCompatibilityStatusShownChange = vi.fn();

const render = (overrides: {
  compatibilityDefault?: DeckCompatibilityCategory | null;
  compatibilityDefaultLoaded?: boolean;
  compatibilityDefaultBusy?: boolean;
  compatibilityDefaultScope?: CompatibilityDefaultScope;
  compatibilityDefaultScopeBusy?: boolean;
  compatibilityStatusShown?: boolean;
  compatibilityStatusShownBusy?: boolean;
} = {}) => CompatibilityBody({
  compatibilityDefault: 3,
  compatibilityDefaultLoaded: true,
  compatibilityDefaultBusy: false,
  compatibilityDefaultError: "",
  compatibilityDefaultScope: "all",
  compatibilityDefaultScopeBusy: false,
  compatibilityStatusShown: true,
  compatibilityStatusShownBusy: false,
  onCompatibilityDefaultChange: vi.fn(),
  onCompatibilityDefaultScopeChange,
  onCompatibilityStatusShownChange,
  ...overrides,
});

const scopeDropdown = (overrides: Parameters<typeof render>[0] = {}) => {
  const found = nodes(render(overrides)).find((node) =>
    node.type === "DropdownItem" && node.props?.label === "Apply default to"
  );
  if (!found?.props) throw new Error("compatibility scope dropdown is missing");
  return found.props;
};

describe("CompatibilityBody status switch", () => {
  it("disables both dropdowns while status badges are off and keeps the switch usable", () => {
    const off = render({ compatibilityStatusShown: false });
    const dropdowns = nodes(off).filter((node) => node.type === "DropdownItem");
    expect(dropdowns).toHaveLength(2);
    expect(dropdowns.every((node) => node.props?.disabled === true)).toBe(true);
    expect(dropdowns.map((node) => node.props?.selectedOption)).toEqual([3, "all"]);
    const statusSwitch = nodes(off).find((node) => node.type === "ToggleField");
    expect(statusSwitch?.props?.checked).toBe(false);
    expect(statusSwitch?.props?.disabled).toBe(false);
    expect(statusSwitch?.props?.onChange).toBe(onCompatibilityStatusShownChange);
  });

  it("disables the status switch while its save is pending", () => {
    const busy = render({ compatibilityStatusShownBusy: true });
    const statusSwitch = nodes(busy).find((node) => node.type === "ToggleField");
    expect(statusSwitch?.props?.disabled).toBe(true);
    const dropdowns = nodes(busy).filter((node) => node.type === "DropdownItem");
    expect(dropdowns.every((node) => node.props?.disabled === true)).toBe(true);
  });
});

describe("CompatibilityBody default scope", () => {
  it("disables the scope while it cannot be applied or saved", () => {
    expect(scopeDropdown().disabled).toBe(false);
    // Automatic has no default to scope.
    expect(scopeDropdown({ compatibilityDefault: null }).disabled).toBe(true);
    expect(scopeDropdown({ compatibilityDefaultLoaded: false }).disabled).toBe(true);
    expect(scopeDropdown({ compatibilityDefaultBusy: true }).disabled).toBe(true);
    expect(scopeDropdown({ compatibilityDefaultScopeBusy: true }).disabled).toBe(true);
    const automaticScope = scopeDropdown({
      compatibilityDefault: null,
      compatibilityDefaultScope: "metadata",
    });
    expect(automaticScope.disabled).toBe(true);
    expect((automaticScope.renderButtonValue as any)().props.children)
      .toBe("All games with saved metadata");
    const dropdown = nodes(render({ compatibilityDefaultScopeBusy: true }))
      .find((node) => node.type === "DropdownItem" && node.props?.label === "Default compatibility status");
    expect(dropdown?.props?.disabled).toBe(true);
  });

  it("uses the native readable four-option scope dropdown", () => {
    const dropdown = scopeDropdown({ compatibilityDefaultScope: "no-steam" });
    expect(dropdown.layout).toBeUndefined();
    expect(dropdown.rgOptions).toEqual([
      { data: "steam", label: "Steam-matched games" },
      { data: "no-steam", label: "Saved games without a Steam ID" },
      { data: "metadata", label: "All games with saved metadata" },
      { data: "all", label: "All non-Steam games" },
    ]);
    expect((dropdown.renderButtonValue as any)().props.children).toBe("Saved games without a Steam ID");
    const defaultDropdown = nodes(render()).find(node =>
      node.type === "DropdownItem" && node.props?.label === "Default compatibility status"
    );
    expect(defaultDropdown?.props?.layout).toBeUndefined();
    expect(defaultDropdown?.props?.childrenContainerWidth).toBeUndefined();
  });

});
