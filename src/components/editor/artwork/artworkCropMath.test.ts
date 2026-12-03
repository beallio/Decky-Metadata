import { describe, expect, it, vi } from "vitest";
import type { SgdbAsset } from "../../../types";
import {
  canCropArtworkCard,
  clampCropTransform,
  computeBackdropCoverRect,
  computeCropOutputSize,
  computeDrawRect,
  computeSlotStageSize,
  computeZoomBounds,
  CROP_DARK_BACKGROUND,
  cropBlurPx,
  cropPreviewBlurPx,
  cycleCropFillMode,
  DEFAULT_CROP_TRANSFORM,
  isCroppableArtworkSlot,
  renderCroppedArtworkToCanvas,
  stepCropPan,
  stepCropZoom,
} from "./artworkCropMath";

const makeAsset = (animated: boolean): SgdbAsset => ({
  id: 1,
  url: "https://cdn2.steamgriddb.com/hero/1.png",
  thumb: "https://cdn2.steamgriddb.com/hero/1-thumb.png",
  width: 1920,
  height: 620,
  mime: "image/png",
  style: "alternate",
  animated,
  nsfw: false,
  humor: false,
  epilepsy: false,
  notes: null,
  author: { name: "Artist", steam64: "", avatar: "" },
});

describe("artworkCropMath", () => {
  it("allows cropping only on static cover, wide, and hero cards", () => {
    expect(isCroppableArtworkSlot("cover")).toBe(true);
    expect(isCroppableArtworkSlot("wide")).toBe(true);
    expect(isCroppableArtworkSlot("hero")).toBe(true);
    expect(isCroppableArtworkSlot("logo")).toBe(false);
    expect(isCroppableArtworkSlot("icon")).toBe(false);

    expect(canCropArtworkCard("hero", null)).toBe(true);
    expect(canCropArtworkCard("cover", makeAsset(false))).toBe(true);
    expect(canCropArtworkCard("wide", makeAsset(false))).toBe(true);
    expect(canCropArtworkCard("hero", makeAsset(true))).toBe(false);
    expect(canCropArtworkCard("logo", makeAsset(false))).toBe(false);
    expect(canCropArtworkCard("icon", makeAsset(false))).toBe(false);
  });

  it("cycles edge fill modes in Fill -> Blur -> Dark order", () => {
    expect(cycleCropFillMode("fill")).toBe("blur");
    expect(cycleCropFillMode("blur")).toBe("dark");
    expect(cycleCropFillMode("dark")).toBe("fill");
  });

  it("computes standard cover/wide output sizes and screen-matched hero dimensions", () => {
    expect(computeCropOutputSize("cover")).toEqual({ width: 600, height: 900 });
    expect(computeCropOutputSize("wide")).toEqual({ width: 920, height: 430 });
    expect(computeCropOutputSize("hero", null)).toEqual({ width: 1920, height: 620 });
    // Clean Gameview 1280x494 -> 1920x741
    expect(
      computeCropOutputSize("hero", { viewportWidth: 1280, previewHeight: 494 }),
    ).toEqual({ width: 1920, height: 741 });
  });

  it("clamps zoom to >= 1 in fill mode and allows zooming out in blur and dark modes", () => {
    const fillBounds = computeZoomBounds("fill", 1920, 1080, 1920, 620);
    const blurBounds = computeZoomBounds("blur", 1920, 1080, 1920, 620);
    const darkBounds = computeZoomBounds("dark", 1920, 1080, 1920, 620);

    expect(fillBounds.minZoom).toBe(1);
    expect(blurBounds.minZoom).toBeLessThan(1);
    expect(darkBounds.minZoom).toBe(blurBounds.minZoom);

    const clampedFill = clampCropTransform(
      { zoom: 0.5, offsetX: 0.4, offsetY: 0.4 },
      "fill",
      1920,
      620,
      1920,
      620,
    );
    expect(clampedFill).toEqual({ zoom: 1, offsetX: 0, offsetY: 0 });
  });

  it("maps zoomed-in and zoomed-out offsets accurately to draw rectangles", () => {
    // 1920x620 image inside 1920x620 frame at zoom 2.0 -> dw = 3840, maxOffsetX = 0.5
    const zoomedIn = clampCropTransform(
      { zoom: 2, offsetX: 0.5, offsetY: -0.5 },
      "fill",
      1920,
      620,
      1920,
      620,
    );
    const rectIn = computeDrawRect(zoomedIn, 1920, 620, 1920, 620);
    expect(rectIn.dx).toBeCloseTo(0);
    expect(rectIn.dy + rectIn.dh).toBeCloseTo(620);

    // Zoomed out to 0.6 in dark mode -> dw = 1152, maxOffsetX = 0.2
    const zoomedOut = clampCropTransform(
      { zoom: 0.6, offsetX: 0.9, offsetY: -0.9 },
      "dark",
      1920,
      620,
      1920,
      620,
    );
    expect(zoomedOut.offsetX).toBeCloseTo(0.2);
    expect(zoomedOut.offsetY).toBeCloseTo(-0.2);
    const rectOut = computeDrawRect(zoomedOut, 1920, 620, 1920, 620);
    expect(rectOut.dx + rectOut.dw).toBeCloseTo(1920);
    expect(rectOut.dy).toBeCloseTo(0);
  });

  it("returns null from stepCropPan and stepCropZoom when clamped at an edge", () => {
    // Exact aspect match at zoom 1 cannot pan horizontally or vertically
    expect(stepCropPan(DEFAULT_CROP_TRANSFORM, "left", "fill", 1920, 620, 1920, 620)).toBeNull();
    // Zooming out in fill mode at zoom 1 hits minZoom
    expect(stepCropZoom(DEFAULT_CROP_TRANSFORM, "out", "fill", 1920, 620, 1920, 620)).toBeNull();
    // Zooming out in blur mode succeeds
    const out = stepCropZoom(DEFAULT_CROP_TRANSFORM, "out", "blur", 1920, 620, 1920, 620);
    expect(out).not.toBeNull();
    expect(out!.zoom).toBeLessThan(1);
    // Zooming back in snaps cleanly to 1.0
    const back = stepCropZoom(out!, "in", "blur", 1920, 620, 1920, 620);
    expect(back?.zoom).toBe(1);

    // Tall 1920x1080 image in 1920x620 frame can pan vertically even at zoom 1
    const panned = stepCropPan(DEFAULT_CROP_TRANSFORM, "down", "fill", 1920, 1080, 1920, 620);
    expect(panned).not.toBeNull();
    expect(panned!.offsetY).toBeGreaterThan(0);
  });

  it("keeps the centred image pixel fixed during normal, capped-max, and capped-min zoom steps", () => {
    const centerImageX = (t: { zoom: number; offsetX: number; offsetY: number }, imgW: number, imgH: number, frameW: number, frameH: number) => {
      const rect = computeDrawRect(t, imgW, imgH, frameW, frameH);
      return ((frameW / 2 - rect.dx) / rect.dw) * imgW;
    };

    // Normal step: 2 -> 2.24 on 3840x2160 in 1920x620 hero frame
    const beforeNormal = { zoom: 2, offsetX: 0.3, offsetY: 0 };
    const afterNormal = stepCropZoom(beforeNormal, "in", "fill", 3840, 2160, 1920, 620)!;
    expect(afterNormal.zoom).toBeCloseTo(2.24, 4);
    expect(centerImageX(afterNormal, 3840, 2160, 1920, 620)).toBeCloseTo(
      centerImageX(beforeNormal, 3840, 2160, 1920, 620),
      2,
    );

    // Step hitting 4x cap: 3.9 -> 4 on 3840x2160 in 1920x620 hero frame
    const beforeCap = { zoom: 3.9, offsetX: 0.8, offsetY: 0 };
    const afterCap = stepCropZoom(beforeCap, "in", "fill", 3840, 2160, 1920, 620)!;
    expect(afterCap.zoom).toBe(4);
    expect(centerImageX(afterCap, 3840, 2160, 1920, 620)).toBeCloseTo(
      centerImageX(beforeCap, 3840, 2160, 1920, 620),
      2,
    );

    // Step hitting minZoom in Blur mode keeps centred pixel fixed
    const bounds = computeZoomBounds("blur", 1920, 620, 1920, 620);
    const beforeMin = { zoom: bounds.minZoom * 1.05, offsetX: 0.1, offsetY: 0 };
    const afterMin = stepCropZoom(beforeMin, "out", "blur", 1920, 620, 1920, 620)!;
    expect(afterMin.zoom).toBe(bounds.minZoom);
    expect(centerImageX(afterMin, 1920, 620, 1920, 620)).toBeCloseTo(
      centerImageX(beforeMin, 1920, 620, 1920, 620),
      2,
    );
  });

  it("scales preview blur proportionally to the canvas export blur", () => {
    // Cover output 600px -> canvas blur 18px; at 300px preview -> 9px
    expect(cropBlurPx(600)).toBe(18);
    expect(cropPreviewBlurPx(600, 300)).toBe(9);
    // Hero output 1920px -> canvas blur 56px; at 960px preview -> 28px
    expect(cropBlurPx(1920)).toBe(56);
    expect(cropPreviewBlurPx(1920, 960)).toBe(28);
  });

  it("computes overscanned cover rect for blurred backdrop and proportional slot stages", () => {
    const backdrop = computeBackdropCoverRect(1920, 620, 1920, 620);
    expect(backdrop.dw).toBeGreaterThan(1920);
    expect(backdrop.dh).toBeGreaterThan(620);
    expect(backdrop.dx).toBeLessThan(0);
    expect(backdrop.dy).toBeLessThan(0);

    const coverStage = computeSlotStageSize("cover", 600, 800);
    expect(coverStage.stageWidth / coverStage.stageHeight).toBeCloseTo(600 / 900, 2);
    const wideStage = computeSlotStageSize("wide", 600, 800);
    expect(wideStage.stageWidth / wideStage.stageHeight).toBeCloseTo(920 / 430, 2);
  });

  it("renders dark, blur, and fill crops onto an offscreen canvas with exact transform coordinates", () => {
    const drawImage = vi.fn();
    const fillRect = vi.fn();
    const save = vi.fn();
    const restore = vi.fn();
    const ctx = {
      fillStyle: "",
      filter: "none",
      imageSmoothingEnabled: false,
      imageSmoothingQuality: "low",
      fillRect,
      drawImage,
      save,
      restore,
    };
    const canvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => ctx),
      toDataURL: vi.fn(() => "data:image/jpeg;base64,Q1JPUFBFRCA="),
    };
    const fakeDoc = { createElement: vi.fn(() => canvas) } as unknown as Document;
    const fakeImg = {} as HTMLImageElement;

    const blurTransform = { zoom: 0.7, offsetX: 0.1, offsetY: -0.05 };
    const blurResult = renderCroppedArtworkToCanvas(
      fakeDoc,
      fakeImg,
      1920,
      1080,
      blurTransform,
      "blur",
      1920,
      741,
    );
    expect(blurResult).toEqual({
      base64: "Q1JPUFBFRCA=",
      ext: "jpg",
      mime: "image/jpeg",
    });
    expect(canvas.width).toBe(1920);
    expect(canvas.height).toBe(741);
    expect(ctx.fillStyle).toBe(CROP_DARK_BACKGROUND);
    expect(fillRect).toHaveBeenCalledWith(0, 0, 1920, 741);
    expect(save).toHaveBeenCalledTimes(1);
    expect(restore).toHaveBeenCalledTimes(1);
    expect(drawImage).toHaveBeenCalledTimes(2); // blurred backdrop + foreground
    const expectedBackdrop = computeBackdropCoverRect(1920, 1080, 1920, 741);
    const expectedBlurFg = computeDrawRect(
      clampCropTransform(blurTransform, "blur", 1920, 1080, 1920, 741),
      1920,
      1080,
      1920,
      741,
    );
    expect(drawImage).toHaveBeenNthCalledWith(
      1,
      fakeImg,
      expectedBackdrop.dx,
      expectedBackdrop.dy,
      expectedBackdrop.dw,
      expectedBackdrop.dh,
    );
    expect(drawImage).toHaveBeenNthCalledWith(
      2,
      fakeImg,
      expectedBlurFg.dx,
      expectedBlurFg.dy,
      expectedBlurFg.dw,
      expectedBlurFg.dh,
    );

    drawImage.mockClear();
    save.mockClear();
    const darkTransform = { zoom: 1.5, offsetX: -0.25, offsetY: 0.15 };
    const darkResult = renderCroppedArtworkToCanvas(
      fakeDoc,
      fakeImg,
      1920,
      1080,
      darkTransform,
      "dark",
      600,
      900,
    );
    expect(darkResult.base64).toBe("Q1JPUFBFRCA=");
    expect(save).not.toHaveBeenCalled();
    expect(drawImage).toHaveBeenCalledTimes(1); // foreground only over dark background
    const expectedDarkFg = computeDrawRect(
      clampCropTransform(darkTransform, "dark", 1920, 1080, 600, 900),
      1920,
      1080,
      600,
      900,
    );
    expect(drawImage).toHaveBeenCalledWith(
      fakeImg,
      expectedDarkFg.dx,
      expectedDarkFg.dy,
      expectedDarkFg.dw,
      expectedDarkFg.dh,
    );
  });
});
