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
    TopCapsule: "top-capsule",
    HeaderBackgroundImage: "header-bg",
    ImgContainer: "img-container",
    ImgSrc: "img-src",
    TitleSection: "title-section",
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
  DEFAULT_HERO_STAGE_METRICS,
  LogoPositionerModal,
  probeHeroStageMetrics,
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

  it("applies hero stage metrics to the stage aspect ratio, hero image, and logo inset area", () => {
    const tree = render({ heroPreviewUrl: "https://example.test/hero.jpg" });
    const stage = tree.find((node) => node.props?.className === "decky-metadata-artwork-browser__logo-stage")!;
    expect((stage.props?.style as Record<string, unknown>)?.["--dm-logo-aspect"]).toBeCloseTo(1920 / 620, 4);
    const heroImg = tree.find((node) => node.type === "img" && node.props?.src === "https://example.test/hero.jpg")!;
    expect(heroImg.props?.style).toMatchObject({
      height: "100%",
      objectFit: "cover",
      objectPosition: "50% 50%",
    });
  });
});

describe("probeHeroStageMetrics", () => {
  type FakeEl = {
    tagName: string;
    className: string;
    style: Record<string, string>;
    children: FakeEl[];
    parent: FakeEl | null;
    offsetWidth: number;
    offsetHeight: number;
    appendChild: (child: FakeEl) => FakeEl;
    remove: () => void;
    closest?: (selector: string) => FakeEl | null;
  };

  const makeFakeDoc = (
    stylesByClass: Record<string, Record<string, string>>,
    sizeByClass: Record<string, { w: number; h: number }>,
    throwOnStyle = false,
  ) => {
    const makeEl = (tag: string): FakeEl => {
      const el: FakeEl = {
        tagName: tag.toUpperCase(),
        className: "",
        style: {},
        children: [],
        parent: null,
        get offsetWidth() {
          return sizeByClass[el.className]?.w ?? 0;
        },
        get offsetHeight() {
          return sizeByClass[el.className]?.h ?? 0;
        },
        appendChild(child: FakeEl) {
          child.parent = el;
          el.children.push(child);
          return child;
        },
        remove() {
          if (!el.parent) return;
          el.parent.children = el.parent.children.filter((c) => c !== el);
          el.parent = null;
        },
      };
      return el;
    };
    const body = makeEl("body");
    const basicUi = body.appendChild(makeEl("div"));
    basicUi.className = "BasicUI GamepadMode";
    const doc = {
      body,
      createElement: (tag: string) => makeEl(tag),
      querySelector: (selector: string) => (selector === ".BasicUI" ? basicUi : null),
      defaultView: {
        innerWidth: 854,
        getComputedStyle: (el: FakeEl) => {
          if (throwOnStyle) throw new Error("style read failed");
          return {
            height: "0px",
            objectFit: "cover",
            objectPosition: "50% 50%",
            paddingTop: "0px",
            paddingRight: "0px",
            paddingBottom: "0px",
            paddingLeft: "0px",
            ...stylesByClass[el.className],
          };
        },
      },
    };
    return { doc, basicUi };
  };

  it("measures themed TopCapsule aspect ratio, taller HeaderBackgroundImage, ImgSrc alignment, and TitleSection padding", () => {
    const { doc, basicUi } = makeFakeDoc(
      {
        "img-src": { objectFit: "contain", objectPosition: "50% 0%" },
        "title-section": { paddingTop: "12px", paddingRight: "24px", paddingBottom: "16px", paddingLeft: "24px" },
      },
      {
        "top-capsule": { w: 854, h: 414 },
        "header-bg": { w: 854, h: 494 },
      },
    );

    const metrics = probeHeroStageMetrics(doc as unknown as Document);
    expect(metrics.aspectRatio).toBeCloseTo(854 / 414, 4);
    expect(metrics.heroHeightPct).toBeCloseTo((494 / 414) * 100, 2);
    expect(metrics.objectFit).toBe("contain");
    expect(metrics.objectPosition).toBe("50% 0%");
    expect(metrics.insetTopPct).toBeCloseTo((12 / 414) * 100, 2);
    expect(metrics.insetRightPct).toBeCloseTo((24 / 854) * 100, 2);
    expect(metrics.insetBottomPct).toBeCloseTo((16 / 414) * 100, 2);
    expect(metrics.insetLeftPct).toBeCloseTo((24 / 854) * 100, 2);
    // Probe node must always be removed after measurement.
    expect(basicUi.children).toHaveLength(0);
  });

  it("falls back to defaults and still removes the probe when measurement fails", () => {
    const { doc, basicUi } = makeFakeDoc({}, {}, true);
    expect(probeHeroStageMetrics(doc as unknown as Document)).toEqual(DEFAULT_HERO_STAGE_METRICS);
    expect(basicUi.children).toHaveLength(0);
  });
});
