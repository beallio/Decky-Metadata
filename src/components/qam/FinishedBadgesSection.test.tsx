import React from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@decky/ui", () => ({
  ButtonItem: "ButtonItem",
  DialogControlsSection: "DialogControlsSection",
  DropdownItem: "DropdownItem",
  Field: "Field",
  SliderField: "SliderField",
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

const baseSettings = (overrides: Partial<FinishedBadgeSettings> = {}): FinishedBadgeSettings => ({
  enabled: true,
  contextMenu: true,
  home: true,
  library: true,
  focusOnly: false,
  style: "medallion",
  coverPosition: "top-left",
  accent: "green",
  icon: "check",
  opacity: 100,
  customAccentColor: null,
  playtimeCoverStyle: "banner",
  playtimeRowTag: "when_no_badge",
  ...overrides,
});

const render = (overrides: Partial<FinishedBadgeSettings> = {}, settingsLoaded = true) => {
  const settings = baseSettings(overrides);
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
  it("groups cover controls under Game covers, PlayTime options under PlayTime reports, and custom color under Advanced", () => {
    const { tree } = render();
    const sections = tree.filter((node) => node.type === "DialogControlsSection");
    expect(sections).toHaveLength(4);

    const headers = tree.filter((n) => n.type === "SettingsSectionHeader").map((n) => n.props.children);
    expect(headers).toEqual(["Game covers", "PlayTime reports", "Advanced"]);

    const playtimeCover = tree.find((n) => n.props.label === "PlayTime report covers")!;
    expect(playtimeCover.props.rgOptions.map((o: { data: string }) => o.data)).toEqual(["off", "banner", "sash"]);

    const playtimeRowTag = tree.find((n) => n.props.label === "PlayTime row tag")!;
    expect(playtimeRowTag.props.rgOptions.map((o: { data: string }) => o.data)).toEqual([
      "when_no_badge",
      "always",
      "off",
    ]);

    const posDropdown = tree.find((n) => n.props.label === "Cover badge position")!;
    expect(posDropdown.props.rgOptions.map((o: { data: string }) => o.data)).toEqual(["top-left", "top-right"]);

    const opacitySlider = tree.find((n) => n.props.label === "Badge opacity")!;
    expect(opacitySlider.props.min).toBe(20);
    expect(opacitySlider.props.max).toBe(100);
    expect(opacitySlider.props.value).toBe(100);
  });

  it("places the context menu toggle directly under Enable finished badges, on by default and independently toggleable", () => {
    const { tree } = render();
    const firstSection = tree.filter((node) => node.type === "DialogControlsSection")[0]!;
    const sectionToggles = nodes(firstSection).filter((node) => node.type === "ToggleField");
    expect(sectionToggles.map((node) => node.props.label)).toEqual([
      "Enable finished badges",
      "Show in context menu",
    ]);
    expect(sectionToggles[1]!.props.checked).toBe(true);
    expect(sectionToggles[1]!.props.disabled).toBe(false);

    // Still toggleable when finished cover badges are disabled.
    let latest = baseSettings({ enabled: false, contextMenu: true });
    const disabledBadgesTree = nodes(
      FinishedBadgesBody({
        snapshot: { settings: latest, settingsLoaded: true, busy: false, settingsError: "" },
        onSettingsChange: (update) => {
          latest = update(latest);
        },
      }),
    );
    const contextMenuToggle = disabledBadgesTree.find((n) => n.props.label === "Show in context menu")!;
    expect(contextMenuToggle.props.disabled).toBe(false);
    contextMenuToggle.props.onChange(false);
    expect(latest.contextMenu).toBe(false);
  });

  it("hides None icon for corner medallion, allows None for banner/pill/bookmark, and disables icon for sash", () => {
    const medallionIcons = render({ style: "medallion" })
      .tree.find((n) => n.props.label === "Indicator icon")!
      .props.rgOptions.map((o: { data: string }) => o.data);
    expect(medallionIcons).toEqual(["check", "trophy", "star", "crown", "flag", "medal"]);
    expect(medallionIcons).not.toContain("none");

    const bannerIcons = render({ style: "banner" })
      .tree.find((n) => n.props.label === "Indicator icon")!
      .props.rgOptions.map((o: { data: string }) => o.data);
    expect(bannerIcons).toContain("none");

    const bannerPos = render({ style: "banner", playtimeCoverStyle: "off" }).tree.find((n) => n.props.label === "Cover badge position")!;
    expect(bannerPos.props.disabled).toBe(true);

    const sashIcon = render({ style: "sash", playtimeCoverStyle: "off" }).tree.find((n) => n.props.label === "Indicator icon")!;
    expect(sashIcon.props.disabled).toBe(true);

    // When PlayTime uses sash, corner placement stays enabled even if Library uses banner.
    const bannerWithPlayTimeSash = render({ style: "banner", playtimeCoverStyle: "sash" }).tree.find(
      (n) => n.props.label === "Cover badge position",
    )!;
    expect(bannerWithPlayTimeSash.props.disabled).toBe(false);
  });

  it("reveals HSL sliders and disables preset Accent dropdown when custom accent color is enabled", () => {
    let latest = baseSettings({ style: "banner", icon: "none" });
    const renderLive = () =>
      nodes(
        FinishedBadgesBody({
          snapshot: { settings: latest, settingsLoaded: true, busy: false, settingsError: "" },
          onSettingsChange: (update) => {
            latest = update(latest);
          },
        }),
      );

    // Switching from banner+none to medallion resets icon to check.
    renderLive().find((n) => n.props.label === "Indicator style")!.props.onChange({ data: "medallion" });
    expect(latest.style).toBe("medallion");
    expect(latest.icon).toBe("check");

    // Enabling custom accent color populates hex and renders HSL sliders.
    renderLive().find((n) => n.props.label === "Use custom accent color")!.props.onChange(true);
    expect(latest.customAccentColor).toBe("#5ba32b");

    const customTree = renderLive();
    expect(customTree.find((n) => n.props.label === "Accent color")!.props.disabled).toBe(true);
    expect(customTree.find((n) => n.props.label === "Hue")).toBeDefined();
    expect(customTree.find((n) => n.props.label === "Saturation")).toBeDefined();
    expect(customTree.find((n) => n.props.label === "Lightness")).toBeDefined();

    // Updating opacity & hue updates state cleanly.
    customTree.find((n) => n.props.label === "Badge opacity")!.props.onChange(65);
    customTree.find((n) => n.props.label === "Hue")!.props.onChange(280);
    expect(latest.opacity).toBe(65);
    expect(latest.customAccentColor).toMatch(/^#[0-9a-f]{6}$/);
    expect(latest.customAccentColor).not.toBe("#5ba32b");
  });
});
