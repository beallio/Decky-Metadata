import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";

const mocks = vi.hoisted(() => ({
  clear: vi.fn(),
  get: vi.fn(() => ({ pinnedPosition: "BottomLeft", nWidthPct: 50, nHeightPct: 50 })),
  save: vi.fn(),
}));
const hooks = vi.hoisted(() => ({
  stateCursor: 0,
  states: [] as unknown[],
  refCursor: 0,
  refs: [] as { current: unknown }[],
}));

vi.mock("react", () => ({
  useState: (initial: unknown) => {
    const index = hooks.stateCursor++;
    if (index >= hooks.states.length) hooks.states.push(typeof initial === "function" ? (initial as () => unknown)() : initial);
    return [hooks.states[index], (value: unknown) => {
      hooks.states[index] = typeof value === "function" ? (value as (previous: unknown) => unknown)(hooks.states[index]) : value;
    }];
  },
  useRef: (initial: unknown) => {
    const index = hooks.refCursor++;
    if (index >= hooks.refs.length) hooks.refs.push({ current: initial });
    return hooks.refs[index];
  },
  useEffect: () => undefined,
}));
vi.mock("@decky/ui", () => ({
  Focusable: "Focusable",
  GamepadButton: { DIR_UP: 9, DIR_DOWN: 10, DIR_LEFT: 11, DIR_RIGHT: 12 },
  ModalRoot: "ModalRoot",
  appDetailsHeaderClasses: {
    TopCapsule: "steam-top-capsule",
    HeaderBackgroundImage: "steam-header-bg",
    ImgContainer: "steam-img-container",
    ImgSrc: "steam-img-src",
    TopGradient: "steam-top-gradient",
    BoxSizerContainer: "steam-box-sizer-container",
    BoxSizerValidRegion: "steam-box-sizer-region",
    BoxSizer: "steam-box-sizer",
    TitleImageContainer: "steam-title-image-container",
    TitleLogo: "steam-title-logo",
    Loaded: "steam-loaded",
    UpperLeft: "steam-upper-left",
    UpperCenter: "steam-upper-center",
    CenterCenter: "steam-center-center",
    BottomLeft: "steam-bottom-left",
    BottomCenter: "steam-bottom-center",
  },
}));
vi.mock("../../../i18n", () => ({
  useT: () => (key: string, values?: Record<string, unknown>) => `${key}${values ? ` ${JSON.stringify(values)}` : ""}`,
  translateBackendError: String,
}));
vi.mock("../../../steam/customArtwork", () => ({
  STEAM_LOGO_ANCHORS: ["UpperLeft", "UpperCenter", "CenterCenter", "BottomLeft", "BottomCenter"],
  clearCustomLogoPosition: mocks.clear,
  getCustomLogoPosition: mocks.get,
  saveCustomLogoPosition: mocks.save,
}));
vi.mock("../../../toast", () => ({ toastError: vi.fn(), toastSuccess: vi.fn() }));

import {
  computeLogoMiniatureLayout,
  LogoPositionerModal,
  logoPreviewBoxStyle,
} from "./LogoPositionerModal";

type Node = { type?: unknown; props?: Record<string, unknown> };
const nodes = (node: unknown): Node[] => {
  if (node == null || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(nodes);
  const el = node as Node;
  return [el, ...nodes(el.props?.children)];
};
const render = (props: Record<string, unknown> = {}) => {
  hooks.stateCursor = 0;
  hooks.refCursor = 0;
  return nodes(LogoPositionerModal({ appId: 7, heroPreviewUrl: null, logoPreviewUrl: null, ...props }) as ReactElement);
};
const focusable = (tree: Node[]) => tree.find((node) => node.type === "Focusable")!.props!;
const invoke = (props: Record<string, unknown>, key: string, ...args: unknown[]) =>
  (props[key] as unknown as (...values: unknown[]) => unknown)(...args);
const direction = (props: Record<string, unknown>, button: number) => invoke(props, "onGamepadDirection", { detail: { button } });
const chip = (tree: Node[]) => tree.find((node) => typeof node.props?.className === "string" && node.props.className.includes("logo-mode-chip"))?.props?.children as string;

beforeEach(() => {
  hooks.stateCursor = 0;
  hooks.states = [];
  hooks.refCursor = 0;
  hooks.refs = [];
  mocks.get.mockReturnValue({ pinnedPosition: "BottomLeft", nWidthPct: 50, nHeightPct: 50 });
  mocks.save.mockReset().mockResolvedValue(undefined);
  mocks.clear.mockReset().mockResolvedValue(undefined);
});

describe("LogoPositionerModal", () => {
  it("moves up from BottomLeft and updates the chip and active dot", () => {
    direction(focusable(render()), 9);
    const tree = render();
    expect(chip(tree)).toContain("logoAnchorUpperLeft");
    expect(tree.find((node) => node.props?.["data-anchor"] === "UpperLeft")?.props?.className).toContain("--active");
  });

  it("applies rapid directions to the latest position", () => {
    const props = focusable(render());
    direction(props, 9);
    direction(props, 12);
    const tree = render();
    expect(tree.find((node) => node.props?.["data-anchor"] === "UpperCenter")?.props?.className).toContain("--active");
  });

  it("toggles resize mode and changes width", () => {
    invoke(focusable(render()), "onSecondaryButton");
    direction(focusable(render()), 12);
    expect(focusable(render()).onSecondaryActionDescription).toBe("editor.artwork.logoModeMove");
    expect(chip(render())).toContain('"width":55');
  });

  it("saves the current position and closes", async () => {
    const onSaved = vi.fn();
    const closeModal = vi.fn();
    direction(focusable(render({ onSaved, closeModal })), 9);
    await invoke(focusable(render({ onSaved, closeModal })), "onActivate");
    expect(mocks.save).toHaveBeenCalledWith(7, { pinnedPosition: "UpperLeft", nWidthPct: 50, nHeightPct: 50 });
    expect(onSaved).toHaveBeenCalledOnce();
    expect(closeModal).toHaveBeenCalledOnce();
  });

  it("ignores a second save while the first is pending", async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    mocks.save.mockReturnValue(promise);
    const props = focusable(render());
    const first = invoke(props, "onActivate");
    await invoke(props, "onActivate");
    expect(mocks.save).toHaveBeenCalledOnce();
    resolve();
    await first;
  });

  it("cancels without saving", () => {
    const closeModal = vi.fn();
    invoke(focusable(render({ closeModal })), "onCancelButton");
    expect(closeModal).toHaveBeenCalledOnce();
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("resets through the Steam API", async () => {
    await invoke(focusable(render()), "onMenuButton");
    expect(mocks.clear).toHaveBeenCalledWith(7);
  });

  it("moves to a clicked guide dot", () => {
    const dot = render().find((node) => node.props?.["data-anchor"] === "UpperCenter")!;
    invoke(dot.props!, "onClick");
    expect(render().find((node) => node.props?.["data-anchor"] === "UpperCenter")?.props?.className).toContain("--active");
  });

  it("renders a scaled miniature using Steam's real TopCapsule and BoxSizer classes", () => {
    const tree = render({
      heroPreviewUrl: "https://example.invalid/hero.jpg",
      logoPreviewUrl: "https://example.invalid/logo.png",
    });
    expect(tree.some((node) => node.props?.className === "steam-top-capsule")).toBe(true);
    expect(tree.some((node) => node.props?.className === "steam-header-bg")).toBe(true);
    expect(tree.some((node) => node.props?.className === "steam-img-src" && node.props?.src === "https://example.invalid/hero.jpg")).toBe(true);
    expect(tree.some((node) => node.props?.className === "steam-box-sizer-container")).toBe(true);
    expect(tree.some((node) => node.props?.className === "steam-top-gradient")).toBe(true);
    const boxSizer = tree.find((node) => typeof node.props?.className === "string" && node.props.className.includes("steam-box-sizer "));
    expect(boxSizer?.props?.className).toContain("steam-bottom-left");
    expect(boxSizer?.props?.style).toMatchObject({ top: "auto", bottom: 0, left: 0, padding: 0 });
    expect(tree.some((node) => node.props?.className === "steam-title-logo steam-loaded" && node.props?.src === "https://example.invalid/logo.png")).toBe(true);
  });

  it("computes uniform miniature scale capped to modal width and 52% viewport height", () => {
    // Stock SteamOS (854x534 viewport, 251px TopCapsule, 610px modal width): width-limited.
    const stock = computeLogoMiniatureLayout(854, 534, 610, 251);
    expect(stock).not.toBeNull();
    expect(stock!.stageWidth).toBe(610);
    expect(stock!.stageHeight).toBe(179);
    expect(stock!.scale).toBeCloseTo(610 / 854, 4);

    // Clean Gameview (854x534 viewport, 414px TopCapsule, 610px modal width): height-limited at 52% vh (278px).
    const cgv = computeLogoMiniatureLayout(854, 534, 610, 414);
    expect(cgv).not.toBeNull();
    expect(cgv!.stageHeight).toBe(278);
    expect(cgv!.stageWidth).toBe(573);
    expect(cgv!.scale).toBeCloseTo(278 / 414, 4);

    // Invalid or zero measurements return null so the modal falls back to the 1920/620 stage.
    expect(computeLogoMiniatureLayout(854, 534, 610, 0)).toBeNull();
    expect(computeLogoMiniatureLayout(854, 534, 0, 251)).toBeNull();
    expect(computeLogoMiniatureLayout(854, 534, 610, 50)).toBeNull();

    // Bottom anchors explicitly clear Steam BoxSizer's default top: 20%.
    expect(logoPreviewBoxStyle({ pinnedPosition: "BottomLeft", nWidthPct: 40, nHeightPct: 30 }, true)).toMatchObject({
      top: "auto",
      bottom: 0,
      left: 0,
      padding: 0,
    });
  });
});
