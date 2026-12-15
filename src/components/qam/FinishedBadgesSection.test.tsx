import React from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@decky/ui", () => ({
  DialogControlsSection: "DialogControlsSection",
  DropdownItem: "DropdownItem",
  Field: "Field",
  ToggleField: "ToggleField",
}));
vi.mock("../SettingsSectionHeader", () => ({
  SettingsSectionHeader: "SettingsSectionHeader",
}));
vi.mock("../../i18n", async (importOriginal) => {
  const i18n = await importOriginal<Record<string, unknown> & { t: (key: string) => string }>();
  return { ...i18n, useT: () => i18n.t };
});

import type { FinishedBadgeSettings } from "../../types";
import { FinishedBadgesBody } from "./FinishedBadgesSection";

function nodes(node: React.ReactNode): React.ReactElement<any>[] {
  if (Array.isArray(node)) return node.flatMap(nodes);
  if (!React.isValidElement<any>(node)) return [];
  return [node, ...nodes(node.props.children)];
}

const render = (overrides: Partial<FinishedBadgeSettings> = {}, settingsLoaded = true) => {
  const settings: FinishedBadgeSettings = {
    enabled: true,
    home: true,
    library: true,
    focusOnly: false,
    style: "medallion",
    coverPosition: "top-left",
    accent: "green",
    icon: "check",
    ...overrides,
  };
  const onSettingsChange = vi.fn();
  const tree = nodes(
    FinishedBadgesBody({
      snapshot: { settings, settingsLoaded, busy: false, settingsError: "" },
      onSettingsChange,
    }),
  );
  return { tree, onSettingsChange };
};

describe("FinishedBadgesBody", () => {
  it("groups cover controls under a Game covers subsection with top-left/top-right position options", () => {
    const { tree } = render();
    const sections = tree.filter((node) => node.type === "DialogControlsSection");
    expect(sections).toHaveLength(2);

    const header = nodes(sections[1]).find((n) => n.type === "SettingsSectionHeader");
    expect(header?.props.children).toBe("Game covers");

    const posDropdown = tree.find((n) => n.props.label === "Cover badge position")!;
    expect(posDropdown.props.rgOptions.map((o: { data: string }) => o.data)).toEqual(["top-left", "top-right"]);
    expect(posDropdown.props.disabled).toBe(false);

    const styleDropdown = tree.find((n) => n.props.label === "Indicator style")!;
    expect(styleDropdown.props.rgOptions.map((o: { data: string }) => o.data)).toEqual([
      "medallion",
      "banner",
      "sash",
      "pill",
      "bookmark",
    ]);
  });

  it("disables cover position for centered Top banner and disables icon for Corner sash", () => {
    const banner = render({ style: "banner" }).tree;
    expect(banner.find((n) => n.props.label === "Cover badge position")!.props.disabled).toBe(true);
    expect(banner.find((n) => n.props.label === "Indicator icon")!.props.disabled).toBe(false);

    const sash = render({ style: "sash" }).tree;
    expect(sash.find((n) => n.props.label === "Cover badge position")!.props.disabled).toBe(false);
    expect(sash.find((n) => n.props.label === "Indicator icon")!.props.disabled).toBe(true);
  });

  it("preserves rapid sequential updates including corner position changes", () => {
    let latest: FinishedBadgeSettings = {
      enabled: true,
      home: true,
      library: true,
      focusOnly: false,
      style: "medallion",
      coverPosition: "top-left",
      accent: "green",
      icon: "check",
    };
    const tree = nodes(
      FinishedBadgesBody({
        snapshot: { settings: latest, settingsLoaded: true, busy: false, settingsError: "" },
        onSettingsChange: (update) => {
          latest = update(latest);
        },
      }),
    );

    tree.find((n) => n.props.label === "Cover badge position")!.props.onChange({ data: "top-right" });
    tree.find((n) => n.props.label === "Indicator style")!.props.onChange({ data: "bookmark" });
    tree.find((n) => n.props.label === "Accent color")!.props.onChange({ data: "gold" });
    tree.find((n) => n.props.label === "Indicator icon")!.props.onChange({ data: "trophy" });

    expect(latest.coverPosition).toBe("top-right");
    expect(latest.style).toBe("bookmark");
    expect(latest.accent).toBe("gold");
    expect(latest.icon).toBe("trophy");
  });
});
