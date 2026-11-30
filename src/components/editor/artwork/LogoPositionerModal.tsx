import {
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
  const [position, setPosition] = useState<SteamLogoPosition>(() => getCustomLogoPosition(appId));
  const [mode, setMode] = useState<"move" | "resize">("move");
  const [busy, setBusy] = useState(false);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const shakeTimeoutRef = useRef<number | null>(null);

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
    if (busy) return;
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

    if (mode === "move") {
      const anchor = moveLogoAnchor(position.pinnedPosition, direction);
      if (!anchor) {
        triggerShake(direction);
        return;
      }
      setPosition((previous) => ({ ...previous, pinnedPosition: anchor }));
      return;
    }

    const resized = resizeLogo(position, direction);
    if (!resized) {
      triggerShake(direction);
      return;
    }
    setPosition(resized);
  };

  const handleSave = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await saveCustomLogoPosition(appId, position);
      toastSuccess(t("artwork.toast.appliedTitle"), t("editor.artwork.logoPositionSaved"));
      onSaved?.();
      closeModal?.();
    } catch (error) {
      toastError(t("artwork.toast.failedTitle"), translateBackendError(error));
    } finally {
      setBusy(false);
    }
  };

  const handleReset = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await clearCustomLogoPosition(appId);
      toastSuccess(t("artwork.toast.clearedTitle"), t("editor.artwork.logoPositionReset"));
      onSaved?.();
      closeModal?.();
    } catch (error) {
      toastError(t("artwork.toast.failedTitle"), translateBackendError(error));
    } finally {
      setBusy(false);
    }
  };

  const handleCancel = () => {
    if (!busy) closeModal?.();
  };

  return (
    <ModalRoot onCancel={handleCancel} onEscKeypress={handleCancel}>
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ fontSize: 18, fontWeight: 700, color: "#ffffff" }}>
          {t("editor.artwork.logoPositionTitle")}
        </div>

        <Focusable
          className={`${artworkBrowserClass}__logo-focusable`}
          onGamepadDirection={handleDirection}
          onSecondaryButton={() => {
            if (!busy) setMode((previous) => (previous === "move" ? "resize" : "move"));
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
          <div ref={stageRef} className={`${artworkBrowserClass}__logo-stage`}>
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
            {STEAM_LOGO_ANCHORS.map((anchor) => (
              <span
                key={anchor}
                className={`${artworkBrowserClass}__logo-anchor-dot${position.pinnedPosition === anchor ? ` ${artworkBrowserClass}__logo-anchor-dot--active` : ""}`}
                data-anchor={anchor}
                onClick={() => {
                  if (!busy) setPosition((previous) => ({ ...previous, pinnedPosition: anchor }));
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
