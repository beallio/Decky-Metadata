import {
  appDetailsHeaderClasses,
  Focusable,
  GamepadButton,
  ModalRoot,
  type GamepadEvent,
} from "@decky/ui";
import { useEffect, useRef, useState, type CSSProperties } from "react";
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

export type HeroObjectFit = "cover" | "contain" | "fill" | "none" | "scale-down";

export type HeroStageMetrics = {
  aspectRatio: number;
  heroHeightPct: number;
  objectFit: HeroObjectFit;
  objectPosition: string;
  insetTopPct: number;
  insetRightPct: number;
  insetBottomPct: number;
  insetLeftPct: number;
};

export const DEFAULT_HERO_STAGE_METRICS: HeroStageMetrics = {
  aspectRatio: 1920 / 620,
  heroHeightPct: 100,
  objectFit: "cover",
  objectPosition: "50% 50%",
  insetTopPct: 0,
  insetRightPct: 0,
  insetBottomPct: 0,
  insetLeftPct: 0,
};

const VALID_OBJECT_FITS = new Set<HeroObjectFit>(["cover", "contain", "fill", "none", "scale-down"]);

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

// Probes Steam's live Game View hero/title styles (including any CSS Loader overrides) using a
// temporary hidden DOM node inside `.BasicUI`, then removes the node immediately.
export function probeHeroStageMetrics(doc: Document | null | undefined): HeroStageMetrics {
  const view = doc?.defaultView;
  const host = doc?.querySelector?.(".BasicUI") ?? doc?.body;
  const topCapsuleClass = resolveSteamCssClass(appDetailsHeaderClasses?.TopCapsule, "topCapsule");
  if (!doc || !view || !host || !topCapsuleClass) return DEFAULT_HERO_STAGE_METRICS;

  const headerBgClass = resolveSteamCssClass(
    appDetailsHeaderClasses?.HeaderBackgroundImage,
    "headerBackgroundImage",
  );
  const imgContainerClass = appDetailsHeaderClasses?.ImgContainer ?? "";
  const imgSrcClass = appDetailsHeaderClasses?.ImgSrc ?? "";
  const titleSectionClass = appDetailsHeaderClasses?.TitleSection ?? "";

  const probe = doc.createElement("div");
  if (!doc.querySelector?.(".BasicUI")) probe.className = "BasicUI GamepadMode";
  probe.style.position = "fixed";
  probe.style.left = "0";
  probe.style.top = "0";
  probe.style.width = "100vw";
  probe.style.visibility = "hidden";
  probe.style.pointerEvents = "none";
  probe.style.zIndex = "-1";

  const topCapsule = doc.createElement("div");
  topCapsule.className = topCapsuleClass;
  const headerBg = doc.createElement("div");
  if (headerBgClass) headerBg.className = headerBgClass;
  const imgContainer = doc.createElement("div");
  if (imgContainerClass) imgContainer.className = imgContainerClass;
  const img = doc.createElement("img");
  if (imgSrcClass) img.className = imgSrcClass;
  const titleSection = doc.createElement("div");
  if (titleSectionClass) titleSection.className = titleSectionClass;

  imgContainer.appendChild(img);
  headerBg.appendChild(imgContainer);
  topCapsule.appendChild(headerBg);
  topCapsule.appendChild(titleSection);
  probe.appendChild(topCapsule);
  host.appendChild(probe);

  try {
    const capsuleStyle = view.getComputedStyle(topCapsule);
    const capsuleWidth = topCapsule.offsetWidth || view.innerWidth || 0;
    const capsuleHeight = topCapsule.offsetHeight || parseFloat(capsuleStyle.height) || 0;
    if (!Number.isFinite(capsuleWidth) || !Number.isFinite(capsuleHeight) || capsuleWidth <= 0 || capsuleHeight <= 0) {
      return DEFAULT_HERO_STAGE_METRICS;
    }

    const bgStyle = view.getComputedStyle(headerBg);
    const bgHeight = headerBg.offsetHeight || parseFloat(bgStyle.height) || capsuleHeight;
    const imgStyle = view.getComputedStyle(img);
    const titleStyle = view.getComputedStyle(titleSection);
    const rawFit = imgStyle.objectFit as HeroObjectFit;

    return {
      aspectRatio: clamp(capsuleWidth / capsuleHeight, 1, 4.5),
      heroHeightPct: bgHeight > capsuleHeight ? clamp((bgHeight / capsuleHeight) * 100, 100, 200) : 100,
      objectFit: VALID_OBJECT_FITS.has(rawFit) ? rawFit : DEFAULT_HERO_STAGE_METRICS.objectFit,
      objectPosition: imgStyle.objectPosition?.trim() || DEFAULT_HERO_STAGE_METRICS.objectPosition,
      insetTopPct: clamp(((parseFloat(titleStyle.paddingTop) || 0) / capsuleHeight) * 100, 0, 25),
      insetRightPct: clamp(((parseFloat(titleStyle.paddingRight) || 0) / capsuleWidth) * 100, 0, 25),
      insetBottomPct: clamp(((parseFloat(titleStyle.paddingBottom) || 0) / capsuleHeight) * 100, 0, 25),
      insetLeftPct: clamp(((parseFloat(titleStyle.paddingLeft) || 0) / capsuleWidth) * 100, 0, 25),
    };
  } catch {
    return DEFAULT_HERO_STAGE_METRICS;
  } finally {
    probe.remove();
  }
}

export type LogoPositionerModalProps = {
  appId: number;
  heroPreviewUrl: string | null;
  logoPreviewUrl: string | null;
  onSaved?: () => void;
  closeModal?: () => void;
};


export function logoPreviewBoxStyle(position: SteamLogoPosition): CSSProperties {
  const style: CSSProperties = {
    position: "absolute",
    width: `${position.nWidthPct}%`,
    height: `${position.nHeightPct}%`,
    display: "flex",
    pointerEvents: "none",
    padding: 8,
    boxSizing: "border-box",
  };
  if (position.pinnedPosition.startsWith("Upper")) {
    style.top = 0;
    style.alignItems = "flex-start";
  } else if (position.pinnedPosition.startsWith("Center")) {
    style.top = "50%";
    style.transform = "translateY(-50%)";
    style.alignItems = "center";
  } else {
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
  const [stageMetrics, setStageMetrics] = useState<HeroStageMetrics>(DEFAULT_HERO_STAGE_METRICS);
  const busyRef = useRef(false);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const shakeTimeoutRef = useRef<number | null>(null);

  useEffect(() => {
    const doc = stageRef.current?.ownerDocument;
    if (doc) setStageMetrics(probeHeroStageMetrics(doc));
  }, []);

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

  const triggerShake = (direction: LogoDirection) => {
    const stage = stageRef.current;
    if (!stage) return;
    const shakeX = `${artworkBrowserClass}__logo-stage--shake-x`;
    const shakeY = `${artworkBrowserClass}__logo-stage--shake-y`;
    const shakeClass = direction === "left" || direction === "right" ? shakeX : shakeY;
    stage.classList.remove(shakeX, shakeY);
    void stage.offsetWidth;
    stage.classList.add(shakeClass);
    window.clearTimeout(shakeTimeoutRef.current ?? undefined);
    shakeTimeoutRef.current = window.setTimeout(() => {
      stage.classList.remove(shakeClass);
      shakeTimeoutRef.current = null;
    }, 150);
  };

  const handleDirection = (evt: GamepadEvent) => {
    if (busyRef.current) return;
    const button = evt.detail.button;
    const direction =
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

    const current = positionRef.current;
    if (mode === "move") {
      const anchor = moveLogoAnchor(current.pinnedPosition, direction);
      if (!anchor) {
        triggerShake(direction);
        return;
      }
      updatePosition({ ...current, pinnedPosition: anchor });
      return;
    }

    const resized = resizeLogo(current, direction);
    if (!resized) {
      triggerShake(direction);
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
            style={{ "--dm-logo-aspect": stageMetrics.aspectRatio } as CSSProperties}
          >
            {heroPreviewUrl ? (
              <img
                src={heroPreviewUrl}
                alt=""
                style={{
                  width: "100%",
                  height: `${stageMetrics.heroHeightPct}%`,
                  objectFit: stageMetrics.objectFit,
                  objectPosition: stageMetrics.objectPosition,
                  display: "block",
                }}
              />
            ) : null}
            <div
              style={{
                position: "absolute",
                top: `${stageMetrics.insetTopPct}%`,
                right: `${stageMetrics.insetRightPct}%`,
                bottom: `${stageMetrics.insetBottomPct}%`,
                left: `${stageMetrics.insetLeftPct}%`,
                pointerEvents: "none",
              }}
            >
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
                )}
              </div>
            </div>
            {STEAM_LOGO_ANCHORS.map((anchor) => (
              <span
                key={anchor}
                className={`${artworkBrowserClass}__logo-anchor-dot${position.pinnedPosition === anchor ? ` ${artworkBrowserClass}__logo-anchor-dot--active` : ""}`}
                data-anchor={anchor}
                onClick={() => {
                  if (!busyRef.current) updatePosition({ ...positionRef.current, pinnedPosition: anchor });
                }}
              />
            ))}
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
