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
      params && "value" in params ? `${key}:${String(params.value)}` : key,
  };
});

import {
  classifyGameSource,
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
  it("resolves custom landscape, appDetailsStore header, and Steam CDN header URLs without duplicates", () => {
    const overview = { appid: 1145350 };
    (globalThis as Record<string, unknown>).appStore = {
      GetAppOverviewByAppID: vi.fn((id: number) => (id === 1145350 ? overview : null)),
      GetCustomLandcapeImageURLs: vi.fn(() => ["/customimages/1145350.jpg", "/customimages/1145350.jpg"]),
    };
    (globalThis as Record<string, unknown>).appDetailsStore = {
      GetHeaderImages: vi.fn(() => ["/customimages/1145350.jpg", "/assets/1145350_header.jpg"]),
    };
    expect(resolveLandscapeCoverUrls("1145350")).toEqual([
      "/customimages/1145350.jpg",
      "/assets/1145350_header.jpg",
      "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/1145350/header.jpg",
      "https://cdn.cloudflare.steamstatic.com/steam/apps/1145350/header.jpg",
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

  it("renders wide landscape capsule, proportional share bar, metadata, and advances fallback URLs on error", () => {
    const activate = vi.fn();
    const props: React.ComponentProps<typeof PlayTimeGameRow> = {
      gameId: "12345",
      title: "Hades II",
      seconds: 3600,
      maxSeconds: 7200,
      totalPeriodSeconds: 14400,
      sessions: 4,
      lastPlayedLabel: "Dec 7, 2026",
      displayTime: { showTimeInHours: true, showSeconds: false },
      coverScale: 1,
      recent: true,
      barColor: "#1a9fff",
      focusKey: "playtime-game-12345",
      onActivate: activate,
    };

    const tree = renderGameRow(props);
    const focusable = tree.find((node) => node.type === "Focusable")!;
    expect(focusable.props.navKey).toBe("playtime-game-12345");
    expect(focusable.props["data-playtime-focus-key"]).toBe("playtime-game-12345");
    expect(focusable.props.noFocusRing).toBe(true);

    const coverWrap = tree.find((node) => node.type === "div" && String(node.props.className ?? "").includes("__cover-wrap"))!;
    expect(coverWrap.props.style).toMatchObject({ width: 118, height: 55 });

    const img = tree.find((node) => node.type === "img")!;
    expect(img.props.src).toBe("https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/12345/header.jpg");

    const barFill = tree.find((node) => node.type === "div" && String(node.props.className ?? "").includes("__row-bar-fill"))!;
    expect(barFill.props.style).toMatchObject({ width: "50%", background: "#1a9fff" });

    expect(tree.some((node) => node.type === "span" && node.props.children === "playtimeScreens.recent")).toBe(true);
    expect(tree.some((node) => node.type === "span" && node.props.children === "playtimeScreens.periodShare:25")).toBe(true);

    (focusable.props.onActivate as () => void)();
    expect(activate).toHaveBeenCalledOnce();

    // Stepping through fallback URLs on image error.
    (img.props.onError as () => void)();
    const secondTree = renderGameRow(props);
    const secondImg = secondTree.find((node) => node.type === "img")!;
    expect(secondImg.props.src).toBe("https://cdn.cloudflare.steamstatic.com/steam/apps/12345/header.jpg");

    (secondImg.props.onError as () => void)();
    const thirdTree = renderGameRow(props);
    expect(thirdTree.some((node) => node.type === "img")).toBe(false);

    // Switching games resets the fallback index.
    const otherGameTree = renderGameRow({ ...props, gameId: "99999", coverScale: 1.25 });
    const otherCover = otherGameTree.find((node) => node.type === "div" && String(node.props.className ?? "").includes("__cover-wrap"))!;
    expect(otherCover.props.style).toMatchObject({ width: 148, height: 69 });
    expect(otherGameTree.find((node) => node.type === "img")?.props.src).toBe(
      "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/99999/header.jpg",
    );
  });
});
