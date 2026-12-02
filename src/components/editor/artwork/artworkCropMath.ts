import type { ArtworkSlot, SgdbAsset } from "../../../types";
import type { LogoMiniatureLayout } from "./LogoPositionerModal";

export type CroppableArtworkSlot = "cover" | "wide" | "hero";
export type CropFillMode = "fill" | "blur" | "dark";
export type CropDirection = "up" | "down" | "left" | "right";

export type CropTransform = {
  zoom: number;
  offsetX: number;
  offsetY: number;
};

export type CropRect = {
  dx: number;
  dy: number;
  dw: number;
  dh: number;
};

export type CropOutputSize = {
  width: number;
  height: number;
};

export const DEFAULT_CROP_TRANSFORM: CropTransform = {
  zoom: 1,
  offsetX: 0,
  offsetY: 0,
};

export const CROP_FILL_MODES: readonly CropFillMode[] = ["fill", "blur", "dark"];
export const CROP_DARK_BACKGROUND = "#0e141b";
export const MAX_CROP_ZOOM = 4;
const MIN_OUTER_ZOOM = 0.2;
const ZOOM_STEP_FACTOR = 1.12;
const DEFAULT_PAN_STEP = 0.04;
const EPSILON = 1e-6;

export function isCroppableArtworkSlot(slot: ArtworkSlot): slot is CroppableArtworkSlot {
  return slot === "cover" || slot === "wide" || slot === "hero";
}

export function canCropArtworkCard(slot: ArtworkSlot, asset: SgdbAsset | null): boolean {
  return isCroppableArtworkSlot(slot) && !asset?.animated;
}

export function cycleCropFillMode(mode: CropFillMode): CropFillMode {
  const index = CROP_FILL_MODES.indexOf(mode);
  return CROP_FILL_MODES[(index + 1) % CROP_FILL_MODES.length];
}

export function computeCropOutputSize(
  slot: CroppableArtworkSlot,
  miniature?: Pick<LogoMiniatureLayout, "viewportWidth" | "previewHeight"> | null,
): CropOutputSize {
  if (slot === "cover") return { width: 600, height: 900 };
  if (slot === "wide") return { width: 920, height: 430 };
  if (
    miniature &&
    Number.isFinite(miniature.viewportWidth) &&
    Number.isFinite(miniature.previewHeight) &&
    miniature.viewportWidth > 0 &&
    miniature.previewHeight > 0
  ) {
    const height = Math.round((1920 * miniature.previewHeight) / miniature.viewportWidth);
    return { width: 1920, height: Math.max(320, Math.min(1440, height)) };
  }
  return { width: 1920, height: 620 };
}

export function computeZoomBounds(
  fillMode: CropFillMode,
  imgWidth: number,
  imgHeight: number,
  frameWidth: number,
  frameHeight: number,
): { minZoom: number; maxZoom: number; containZoom: number } {
  if (
    !Number.isFinite(imgWidth) ||
    !Number.isFinite(imgHeight) ||
    !Number.isFinite(frameWidth) ||
    !Number.isFinite(frameHeight) ||
    imgWidth <= 0 ||
    imgHeight <= 0 ||
    frameWidth <= 0 ||
    frameHeight <= 0
  ) {
    return { minZoom: 1, maxZoom: MAX_CROP_ZOOM, containZoom: 1 };
  }
  const coverScale = Math.max(frameWidth / imgWidth, frameHeight / imgHeight);
  const containScale = Math.min(frameWidth / imgWidth, frameHeight / imgHeight);
  const containZoom = Math.min(1, containScale / coverScale);
  const minZoom =
    fillMode === "fill"
      ? 1
      : Math.max(MIN_OUTER_ZOOM, Math.min(1, Number((containZoom * 0.5).toFixed(4))));
  return { minZoom, maxZoom: MAX_CROP_ZOOM, containZoom };
}

export function clampCropTransform(
  transform: CropTransform,
  fillMode: CropFillMode,
  imgWidth: number,
  imgHeight: number,
  frameWidth: number,
  frameHeight: number,
): CropTransform {
  if (
    !Number.isFinite(imgWidth) ||
    !Number.isFinite(imgHeight) ||
    !Number.isFinite(frameWidth) ||
    !Number.isFinite(frameHeight) ||
    imgWidth <= 0 ||
    imgHeight <= 0 ||
    frameWidth <= 0 ||
    frameHeight <= 0
  ) {
    return { ...DEFAULT_CROP_TRANSFORM };
  }
  const { minZoom, maxZoom } = computeZoomBounds(
    fillMode,
    imgWidth,
    imgHeight,
    frameWidth,
    frameHeight,
  );
  const rawZoom = Number.isFinite(transform.zoom) ? transform.zoom : 1;
  const zoom = Math.min(maxZoom, Math.max(minZoom, rawZoom));
  const coverScale = Math.max(frameWidth / imgWidth, frameHeight / imgHeight);
  const normW = (imgWidth * coverScale * zoom) / frameWidth;
  const normH = (imgHeight * coverScale * zoom) / frameHeight;
  const maxOffsetX = Math.abs(normW - 1) / 2;
  const maxOffsetY = Math.abs(normH - 1) / 2;
  const rawX = Number.isFinite(transform.offsetX) ? transform.offsetX : 0;
  const rawY = Number.isFinite(transform.offsetY) ? transform.offsetY : 0;
  const offsetX = Math.min(maxOffsetX, Math.max(-maxOffsetX, rawX));
  const offsetY = Math.min(maxOffsetY, Math.max(-maxOffsetY, rawY));
  return { zoom, offsetX, offsetY };
}

export function computeDrawRect(
  transform: CropTransform,
  imgWidth: number,
  imgHeight: number,
  targetWidth: number,
  targetHeight: number,
): CropRect {
  if (
    !Number.isFinite(imgWidth) ||
    !Number.isFinite(imgHeight) ||
    !Number.isFinite(targetWidth) ||
    !Number.isFinite(targetHeight) ||
    imgWidth <= 0 ||
    imgHeight <= 0 ||
    targetWidth <= 0 ||
    targetHeight <= 0
  ) {
    return { dx: 0, dy: 0, dw: Math.max(0, targetWidth), dh: Math.max(0, targetHeight) };
  }
  const coverScale = Math.max(targetWidth / imgWidth, targetHeight / imgHeight);
  const dw = imgWidth * coverScale * transform.zoom;
  const dh = imgHeight * coverScale * transform.zoom;
  const dx = (targetWidth - dw) / 2 + transform.offsetX * targetWidth;
  const dy = (targetHeight - dh) / 2 + transform.offsetY * targetHeight;
  return { dx, dy, dw, dh };
}

export function computeBackdropCoverRect(
  imgWidth: number,
  imgHeight: number,
  targetWidth: number,
  targetHeight: number,
  overscan = 1.12,
): CropRect {
  if (
    !Number.isFinite(imgWidth) ||
    !Number.isFinite(imgHeight) ||
    !Number.isFinite(targetWidth) ||
    !Number.isFinite(targetHeight) ||
    imgWidth <= 0 ||
    imgHeight <= 0 ||
    targetWidth <= 0 ||
    targetHeight <= 0
  ) {
    return { dx: 0, dy: 0, dw: Math.max(0, targetWidth), dh: Math.max(0, targetHeight) };
  }
  const scale = Math.max(targetWidth / imgWidth, targetHeight / imgHeight) * overscan;
  const dw = imgWidth * scale;
  const dh = imgHeight * scale;
  return {
    dx: (targetWidth - dw) / 2,
    dy: (targetHeight - dh) / 2,
    dw,
    dh,
  };
}

export function stepCropPan(
  transform: CropTransform,
  direction: CropDirection,
  fillMode: CropFillMode,
  imgWidth: number,
  imgHeight: number,
  frameWidth: number,
  frameHeight: number,
  step = DEFAULT_PAN_STEP,
): CropTransform | null {
  const candidate: CropTransform = {
    ...transform,
    offsetX:
      transform.offsetX + (direction === "right" ? step : direction === "left" ? -step : 0),
    offsetY:
      transform.offsetY + (direction === "down" ? step : direction === "up" ? -step : 0),
  };
  const clamped = clampCropTransform(
    candidate,
    fillMode,
    imgWidth,
    imgHeight,
    frameWidth,
    frameHeight,
  );
  if (
    Math.abs(clamped.offsetX - transform.offsetX) < EPSILON &&
    Math.abs(clamped.offsetY - transform.offsetY) < EPSILON
  ) {
    return null;
  }
  return clamped;
}

export function stepCropZoom(
  transform: CropTransform,
  direction: "in" | "out",
  fillMode: CropFillMode,
  imgWidth: number,
  imgHeight: number,
  frameWidth: number,
  frameHeight: number,
): CropTransform | null {
  const factor = direction === "in" ? ZOOM_STEP_FACTOR : 1 / ZOOM_STEP_FACTOR;
  let nextZoom = Number((transform.zoom * factor).toFixed(4));
  // Snap cleanly to 1.0 (exact cover fit) when crossing it from either direction.
  if (
    (transform.zoom < 1 && nextZoom > 1) ||
    (transform.zoom > 1 && nextZoom < 1) ||
    Math.abs(nextZoom - 1) < 0.025
  ) {
    nextZoom = 1;
  }
  const clamped = clampCropTransform(
    { ...transform, zoom: nextZoom },
    fillMode,
    imgWidth,
    imgHeight,
    frameWidth,
    frameHeight,
  );
  if (Math.abs(clamped.zoom - transform.zoom) < EPSILON) {
    return null;
  }
  return clamped;
}

export function computeSlotStageSize(
  slot: Exclude<CroppableArtworkSlot, "hero">,
  availableWidth: number,
  viewportHeight: number,
): { stageWidth: number; stageHeight: number } {
  const output = computeCropOutputSize(slot);
  const aspect = output.width / output.height;
  const maxWidth = Math.max(160, Math.min(availableWidth || 640, 680));
  const maxHeight = Math.max(180, Math.round((viewportHeight || 800) * 0.56));
  const widthFromHeight = maxHeight * aspect;
  if (widthFromHeight <= maxWidth) {
    return {
      stageWidth: Math.round(widthFromHeight),
      stageHeight: Math.round(maxHeight),
    };
  }
  return {
    stageWidth: Math.round(maxWidth),
    stageHeight: Math.round(maxWidth / aspect),
  };
}

export type RenderedCropPayload = {
  base64: string;
  ext: "jpg";
  mime: "image/jpeg";
};

export function renderCroppedArtworkToCanvas(
  doc: Document,
  image: CanvasImageSource & { naturalWidth?: number; naturalHeight?: number; width?: number; height?: number },
  imgWidth: number,
  imgHeight: number,
  transform: CropTransform,
  fillMode: CropFillMode,
  outputWidth: number,
  outputHeight: number,
  quality = 0.94,
): RenderedCropPayload {
  const canvas = doc.createElement("canvas");
  canvas.width = outputWidth;
  canvas.height = outputHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("artwork_apply_failed");

  const clamped = clampCropTransform(
    transform,
    fillMode,
    imgWidth,
    imgHeight,
    outputWidth,
    outputHeight,
  );

  ctx.fillStyle = CROP_DARK_BACKGROUND;
  ctx.fillRect(0, 0, outputWidth, outputHeight);
  ctx.imageSmoothingEnabled = true;
  if ("imageSmoothingQuality" in ctx) {
    ctx.imageSmoothingQuality = "high";
  }

  if (fillMode === "blur") {
    const backdrop = computeBackdropCoverRect(imgWidth, imgHeight, outputWidth, outputHeight);
    const blurPx = Math.max(12, Math.round((28 * outputWidth) / 960));
    ctx.save();
    if ("filter" in ctx) {
      ctx.filter = `blur(${blurPx}px) brightness(0.65)`;
    }
    ctx.drawImage(image, backdrop.dx, backdrop.dy, backdrop.dw, backdrop.dh);
    ctx.restore();
  }

  const fg = computeDrawRect(clamped, imgWidth, imgHeight, outputWidth, outputHeight);
  ctx.drawImage(image, fg.dx, fg.dy, fg.dw, fg.dh);

  const dataUrl = canvas.toDataURL("image/jpeg", quality);
  const prefix = "data:image/jpeg;base64,";
  if (!dataUrl.startsWith(prefix) || dataUrl.length <= prefix.length) {
    throw new Error("artwork_apply_failed");
  }
  return {
    base64: dataUrl.slice(prefix.length),
    ext: "jpg",
    mime: "image/jpeg",
  };
}
