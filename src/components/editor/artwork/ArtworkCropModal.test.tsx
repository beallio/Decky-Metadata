import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";

const mocks = vi.hoisted(() => ({
  fetchSteam: vi.fn(),
  sgdbFetch: vi.fn(),
  applyCropped: vi.fn(),
  getLogoPosition: vi.fn(() => ({ pinnedPosition: "BottomLeft", nWidthPct: 50, nHeightPct: 50 })),
  hltbSnapshot: vi.fn(() => ({
    effectiveEnabled: true,
    settings: { style: "clean-default", pushPlayDown: true },
  })),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

const hooks = vi.hoisted(() => ({
  stateCursor: 0,
  states: [] as unknown[],
  refCursor: 0,
  refs: [] as { current: unknown }[],
  effects: [] as (() => void)[],
}));

vi.mock("react", () => ({
  useState: (initial: unknown) => {
    const index = hooks.stateCursor++;
    if (index >= hooks.states.length) {
      hooks.states.push(typeof initial === "function" ? (initial as () => unknown)() : initial);
    }
    return [
      hooks.states[index],
      (value: unknown) => {
        hooks.states[index] =
          typeof value === "function"
            ? (value as (previous: unknown) => unknown)(hooks.states[index])
            : value;
      },
    ];
  },
  useRef: (initial: unknown) => {
    const index = hooks.refCursor++;
    if (index >= hooks.refs.length) hooks.refs.push({ current: initial });
    return hooks.refs[index];
  },
  useEffect: (effect: () => void) => {
    hooks.effects.push(effect);
  },
}));

vi.mock("@decky/ui", () => ({
  Focusable: "Focusable",
  GamepadButton: {
    BUMPER_LEFT: 5,
    BUMPER_RIGHT: 6,
    TRIGGER_LEFT: 7,
    TRIGGER_RIGHT: 8,
    DIR_UP: 9,
    DIR_DOWN: 10,
    DIR_LEFT: 11,
    DIR_RIGHT: 12,
  },
  ModalRoot: "ModalRoot",
  basicAppDetailsSectionStylerClasses: {
    PlaySection: "steam-play-section",
  },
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

vi.mock("../../../artwork/controller", () => ({
  artworkController: {
    applyCroppedAsset: mocks.applyCropped,
  },
}));

vi.mock("../../../backend", () => ({
  fetchSteamArtworkAsset: mocks.fetchSteam,
  sgdbFetchAsset: mocks.sgdbFetch,
}));

vi.mock("../../../i18n", () => ({
  useT: () => (key: string, values?: Record<string, unknown>) =>
    `${key}${values ? ` ${JSON.stringify(values)}` : ""}`,
  translateBackendError: String,
}));

vi.mock("../../../steam/customArtwork", () => ({
  getCustomLogoPosition: mocks.getLogoPosition,
}));

vi.mock("../../../toast", () => ({
  toastSuccess: mocks.toastSuccess,
  toastError: mocks.toastError,
}));

vi.mock("../../../hltb/gameView", () => ({
  useHltbSnapshot: mocks.hltbSnapshot,
}));

import type { SgdbAsset } from "../../../types";
import { ArtworkCropModal, type ArtworkCropModalProps } from "./ArtworkCropModal";

type Node = { type?: unknown; props?: Record<string, unknown> };
const nodes = (node: unknown): Node[] => {
  if (node == null || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(nodes);
  const el = node as Node;
  return [el, ...nodes(el.props?.children)];
};

const sampleSgdbAsset: SgdbAsset = {
  id: 99,
  url: "https://cdn2.steamgriddb.com/hero/99.png",
  thumb: "https://cdn2.steamgriddb.com/hero/99-thumb.png",
  width: 1920,
  height: 1080,
  mime: "image/png",
  style: "alternate",
  animated: false,
  nsfw: false,
  humor: false,
  epilepsy: false,
  notes: null,
  author: { name: "Artist", steam64: "", avatar: "" },
};

const renderModal = (props: Partial<ArtworkCropModalProps> = {}) => {
  hooks.stateCursor = 0;
  hooks.refCursor = 0;
  hooks.effects = [];
  return nodes(
    ArtworkCropModal({
      appId: 1091500,
      slot: "hero",
      source: { kind: "sgdb", asset: sampleSgdbAsset },
      logoPreviewUrl: "data:image/png;base64,LOGO",
      ...props,
    }) as ReactElement,
  );
};

const focusable = (tree: Node[]) => tree.find((node) => node.type === "Focusable")!.props!;
const invoke = (props: Record<string, unknown>, key: string, ...args: unknown[]) =>
  (props[key] as unknown as (...values: unknown[]) => unknown)(...args);
const statusChip = (tree: Node[]) =>
  tree.find(
    (node) => typeof node.props?.className === "string" && node.props.className.includes("logo-mode-chip"),
  )?.props?.children as string;

beforeEach(() => {
  hooks.stateCursor = 0;
  hooks.states = [];
  hooks.refCursor = 0;
  hooks.refs = [];
  hooks.effects = [];
  mocks.fetchSteam.mockReset();
  mocks.sgdbFetch.mockReset().mockResolvedValue({
    slot: "hero",
    base64: "RAWIMAGE",
    ext: "png",
    mime: "image/png",
    file_path: null,
    sha256: "a".repeat(64),
  });
  mocks.applyCropped.mockReset().mockResolvedValue(undefined);
  mocks.toastSuccess.mockReset();
  mocks.toastError.mockReset();
});

describe("ArtworkCropModal", () => {
  it("loads SGDB artwork, cycles edge fill modes, zooms with L1/R1, pans, and resets", async () => {
    renderModal();
    // Run the image-fetch effect (index 0)
    hooks.effects[0]();
    await Promise.resolve();
    await Promise.resolve();

    let tree = renderModal();
    expect(mocks.sgdbFetch).toHaveBeenCalledWith(1091500, "hero", sampleSgdbAsset.url);
    expect(statusChip(tree)).toContain('"zoom":100');
    expect(statusChip(tree)).toContain("editor.artwork.cropModeFill");

    // In fill mode, L1 cannot zoom below 100%
    const stopPropagation = vi.fn();
    invoke(focusable(tree), "onButtonDown", { detail: { button: 5 }, stopPropagation });
    expect(stopPropagation).toHaveBeenCalledOnce();
    tree = renderModal();
    expect(statusChip(tree)).toContain('"zoom":100');

    // X cycles to Blur mode, which renders a blurred backdrop and allows zooming out
    invoke(focusable(tree), "onSecondaryButton");
    tree = renderModal();
    expect(statusChip(tree)).toContain("editor.artwork.cropModeBlur");
    expect(
      tree.some(
        (node) =>
          typeof node.props?.className === "string" &&
          node.props.className.includes("crop-img--blur"),
      ),
    ).toBe(true);

    // L1 zooms out in Blur mode
    invoke(focusable(tree), "onButtonDown", { detail: { button: 5 }, stopPropagation });
    tree = renderModal();
    expect(statusChip(tree)).toContain('"zoom":89');

    // X cycles to Dark mode (no blurred backdrop, zoom stays < 100%)
    invoke(focusable(tree), "onSecondaryButton");
    tree = renderModal();
    expect(statusChip(tree)).toContain("editor.artwork.cropModeDark");
    expect(
      tree.some(
        (node) =>
          typeof node.props?.className === "string" &&
          node.props.className.includes("crop-img--blur"),
      ),
    ).toBe(false);

    // X cycles back to Fill mode -> automatically clamps zoom back up to 100%
    invoke(focusable(tree), "onSecondaryButton");
    tree = renderModal();
    expect(statusChip(tree)).toContain("editor.artwork.cropModeFill");
    expect(statusChip(tree)).toContain('"zoom":100');

    // R1 zooms in, D-pad pans, Menu resets back to 100%
    invoke(focusable(tree), "onButtonDown", { detail: { button: 6 }, stopPropagation });
    tree = renderModal();
    expect(statusChip(tree)).toContain('"zoom":112');
    invoke(focusable(tree), "onGamepadDirection", { detail: { button: 10 } });
    invoke(focusable(tree), "onMenuButton");
    tree = renderModal();
    expect(statusChip(tree)).toContain('"zoom":100');
  });

  it("renders the live Steam Game View overlay guides and current logo for hero crops", async () => {
    renderModal();
    hooks.effects[0]();
    await Promise.resolve();
    await Promise.resolve();

    // Populate measured hero miniature layout (state index 6: miniature)
    hooks.states[6] = {
      viewportWidth: 1280,
      capsuleHeight: 414,
      previewHeight: 494,
      playBarHeight: 80,
      stageWidth: 590,
      stageHeight: 228,
      capsuleStageHeight: 191,
      scale: 590 / 1280,
    };

    const tree = renderModal();
    expect(statusChip(tree)).toContain('"width":1920,"height":741');
    expect(tree.some((node) => node.props?.className === "steam-top-capsule")).toBe(true);
    expect(
      tree.some(
        (node) =>
          typeof node.props?.className === "string" &&
          node.props.className.includes("logo-hltb-guide"),
      ),
    ).toBe(true);
    expect(
      tree.some(
        (node) =>
          typeof node.props?.className === "string" &&
          node.props.className.includes("logo-play-guide"),
      ),
    ).toBe(true);
    expect(
      tree.some(
        (node) => node.type === "img" && node.props?.src === "data:image/png;base64,LOGO",
      ),
    ).toBe(true);
  });

  it("crops onto an offscreen canvas and applies through artworkController on A", async () => {
    const closeModal = vi.fn();
    const onApplied = vi.fn();
    const drawImage = vi.fn();
    const fillRect = vi.fn();
    const fakeCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => ({
        fillStyle: "",
        filter: "none",
        imageSmoothingEnabled: false,
        imageSmoothingQuality: "low",
        fillRect,
        drawImage,
        save: vi.fn(),
        restore: vi.fn(),
      })),
      toDataURL: vi.fn(() => "data:image/jpeg;base64,Q1JPUFBFRF9KUEc="),
    };

    renderModal({ slot: "cover", closeModal, onApplied });
    hooks.effects[0]();
    await Promise.resolve();
    await Promise.resolve();

    const tree = renderModal({ slot: "cover", closeModal, onApplied });
    // Attach fake stage ownerDocument & foreground image element refs (ref index 4 = stageRef, 7 = imageElRef)
    hooks.refs[4].current = { ownerDocument: { createElement: () => fakeCanvas } };
    hooks.refs[7].current = { naturalWidth: 1920, naturalHeight: 1080 };

    await invoke(focusable(tree), "onActivate");
    expect(fakeCanvas.width).toBe(600);
    expect(fakeCanvas.height).toBe(900);
    expect(mocks.applyCropped).toHaveBeenCalledWith(
      1091500,
      "cover",
      "Q1JPUFBFRF9KUEc=",
      "jpg",
      "image/jpeg",
    );
    expect(onApplied).toHaveBeenCalledOnce();
    expect(closeModal).toHaveBeenCalledOnce();
  });

  it("fetches Official Steam artwork when source.kind is official and surfaces fetch errors", async () => {
    mocks.fetchSteam.mockRejectedValueOnce(new Error("artwork_download_failed"));
    renderModal({ slot: "wide", source: { kind: "official", steamAppId: 1091500 } });
    hooks.effects[0]();
    await Promise.resolve();
    await Promise.resolve();

    const tree = renderModal({ slot: "wide", source: { kind: "official", steamAppId: 1091500 } });
    expect(mocks.fetchSteam).toHaveBeenCalledWith(1091500, 1091500, "wide");
    expect(
      tree.some(
        (node) =>
          typeof node.props?.className === "string" &&
          node.props.className.includes("crop-status-overlay") &&
          String(node.props?.children).includes("artwork_download_failed"),
      ),
    ).toBe(true);
  });
});
