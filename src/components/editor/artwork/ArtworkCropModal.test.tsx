import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";

const mocks = vi.hoisted(() => ({
  fetchSteam: vi.fn(),
  sgdbFetch: vi.fn(),
  applyCropped: vi.fn(),
  getSnapshot: vi.fn(() => ({ busy: false })),
  getLogoPosition: vi.fn(() => ({ pinnedPosition: "BottomLeft", nWidthPct: 50, nHeightPct: 50 })),
  hltbSnapshot: vi.fn(() => ({
    effectiveEnabled: true,
    settings: { style: "clean-default", pushPlayDown: true },
  })),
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
    getSnapshot: mocks.getSnapshot,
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
  toastError: mocks.toastError,
  toastSuccess: vi.fn(),
}));

vi.mock("../../../hltb/gameView", () => ({
  useHltbSnapshot: mocks.hltbSnapshot,
}));

import type { SgdbAsset } from "../../../types";
import { computeDrawRect, cropPreviewBlurPx } from "./artworkCropMath";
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

let imageMode: "ok" | "error" = "ok";
let imageSize = { width: 1920, height: 1080 };
const originalImage = globalThis.Image;

class FakeImage {
  naturalWidth = 0;
  naturalHeight = 0;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  set src(_value: string) {
    if (imageMode === "error") {
      this.onerror?.();
      return;
    }
    this.naturalWidth = imageSize.width;
    this.naturalHeight = imageSize.height;
    this.onload?.();
  }
}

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

const flush = async () => {
  for (let i = 0; i < 4; i += 1) await Promise.resolve();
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
  imageMode = "ok";
  imageSize = { width: 1920, height: 1080 };
  (globalThis as unknown as { Image: typeof FakeImage }).Image = FakeImage;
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
  mocks.getSnapshot.mockReset().mockReturnValue({ busy: false });
  mocks.toastError.mockReset();
});

afterEach(() => {
  if (originalImage === undefined) {
    delete (globalThis as unknown as { Image?: unknown }).Image;
  } else {
    globalThis.Image = originalImage;
  }
});

describe("ArtworkCropModal", () => {
  it("decodes SGDB artwork via Image, cycles edge fill modes with scaled blur, zooms, pans, and resets", async () => {
    renderModal();
    // Run the image-fetch effect (index 1, after useGameViewMiniature's effect at index 0)
    hooks.effects[1]();
    await Promise.resolve();
    await Promise.resolve();

    let tree = renderModal();
    expect(mocks.sgdbFetch).toHaveBeenCalledWith(1091500, "hero", sampleSgdbAsset.url);
    expect(statusChip(tree)).toContain('"zoom":100');
    expect(statusChip(tree)).toContain("editor.artwork.cropModeFill");

    // In fill mode, L1 cannot zoom below 100% and consumes the button event
    const stopPropagation = vi.fn();
    const preventDefault = vi.fn();
    invoke(focusable(tree), "onButtonDown", {
      detail: { button: 5 },
      stopPropagation,
      preventDefault,
    });
    expect(stopPropagation).toHaveBeenCalledOnce();
    expect(preventDefault).toHaveBeenCalledOnce();
    tree = renderModal();
    expect(statusChip(tree)).toContain('"zoom":100');

    // X cycles to Blur mode; uses actual stage clientWidth before fixed fallback
    hooks.refs[4].current = { clientWidth: 610 };
    invoke(focusable(tree), "onSecondaryButton");
    tree = renderModal();
    expect(statusChip(tree)).toContain("editor.artwork.cropModeBlur");
    const blurImg = tree.find(
      (node) =>
        typeof node.props?.className === "string" &&
        node.props.className.includes("crop-img--blur"),
    );
    expect(blurImg).toBeDefined();
    expect((blurImg?.props?.style as { filter?: string })?.filter).toContain(
      `blur(${cropPreviewBlurPx(1920, 610)}px)`,
    );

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
    hooks.effects[1]();
    await Promise.resolve();
    await Promise.resolve();

    // State index 7: useGameViewMiniature's miniature state
    hooks.states[7] = {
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

  it("waits for foreground image decode and exports chosen pan/zoom coordinates on A", async () => {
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
    hooks.effects[1]();
    await Promise.resolve();
    await Promise.resolve();

    let tree = renderModal({ slot: "cover", closeModal, onApplied });
    // Zoom in once (1.12) and pan right once (+0.04) before applying
    invoke(focusable(tree), "onButtonDown", { detail: { button: 6 } });
    invoke(focusable(tree), "onGamepadDirection", { detail: { button: 12 } });
    tree = renderModal({ slot: "cover", closeModal, onApplied });

    let resolveDecode!: () => void;
    const decode = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveDecode = resolve;
        }),
    );
    const fakeImgEl = { naturalWidth: 1920, naturalHeight: 1080, decode };
    // Attach fake stage ownerDocument & foreground image element refs (ref index 4 = stageRef, 7 = imageElRef)
    hooks.refs[4].current = { ownerDocument: { createElement: () => fakeCanvas } };
    hooks.refs[7].current = fakeImgEl;

    invoke(focusable(tree), "onActivate");
    expect(decode).toHaveBeenCalledOnce();
    expect(drawImage).not.toHaveBeenCalled();

    resolveDecode();
    await flush();

    const expectedRect = computeDrawRect({ zoom: 1.12, offsetX: 0.04, offsetY: 0 }, 1920, 1080, 600, 900);
    expect(fakeCanvas.width).toBe(600);
    expect(fakeCanvas.height).toBe(900);
    expect(drawImage).toHaveBeenCalledWith(
      fakeImgEl,
      expectedRect.dx,
      expectedRect.dy,
      expectedRect.dw,
      expectedRect.dh,
    );
    expect(mocks.applyCropped).toHaveBeenCalledWith(1091500, "cover", "Q1JPUFBFRF9KUEc=", "jpg");
    expect(onApplied).toHaveBeenCalledOnce();
    expect(closeModal).toHaveBeenCalledOnce();
  });

  it("blocks apply while a bulk run is busy, handles decode/save errors, and allows retry", async () => {
    const closeModal = vi.fn();
    const onApplied = vi.fn();
    const drawImage = vi.fn();
    const fakeCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => ({
        fillStyle: "",
        filter: "none",
        imageSmoothingEnabled: false,
        imageSmoothingQuality: "low",
        fillRect: vi.fn(),
        drawImage,
        save: vi.fn(),
        restore: vi.fn(),
      })),
      toDataURL: vi.fn(() => "data:image/jpeg;base64,Q1JPUFBFRF9KUEc="),
    };

    renderModal({ slot: "cover", closeModal, onApplied });
    hooks.effects[1]();
    await flush();
    const tree = renderModal({ slot: "cover", closeModal, onApplied });
    hooks.refs[4].current = { ownerDocument: { createElement: () => fakeCanvas } };

    // 1. Active bulk run in artworkController must block apply
    mocks.getSnapshot.mockReturnValue({ busy: true });
    hooks.refs[7].current = {
      naturalWidth: 1920,
      naturalHeight: 1080,
      decode: vi.fn().mockResolvedValue(undefined),
    };
    invoke(focusable(tree), "onActivate");
    await flush();
    expect(drawImage).not.toHaveBeenCalled();
    expect(mocks.applyCropped).not.toHaveBeenCalled();

    // 2. Rejected foreground decode reports toastError without saving or closing
    mocks.getSnapshot.mockReturnValue({ busy: false });
    hooks.refs[7].current = {
      naturalWidth: 1920,
      naturalHeight: 1080,
      decode: vi.fn().mockRejectedValue(new Error("decode failed")),
    };
    invoke(focusable(tree), "onActivate");
    await flush();
    expect(mocks.toastError).toHaveBeenCalledWith(
      "artwork.toast.failedTitle",
      "Error: editor.artwork.cropLoadFailed",
    );
    expect(mocks.applyCropped).not.toHaveBeenCalled();
    expect(closeModal).not.toHaveBeenCalled();

    // 3. Rejected applyCroppedAsset shows toastError, stays open, and releases busy lock for retry
    mocks.toastError.mockClear();
    hooks.refs[7].current = {
      naturalWidth: 1920,
      naturalHeight: 1080,
      decode: vi.fn().mockResolvedValue(undefined),
    };
    mocks.applyCropped.mockRejectedValueOnce(new Error("artwork_apply_failed"));
    invoke(focusable(tree), "onActivate");
    await flush();
    expect(mocks.toastError).toHaveBeenCalledWith(
      "artwork.toast.failedTitle",
      "Error: artwork_apply_failed",
    );
    expect(onApplied).not.toHaveBeenCalled();
    expect(closeModal).not.toHaveBeenCalled();

    // Retry succeeds and closes the modal
    mocks.applyCropped.mockResolvedValueOnce(undefined);
    invoke(focusable(tree), "onActivate");
    await flush();
    expect(mocks.applyCropped).toHaveBeenCalledTimes(2);
    expect(onApplied).toHaveBeenCalledOnce();
    expect(closeModal).toHaveBeenCalledOnce();
  });

  it("surfaces both backend download errors and Image decode errors", async () => {
    mocks.fetchSteam.mockRejectedValueOnce(new Error("artwork_download_failed"));
    renderModal({ slot: "wide", source: { kind: "official", steamAppId: 1091500 } });
    hooks.effects[1]();
    await Promise.resolve();
    await Promise.resolve();

    let tree = renderModal({ slot: "wide", source: { kind: "official", steamAppId: 1091500 } });
    expect(mocks.fetchSteam).toHaveBeenCalledWith(1091500, 1091500, "wide");
    expect(
      tree.some(
        (node) =>
          typeof node.props?.className === "string" &&
          node.props.className.includes("crop-status-overlay") &&
          String(node.props?.children).includes("artwork_download_failed"),
      ),
    ).toBe(true);

    // Also verify Image.onerror shows cropLoadFailed
    hooks.stateCursor = 0;
    hooks.states = [];
    hooks.refCursor = 0;
    hooks.refs = [];
    imageMode = "error";
    renderModal({ slot: "hero" });
    hooks.effects[1]();
    await Promise.resolve();
    await Promise.resolve();
    tree = renderModal({ slot: "hero" });
    expect(
      tree.some(
        (node) =>
          typeof node.props?.className === "string" &&
          node.props.className.includes("crop-status-overlay") &&
          String(node.props?.children).includes("editor.artwork.cropLoadFailed"),
      ),
    ).toBe(true);
  });
});
