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
}

.${artworkBrowserClass}__bumper {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 28px;
  height: 34px;
  cursor: pointer;
}

.${artworkBrowserClass}__bumper img {
  display: block;
  width: 20px;
  height: 20px;
  object-fit: contain;
}

.${artworkBrowserClass}__tab-list {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: 1 1 auto;
  min-width: 0;
  overflow-x: auto;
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

.${artworkBrowserClass}__badge {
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

.${artworkBrowserClass}__chip-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.${artworkBrowserClass}__chip {
  padding: 5px 10px;
  border-radius: 4px;
  font-size: 12px;
  font-weight: 600;
  background: rgba(255, 255, 255, 0.08);
  color: ${colors.textSecondary};
  border: 2px solid transparent;
  cursor: pointer;
}

.${artworkBrowserClass}__chip.is-selected {
  background: rgba(26, 159, 255, 0.28);
  color: #ffffff;
  border-color: rgba(26, 159, 255, 0.8);
}

.${artworkBrowserClass}__chip.gpfocus,
.${artworkBrowserClass}__chip:focus {
  border-color: #ffffff;
  outline: none;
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

.${artworkBrowserClass}__logo-stage {
  position: relative;
  width: 100%;
  aspect-ratio: 1920 / 620;
  border-radius: 6px;
  overflow: hidden;
  background: linear-gradient(135deg, #162231 0%, #0d141d 100%);
  border: 1px solid rgba(255, 255, 255, 0.14);
}

.${artworkBrowserClass}__anchor-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 6px;
}
`;
