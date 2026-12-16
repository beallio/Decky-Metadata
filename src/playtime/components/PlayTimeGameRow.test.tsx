import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as ReactModule from "react";

type TestElement = React.ReactElement<Record<string, unknown>>;

const mocks = vi.hoisted(() => ({
  hookCursor: 0,
  states: [] as unknown[],
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof ReactModule>();
  return {
    ...actual,
    useState: <T,>(initial: T | (() => T)): [T, (next: T | ((previous: T) => T)) => void] => {
      const index = mocks.hookCursor++;
      if (!(index in mocks.states)) {
        mocks.states[index] = typeof initial === "function" ? (initial as () => T)() : initial;
      }
      return [
        mocks.states[index] as T,
        (next) => {
          mocks.states[index] = typeof next === "function"
            ? (next as (previous: T) => T)(mocks.states[index] as T)
            : next;
        },
      ];
    },
  };
});

vi.mock("@decky/ui", () => ({
  Focusable: "Focusable",
}));
vi.mock("../../i18n", async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return {
    ...original,
    useT: () => (key: string, params?: Record<string, unknown>) =>
      params && "value" in params
        ? `${key}:${String(params.value)}`
        : params && "date" in params ? `${key}:${String(params.date)}` : key,
  };
});

import {
  classifyGameSource,
  PlayTimeCover,
  PlayTimeGameRow,
  resolveLandscapeCoverUrls,
} from "./PlayTimeGameRow";

afterEach(() => {
  delete (globalThis as Record<string, unknown>).appStore;
  delete (globalThis as Record<string, unknown>).appDetailsStore;
  mocks.hookCursor = 0;
  mocks.states = [];
  vi.clearAllMocks();
});

function nodes(node: React.ReactNode): TestElement[] {
  if (Array.isArray(node)) return node.flatMap(nodes);
  if (!React.isValidElement<Record<string, unknown>>(node)) return [];
  if (typeof node.type === "function") {
    return nodes((node.type as (props: Record<string, unknown>) => React.ReactNode)(node.props));
  }
  return [node, ...nodes(node.props.children as React.ReactNode)];
}

function renderGameRow(props: React.ComponentProps<typeof PlayTimeGameRow>): TestElement[] {
  mocks.hookCursor = 0;
  return nodes(PlayTimeGameRow(props));
}

describe("PlayTimeGameRow", () => {
  it("resolves custom landscape, appDetailsStore header, custom hero, Steam CDN, and resolved extra URLs without duplicates", () => {
    const overview = { appid: 1145350 };
    (globalThis as Record<string, unknown>).appStore = {
      GetAppOverviewByAppID: vi.fn((id: number) => (id === 1145350 ? overview : null)),
      GetCustomLandcapeImageURLs: vi.fn(() => ["/customimages/1145350.jpg", "/customimages/1145350.jpg"]),
      GetCustomHeroImageURLs: vi.fn(() => ["/customimages/1145350_hero.png"]),
    };
    (globalThis as Record<string, unknown>).appDetailsStore = {
      GetHeaderImages: vi.fn(() => ["/customimages/1145350.jpg", "/assets/1145350_header.jpg"]),
    };
    expect(resolveLandscapeCoverUrls("1145350", ["https://cdn.example.test/extra.jpg"])).toEqual([
      "/customimages/1145350.jpg",
      "/assets/1145350_header.jpg",
      "/customimages/1145350_hero.png",
      "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/1145350/header.jpg",
      "https://cdn.cloudflare.steamstatic.com/steam/apps/1145350/header.jpg",
      "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/1145350/capsule_616x353.jpg",
      "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/1145350/library_hero.jpg",
      "https://cdn.example.test/extra.jpg",
    ]);
  });

  it("classifies Steam vs Non-Steam games from Steam overview and numeric ID bounds", () => {
    expect(classifyGameSource("1145350")).toBe("steam");
    expect(classifyGameSource("2147483648")).toBe("nonSteam");
    expect(classifyGameSource("legacy-game-id")).toBe("nonSteam");

    (globalThis as Record<string, unknown>).appStore = {
      GetAppOverviewByAppID: vi.fn((id: number) => {
        if (id === 42) return { appid: 42, app_type: 1073741824, BIsShortcut: () => true };
        if (id === 730) return { appid: 730, app_type: 1, BIsShortcut: () => false };
        return null;
      }),
    };
    expect(classifyGameSource("42")).toBe("nonSteam");
    expect(classifyGameSource("730")).toBe("steam");
  });

  it("renders wide landscape capsule, proportional share bar, metadata, fallback tile, and calls onCoverMissing when all URLs fail", () => {
    const activate = vi.fn();
    const onCoverMissing = vi.fn();
    const props: React.ComponentProps<typeof PlayTimeGameRow> = {
      gameId: "12345",
      title: "Hades II",
      seconds: 3600,
      maxSeconds: 7200,
      totalPeriodSeconds: 14400,
      sharePeriod: "weekly",
      sessions: 4,
      lastPlayedLabel: "Dec 7, 2026",
      displayTime: { showTimeInHours: true, showSeconds: false },
      coverScale: 1,
      recent: true,
      barColor: "#1a9fff",
      focusKey: "playtime-game-12345",
      onCoverMissing,
      onActivate: activate,
    };

    const tree = renderGameRow(props);
    const focusable = tree.find((node) => node.type === "Focusable")!;
    expect(focusable.props.navKey).toBe("playtime-game-12345");
    expect(focusable.props["data-playtime-focus-key"]).toBe("playtime-game-12345");
    expect(focusable.props.noFocusRing).toBe(true);

    const coverWrap = tree.find((node) => node.type === "div" && String(node.props.className ?? "").includes("__cover-wrap"))!;
    expect(coverWrap.props.style).toMatchObject({ width: 118, height: 55 });

    // Tier 4 fallback tile renders deterministic tinted gradient + title + badge.
    const placeholder = tree.find((node) => node.type === "div" && String(node.props.className ?? "").includes("__cover-placeholder"))!;
    expect(String((placeholder.props.style as { background?: string })?.background)).toContain("linear-gradient(");
    expect(tree.some((node) => node.type === "span" && String(node.props.className ?? "").includes("__cover-placeholder-title") && node.props.children === "Hades II")).toBe(true);

    const img = tree.find((node) => node.type === "img")!;
    expect(img.props.src).toBe("https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/12345/header.jpg");

    const barFill = tree.find((node) => node.type === "div" && String(node.props.className ?? "").includes("__row-bar-fill"))!;
    expect(barFill.props.style).toMatchObject({ width: "50%", background: "#1a9fff" });

    expect(tree.some((node) => node.type === "span" && node.props.children === "playtimeScreens.recent")).toBe(true);
    expect(tree.some((node) => node.type === "span" && node.props.children === "playtimeScreens.weeklyShare:25")).toBe(true);

    (focusable.props.onActivate as () => void)();
    expect(activate).toHaveBeenCalledOnce();

    // Stepping through all 4 Steam CDN fallback URLs on image error triggers onCoverMissing at the end.
    let currentImg: TestElement | undefined = img;
    for (let step = 0; step < 4; step += 1) {
      (currentImg!.props.onError as () => void)();
      const nextTree = renderGameRow(props);
      currentImg = nextTree.find((node) => node.type === "img");
    }
    expect(currentImg).toBeUndefined();
    expect(onCoverMissing).toHaveBeenCalledWith("12345", "Hades II");

    // Supplying a backend resolvedCoverUrl renders it for deleted non-Steam shortcuts.
    const deletedShortcutTree = renderGameRow({
      ...props,
      gameId: "3430092508",
      resolvedCoverUrl: "data:image/png;base64,abc",
    });
    expect(deletedShortcutTree.find((node) => node.type === "img")?.props.src).toBe("data:image/png;base64,abc");

    // Switching games resets the fallback index.
    const otherGameTree = renderGameRow({ ...props, gameId: "99999", coverScale: 1.25 });
    const otherCover = otherGameTree.find((node) => node.type === "div" && String(node.props.className ?? "").includes("__cover-wrap"))!;
    expect(otherCover.props.style).toMatchObject({ width: 148, height: 69 });
    expect(otherGameTree.find((node) => node.type === "img")?.props.src).toBe(
      "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/99999/header.jpg",
    );
  });

  it("defaults the OK action description to game activity and accepts an override", () => {
    const props: React.ComponentProps<typeof PlayTimeGameRow> = {
      gameId: "12345",
      title: "Hades II",
      seconds: 60,
      maxSeconds: 60,
      totalPeriodSeconds: 60,
      sharePeriod: "allTime",
      sessions: 1,
      displayTime: { showTimeInHours: true, showSeconds: false },
      onActivate: () => {},
    };
    const defaultRow = renderGameRow(props).find((node) => node.type === "Focusable")!;
    expect(defaultRow.props.onOKActionDescription).toBe("playtimeScreens.gameActivityActionHint");
    const customRow = renderGameRow({ ...props, actionDescription: "Open daily report" })
      .find((node) => node.type === "Focusable")!;
    expect(customRow.props.onOKActionDescription).toBe("Open daily report");
  });

  it("reports row focus and initial focus state", () => {
    const activate = vi.fn();
    const focused = vi.fn();
    const props: React.ComponentProps<typeof PlayTimeGameRow> = {
      gameId: "12345",
      title: "Hades II",
      seconds: 5400,
      sessions: 3,
      lastPlayedLabel: "Dec 7, 2026",
      displayTime: { showTimeInHours: true, showSeconds: false },
      focusKey: "playtime-manage-12345",
      initialFocus: true,
      onFocus: focused,
      onActivate: activate,
    };
    const tree = renderGameRow(props);
    const focusable = tree.find((node) => node.type === "Focusable")!;
    expect(String(focusable.props.className)).toBe("decky-metadata-playtime-reports__game-row");
    expect(focusable.props.navKey).toBe("playtime-manage-12345");
    expect(focusable.props["data-reports-initial-focus"]).toBe("");
    (focusable.props.onFocus as () => void)();
    expect(focused).toHaveBeenCalledOnce();

    expect(tree.some((node) => String(node.props.className ?? "").includes("__row-bar"))).toBe(true);
    expect(tree.some((node) => {
      if (node.type !== "span") return false;
      const children = node.props.children;
      return children === "playtimeSetup.sessionCount:3"
        || (Array.isArray(children) && children.includes("playtimeSetup.sessionCount:3"));
    })).toBe(true);
    expect(tree.some((node) => String(node.props.className ?? "").includes("__row-duration"))).toBe(true);
    expect(tree.some((node) => String(node.props.className ?? "").includes("__row-chevron"))).toBe(true);

    (focusable.props.onActivate as () => void)();
    expect(activate).toHaveBeenCalledOnce();
  });

  it("renders PlayTimeCover without an outer sizing wrapper and only lazy-loads when asked", () => {
    mocks.hookCursor = 0;
    mocks.states = [];
    const lazyCover = nodes(PlayTimeCover({
      gameId: "1145350",
      title: "Hades II",
      coverUrls: ["https://cdn.example.test/cover.jpg"],
      lazy: true,
    }));
    const placeholder = lazyCover.find(
      (node) => node.type === "div" && String(node.props.className ?? "").includes("__cover-placeholder"),
    )!;
    expect(placeholder.props.style).not.toHaveProperty("width");
    expect(lazyCover.filter((node) => node.type === "img")).toHaveLength(1);
    expect(lazyCover.find((node) => node.type === "img")!.props.loading).toBe("lazy");

    // An empty URL list leaves the fallback tile and never renders an image.
    mocks.hookCursor = 0;
    mocks.states = [];
    const emptyCover = nodes(PlayTimeCover({ gameId: "legacy", title: "  ", coverUrls: [] }));
    expect(emptyCover.some((node) => node.type === "img")).toBe(false);
    expect(emptyCover.some((node) => node.type === "span" && node.props.children === "legacy")).toBe(true);
  });

  it("renders Steam pill-width Top banner or Angled sash inheriting Finished settings and respects the 3-way row tag setting", () => {
    const baseFinishedSettings = {
      enabled: true,
      contextMenu: true,
      home: true,
      library: true,
      focusOnly: true,
      style: "medallion" as const,
      coverPosition: "top-right" as const,
      accent: "gold" as const,
      icon: "trophy" as const,
      opacity: 80,
      customAccentColor: "#cc44ff",
      playtimeCoverStyle: "banner" as const,
      playtimeRowTag: "when_no_badge" as const,
    };
    const onMenuAction = vi.fn();

    // Banner enabled + when_no_badge -> shows cover banner (with focusOnly + custom accent + opacity) and hides inline tag.
    const bannerTree = renderGameRow({
      gameId: "snes_super_metroid",
      title: "Super Metroid",
      seconds: 3600,
      sessions: 4,
      displayTime: { showTimeInHours: true, showSeconds: false },
      finished: true,
      finishedBadgeSettings: baseFinishedSettings,
      onActivate: vi.fn(),
      onMenuAction,
      menuActionDescription: "contextMenu.unmarkFinished",
    });
    const coverBadge = bannerTree.find((node) => node.props["data-playtime-finished-style"] === "banner");
    expect(coverBadge).toBeDefined();
    expect(String(coverBadge?.props.className)).toContain("__cover-fin--focus");
    expect((coverBadge?.props.style as Record<string, string>)["--dm-pt-fin-accent"]).toBe("#cc44ff");
    expect((coverBadge?.props.style as Record<string, string>)["--dm-pt-fin-opacity"]).toBe("0.8");
    expect(bannerTree.some((node) => node.props["data-playtime-finished-tag"] === "1")).toBe(false);

    // Options (☰) menu handler wires cleanly.
    const rowFocusable = bannerTree.find((node) => node.type === "Focusable")!;
    (rowFocusable.props.onMenuButton as (e: unknown) => void)({ currentTarget: null });
    expect(onMenuAction).toHaveBeenCalledTimes(1);

    // Sash + always -> shows top-right sash AND inline tag.
    mocks.hookCursor = 0;
    mocks.states = [];
    const sashAlwaysTree = renderGameRow({
      gameId: "snes_super_metroid",
      title: "Super Metroid",
      seconds: 3600,
      sessions: 4,
      displayTime: { showTimeInHours: true, showSeconds: false },
      finished: true,
      finishedBadgeSettings: { ...baseFinishedSettings, playtimeCoverStyle: "sash", playtimeRowTag: "always" },
      onActivate: vi.fn(),
    });
    expect(sashAlwaysTree.some((node) => String(node.props.className ?? "").includes("__cover-fin-sash--top-right"))).toBe(true);
    expect(sashAlwaysTree.some((node) => node.props["data-playtime-finished-tag"] === "1")).toBe(true);

    // Cover off + when_no_badge -> hides cover badge and shows inline tag; off -> hides both.
    mocks.hookCursor = 0;
    mocks.states = [];
    const offAutoTree = renderGameRow({
      gameId: "snes_super_metroid",
      title: "Super Metroid",
      seconds: 3600,
      sessions: 4,
      displayTime: { showTimeInHours: true, showSeconds: false },
      finished: true,
      finishedBadgeSettings: { ...baseFinishedSettings, playtimeCoverStyle: "off", playtimeRowTag: "when_no_badge" },
      onActivate: vi.fn(),
    });
    expect(offAutoTree.some((node) => Boolean(node.props["data-playtime-finished-style"]))).toBe(false);
    expect(offAutoTree.some((node) => node.props["data-playtime-finished-tag"] === "1")).toBe(true);

    mocks.hookCursor = 0;
    mocks.states = [];
    const offTagOffTree = renderGameRow({
      gameId: "snes_super_metroid",
      title: "Super Metroid",
      seconds: 3600,
      sessions: 4,
      displayTime: { showTimeInHours: true, showSeconds: false },
      finished: true,
      finishedBadgeSettings: { ...baseFinishedSettings, playtimeCoverStyle: "off", playtimeRowTag: "off" },
      onActivate: vi.fn(),
    });
    expect(offTagOffTree.some((node) => node.props["data-playtime-finished-tag"] === "1")).toBe(false);
  });
});
