import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";

const mocks = vi.hoisted(() => ({
  closeDeckyActivePlugin: vi.fn(),
  openSettings: vi.fn(),
  effects: [] as Array<() => void>,
}));

vi.mock("react", () => ({
  useEffect: (effect: () => void) => {
    mocks.effects.push(effect);
  },
}));
vi.mock("@decky/ui", () => ({
  ButtonItem: "ButtonItem",
  PanelSection: "PanelSection",
  PanelSectionRow: "PanelSectionRow",
}));
vi.mock("./i18n", () => ({ useT: () => (key: string) => key }));
vi.mock("./settingsRoute", () => ({
  closeDeckyActivePlugin: mocks.closeDeckyActivePlugin,
  openSettings: mocks.openSettings,
}));

import { Content } from "./ContentPanel";

type Node = { type?: unknown; props?: Record<string, unknown> };
const nodes = (node: unknown): Node[] => {
  if (node == null || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(nodes);
  const el = node as Node;
  return [el, ...nodes(el.props?.children)];
};

beforeEach(() => {
  mocks.effects = [];
  mocks.closeDeckyActivePlugin.mockReset().mockReturnValue(true);
  mocks.openSettings.mockReset();
});

describe("ContentPanel direct-to-settings launcher", () => {
  it("clears Decky's active plugin and opens Settings with returnToQam enabled on mount", () => {
    Content();
    expect(mocks.effects).toHaveLength(1);
    mocks.effects[0]();

    expect(mocks.closeDeckyActivePlugin).toHaveBeenCalledOnce();
    expect(mocks.openSettings).toHaveBeenCalledWith(undefined, { returnToQam: true });
  });

  it("opens Settings with returnToQam disabled when Decky's active plugin could not be cleared", () => {
    mocks.closeDeckyActivePlugin.mockReturnValue(false);
    Content();
    mocks.effects[0]();

    expect(mocks.openSettings).toHaveBeenCalledWith(undefined, { returnToQam: false });
  });

  it("renders a fallback Open Settings button that launches Settings", () => {
    const tree = Content() as ReactElement;
    const button = nodes(tree).find((node) => node.type === "ButtonItem");
    expect(button?.props?.children).toBe("settings.open");
    (button?.props?.onClick as () => void)();

    expect(mocks.closeDeckyActivePlugin).toHaveBeenCalledOnce();
    expect(mocks.openSettings).toHaveBeenCalledWith(undefined, { returnToQam: true });
  });
});
