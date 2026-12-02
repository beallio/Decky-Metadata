import type { ArtworkSlot } from "../../../types";
import { colors } from "../../../tokens";

export const artworkBrowserClass = "decky-metadata-artwork-browser";

export const SLOT_ASPECT_RATIO: Record<ArtworkSlot, string> = {
  cover: "2 / 3",
  wide: "460 / 215",
  hero: "1920 / 620",
  logo: "16 / 9",
  icon: "1 / 1",
};

export const SLOT_GRID_MIN_WIDTH: Record<ArtworkSlot, number> = {
  cover: 140,
  wide: 215,
  hero: 300,
  logo: 205,
  icon: 108,
};

export const mimeLabel = (mime: string): string => {
  if (mime === "image/png") return "PNG";
  if (mime === "image/jpeg") return "JPEG";
  if (mime === "image/webp") return "WebP";
  if (mime === "image/vnd.microsoft.icon") return "ICO";
  return mime;
};

export const artworkBrowserCss = `
.${artworkBrowserClass} {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding-bottom: 18px;
}

.${artworkBrowserClass}__tabs {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  position: sticky;
  top: var(--dm-artwork-tabs-top, 0px);
  z-index: 5;
  background: transparent;
}

/* When no DialogHeader is rendered, the sticky tab strip itself hosts the full-bleed backdrop from
   the top of the scroller (or right below Steam's 40px status bar in translucent mode) down to the
   bottom of the tabs. */
.${artworkBrowserClass}[data-dm-artwork-no-header] > .${artworkBrowserClass}__tabs::before {
  content: "";
  position: absolute;
  z-index: -1;
  left: calc(-1 * var(--dm-artwork-pad-l, 0px));
  right: calc(-1 * var(--dm-artwork-pad-r, 0px));
  top: calc(-1 * var(--dm-artwork-pad, 0px));
  bottom: 0;
  background: var(--dm-artwork-bg, #1a1c21);
  pointer-events: none;
  transition: box-shadow 150ms ease, background-color 150ms ease;
}

[data-dm-artwork-header-style="solid"][data-dm-artwork-scrolled] .${artworkBrowserClass}[data-dm-artwork-no-header] > .${artworkBrowserClass}__tabs::before {
  box-shadow: 0 4px 8px rgba(0, 0, 0, 0.35);
}

[data-dm-artwork-header-style="translucent"] .${artworkBrowserClass}[data-dm-artwork-no-header] > .${artworkBrowserClass}__tabs::before {
  top: calc(var(--basicui-header-height, 40px) - var(--dm-artwork-pad, 56px));
  background: rgba(0, 0, 0, 0.5);
  backdrop-filter: blur(100px);
  box-shadow: 0 4px 8px rgba(0, 0, 0, 0.5);
}

/* Pin Steam's page title and paint one full-bleed backdrop behind both the title and tabs so there
   is no seam between them and focused cards cannot poke past the side gutters. */
[data-dm-artwork-sticky-header] {
  position: sticky;
  top: 0;
  z-index: 4;
  background: transparent;
}

[data-dm-artwork-sticky-header]::before {
  content: "";
  position: absolute;
  z-index: -1;
  left: calc(-1 * var(--dm-artwork-pad-l, 0px));
  right: calc(-1 * var(--dm-artwork-pad-r, 0px));
  top: calc(-1 * var(--dm-artwork-pad, 0px));
  height: calc(var(--dm-artwork-pad, 0px) + var(--dm-artwork-band-h, 0px));
  background: var(--dm-artwork-bg, #1a1c21);
  pointer-events: none;
  transition: box-shadow 150ms ease, background-color 150ms ease;
}

[data-dm-artwork-header-style="solid"][data-dm-artwork-scrolled] [data-dm-artwork-sticky-header]::before {
  box-shadow: 0 4px 8px rgba(0, 0, 0, 0.35);
}

/* SteamOS Library-style frosted glass: starts right below Steam's 40px status bar (which already
   renders rgba(0, 0, 0, 0.5) + blur(100px)) so the top bar isn't double-darkened. */
[data-dm-artwork-header-style="translucent"] [data-dm-artwork-sticky-header]::before {
  top: calc(var(--basicui-header-height, 40px) - var(--dm-artwork-pad, 64px));
  height: calc(var(--dm-artwork-pad, 64px) - var(--basicui-header-height, 40px) + var(--dm-artwork-band-h, 0px));
  background: rgba(0, 0, 0, 0.5);
  backdrop-filter: blur(100px);
  box-shadow: 0 4px 8px rgba(0, 0, 0, 0.5);
}

.${artworkBrowserClass}__bumper {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 32px;
  height: 34px;
  cursor: pointer;
}

.${artworkBrowserClass}__bumper img {
  display: block;
  width: 32px;
  height: 32px;
  object-fit: contain;
}

.${artworkBrowserClass}__tab-list {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: 1 1 auto;
  min-width: 0;
  padding: 8px 0;
  overflow-x: auto;
  overflow-y: hidden;
}

.${artworkBrowserClass}__tab {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  height: 34px;
  padding: 6px 16px;
  border: 0;
  border-radius: 64px;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.5px;
  text-transform: uppercase;
  color: #dcdedf;
  background: transparent;
  white-space: nowrap;
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease, box-shadow 120ms ease;
}

.${artworkBrowserClass}__tab.is-active {
  background: rgba(255, 255, 255, 0.15);
  color: #ffffff;
}

.${artworkBrowserClass}__tab.gpfocus,
.${artworkBrowserClass}__tab:focus {
  background: #ffffff;
  color: #0e141b;
  box-shadow: 0 3px 6px rgba(0, 0, 0, 0.32);
  outline: none;
}

.${artworkBrowserClass}[data-artwork-tab-handoff] .${artworkBrowserClass}__tab.gpfocus,
.${artworkBrowserClass}[data-artwork-tab-handoff] .${artworkBrowserClass}__tab:focus {
  background: rgba(255, 255, 255, 0.15);
  color: #ffffff;
  box-shadow: none;
}

.${artworkBrowserClass}__status {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 14px;
  margin-top: -6px;
  color: #8b929a;
  font-size: 12px;
}

.${artworkBrowserClass}__pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.03em;
  background: rgba(255, 255, 255, 0.1);
  color: #dcdedf;
  flex: 0 0 auto;
}

.${artworkBrowserClass}__action-btn.DialogButton {
  padding: 5px 12px !important;
  min-width: 0 !important;
  width: auto !important;
  font-size: 12px !important;
  line-height: 1.3 !important;
}

.${artworkBrowserClass}__grid {
  display: grid;
  gap: 12px;
  width: 100%;
}

.${artworkBrowserClass}__card {
  position: relative;
  display: block;
  border-radius: 6px;
  overflow: hidden;
  background: rgba(16, 22, 30, 0.85);
  border: 1px solid rgba(255, 255, 255, 0.08);
  cursor: pointer;
  transition: transform 120ms ease, box-shadow 120ms ease;
}

.${artworkBrowserClass}__card.gpfocus,
.${artworkBrowserClass}__card:focus {
  transform: scale(1.08);
  outline: 2px solid #c6c8ca;
  outline-offset: 3px;
  box-shadow: 0 0 18px rgba(198, 200, 202, 0.35);
  z-index: 2;
}

.${artworkBrowserClass}__card-media {
  position: relative;
  width: 100%;
  background: rgba(8, 12, 18, 0.9);
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}

.${artworkBrowserClass}__card-media.is-transparent-bg {
  background-image:
    linear-gradient(45deg, rgba(255, 255, 255, 0.06) 25%, transparent 25%),
    linear-gradient(-45deg, rgba(255, 255, 255, 0.06) 25%, transparent 25%),
    linear-gradient(45deg, transparent 75%, rgba(255, 255, 255, 0.06) 75%),
    linear-gradient(-45deg, transparent 75%, rgba(255, 255, 255, 0.06) 75%);
  background-size: 16px 16px;
  background-position: 0 0, 0 8px, 8px -8px, -8px 0;
}

.${artworkBrowserClass}__card-img {
  width: 100%;
  height: 100%;
  display: block;
}
.${artworkBrowserClass}__card-media.is-applied::after {
  content: "";
  position: absolute;
  inset: 0;
  z-index: 2;
  box-shadow: inset 0 0 0 3px #5ba32b;
  pointer-events: none;
}

.${artworkBrowserClass}__notes {
  position: absolute;
  top: 6px;
  right: 6px;
  width: 20px;
  height: 20px;
  border-radius: 4px;
  background: rgba(10, 15, 22, 0.85);
  z-index: 3;
  pointer-events: none;
}

.${artworkBrowserClass}__notes svg {
  display: block;
}


.${artworkBrowserClass}__badges {
  position: absolute;
  top: 6px;
  left: 6px;
  right: 6px;
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  pointer-events: none;
}

.${artworkBrowserClass}__badges--has-notes {
  right: 30px;
}

.${artworkBrowserClass}__badge {
  position: relative;
  z-index: 3;
  padding: 2px 6px;
  border-radius: 3px;
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  background: rgba(10, 15, 22, 0.85);
  color: #ffffff;
}

.${artworkBrowserClass}__badge--official {
  background: rgba(26, 159, 255, 0.92);
  color: #06131f;
}
.${artworkBrowserClass}__badge--applied {
  background: #5ba32b;
  color: #ffffff;
}

.${artworkBrowserClass}__badge--animated {
  background: rgba(164, 92, 255, 0.92);
  color: #ffffff;
}

.${artworkBrowserClass}__overlay {
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  display: flex;
  align-items: flex-end;
  gap: 8px;
  box-sizing: border-box;
  min-height: 32px;
  padding: 14px 8px 6px;
  background: linear-gradient(to top, rgba(0, 0, 0, 0.82), transparent);
  color: #ffffff;
  font-size: 11px;
  pointer-events: none;
  z-index: 1;
}

.${artworkBrowserClass}__overlay-author {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.${artworkBrowserClass}__overlay-size {
  flex: 0 0 auto;
  margin-left: auto;
  white-space: nowrap;
}
.${artworkBrowserClass}__loading-more {
  align-self: center;
  color: #8b929a;
  font-size: 12px;
  padding: 2px 0;
}

.${artworkBrowserClass}__notice {
  padding: 14px 16px;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid rgba(255, 255, 255, 0.1);
  display: flex;
  flex-direction: column;
  gap: 10px;
}


.${artworkBrowserClass}__manage-grid {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.${artworkBrowserClass}__manage-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 12px;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid rgba(255, 255, 255, 0.07);
}

.${artworkBrowserClass}__manage-thumb {
  width: 96px;
  height: 58px;
  border-radius: 4px;
  background: rgba(10, 15, 22, 0.85);
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  flex: 0 0 96px;
}

.${artworkBrowserClass}__manage-thumb img {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
}

.${artworkBrowserClass}__manage-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}

.${artworkBrowserClass}__logo-focusable.gpfocus .${artworkBrowserClass}__logo-stage,
.${artworkBrowserClass}__logo-focusable:focus .${artworkBrowserClass}__logo-stage {
  outline: 2px solid #c6c8ca;
  outline-offset: 3px;
}

.${artworkBrowserClass}__logo-stage {
  position: relative;
  isolation: isolate;
  width: 100%;
  aspect-ratio: 1920 / 620;
  border-radius: 6px;
  overflow: hidden;
  background: linear-gradient(135deg, #162231 0%, #0d141d 100%);
  border: 1px solid rgba(255, 255, 255, 0.14);
}

.${artworkBrowserClass}__logo-viewport {
  position: absolute;
  top: 0;
  left: 0;
  pointer-events: none;
}

.${artworkBrowserClass}__logo-hltb-guide {
  position: absolute;
  left: 0;
  right: 0;
  z-index: 2;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: space-evenly;
  padding: 0 36px;
  background: rgba(14, 20, 27, 0.36);
  border-top: 1px dashed rgba(255, 255, 255, 0.22);
  color: rgba(255, 255, 255, 0.55);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.08em;
  pointer-events: none;
}

.${artworkBrowserClass}__logo-play-guide {
  position: absolute;
  left: 0;
  right: 0;
  z-index: 2;
  min-height: 0;
  margin: 0;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 20px;
  padding: 0 26px;
  background: rgba(14, 20, 27, 0.36);
  border-top: 1px solid rgba(255, 255, 255, 0.14);
  pointer-events: none;
}

.${artworkBrowserClass}__logo-play-pill {
  width: 185px;
  height: 46px;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.16);
  border: 1px solid rgba(255, 255, 255, 0.18);
  color: rgba(255, 255, 255, 0.55);
  display: flex;
  align-items: center;
  padding-left: 18px;
  box-sizing: border-box;
  font-size: 16px;
}

.${artworkBrowserClass}__logo-play-meta {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.${artworkBrowserClass}__logo-guide-bar {
  display: inline-block;
  width: 84px;
  height: 10px;
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.18);
}

.${artworkBrowserClass}__logo-guide-bar.is-short {
  width: 56px;
  opacity: 0.7;
}

.${artworkBrowserClass}__logo-play-actions {
  margin-left: auto;
  display: flex;
  gap: 12px;
}

.${artworkBrowserClass}__logo-play-icon {
  width: 42px;
  height: 42px;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.14);
}

.${artworkBrowserClass}__logo-box {
  z-index: 1;
  border: 1px dashed rgba(255, 255, 255, 0.55);
}

.${artworkBrowserClass}__logo-anchor-dot {
  position: absolute;
  z-index: 2;
  width: 12px;
  height: 12px;
  padding: 0;
  box-sizing: border-box;
  border: 2px solid rgba(255, 255, 255, 0.7);
  border-radius: 50%;
  background: transparent;
  /* Dark halo keeps the ring visible on bright hero art. */
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.6), inset 0 0 0 1px rgba(0, 0, 0, 0.6);
  transform: translate(-50%, -50%);
  cursor: pointer;
}

.${artworkBrowserClass}__logo-anchor-dot--active {
  border-color: #ffffff;
  background: #1a9fff;
}

.${artworkBrowserClass}__logo-anchor-dot[data-anchor="UpperLeft"] {
  left: 14px;
  top: 14px;
}

.${artworkBrowserClass}__logo-anchor-dot[data-anchor="UpperCenter"] {
  left: 50%;
  top: 14px;
}

.${artworkBrowserClass}__logo-anchor-dot[data-anchor="CenterCenter"] {
  left: 50%;
  top: 50%;
}

.${artworkBrowserClass}__logo-anchor-dot[data-anchor="BottomLeft"] {
  left: 14px;
  bottom: 2px;
}

.${artworkBrowserClass}__logo-anchor-dot[data-anchor="BottomCenter"] {
  left: 50%;
  bottom: 2px;
}

.${artworkBrowserClass}__logo-mode-chip {
  position: absolute;
  z-index: 3;
  top: 10px;
  right: 10px;
  padding: 4px 8px;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.65);
  color: #ffffff;
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  pointer-events: none;
}

.${artworkBrowserClass}__logo-instruction {
  color: var(--gp-body, #dcdedf);
  font-size: 13px;
}

.${artworkBrowserClass}__logo-stage--shake-x {
  animation: ${artworkBrowserClass}-logo-shake-x 150ms ease-in-out;
}

.${artworkBrowserClass}__logo-stage--shake-y {
  animation: ${artworkBrowserClass}-logo-shake-y 150ms ease-in-out;
}

@keyframes ${artworkBrowserClass}-logo-shake-x {
  0%, 100% { transform: translateX(0); }
  25%, 75% { transform: translateX(-4px); }
  50% { transform: translateX(4px); }
}

@keyframes ${artworkBrowserClass}-logo-shake-y {
  0%, 100% { transform: translateY(0); }
  25%, 75% { transform: translateY(-4px); }
  50% { transform: translateY(4px); }
}

.${artworkBrowserClass}__crop-canvas {
  position: absolute;
  inset: 0;
  overflow: hidden;
  background: #0e141b;
  pointer-events: none;
}

.${artworkBrowserClass}__crop-img {
  position: absolute;
  display: block;
  max-width: none;
  max-height: none;
  user-select: none;
  pointer-events: none;
}

.${artworkBrowserClass}__crop-img--blur {
  filter: blur(18px) brightness(0.65);
}

.${artworkBrowserClass}__crop-status-overlay {
  position: absolute;
  inset: 0;
  z-index: 4;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  text-align: center;
  background: rgba(14, 20, 27, 0.78);
  color: #dcdedf;
  font-size: 13px;
  font-weight: 600;
}

.${artworkBrowserClass}__crop-hud {
  position: absolute;
  z-index: 3;
  left: 10px;
  bottom: 10px;
  display: flex;
  align-items: center;
  gap: 6px;
  pointer-events: none;
}

.${artworkBrowserClass}__crop-hud-btn {
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 26px;
  height: 24px;
  padding: 0 8px;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.68);
  border: 1px solid rgba(255, 255, 255, 0.22);
  color: #ffffff;
  font-size: 11px;
  font-weight: 700;
  cursor: pointer;
  user-select: none;
}

.${artworkBrowserClass}__crop-hud-btn:hover {
  background: rgba(26, 159, 255, 0.85);
  border-color: #ffffff;
}
`;
