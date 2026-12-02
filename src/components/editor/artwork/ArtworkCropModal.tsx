import {
  basicAppDetailsSectionStylerClasses,
  Focusable,
  GamepadButton,
  ModalRoot,
  type GamepadEvent,
} from "@decky/ui";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { artworkController } from "../../../artwork/controller";
import { fetchSteamArtworkAsset, sgdbFetchAsset } from "../../../backend";
import { useHltbSnapshot } from "../../../hltb/gameView";
import { translateBackendError, useT } from "../../../i18n";
import { getCustomLogoPosition } from "../../../steam/customArtwork";
import { toastError, toastSuccess } from "../../../toast";
import type { FetchedArtworkAsset, SgdbAsset } from "../../../types";
import {
  clampCropTransform,
  computeBackdropCoverRect,
  computeCropOutputSize,
  computeDrawRect,
  computeSlotStageSize,
  CROP_DARK_BACKGROUND,
  cycleCropFillMode,
  DEFAULT_CROP_TRANSFORM,
  renderCroppedArtworkToCanvas,
  stepCropPan,
  stepCropZoom,
  type CropDirection,
  type CropFillMode,
  type CroppableArtworkSlot,
  type CropTransform,
} from "./artworkCropMath";
import { artworkBrowserClass } from "./artworkStyles";
import {
  computeLogoMiniatureLayout,
  getSteamHeaderClasses,
  logoPreviewBoxStyle,
  type LogoMiniatureLayout,
} from "./LogoPositionerModal";

export type ArtworkCropSource =
  | { kind: "official"; steamAppId: number }
  | { kind: "sgdb"; asset: SgdbAsset };

export type ArtworkCropModalProps = {
  appId: number;
  slot: CroppableArtworkSlot;
  source: ArtworkCropSource;
  logoPreviewUrl?: string | null;
  onApplied?: () => void;
  closeModal?: () => void;
};

type LoadedCropImage = {
  dataUrl: string;
  width: number;
  height: number;
};

const HLTB_OVERLAY_HEIGHT_PX = 48;

const FILL_MODE_LABEL_KEYS: Record<CropFillMode, string> = {
  fill: "editor.artwork.cropModeFill",
  blur: "editor.artwork.cropModeBlur",
  dark: "editor.artwork.cropModeDark",
};

const SLOT_LABEL_KEYS: Record<CroppableArtworkSlot, string> = {
  cover: "qam.artwork.slot.cover.label",
  wide: "qam.artwork.slot.wide.label",
  hero: "qam.artwork.slot.hero.label",
};

const rectToPercentStyle = (
  rect: { dx: number; dy: number; dw: number; dh: number },
  frameWidth: number,
  frameHeight: number,
): CSSProperties => ({
  left: `${(rect.dx / frameWidth) * 100}%`,
  top: `${(rect.dy / frameHeight) * 100}%`,
  width: `${(rect.dw / frameWidth) * 100}%`,
  height: `${(rect.dh / frameHeight) * 100}%`,
});

export function ArtworkCropModal({
  appId,
  slot,
  source,
  logoPreviewUrl = null,
  onApplied,
  closeModal,
}: ArtworkCropModalProps) {
  const t = useT();
  const [loadedImage, setLoadedImage] = useState<LoadedCropImage | null>(null);
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(true);
  const [applying, setApplying] = useState(false);
  const [fillMode, setFillModeState] = useState<CropFillMode>("fill");
  const [transform, setTransformState] = useState<CropTransform>(() => ({
    ...DEFAULT_CROP_TRANSFORM,
  }));
  const [miniature, setMiniature] = useState<LogoMiniatureLayout | null>(null);
  const [slotStage, setSlotStage] = useState<{ stageWidth: number; stageHeight: number } | null>(
    null,
  );

  const transformRef = useRef(transform);
  const fillModeRef = useRef(fillMode);
  const loadedImageRef = useRef<LoadedCropImage | null>(null);
  const busyRef = useRef(false);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const capsuleRef = useRef<HTMLDivElement | null>(null);
  const headerBgRef = useRef<HTMLDivElement | null>(null);
  const imageElRef = useRef<HTMLImageElement | null>(null);
  const shakeTimeoutRef = useRef<number | null>(null);

  const steamClasses = slot === "hero" ? getSteamHeaderClasses() : null;
  const playSectionClass =
    (basicAppDetailsSectionStylerClasses as { PlaySection?: string } | undefined)?.PlaySection;
  const hltbSnapshot = useHltbSnapshot();
  const logoPosition = slot === "hero" ? getCustomLogoPosition(appId) : null;

  const outputSize = computeCropOutputSize(slot, slot === "hero" ? miniature : null);
  const outputSizeRef = useRef(outputSize);
  outputSizeRef.current = outputSize;

  const updateTransform = (next: CropTransform) => {
    transformRef.current = next;
    setTransformState(next);
  };

  const updateFillMode = (next: CropFillMode) => {
    fillModeRef.current = next;
    setFillModeState(next);
    const img = loadedImageRef.current;
    if (img) {
      const clamped = clampCropTransform(
        transformRef.current,
        next,
        img.width,
        img.height,
        outputSizeRef.current.width,
        outputSizeRef.current.height,
      );
      updateTransform(clamped);
    }
  };

  // Download full-resolution image via backend (no CORS tainting on canvas export).
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError("");
    setLoadedImage(null);
    loadedImageRef.current = null;
    updateTransform({ ...DEFAULT_CROP_TRANSFORM });

    const fetchPromise: Promise<FetchedArtworkAsset> =
      source.kind === "official"
        ? fetchSteamArtworkAsset(appId, source.steamAppId, slot)
        : sgdbFetchAsset(appId, slot, source.asset.url);

    void fetchPromise
      .then((fetched) => {
        if (cancelled) return;
        const dataUrl = `data:${fetched.mime};base64,${fetched.base64}`;
        const fallbackWidth = source.kind === "sgdb" && source.asset.width > 0 ? source.asset.width : 0;
        const fallbackHeight = source.kind === "sgdb" && source.asset.height > 0 ? source.asset.height : 0;
        if (typeof Image === "undefined") {
          const width = fallbackWidth || outputSizeRef.current.width;
          const height = fallbackHeight || outputSizeRef.current.height;
          const ready = { dataUrl, width, height };
          loadedImageRef.current = ready;
          setLoadedImage(ready);
          setLoading(false);
          return;
        }
        const probe = new Image();
        probe.onload = () => {
          if (cancelled) return;
          const width = probe.naturalWidth || fallbackWidth || outputSizeRef.current.width;
          const height = probe.naturalHeight || fallbackHeight || outputSizeRef.current.height;
          const ready = { dataUrl, width, height };
          loadedImageRef.current = ready;
          setLoadedImage(ready);
          setLoading(false);
        };
        probe.onerror = () => {
          if (cancelled) return;
          setLoadError(t("editor.artwork.cropLoadFailed"));
          setLoading(false);
        };
        probe.src = dataUrl;
      })
      .catch((error) => {
        if (cancelled) return;
        setLoadError(translateBackendError(error));
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [appId, slot, source.kind === "official" ? source.steamAppId : source.asset.url]);

  // Measure live Steam Game View header for hero, or responsive container size for cover/wide.
  useEffect(() => {
    const measure = () => {
      const stage = stageRef.current;
      const win = stage?.ownerDocument?.defaultView;
      if (!stage || !win) return;
      const availableWidth = stage.parentElement?.clientWidth || stage.clientWidth;
      if (slot === "hero" && steamClasses) {
        const capsule = capsuleRef.current;
        if (!capsule) return;
        const headerBgHeight = headerBgRef.current?.offsetHeight || capsule.offsetHeight;
        const next = computeLogoMiniatureLayout(
          win.innerWidth,
          win.innerHeight,
          availableWidth,
          capsule.offsetHeight,
          headerBgHeight,
        );
        setMiniature((prev) =>
          prev &&
          next &&
          prev.viewportWidth === next.viewportWidth &&
          prev.capsuleHeight === next.capsuleHeight &&
          prev.previewHeight === next.previewHeight &&
          prev.stageWidth === next.stageWidth &&
          prev.stageHeight === next.stageHeight
            ? prev
            : next,
        );
      } else if (slot !== "hero") {
        const next = computeSlotStageSize(slot, availableWidth, win.innerHeight);
        setSlotStage((prev) =>
          prev && prev.stageWidth === next.stageWidth && prev.stageHeight === next.stageHeight
            ? prev
            : next,
        );
      }
    };
    measure();
    const raf = typeof requestAnimationFrame === "function" ? requestAnimationFrame(measure) : 0;
    const win = stageRef.current?.ownerDocument?.defaultView;
    win?.addEventListener?.("resize", measure);
    return () => {
      if (raf && typeof cancelAnimationFrame === "function") cancelAnimationFrame(raf);
      win?.removeEventListener?.("resize", measure);
    };
  }, [slot, Boolean(steamClasses)]);

  // Re-clamp transform if the measured hero aspect ratio settles after image load.
  useEffect(() => {
    const img = loadedImageRef.current;
    if (!img) return;
    const clamped = clampCropTransform(
      transformRef.current,
      fillModeRef.current,
      img.width,
      img.height,
      outputSize.width,
      outputSize.height,
    );
    if (
      clamped.zoom !== transformRef.current.zoom ||
      clamped.offsetX !== transformRef.current.offsetX ||
      clamped.offsetY !== transformRef.current.offsetY
    ) {
      updateTransform(clamped);
    }
  }, [outputSize.width, outputSize.height]);

  useEffect(
    () => () => {
      window.clearTimeout(shakeTimeoutRef.current ?? undefined);
    },
    [],
  );

  const triggerShake = (axis: "x" | "y") => {
    const stage = stageRef.current;
    if (!stage) return;
    const shakeX = `${artworkBrowserClass}__logo-stage--shake-x`;
    const shakeY = `${artworkBrowserClass}__logo-stage--shake-y`;
    const shakeClass = axis === "x" ? shakeX : shakeY;
    stage.classList.remove(shakeX, shakeY);
    void stage.offsetWidth;
    stage.classList.add(shakeClass);
    window.clearTimeout(shakeTimeoutRef.current ?? undefined);
    shakeTimeoutRef.current = window.setTimeout(() => {
      stage.classList.remove(shakeClass);
      shakeTimeoutRef.current = null;
    }, 150);
  };

  const applyZoomStep = (direction: "in" | "out") => {
    const img = loadedImageRef.current;
    if (busyRef.current || !img) return;
    const next = stepCropZoom(
      transformRef.current,
      direction,
      fillModeRef.current,
      img.width,
      img.height,
      outputSizeRef.current.width,
      outputSizeRef.current.height,
    );
    if (!next) {
      triggerShake("y");
      return;
    }
    updateTransform(next);
  };

  const handleDirection = (evt: GamepadEvent) => {
    const img = loadedImageRef.current;
    if (busyRef.current || !img) return;
    const button = evt.detail.button;
    const direction: CropDirection | null =
      button === GamepadButton.DIR_UP
        ? "up"
        : button === GamepadButton.DIR_DOWN
          ? "down"
          : button === GamepadButton.DIR_LEFT
            ? "left"
            : button === GamepadButton.DIR_RIGHT
              ? "right"
              : null;
    if (!direction) return;
    const next = stepCropPan(
      transformRef.current,
      direction,
      fillModeRef.current,
      img.width,
      img.height,
      outputSizeRef.current.width,
      outputSizeRef.current.height,
    );
    if (!next) {
      triggerShake(direction === "left" || direction === "right" ? "x" : "y");
      return;
    }
    updateTransform(next);
  };

  const handleButtonDown = (evt: GamepadEvent) => {
    const button = evt.detail.button;
    if (button === GamepadButton.BUMPER_LEFT || button === GamepadButton.TRIGGER_LEFT) {
      evt.stopPropagation?.();
      applyZoomStep("out");
    } else if (button === GamepadButton.BUMPER_RIGHT || button === GamepadButton.TRIGGER_RIGHT) {
      evt.stopPropagation?.();
      applyZoomStep("in");
    }
  };

  const handleCycleFillMode = () => {
    if (busyRef.current) return;
    updateFillMode(cycleCropFillMode(fillModeRef.current));
  };

  const handleReset = () => {
    if (busyRef.current) return;
    updateTransform({ ...DEFAULT_CROP_TRANSFORM });
  };

  const handleApply = async () => {
    const img = loadedImageRef.current;
    const imgEl = imageElRef.current;
    if (busyRef.current || !img || !imgEl) return;
    const doc = stageRef.current?.ownerDocument ?? document;
    busyRef.current = true;
    setApplying(true);
    try {
      const rendered = renderCroppedArtworkToCanvas(
        doc,
        imgEl,
        img.width,
        img.height,
        transformRef.current,
        fillModeRef.current,
        outputSizeRef.current.width,
        outputSizeRef.current.height,
      );
      await artworkController.applyCroppedAsset(
        appId,
        slot,
        rendered.base64,
        rendered.ext,
        rendered.mime,
      );
      toastSuccess(
        t("artwork.toast.appliedTitle"),
        t("editor.artwork.appliedSlotBody", { slot: t(SLOT_LABEL_KEYS[slot]) }),
      );
      onApplied?.();
      closeModal?.();
    } catch (error) {
      toastError(t("artwork.toast.failedTitle"), translateBackendError(error));
    } finally {
      busyRef.current = false;
      setApplying(false);
    }
  };

  const handleCancel = () => {
    if (!busyRef.current) closeModal?.();
  };

  const isHeroMiniature = slot === "hero" && Boolean(steamClasses);
  const stageStyle: CSSProperties =
    slot === "hero"
      ? miniature
        ? {
            width: `${miniature.stageWidth}px`,
            height: `${miniature.stageHeight}px`,
            aspectRatio: "auto",
            margin: "0 auto",
            background: CROP_DARK_BACKGROUND,
          }
        : { background: CROP_DARK_BACKGROUND }
      : slotStage
        ? {
            width: `${slotStage.stageWidth}px`,
            height: `${slotStage.stageHeight}px`,
            aspectRatio: "auto",
            margin: "0 auto",
            background: CROP_DARK_BACKGROUND,
          }
        : {
            aspectRatio: `${outputSize.width} / ${outputSize.height}`,
            maxHeight: "56vh",
            margin: "0 auto",
            background: CROP_DARK_BACKGROUND,
          };

  const viewportStyle: CSSProperties = miniature
    ? {
        width: `${miniature.viewportWidth}px`,
        height: `${miniature.previewHeight}px`,
        transform: `scale(${miniature.scale})`,
        transformOrigin: "top left",
      }
    : { width: "100vw" };

  const playBarHeight = slot === "hero" ? miniature?.playBarHeight ?? 0 : 0;
  const showHltbGuide = Boolean(
    slot === "hero" &&
      miniature &&
      hltbSnapshot.effectiveEnabled &&
      (hltbSnapshot.settings.style === "default" ||
        hltbSnapshot.settings.style === "clean-default") &&
      (!hltbSnapshot.settings.pushPlayDown || playBarHeight > 0),
  );

  const fgStyle = loadedImage
    ? rectToPercentStyle(
        computeDrawRect(
          transform,
          loadedImage.width,
          loadedImage.height,
          outputSize.width,
          outputSize.height,
        ),
        outputSize.width,
        outputSize.height,
      )
    : undefined;

  const blurStyle =
    loadedImage && fillMode === "blur"
      ? rectToPercentStyle(
          computeBackdropCoverRect(
            loadedImage.width,
            loadedImage.height,
            outputSize.width,
            outputSize.height,
          ),
          outputSize.width,
          outputSize.height,
        )
      : undefined;

  const zoomPercent = Math.round(transform.zoom * 100);
  const modeLabel = t(FILL_MODE_LABEL_KEYS[fillMode]);

  const renderArtworkLayers = () => (
    <div className={`${artworkBrowserClass}__crop-canvas`}>
      {loadedImage && blurStyle ? (
        <img
          src={loadedImage.dataUrl}
          alt=""
          className={`${artworkBrowserClass}__crop-img ${artworkBrowserClass}__crop-img--blur`}
          style={blurStyle}
        />
      ) : null}
      {loadedImage && fgStyle ? (
        <img
          ref={imageElRef}
          src={loadedImage.dataUrl}
          alt=""
          className={`${artworkBrowserClass}__crop-img`}
          style={fgStyle}
        />
      ) : null}
    </div>
  );

  return (
    <ModalRoot onCancel={handleCancel} onEscKeypress={handleCancel}>
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ fontSize: 18, fontWeight: 700, color: "#ffffff" }}>
          {t("editor.artwork.cropModalTitle", { slot: t(SLOT_LABEL_KEYS[slot]) })}
        </div>

        <Focusable
          className={`${artworkBrowserClass}__logo-focusable`}
          noFocusRing
          onGamepadDirection={handleDirection}
          onButtonDown={handleButtonDown}
          onSecondaryButton={handleCycleFillMode}
          onSecondaryActionDescription={t("editor.artwork.cropModeAction", { mode: modeLabel })}
          onActivate={() => void handleApply()}
          onOKActionDescription={t("editor.artwork.cropApplyAction")}
          onCancelButton={handleCancel}
          onCancelActionDescription={t("editor.artwork.cancelAction")}
          onMenuButton={handleReset}
          onMenuActionDescription={t("editor.artwork.cropResetAction")}
          onClick={(evt) => evt.preventDefault()}
        >
          <div
            ref={stageRef}
            className={`${artworkBrowserClass}__logo-stage`}
            style={stageStyle}
          >
            {renderArtworkLayers()}

            {isHeroMiniature && steamClasses ? (
              <div className={`${artworkBrowserClass}__logo-viewport`} style={viewportStyle}>
                <div
                  ref={capsuleRef}
                  className={steamClasses.TopCapsule}
                  style={{
                    position: "relative",
                    zIndex: 0,
                    width: "100%",
                    background: "transparent",
                    animation: "none",
                    transition: "none",
                  }}
                >
                  <div
                    ref={headerBgRef}
                    className={steamClasses.HeaderBackgroundImage}
                    style={{ background: "transparent", transition: "none", opacity: 0 }}
                    aria-hidden="true"
                  />
                  {logoPosition && logoPreviewUrl ? (
                    <div className={steamClasses.BoxSizerContainer}>
                      <div className={steamClasses.BoxSizerValidRegion}>
                        <div
                          className={[
                            steamClasses.BoxSizer,
                            steamClasses[logoPosition.pinnedPosition],
                          ]
                            .filter(Boolean)
                            .join(" ")}
                          style={{ ...logoPreviewBoxStyle(logoPosition, true), opacity: 0.9 }}
                        >
                          <div className={steamClasses.TitleImageContainer}>
                            <img
                              src={logoPreviewUrl}
                              alt=""
                              className={`${steamClasses.TitleLogo} ${steamClasses.Loaded}`}
                            />
                          </div>
                        </div>
                      </div>
                    </div>
                  ) : null}
                  {steamClasses.TopGradient ? (
                    <div className={steamClasses.TopGradient} />
                  ) : null}
                </div>

                {showHltbGuide && miniature ? (
                  <div
                    className={`${artworkBrowserClass}__logo-hltb-guide`}
                    style={{
                      top: `${Math.max(0, miniature.capsuleHeight - HLTB_OVERLAY_HEIGHT_PX)}px`,
                      height: `${HLTB_OVERLAY_HEIGHT_PX}px`,
                    }}
                  >
                    <span>HLTB</span>
                    <span className={`${artworkBrowserClass}__logo-guide-bar`} />
                    <span className={`${artworkBrowserClass}__logo-guide-bar`} />
                    <span className={`${artworkBrowserClass}__logo-guide-bar`} />
                  </div>
                ) : null}

                {playBarHeight > 0 && miniature ? (
                  <div
                    className={[playSectionClass, `${artworkBrowserClass}__logo-play-guide`]
                      .filter(Boolean)
                      .join(" ")}
                    style={{
                      top: `${miniature.capsuleHeight}px`,
                      height: `${playBarHeight}px`,
                    }}
                  >
                    <div className={`${artworkBrowserClass}__logo-play-pill`}>▶</div>
                    <div className={`${artworkBrowserClass}__logo-play-meta`}>
                      <span className={`${artworkBrowserClass}__logo-guide-bar`} />
                      <span className={`${artworkBrowserClass}__logo-guide-bar is-short`} />
                    </div>
                    <div className={`${artworkBrowserClass}__logo-play-actions`}>
                      <span className={`${artworkBrowserClass}__logo-play-icon`} />
                      <span className={`${artworkBrowserClass}__logo-play-icon`} />
                    </div>
                  </div>
                ) : null}
              </div>
            ) : slot === "hero" && logoPosition && logoPreviewUrl ? (
              <div style={{ ...logoPreviewBoxStyle(logoPosition), opacity: 0.9 }}>
                <img
                  src={logoPreviewUrl}
                  alt=""
                  style={{
                    maxWidth: "100%",
                    maxHeight: "100%",
                    objectFit: "contain",
                    display: "block",
                  }}
                />
              </div>
            ) : null}

            <div className={`${artworkBrowserClass}__logo-mode-chip`}>
              {t("editor.artwork.cropStatusChip", {
                zoom: zoomPercent,
                mode: modeLabel,
                width: outputSize.width,
                height: outputSize.height,
              })}
            </div>

            {loadedImage && !applying ? (
              <div className={`${artworkBrowserClass}__crop-hud`}>
                <span
                  className={`${artworkBrowserClass}__crop-hud-btn`}
                  data-crop-action="zoom-out"
                  onClick={(evt) => {
                    evt.stopPropagation();
                    applyZoomStep("out");
                  }}
                >
                  −
                </span>
                <span
                  className={`${artworkBrowserClass}__crop-hud-btn`}
                  data-crop-action="zoom-in"
                  onClick={(evt) => {
                    evt.stopPropagation();
                    applyZoomStep("in");
                  }}
                >
                  +
                </span>
                <span
                  className={`${artworkBrowserClass}__crop-hud-btn`}
                  data-crop-action="cycle-mode"
                  onClick={(evt) => {
                    evt.stopPropagation();
                    handleCycleFillMode();
                  }}
                >
                  {modeLabel}
                </span>
              </div>
            ) : null}

            {loading ? (
              <div className={`${artworkBrowserClass}__crop-status-overlay`}>
                {t("editor.artwork.cropLoading")}
              </div>
            ) : loadError ? (
              <div className={`${artworkBrowserClass}__crop-status-overlay`}>
                {loadError}
              </div>
            ) : applying ? (
              <div className={`${artworkBrowserClass}__crop-status-overlay`}>
                {t("editor.artwork.cropApplying")}
              </div>
            ) : null}
          </div>
        </Focusable>

        <div className={`${artworkBrowserClass}__logo-instruction`}>
          {t("editor.artwork.cropHint")}
        </div>
      </div>
    </ModalRoot>
  );
}
