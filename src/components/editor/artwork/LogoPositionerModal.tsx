import {
  appDetailsHeaderClasses,
  basicAppDetailsSectionStylerClasses,
  Focusable,
  GamepadButton,
  ModalRoot,
  type GamepadEvent,
} from "@decky/ui";
import { useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { useHltbSnapshot } from "../../../hltb/gameView";
import { translateBackendError, useT } from "../../../i18n";
import {
  clearCustomLogoPosition,
  getCustomLogoPosition,
  saveCustomLogoPosition,
  STEAM_LOGO_ANCHORS,
} from "../../../steam/customArtwork";
import { resolveSteamCssClass } from "../../../steam/nativeCssClasses";
import { toastError, toastSuccess } from "../../../toast";
import type { SteamLogoAnchor, SteamLogoPosition } from "../../../types";
import { artworkBrowserClass } from "./artworkStyles";
import { moveLogoAnchor, resizeLogo, type LogoDirection } from "./logoPositionNav";

export type LogoPositionerModalProps = {
  appId: number;
  heroPreviewUrl: string | null;
  logoPreviewUrl: string | null;
  onSaved?: () => void;
  closeModal?: () => void;
};

export type LogoMiniatureLayout = {
  viewportWidth: number;
  capsuleHeight: number;
  previewHeight: number;
  playBarHeight: number;
  stageWidth: number;
  stageHeight: number;
  capsuleStageHeight: number;
  scale: number;
};

type SteamHeaderClassMap = {
  TopCapsule: string;
  HeaderBackgroundImage: string;
  ImgContainer: string;
  ImgSrc: string;
  TopGradient?: string;
  BoxSizerContainer: string;
  BoxSizerValidRegion: string;
  BoxSizer: string;
  TitleImageContainer: string;
  TitleLogo: string;
  Loaded: string;
  UpperLeft?: string;
  UpperCenter?: string;
  CenterCenter?: string;
  BottomLeft?: string;
  BottomCenter?: string;
};

const MAX_STAGE_VIEWPORT_HEIGHT_RATIO = 0.56;
const MIN_STAGE_MAX_HEIGHT_PX = 160;
const MIN_PREVIEW_ASPECT = 0.5;
const MAX_PREVIEW_ASPECT = 6.0;
const MAX_PLAY_BAR_EXTRA_PX = 160;
const HLTB_OVERLAY_HEIGHT_PX = 48;

export function getSteamHeaderClasses(): SteamHeaderClassMap | null {
  const classes = appDetailsHeaderClasses as Partial<SteamHeaderClassMap> | undefined;
  const TopCapsule = resolveSteamCssClass(classes?.TopCapsule, "topCapsule");
  const HeaderBackgroundImage = resolveSteamCssClass(
    classes?.HeaderBackgroundImage,
    "headerBackgroundImage",
  );
  const ImgContainer = resolveSteamCssClass(classes?.ImgContainer, "headerImgContainer");
  const ImgSrc = resolveSteamCssClass(classes?.ImgSrc, "headerImgSrc");
  const BoxSizerContainer = resolveSteamCssClass(classes?.BoxSizerContainer, "boxSizerContainer");
  const BoxSizerValidRegion = resolveSteamCssClass(
    classes?.BoxSizerValidRegion,
    "boxSizerValidRegion",
  );
  const BoxSizer = resolveSteamCssClass(classes?.BoxSizer, "boxSizer");
  const TitleImageContainer = resolveSteamCssClass(
    classes?.TitleImageContainer,
    "titleImageContainer",
  );
  const TitleLogo = resolveSteamCssClass(classes?.TitleLogo, "titleLogo");
  const Loaded = resolveSteamCssClass(classes?.Loaded, "titleLogoLoaded");
  if (
    !TopCapsule ||
    !HeaderBackgroundImage ||
    !ImgContainer ||
    !ImgSrc ||
    !BoxSizerContainer ||
    !BoxSizerValidRegion ||
    !BoxSizer ||
    !TitleImageContainer ||
    !TitleLogo ||
    !Loaded
  ) {
    return null;
  }
  return {
    TopCapsule,
    HeaderBackgroundImage,
    ImgContainer,
    ImgSrc,
    TopGradient: resolveSteamCssClass(classes?.TopGradient, "headerTopGradient"),
    BoxSizerContainer,
    BoxSizerValidRegion,
    BoxSizer,
    TitleImageContainer,
    TitleLogo,
    Loaded,
    UpperLeft: resolveSteamCssClass(classes?.UpperLeft, "logoUpperLeft"),
    UpperCenter: resolveSteamCssClass(classes?.UpperCenter, "logoUpperCenter"),
    CenterCenter: resolveSteamCssClass(classes?.CenterCenter, "logoCenterCenter"),
    BottomLeft: resolveSteamCssClass(classes?.BottomLeft, "logoBottomLeft"),
    BottomCenter: resolveSteamCssClass(classes?.BottomCenter, "logoBottomCenter"),
  };
}

export function computeLogoMiniatureLayout(
  viewportWidth: number,
  viewportHeight: number,
  availableWidth: number,
  capsuleHeight: number,
  headerBgHeight = capsuleHeight,
): LogoMiniatureLayout | null {
  if (
    !Number.isFinite(viewportWidth) ||
    !Number.isFinite(viewportHeight) ||
    !Number.isFinite(availableWidth) ||
    !Number.isFinite(capsuleHeight) ||
    viewportWidth < 100 ||
    viewportHeight < 100 ||
    availableWidth < 100 ||
    capsuleHeight < 40
  ) {
    return null;
  }
  const extraHeight =
    Number.isFinite(headerBgHeight) && headerBgHeight > capsuleHeight + 4
      ? Math.min(Math.round(headerBgHeight - capsuleHeight), MAX_PLAY_BAR_EXTRA_PX)
      : 0;
  const previewHeight = capsuleHeight + extraHeight;
  const aspect = viewportWidth / previewHeight;
  if (aspect < MIN_PREVIEW_ASPECT || aspect > MAX_PREVIEW_ASPECT) {
    return null;
  }
  const maxHeight = Math.max(
    MIN_STAGE_MAX_HEIGHT_PX,
    Math.round(viewportHeight * MAX_STAGE_VIEWPORT_HEIGHT_RATIO),
  );
  const scale = Math.min(availableWidth / viewportWidth, maxHeight / previewHeight, 1);
  if (!Number.isFinite(scale) || scale <= 0) return null;
  return {
    viewportWidth,
    capsuleHeight,
    previewHeight,
    playBarHeight: extraHeight,
    stageWidth: Math.round(viewportWidth * scale),
    stageHeight: Math.round(previewHeight * scale),
    capsuleStageHeight: Math.round(capsuleHeight * scale),
    scale,
  };
}

export function logoPreviewBoxStyle(
  position: SteamLogoPosition,
  useSteamBoxSizer = false,
): CSSProperties {
  const style: CSSProperties = {
    position: "absolute",
    width: `${position.nWidthPct}%`,
    height: `${position.nHeightPct}%`,
    display: "flex",
    pointerEvents: "none",
    padding: useSteamBoxSizer ? 0 : 8,
    boxSizing: "border-box",
  };
  if (position.pinnedPosition.startsWith("Upper")) {
    style.top = 0;
    style.bottom = "auto";
    style.alignItems = "flex-start";
  } else if (position.pinnedPosition.startsWith("Center")) {
    style.top = "50%";
    style.bottom = "auto";
    style.transform = "translateY(-50%)";
    style.alignItems = "center";
  } else {
    style.top = "auto";
    style.bottom = 0;
    style.alignItems = "flex-end";
  }

  if (position.pinnedPosition.endsWith("Left")) {
    style.left = 0;
    style.justifyContent = "flex-start";
  } else {
    style.left = "50%";
    style.transform = style.transform ? "translate(-50%, -50%)" : "translateX(-50%)";
    style.justifyContent = "center";
  }
  return style;
}

export function gamepadEventDirection(evt: GamepadEvent): LogoDirection | null {
  const button = evt.detail.button;
  if (button === GamepadButton.DIR_UP) return "up";
  if (button === GamepadButton.DIR_DOWN) return "down";
  if (button === GamepadButton.DIR_LEFT) return "left";
  if (button === GamepadButton.DIR_RIGHT) return "right";
  return null;
}

export function triggerStageShake(
  stage: HTMLElement | null,
  axis: "x" | "y",
  timeoutRef: { current: number | null },
): void {
  if (!stage) return;
  const shakeX = `${artworkBrowserClass}__logo-stage--shake-x`;
  const shakeY = `${artworkBrowserClass}__logo-stage--shake-y`;
  const shakeClass = axis === "x" ? shakeX : shakeY;
  stage.classList.remove(shakeX, shakeY);
  void stage.offsetWidth;
  stage.classList.add(shakeClass);
  window.clearTimeout(timeoutRef.current ?? undefined);
  timeoutRef.current = window.setTimeout(() => {
    stage.classList.remove(shakeClass);
    timeoutRef.current = null;
  }, 150);
}

export function useGameViewMiniature(
  stageRef: RefObject<HTMLDivElement | null>,
  capsuleRef: RefObject<HTMLDivElement | null>,
  headerBgRef: RefObject<HTMLDivElement | null>,
  enabled: boolean,
): LogoMiniatureLayout | null {
  const [miniature, setMiniature] = useState<LogoMiniatureLayout | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const measure = () => {
      const stage = stageRef.current;
      const capsule = capsuleRef.current;
      const win = stage?.ownerDocument?.defaultView;
      if (!stage || !capsule || !win) return;
      const availableWidth = stage.parentElement?.clientWidth || stage.clientWidth;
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
    };
    measure();
    const raf = typeof requestAnimationFrame === "function" ? requestAnimationFrame(measure) : 0;
    const win = stageRef.current?.ownerDocument?.defaultView;
    win?.addEventListener?.("resize", measure);
    return () => {
      if (raf && typeof cancelAnimationFrame === "function") cancelAnimationFrame(raf);
      win?.removeEventListener?.("resize", measure);
    };
  }, [enabled]);

  return miniature;
}

export function renderGameViewGuides(
  miniature: LogoMiniatureLayout | null,
  hltbSnapshot: ReturnType<typeof useHltbSnapshot>,
) {
  const playSectionClass = resolveSteamCssClass(
    (basicAppDetailsSectionStylerClasses as { PlaySection?: string } | undefined)?.PlaySection,
    "playSection",
  );
  if (!miniature) return null;
  const playBarHeight = miniature.playBarHeight;
  const showHltbGuide = Boolean(
    hltbSnapshot.effectiveEnabled &&
      (hltbSnapshot.settings.style === "default" ||
        hltbSnapshot.settings.style === "clean-default") &&
      (!hltbSnapshot.settings.pushPlayDown || playBarHeight > 0),
  );
  return (
    <>
      {showHltbGuide ? (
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
      {playBarHeight > 0 ? (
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
    </>
  );
}

const ANCHOR_LABEL_KEYS: Record<SteamLogoAnchor, string> = {
  UpperLeft: "editor.artwork.logoAnchorUpperLeft",
  UpperCenter: "editor.artwork.logoAnchorUpperCenter",
  CenterCenter: "editor.artwork.logoAnchorCenterCenter",
  BottomLeft: "editor.artwork.logoAnchorBottomLeft",
  BottomCenter: "editor.artwork.logoAnchorBottomCenter",
};

export function LogoPositionerModal({
  appId,
  heroPreviewUrl,
  logoPreviewUrl,
  onSaved,
  closeModal,
}: LogoPositionerModalProps) {
  const t = useT();
  const [position, setPositionState] = useState<SteamLogoPosition>(() => getCustomLogoPosition(appId));
  const positionRef = useRef(position);
  const [mode, setMode] = useState<"move" | "resize">("move");
  const busyRef = useRef(false);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const capsuleRef = useRef<HTMLDivElement | null>(null);
  const headerBgRef = useRef<HTMLDivElement | null>(null);
  const shakeTimeoutRef = useRef<number | null>(null);
  const steamClasses = getSteamHeaderClasses();
  const miniature = useGameViewMiniature(stageRef, capsuleRef, headerBgRef, Boolean(steamClasses));
  const hltbSnapshot = useHltbSnapshot();

  const updatePosition = (next: SteamLogoPosition | ((previous: SteamLogoPosition) => SteamLogoPosition)) => {
    const updated = typeof next === "function" ? next(positionRef.current) : next;
    positionRef.current = updated;
    setPositionState(updated);
  };

  const setBusyState = (next: boolean) => {
    busyRef.current = next;
  };

  useEffect(
    () => () => {
      window.clearTimeout(shakeTimeoutRef.current ?? undefined);
    },
    [],
  );

  const handleDirection = (evt: GamepadEvent) => {
    if (busyRef.current) return;
    const direction = gamepadEventDirection(evt);
    if (!direction) return;
    const axis = direction === "left" || direction === "right" ? "x" : "y";

    const current = positionRef.current;
    if (mode === "move") {
      const anchor = moveLogoAnchor(current.pinnedPosition, direction);
      if (!anchor) {
        triggerStageShake(stageRef.current, axis, shakeTimeoutRef);
        return;
      }
      updatePosition({ ...current, pinnedPosition: anchor });
      return;
    }

    const resized = resizeLogo(current, direction);
    if (!resized) {
      triggerStageShake(stageRef.current, axis, shakeTimeoutRef);
      return;
    }
    updatePosition(resized);
  };

  const handleSave = async () => {
    if (busyRef.current) return;
    setBusyState(true);
    try {
      await saveCustomLogoPosition(appId, positionRef.current);
      toastSuccess(t("artwork.toast.appliedTitle"), t("editor.artwork.logoPositionSaved"));
      onSaved?.();
      closeModal?.();
    } catch (error) {
      toastError(t("artwork.toast.failedTitle"), translateBackendError(error));
    } finally {
      setBusyState(false);
    }
  };

  const handleReset = async () => {
    if (busyRef.current) return;
    setBusyState(true);
    try {
      await clearCustomLogoPosition(appId);
      toastSuccess(t("artwork.toast.clearedTitle"), t("editor.artwork.logoPositionReset"));
      onSaved?.();
      closeModal?.();
    } catch (error) {
      toastError(t("artwork.toast.failedTitle"), translateBackendError(error));
    } finally {
      setBusyState(false);
    }
  };

  const handleCancel = () => {
    if (!busyRef.current) closeModal?.();
  };

  const stageStyle: CSSProperties | undefined = miniature
    ? {
        width: `${miniature.stageWidth}px`,
        height: `${miniature.stageHeight}px`,
        aspectRatio: "auto",
        margin: "0 auto",
      }
    : undefined;

  const viewportStyle: CSSProperties = miniature
    ? {
        width: `${miniature.viewportWidth}px`,
        height: `${miniature.previewHeight}px`,
        transform: `scale(${miniature.scale})`,
        transformOrigin: "top left",
      }
    : {
        width: "100vw",
      };

  const anchorLayerStyle: CSSProperties = miniature
    ? {
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        height: `${miniature.capsuleStageHeight}px`,
        pointerEvents: "none",
      }
    : {
        position: "absolute",
        inset: 0,
        pointerEvents: "none",
      };

  const renderPlaceholder = () => (
    <div
      style={{
        width: "100%",
        height: "100%",
        border: "2px dashed rgba(143, 210, 255, 0.85)",
        background: "rgba(26, 159, 255, 0.16)",
        borderRadius: 4,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        color: "#ffffff",
        fontSize: 12,
        fontWeight: 700,
      }}
    >
      {t("qam.artwork.slot.logo.label")}
    </div>
  );

  return (
    <ModalRoot onCancel={handleCancel} onEscKeypress={handleCancel}>
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ fontSize: 18, fontWeight: 700, color: "#ffffff" }}>
          {t("editor.artwork.logoPositionTitle")}
        </div>

        <Focusable
          className={`${artworkBrowserClass}__logo-focusable`}
          noFocusRing
          onGamepadDirection={handleDirection}
          onSecondaryButton={() => {
            if (!busyRef.current) setMode((previous) => (previous === "move" ? "resize" : "move"));
          }}
          onSecondaryActionDescription={t(
            mode === "move" ? "editor.artwork.logoModeResize" : "editor.artwork.logoModeMove",
          )}
          onActivate={() => void handleSave()}
          onOKActionDescription={t("editor.artwork.saveLogoPosition")}
          onCancelButton={handleCancel}
          onCancelActionDescription={t("editor.artwork.cancelAction")}
          onMenuButton={() => void handleReset()}
          onMenuActionDescription={t("editor.artwork.logoResetAction")}
          onClick={(evt) => evt.preventDefault()}
        >
          <div
            ref={stageRef}
            className={`${artworkBrowserClass}__logo-stage`}
            style={stageStyle}
          >
            {steamClasses ? (
              <div className={`${artworkBrowserClass}__logo-viewport`} style={viewportStyle}>
                <div
                  ref={capsuleRef}
                  className={steamClasses.TopCapsule}
                  style={{
                    position: "relative",
                    zIndex: 0,
                    width: "100%",
                    animation: "none",
                    transition: "none",
                  }}
                >
                  <div
                    ref={headerBgRef}
                    className={steamClasses.HeaderBackgroundImage}
                    style={{ transition: "none" }}
                  >
                    <div className={steamClasses.ImgContainer}>
                      {heroPreviewUrl ? (
                        <img
                          src={heroPreviewUrl}
                          alt=""
                          className={steamClasses.ImgSrc}
                        />
                      ) : null}
                    </div>
                  </div>
                  <div className={steamClasses.BoxSizerContainer}>
                    <div className={steamClasses.BoxSizerValidRegion}>
                      <div
                        className={[
                          steamClasses.BoxSizer,
                          steamClasses[position.pinnedPosition],
                          `${artworkBrowserClass}__logo-box`,
                        ]
                          .filter(Boolean)
                          .join(" ")}
                        style={logoPreviewBoxStyle(position, true)}
                      >
                        <div className={steamClasses.TitleImageContainer}>
                          {logoPreviewUrl ? (
                            <img
                              src={logoPreviewUrl}
                              alt=""
                              className={`${steamClasses.TitleLogo} ${steamClasses.Loaded}`}
                            />
                          ) : (
                            renderPlaceholder()
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                  {steamClasses.TopGradient ? (
                    <div className={steamClasses.TopGradient} />
                  ) : null}
                </div>
                {renderGameViewGuides(miniature, hltbSnapshot)}
              </div>
            ) : (
              <>
                {heroPreviewUrl ? (
                  <img
                    src={heroPreviewUrl}
                    alt=""
                    style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
                  />
                ) : null}
                <div
                  className={`${artworkBrowserClass}__logo-box`}
                  style={logoPreviewBoxStyle(position)}
                >
                  {logoPreviewUrl ? (
                    <img
                      src={logoPreviewUrl}
                      alt=""
                      style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain", display: "block" }}
                    />
                  ) : (
                    renderPlaceholder()
                  )}
                </div>
              </>
            )}
            <div style={anchorLayerStyle}>
              {STEAM_LOGO_ANCHORS.map((anchor) => (
                <span
                  key={anchor}
                  className={`${artworkBrowserClass}__logo-anchor-dot${position.pinnedPosition === anchor ? ` ${artworkBrowserClass}__logo-anchor-dot--active` : ""}`}
                  data-anchor={anchor}
                  style={{ pointerEvents: "auto" }}
                  onClick={() => {
                    if (!busyRef.current) updatePosition({ ...positionRef.current, pinnedPosition: anchor });
                  }}
                />
              ))}
            </div>
            <div className={`${artworkBrowserClass}__logo-mode-chip`}>
              {mode === "move"
                ? t("editor.artwork.logoChipMove", {
                    anchor: t(ANCHOR_LABEL_KEYS[position.pinnedPosition]),
                  })
                : t("editor.artwork.logoChipResize", {
                    width: position.nWidthPct,
                    height: position.nHeightPct,
                  })}
            </div>
          </div>
        </Focusable>

        <div className={`${artworkBrowserClass}__logo-instruction`}>
          {t(mode === "move" ? "editor.artwork.logoMoveHint" : "editor.artwork.logoResizeHint")}
        </div>
      </div>
    </ModalRoot>
  );
}
