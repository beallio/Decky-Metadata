import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({ findClassModule: vi.fn() }));
const protonDbState = vi.hoisted(() => ({
  effectiveEnabled: false,
  settings: {
    enabled: false,
    home: true,
    library: true,
    gameView: true,
    store: true,
    focusOnly: false,
    coverPosition: "bottom-left" as "bottom-left" | "top-left" | "top-right",
  },
}));

vi.mock("@decky/ui", () => ({
  afterPatch: vi.fn(),
  createModuleMapping: () => new Map(),
  findClassModule: native.findClassModule,
  findInReactTree: vi.fn(),
  Router: {},
}));
vi.mock("@decky/api", () => ({ fetchNoCors: vi.fn() }));
vi.mock("react-dom", () => ({ createPortal: vi.fn(), flushSync: (render: () => void) => render() }));
vi.mock("react-icons/fa", () => ({
  FaCheck: "FaCheck",
  FaCrown: "FaCrown",
  FaFlag: "FaFlag",
  FaMedal: "FaMedal",
  FaStar: "FaStar",
  FaTrophy: "FaTrophy",
}));
vi.mock("../i18n", async (importOriginal) => {
  const i18n = await importOriginal<Record<string, unknown> & { t: (key: string) => string }>();
  return { ...i18n, useT: () => i18n.t };
});
vi.mock("../backend", () => ({
  getMetadataIfChanged: vi.fn(async () => ({ revision: "", records: {} })),
  getAllSteamOverrides: vi.fn(async () => ({})),
  getFinishedBadgeSettings: vi.fn(),
  getPlayTimeFinishedGames: vi.fn(async () => ({})),
  setFinishedBadgeSettings: vi.fn(),
  setGameFinished: vi.fn(),
  getProtonDbBadgeSettings: vi.fn(),
  getProviderCache: vi.fn(),
  putProtonDbCache: vi.fn(),
  setProtonDbBadgeSettings: vi.fn(),
}));
vi.mock("../protondb/controller", () => ({
  protonDbBadgeController: {
    getSnapshot: () => protonDbState,
    subscribe: () => () => {},
  },
}));
vi.mock("../steam/nativeCssClasses", () => ({
  getNativeCssClass: () => undefined,
  subscribeNativeCssClasses: () => () => {},
}));

import { resetCoverClassModuleCacheForTests } from "../steam/coverOverlay";
import type { FinishedBadgeStyle } from "../types";
import {
  buildFinishedCoverSelectors,
  effectiveFinishedIcon,
  FinishedCoverBadge,
  resolveFinishedPosition,
} from "./covers";

function nodes(node: React.ReactNode): React.ReactElement<any>[] {
  if (Array.isArray(node)) return node.flatMap(nodes);
  if (!React.isValidElement<any>(node)) return [];
  return [node, ...nodes(node.props.children)];
}

beforeEach(() => {
  native.findClassModule.mockReset();
  resetCoverClassModuleCacheForTests();
  protonDbState.effectiveEnabled = false;
  protonDbState.settings.home = true;
  protonDbState.settings.library = true;
  protonDbState.settings.coverPosition = "bottom-left";
});

describe("Finished cover badges", () => {
  it("resolves classic and dynamic Steam cover selectors including floating banner lift and translucent pill", () => {
    native.findClassModule.mockReturnValueOnce(undefined).mockReturnValue({
      LibraryItemBox: "_8yMpZzQWXLQ-",
      Draggable: "E6FHi-jyiIw-",
      LibraryItemIcons: "Hlk3M-NVptM-",
      LibraryItemOverlayInnerArea: "_2lU-ntI3l8M-",
    });

    const classic = buildFinishedCoverSelectors();
    expect(classic.cover).toBe("._1pwP4eeP1zQD7PEgmsep0W");
    expect(classic.overlay).toBe("._2GRcKrPZsMSF6glMPRMZei");
    expect(classic.css).toContain("backdrop-filter:blur(10px)");
    expect(classic.css).toContain("translateZ(28px)");
    expect(classic.css).toContain(".decky-metadata-finished-banner{");
    expect(classic.css).toContain("border-radius:var(--round-radius-size,0px)");
    expect(classic.css).toContain("contain:layout style");
    expect(classic.css).toContain("contain:layout style paint");
    expect(classic.css).toContain("transition:opacity .18s cubic-bezier(0,.73,.48,1)");
    expect(classic.css).not.toContain("backdrop-filter:blur(8px)");
    expect(classic.css).not.toContain("decky-metadata-finished-offset");

    const resolved = buildFinishedCoverSelectors();
    expect(resolved.cover).toBe(".E6FHi-jyiIw-, ._1pwP4eeP1zQD7PEgmsep0W");
    expect(resolved.overlay).toBe("._2lU-ntI3l8M-, ._2GRcKrPZsMSF6glMPRMZei");
    expect(resolved.css).toContain("._8yMpZzQWXLQ-.gpfocus .decky-metadata-finished-cover--focus");
    expect(resolved.css).toContain("._8yMpZzQWXLQ-.gpfocus ~ .decky-metadata-finished-banner-host");
  });

  it("falls back to the opposite top corner if legacy saved settings collide with ProtonDB", () => {
    protonDbState.effectiveEnabled = true;
    protonDbState.settings.coverPosition = "top-left";

    expect(resolveFinishedPosition({ style: "medallion", coverPosition: "top-left" }, "home")).toBe("top-right");
    expect(resolveFinishedPosition({ style: "sash", coverPosition: "top-left" }, "home")).toBe("top-right");
    expect(resolveFinishedPosition({ style: "banner", coverPosition: "top-left" }, "home")).toBe("top-left");
    expect(resolveFinishedPosition({ style: "medallion", coverPosition: "top-right" }, "home")).toBe("top-right");
  });

  it("prevents icon=none on medallion while allowing icon=none on banner, pill, and bookmark", () => {
    expect(effectiveFinishedIcon("medallion", "none")).toBe("check");
    expect(effectiveFinishedIcon("banner", "none")).toBe("none");
    expect(effectiveFinishedIcon("pill", "none")).toBe("none");
    expect(effectiveFinishedIcon("bookmark", "none")).toBe("none");
  });

  it("renders all 5 styles with custom accent color, opacity, and icon choices", () => {
    const Badge = (FinishedCoverBadge as unknown as { type: (props: any) => React.ReactElement | null }).type;
    expect(
      Badge({
        appId: 100,
        finished: false,
        style: "medallion",
        position: "top-left",
        accent: "green",
        icon: "check",
        focusOnly: false,
      }),
    ).toBeNull();

    const styles: FinishedBadgeStyle[] = ["medallion", "banner", "sash", "pill", "bookmark"];
    for (const style of styles) {
      const rendered = Badge({
        appId: 100,
        finished: true,
        style,
        position: "top-right",
        accent: "gold",
        customAccentColor: "#cc44ff",
        icon: style === "pill" ? "none" : "crown",
        opacity: 75,
        focusOnly: true,
      });
      expect(rendered).not.toBeNull();
      const tree = nodes(rendered);
      expect(tree[0].props["data-finished-style"]).toBe(style);
      expect(tree[0].props["data-finished-position"]).toBe(style === "banner" ? "top-center" : "top-right");
      expect(tree[0].props["data-finished-accent"]).toBe("#cc44ff");
      expect(tree[0].props.style["--dm-fin-opacity"]).toBe("0.75");
      expect(tree[0].props.className).toContain("decky-metadata-finished-cover--focus");
      if (style === "pill") {
        expect(tree.some((n) => String(n.props.className).includes("decky-metadata-finished-pill--no-icon"))).toBe(true);
      }
      if (style === "medallion") {
        expect(tree.some((n) => n.type === "FaCrown")).toBe(true);
      }
    }
  });
});
