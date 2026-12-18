import React from "react";
import { describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
vi.mock("@decky/ui", () => ({ ButtonItem: "ButtonItem", DialogControlsSection: "DialogControlsSection", DialogControlsSectionHeader: "DialogControlsSectionHeader", DropdownItem: "DropdownItem", Field: "Field", SliderField: "SliderField", ToggleField: "ToggleField" }));
// The component is called as a plain function here, so the hook is stubbed with the same translator.
vi.mock("../../i18n", async (importOriginal) => {
  const i18n = await importOriginal<Record<string, unknown> & { t: (key: string) => string }>();
  return { ...i18n, useT: () => i18n.t };
});
import { DEFAULT_HLTB_SETTINGS } from "../../hltb/settings";
import type { HltbSettings } from "../../hltb/settings";
import { SettingsSectionHeader } from "../SettingsSectionHeader";
import { HltbBody } from "./HltbSection";

function nodes(node: React.ReactNode): React.ReactElement<any>[] {
  if (Array.isArray(node)) return node.flatMap(nodes);
  if (!React.isValidElement<any>(node)) return [];
  return [node, ...nodes(node.props.children)];
}

/** Applies the updater the section handed to the controller against a base settings object. */
const applied = (change: Mock, settings: HltbSettings) => {
  const calls = change.mock.calls;
  return (calls[calls.length - 1][0] as (current: HltbSettings) => HltbSettings)(settings);
};

describe("HLTB controls", () => {
  it("blocks enabling a conflicting plugin, but allows turning off a saved setting", () => {
    const base = { settings: DEFAULT_HLTB_SETTINGS, settingsLoaded: true, conflict: { pluginName: "HLTB for Deck", detectionAvailable: true }, onSettingsChange: vi.fn(), onClearCache: vi.fn() };
    const toggle = (settings = base.settings) => nodes(HltbBody({ ...base, settings })).find(node => node.props.label === "Show HowLongToBeat times")!;
    expect(toggle().props.disabled).toBe(true);
    expect(toggle({ ...base.settings, enabled: true }).props.disabled).toBe(false);
  });
  it("wires the Store info row toggle to the setting and notes automatic matching", () => {
    const change = vi.fn();
    const settings = { ...DEFAULT_HLTB_SETTINGS, enabled: true, store: false };
    const tree = nodes(HltbBody({ settings, settingsLoaded: true, conflict: { pluginName: null, detectionAvailable: true }, onSettingsChange: change, onClearCache: vi.fn() }));
    const toggle = tree.find(node => node.props.label === "Store")!;
    expect(toggle.props.checked).toBe(false);
    expect(toggle.props.description).toContain("automatic matching");
    expect(toggle.props.description).toContain("Library game pages");
    toggle.props.onChange(true);
    expect(applied(change, settings)).toEqual({ ...settings, store: true });
  });
  it("offers blur, and no opacity, for clean styles", () => {
    const change = vi.fn();
    const settings = { ...DEFAULT_HLTB_SETTINGS, enabled: true, style: "clean-default" as const, appearance: { ...DEFAULT_HLTB_SETTINGS.appearance, custom: true } };
    const tree = nodes(HltbBody({ settings, settingsLoaded: true, conflict: { pluginName: null, detectionAvailable: true }, onSettingsChange: change, onClearCache: vi.fn() }));
    tree.find(node => node.props.label === "Background blur")!.props.onChange({ data: "blur" });
    expect(applied(change, settings)).toEqual({ ...settings, appearance: { ...settings.appearance, blur: "blur" } });
    expect(tree.some(node => node.props.label === "Background opacity")).toBe(false);
  });
  it("offers pushing Play down only for the bottom styles", () => {
    const change = vi.fn();
    const tree = (style: (typeof DEFAULT_HLTB_SETTINGS)["style"]) => nodes(HltbBody({
      settings: { ...DEFAULT_HLTB_SETTINGS, enabled: true, style }, settingsLoaded: true,
      conflict: { pluginName: null, detectionAvailable: true }, onSettingsChange: change, onClearCache: vi.fn(),
    }));
    for (const style of ["clean", "clean-left"] as const) {
      expect(tree(style).some(node => node.props.label === "Push Play button down")).toBe(false);
    }
    for (const style of ["default", "clean-default"] as const) {
      const toggle = tree(style).find(node => node.props.label === "Push Play button down")!;
      expect(toggle.props.checked).toBe(false);
      toggle.props.onChange(true);
      expect(applied(change, { ...DEFAULT_HLTB_SETTINGS, enabled: true, style })).toEqual({ ...DEFAULT_HLTB_SETTINGS, enabled: true, style, pushPlayDown: true });
    }
  });
  it("offers keeping Play above the footer only while pushing Play down", () => {
    const change = vi.fn();
    const tree = (settings: Partial<typeof DEFAULT_HLTB_SETTINGS> = {}) => nodes(HltbBody({
      settings: { ...DEFAULT_HLTB_SETTINGS, enabled: true, ...settings }, settingsLoaded: true,
      conflict: { pluginName: null, detectionAvailable: true }, onSettingsChange: change, onClearCache: vi.fn(),
    }));
    const label = "Keep Play above the footer";
    for (const style of ["clean", "clean-left"] as const) {
      expect(tree({ style }).some(node => node.props.label === label)).toBe(false);
    }
    for (const style of ["default", "clean-default"] as const) {
      expect(tree({ style }).find(node => node.props.label === label)!.props.disabled).toBe(true);
    }
    const settings = { ...DEFAULT_HLTB_SETTINGS, enabled: true, pushPlayDown: true, style: "default" as const };
    const toggle = nodes(HltbBody({
      settings, settingsLoaded: true, conflict: { pluginName: null, detectionAvailable: true },
      onSettingsChange: change, onClearCache: vi.fn(),
    })).find(node => node.props.label === label)!;
    expect(toggle.props.checked).toBe(true);
    expect(toggle.props.disabled).toBe(false);
    toggle.props.onChange(false);
    expect(applied(change, settings)).toEqual({ ...settings, respectMenuBar: false });
  });
  it("keeps two changes made in the same task", () => {
    let latest: HltbSettings = { ...DEFAULT_HLTB_SETTINGS, enabled: true, pushPlayDown: true, respectMenuBar: true };
    const save = (update: (current: HltbSettings) => HltbSettings) => { latest = update(latest); };
    const tree = nodes(HltbBody({
      settings: latest, settingsLoaded: true, conflict: { pluginName: null, detectionAvailable: true },
      onSettingsChange: save, onClearCache: vi.fn(),
    }));
    tree.find(node => node.props.label === "Push Play button down")!.props.onChange(false);
    tree.find(node => node.props.label === "Keep Play above the footer")!.props.onChange(false);
    expect(latest.pushPlayDown).toBe(false);
    expect(latest.respectMenuBar).toBe(false);
  });
  it("updates appearance, resets it, and clears the cache", () => {
    const change = vi.fn(), clear = vi.fn();
    const settings = { ...DEFAULT_HLTB_SETTINGS, enabled: true, appearance: { ...DEFAULT_HLTB_SETTINGS.appearance, custom: true } };
    const tree = nodes(HltbBody({ settings, settingsLoaded: true, conflict: { pluginName: null, detectionAvailable: true }, onSettingsChange: change, onClearCache: clear }));
    tree.find(node => node.props.label === "Background opacity")!.props.onChange(40);
    expect(applied(change, settings)).toEqual({ ...settings, appearance: { ...settings.appearance, barAlpha: 40 } });
    tree.find(node => node.type === "ButtonItem" && node.props.children === "Reset appearance")!.props.onClick();
    expect(applied(change, settings)).toEqual({ ...settings, appearance: { ...DEFAULT_HLTB_SETTINGS.appearance, custom: true } });
    tree.find(node => node.props.label === "Clear HLTB cache")!.props.onClick();
    expect(clear).toHaveBeenCalledOnce();
  });
  it("omits the empty trailing status field", () => {
    const tree = nodes(HltbBody({
      settings: DEFAULT_HLTB_SETTINGS, settingsLoaded: true,
      conflict: { pluginName: null, detectionAvailable: true },
      onSettingsChange: vi.fn(), onClearCache: vi.fn(),
    }));
    expect(tree.some(node => node.type === "Field")).toBe(false);
  });
  it("groups controls into top, Stats, Style, Customize, and Cache subsections in order", () => {
    const settings: HltbSettings = {
      ...DEFAULT_HLTB_SETTINGS,
      enabled: true,
      style: "clean-default",
      appearance: { ...DEFAULT_HLTB_SETTINGS.appearance, custom: true },
    };
    const tree = nodes(HltbBody({
      settings,
      settingsLoaded: true,
      conflict: { pluginName: null, detectionAvailable: true },
      onSettingsChange: vi.fn(),
      onClearCache: vi.fn(),
    }));
    const sections = tree.filter(node => node.type === "DialogControlsSection");
    expect(sections).toHaveLength(5);

    const headerOf = (section: React.ReactElement<any>) =>
      nodes(section).find(node => node.type === SettingsSectionHeader)?.props.children ?? null;
    const labelsOf = (section: React.ReactElement<any>) =>
      nodes(section)
        .filter(node => ["ToggleField", "DropdownItem", "SliderField", "ButtonItem"].includes(String(node.type)))
        .map(node => node.type === "ButtonItem" && node.props.children === "Reset appearance" ? "Reset appearance" : node.props.label);

    expect(sections.map(headerOf)).toEqual([null, "Stats", "Style", "Customize", "Cache"]);
    expect(labelsOf(sections[0])).toEqual(["Show HowLongToBeat times", "Store"]);
    expect(labelsOf(sections[1])).toEqual([
      "Toggle main stat",
      "Toggle main+ stat",
      "Toggle completionist stat",
      "Toggle \"all play styles\" stat",
      "Hide \"Details\"",
      "Use Steam button corners",
    ]);
    expect(labelsOf(sections[2])).toEqual([
      "HLTB Style",
      "Push Play button down",
      "Keep Play above the footer",
      "Background blur",
    ]);
    expect(labelsOf(sections[3])).toEqual([
      "Customize appearance",
      "Text shadow",
      "Text size",
      "Reset appearance",
    ]);
    expect(labelsOf(sections[4])).toEqual(["Clear HLTB cache"]);
  });
});
