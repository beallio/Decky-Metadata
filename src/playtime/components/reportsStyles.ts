import { space } from "../../tokens";

export const playtimeReportsClass = "decky-metadata-playtime-reports";

/** Shared with PlayTimePageShell so pinned headers and scrolled bodies use one column. */
export const PLAYTIME_CONTENT_MAX_WIDTH = 1080;
export const PLAYTIME_PAGE_GUTTER = "2.8vw";
// Steam's paged Settings content gray. Steam paints it through a hashed class, so the value is copied.
export const PLAYTIME_PAGE_BACKGROUND = "#1a1c21";

export const PLAYTIME_USAGE_PALETTE = [
  "#1a9fff",
  "#a45cff",
  "#ffc53d",
  "#5ba32b",
  "#67707b",
] as const;

export const PLAYTIME_EXTENDED_PALETTE = [
  "#1a9fff",
  "#a45cff",
  "#ffc53d",
  "#5ba32b",
  "#ff6b8b",
  "#2dd4bf",
  "#fb923c",
  "#60a5fa",
  "#c084fc",
  "#facc15",
  "#4ade80",
  "#f472b6",
] as const;

// Injected by PlayTimePageShell so PlayTimeMessage works outside reports pages too.
export const PLAYTIME_MESSAGE_CSS = `
.${playtimeReportsClass}__empty-card {
  padding: ${space.lg}px;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.03);
  border: 1px dashed rgba(255, 255, 255, 0.1);
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: ${space.md}px;
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
  color: #8b929a;
  font-size: 13px;
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.${playtimeReportsClass}__empty-card[role="alert"] {
  color: #ec5d5e;
}
`;

export const playtimeReportsCss = `
.${playtimeReportsClass} {
  display: flex;
  flex-direction: column;
  width: 100%;
  min-height: 100%;
  box-sizing: border-box;
}

/* ======================== ARTWORK-STYLE PINNED BUMPER NAVIGATION ======================== */
.${playtimeReportsClass}__header {
  flex: 0 0 auto;
  z-index: 10;
  min-width: 0;
  padding: ${space.md}px ${PLAYTIME_PAGE_GUTTER};
  background: ${PLAYTIME_PAGE_BACKGROUND};
  border-bottom: 1px solid rgba(255, 255, 255, 0.05);
  box-sizing: border-box;
}

.${playtimeReportsClass}--library .${playtimeReportsClass}__header {
  background: var(--gpSystemDarkestGrey, #15181e);
  box-shadow: 0 4px 10px rgba(0, 0, 0, 0.28);
}

.${playtimeReportsClass}__header-inner {
  max-width: ${PLAYTIME_CONTENT_MAX_WIDTH}px;
  width: 100%;
  min-width: 0;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
}

.${playtimeReportsClass}__tabs-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 16px;
  min-width: 0;
}

.${playtimeReportsClass}__tabs-cluster {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.${playtimeReportsClass}__bumper {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 32px;
  height: 34px;
  cursor: pointer;
}

.${playtimeReportsClass}__bumper img {
  display: block;
  width: 32px;
  height: 32px;
  object-fit: contain;
}

.${playtimeReportsClass}__bumper.is-disabled {
  opacity: 0.32;
  cursor: default;
}

.${playtimeReportsClass}__tab-list {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  overflow-x: auto;
  overflow-y: hidden;
}

.${playtimeReportsClass}__tab {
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

.${playtimeReportsClass}__tab.is-active {
  background: rgba(255, 255, 255, 0.15);
  color: #ffffff;
}

.${playtimeReportsClass}__tab.gpfocus,
.${playtimeReportsClass}__tab:focus {
  background: #ffffff;
  color: #0e141b;
  box-shadow: 0 3px 6px rgba(0, 0, 0, 0.32);
  outline: none;
}

.${playtimeReportsClass}[data-reports-tab-handoff] .${playtimeReportsClass}__tab.gpfocus,
.${playtimeReportsClass}[data-reports-tab-handoff] .${playtimeReportsClass}__tab:focus {
  background: rgba(255, 255, 255, 0.15);
  color: #ffffff;
  box-shadow: none;
}

/* Inline L2 / R2 period navigator, styled like the L1 / R1 tab cluster */
.${playtimeReportsClass}__period-nav {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  max-width: 100%;
  min-width: 0;
  flex-shrink: 0;
}

.${playtimeReportsClass}__period-label {
  font-size: 13px;
  font-weight: 600;
  color: #ffffff;
  padding: 0 6px;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  text-align: center;
}

/* Active-filter pill strip (shown below the Games list header only when filters are active) */
.${playtimeReportsClass}__active-filters {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  padding: 2px 8px 8px;
}

.${playtimeReportsClass}__pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  background: rgba(255, 255, 255, 0.1);
  color: #dcdedf;
  flex: 0 0 auto;
}

.${playtimeReportsClass}__pill--accent {
  background: rgba(26, 159, 255, 0.22);
  color: #c2e6ff;
}

.${playtimeReportsClass}__pill--clear {
  cursor: pointer;
  scroll-margin-top: 20px;
  scroll-margin-bottom: 20px;
}

.${playtimeReportsClass}__pill--clear:not(.DialogButton).gpfocus,
.${playtimeReportsClass}__pill--clear:not(.DialogButton):focus {
  background: #ffffff;
  color: #0e141b;
  outline: none;
}

/* ======================== BODY CONTENT ======================== */
.${playtimeReportsClass}__body {
  max-width: ${PLAYTIME_CONTENT_MAX_WIDTH}px;
  width: 100%;
  min-width: 0;
  margin: 0 auto;
  padding: ${space.md}px ${PLAYTIME_PAGE_GUTTER} ${space.xl}px;
  display: flex;
  flex-direction: column;
  gap: ${space.lg}px;
  box-sizing: border-box;
}

/* Shared section-heading rows keep report and manage screens aligned. */
.${playtimeReportsClass}__usage-eyebrow,
.${playtimeReportsClass}__daily-header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 4px 12px;
  min-width: 0;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.06em;
  line-height: 1.35;
  text-transform: uppercase;
  color: #8b929a;
  overflow-wrap: anywhere;
}

/* ======================== STEAMOS STORAGE SCOPE PILLS & KPI STRIP ======================== */
.${playtimeReportsClass}__scope-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 14px;
}

.${playtimeReportsClass}__scope-pills {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

.${playtimeReportsClass}__scope-pill {
  display: inline-flex;
  align-items: center;
  gap: 12px;
  padding: 9px 22px 10px 16px;
  border-radius: 40px;
  background: transparent;
  color: #8b929a;
  cursor: pointer;
  scroll-margin-top: 20px;
  scroll-margin-bottom: 20px;
  transition: background 140ms ease, color 140ms ease, box-shadow 140ms ease;
}

.${playtimeReportsClass}__scope-pill.is-selected {
  background: #2f353f;
  color: #ffffff;
}

.${playtimeReportsClass}__scope-pill.gpfocus,
.${playtimeReportsClass}__scope-pill:focus {
  background: #ffffff;
  color: #0e141b;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.35);
  outline: none;
}

.${playtimeReportsClass}__scope-icon {
  width: 20px;
  height: 20px;
  flex: 0 0 20px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.${playtimeReportsClass}__scope-text {
  display: flex;
  flex-direction: column;
  line-height: 1.22;
}

.${playtimeReportsClass}__scope-title {
  font-size: 14px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.${playtimeReportsClass}__scope-star {
  color: #ffc53d;
  font-size: 12px;
}

.${playtimeReportsClass}__scope-pill.gpfocus .${playtimeReportsClass}__scope-star,
.${playtimeReportsClass}__scope-pill:focus .${playtimeReportsClass}__scope-star {
  color: #b57b00;
}

.${playtimeReportsClass}__scope-sub {
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  opacity: 0.78;
  margin-top: 2px;
}

.${playtimeReportsClass}__kpi-strip {
  display: flex;
  align-items: center;
  gap: 18px;
  margin-left: auto;
}

.${playtimeReportsClass}__kpi {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  line-height: 1.2;
}

.${playtimeReportsClass}__kpi-value {
  font-size: 16px;
  font-weight: 700;
  color: #ffffff;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.${playtimeReportsClass}__kpi-label {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #8b929a;
  margin-top: 2px;
  white-space: nowrap;
}

/* ======================== STEAMOS STORAGE USAGE BAR & DOT LEGEND ======================== */
.${playtimeReportsClass}__usage-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.${playtimeReportsClass}__usage-track {
  display: flex;
  flex-direction: row;
  overflow: hidden;
  width: 100%;
  height: 9px;
  border-radius: 10px;
  background: repeating-linear-gradient(
    315deg,
    #363d48,
    #363d48 10px,
    #3d4450 10px,
    #3d4450 20px
  );
}

.${playtimeReportsClass}__usage-seg {
  height: 100%;
  transition: width 220ms ease;
}

.${playtimeReportsClass}__usage-seg + .${playtimeReportsClass}__usage-seg {
  box-shadow: inset 1px 0 0 rgba(14, 20, 27, 0.45);
}

.${playtimeReportsClass}__usage-legend {
  display: flex;
  flex-direction: row;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 14px;
  margin-top: 2px;
}

.${playtimeReportsClass}__usage-item {
  display: inline-flex;
  align-items: center;
  white-space: nowrap;
}

.${playtimeReportsClass}__usage-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  display: inline-block;
  margin-right: 5px;
  flex: 0 0 8px;
}

.${playtimeReportsClass}__usage-name {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.5px;
  text-transform: uppercase;
  color: #ffffff;
  margin-right: 5px;
}

.${playtimeReportsClass}__usage-num {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.5px;
  text-transform: uppercase;
  color: #b8bcbf;
  font-variant-numeric: tabular-nums;
}

/* ======================== COMPACT DAILY ACTIVITY STRIP ======================== */
.${playtimeReportsClass}__daily-card {
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid rgba(255, 255, 255, 0.06);
  border-radius: 6px;
  padding: 10px 14px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.${playtimeReportsClass}__daily-detail {
  color: #dcdedf;
  font-weight: 600;
  text-transform: none;
  letter-spacing: 0;
  font-size: 12px;
  line-height: 1.35;
  min-width: 0;
  overflow-wrap: anywhere;
}

.${playtimeReportsClass}__daily-bars {
  display: grid;
  gap: 6px;
  align-items: end;
  height: 74px;
}

.${playtimeReportsClass}__daily-bars.is-monthly {
  gap: 3px;
  height: 70px;
}

.${playtimeReportsClass}__daily-col {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  height: 100%;
  justify-content: flex-end;
  cursor: pointer;
  border-radius: 4px;
  padding: 2px 3px;
  box-sizing: border-box;
  scroll-margin-top: 20px;
  scroll-margin-bottom: 20px;
  transition: background 120ms ease;
}

.${playtimeReportsClass}__daily-bars.is-monthly .${playtimeReportsClass}__daily-col {
  padding: 2px 1px;
}

.${playtimeReportsClass}__daily-col.is-selected {
  background: rgba(255, 255, 255, 0.08);
}

.${playtimeReportsClass}__daily-col.gpfocus,
.${playtimeReportsClass}__daily-col:focus {
  background: #3d4450;
  outline: none;
}

.${playtimeReportsClass}__daily-track {
  width: 100%;
  flex: 1;
  display: flex;
  align-items: flex-end;
  background: rgba(255, 255, 255, 0.04);
  border-radius: 3px;
  overflow: hidden;
}

.${playtimeReportsClass}__daily-col.is-weekend .${playtimeReportsClass}__daily-track {
  background: rgba(164, 92, 255, 0.11);
}

.${playtimeReportsClass}__daily-fill {
  width: 100%;
  background: linear-gradient(180deg, #43b4ff 0%, #1a9fff 100%);
  border-radius: 3px 3px 0 0;
  min-height: 2px;
}

.${playtimeReportsClass}__daily-col.is-weekend .${playtimeReportsClass}__daily-fill {
  background: linear-gradient(180deg, #bc8cff 0%, #9b5cff 100%);
}

.${playtimeReportsClass}__daily-fill.is-zero {
  background: rgba(255, 255, 255, 0.08);
  height: 2px;
}

.${playtimeReportsClass}__daily-col.is-weekend .${playtimeReportsClass}__daily-fill.is-zero {
  background: rgba(164, 92, 255, 0.28);
}

.${playtimeReportsClass}__daily-label {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.03em;
  text-transform: uppercase;
  color: #8b929a;
  white-space: nowrap;
}

.${playtimeReportsClass}__daily-bars.is-monthly .${playtimeReportsClass}__daily-label {
  font-size: 9px;
  letter-spacing: 0;
  font-variant-numeric: tabular-nums;
}

.${playtimeReportsClass}__daily-col.is-weekend .${playtimeReportsClass}__daily-label {
  color: #c2a2ff;
}

.${playtimeReportsClass}__daily-col.is-selected .${playtimeReportsClass}__daily-label,
.${playtimeReportsClass}__daily-col.gpfocus .${playtimeReportsClass}__daily-label {
  color: #ffffff;
}

/* ======================== STEAMOS STORAGE LIST HEADER ======================== */
.${playtimeReportsClass}__list-header {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 8px;
  min-width: 0;
  padding: 4px 8px 6px;
  color: #ffffff;
}

.${playtimeReportsClass}__list-title {
  color: #ffffff;
  font-weight: 600;
  font-size: 16px;
  line-height: 1.3;
  min-width: 0;
  overflow-wrap: anywhere;
}

.${playtimeReportsClass}__list-count {
  color: #8b929a;
  margin-left: 0;
  font-size: 15px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}

.${playtimeReportsClass}__list-rule {
  flex: 1 1 auto;
  min-width: 24px;
  height: 2px;
  margin: 0 6px;
  background-color: rgba(103, 112, 123, 0.3);
}

.${playtimeReportsClass}__list-controls {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex: 0 0 auto;
}

.${playtimeReportsClass}__header-btn {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 32px;
  padding: 0 11px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: #dcdedf;
  font-size: 14px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  scroll-margin-top: 20px;
  scroll-margin-bottom: 20px;
  transition: background 120ms ease, color 120ms ease;
}

.${playtimeReportsClass}__header-btn:not(.DialogButton).gpfocus,
.${playtimeReportsClass}__header-btn:not(.DialogButton):focus {
  background: #ffffff;
  color: #0e141b;
  outline: none;
}

.${playtimeReportsClass}__header-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: #1a9fff;
  color: #06131f;
  font-size: 11px;
  font-weight: 800;
}

.${playtimeReportsClass}__header-btn:not(.DialogButton).gpfocus .${playtimeReportsClass}__header-badge,
.${playtimeReportsClass}__header-btn:not(.DialogButton):focus .${playtimeReportsClass}__header-badge {
  background: #0e141b;
  color: #ffffff;
}

.${playtimeReportsClass}__header-btn.DialogButton {
  display: inline-flex !important;
  align-items: center !important;
  gap: 7px !important;
  width: auto !important;
  min-width: 0 !important;
  height: 32px !important;
  padding: 0 11px !important;
  font-size: 14px !important;
  font-weight: 500 !important;
  line-height: 1.2 !important;
  white-space: nowrap;
}

/* ======================== STEAMOS STORAGE GAME ROWS ======================== */
.${playtimeReportsClass}__game-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.${playtimeReportsClass}__game-row {
  display: flex;
  flex-direction: row;
  align-items: center;
  padding: 8px 10px;
  border-radius: 4px;
  color: #ffffff;
  cursor: pointer;
  transition: background-color 140ms ease;
  scroll-margin-top: 20px;
  scroll-margin-bottom: 24px;
}

.${playtimeReportsClass}__game-row.gpfocus,
.${playtimeReportsClass}__game-row:focus {
  background-color: #3d4450;
  outline: none;
}

.${playtimeReportsClass}__cover-wrap {
  flex: 0 0 auto;
  position: relative;
  overflow: hidden;
  border-radius: 3px;
  background: #0e141b;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.42);
  transition: transform 180ms ease;
}

.${playtimeReportsClass}__game-row.gpfocus .${playtimeReportsClass}__cover-wrap,
.${playtimeReportsClass}__game-row:focus .${playtimeReportsClass}__cover-wrap {
  transform: scale(1.04);
}

.${playtimeReportsClass}__cover-img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.${playtimeReportsClass}__cover-placeholder {
  width: 100%;
  height: 100%;
  position: relative;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  padding: 5px 7px;
  box-sizing: border-box;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 3px;
  background: linear-gradient(135deg, #21344a 0%, #111924 100%);
  color: rgba(235, 240, 245, 0.85);
}

.${playtimeReportsClass}__cover-placeholder-badge {
  position: absolute;
  top: 4px;
  right: 5px;
  width: 12px;
  height: 12px;
  opacity: 0.45;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.${playtimeReportsClass}__cover-placeholder-badge svg {
  width: 12px;
  height: 12px;
  display: block;
}

.${playtimeReportsClass}__cover-placeholder-title {
  font-size: 10px;
  font-weight: 700;
  line-height: 1.18;
  letter-spacing: 0.01em;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  text-overflow: ellipsis;
  word-break: break-word;
  padding-right: 12px;
}

.${playtimeReportsClass}__row-info {
  display: flex;
  flex-direction: row;
  align-items: center;
  flex: 1 1 auto;
  min-width: 0;
  margin-left: 16px;
  gap: 16px;
}

.${playtimeReportsClass}__row-left {
  display: flex;
  flex-direction: column;
  justify-content: center;
  flex: 1 1 auto;
  min-width: 0;
  gap: 4px;
}

.${playtimeReportsClass}__row-title-line {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.${playtimeReportsClass}__row-name {
  font-size: 16px;
  font-weight: 500;
  line-height: 20px;
  color: #ffffff;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.${playtimeReportsClass}__row-tag {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 3px;
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  background: rgba(26, 159, 255, 0.2);
  color: #66c0f4;
  flex: 0 0 auto;
}

.${playtimeReportsClass}__row-meta {
  display: flex;
  flex-direction: row;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px 16px;
}

.${playtimeReportsClass}__meta-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.5px;
  text-transform: uppercase;
  color: #8b929a;
  white-space: nowrap;
}

.${playtimeReportsClass}__game-row.gpfocus .${playtimeReportsClass}__meta-item,
.${playtimeReportsClass}__game-row:focus .${playtimeReportsClass}__meta-item {
  color: #dcdedf;
}

.${playtimeReportsClass}__meta-item svg {
  width: 13px;
  height: 13px;
  opacity: 0.85;
  flex: 0 0 13px;
}

.${playtimeReportsClass}__row-bar-track {
  width: 100%;
  max-width: 340px;
  height: 3px;
  border-radius: 2px;
  background: rgba(255, 255, 255, 0.08);
  overflow: hidden;
  margin-top: 2px;
}

.${playtimeReportsClass}__row-bar-fill {
  height: 100%;
  border-radius: 2px;
}

.${playtimeReportsClass}__row-right {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  flex: 0 0 auto;
  text-align: right;
}

.${playtimeReportsClass}__row-time-stack {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
}

.${playtimeReportsClass}__row-duration {
  font-size: 15px;
  font-weight: 700;
  letter-spacing: 0.02em;
  color: #ffffff;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.${playtimeReportsClass}__row-share {
  font-size: 11px;
  font-weight: 600;
  color: #8b929a;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.${playtimeReportsClass}__game-row.gpfocus .${playtimeReportsClass}__row-share,
.${playtimeReportsClass}__game-row:focus .${playtimeReportsClass}__row-share {
  color: #dcdedf;
}

.${playtimeReportsClass}__row-chevron {
  color: #67707b;
  opacity: 0;
  transform: translateX(-3px);
  transition: opacity 120ms ease, transform 120ms ease, color 120ms ease;
}

.${playtimeReportsClass}__game-row.gpfocus .${playtimeReportsClass}__row-chevron,
.${playtimeReportsClass}__game-row:focus .${playtimeReportsClass}__row-chevron {
  opacity: 1;
  transform: translateX(0);
  color: #ffffff;
}

.${playtimeReportsClass}__action-btn.DialogButton {
  padding: 6px 14px !important;
  min-width: 0 !important;
  width: auto !important;
  font-size: 12px !important;
  line-height: 1.3 !important;
}

/* ======================== GAME ACTIVITY HEADER & HERO WASH ======================== */
.${playtimeReportsClass}__activity-header-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: nowrap;
  gap: 10px 16px;
  min-width: 0;
}

.${playtimeReportsClass}__activity-tabs-bar {
  margin-top: 12px;
}

.${playtimeReportsClass}__activity-identity {
  display: flex;
  align-items: center;
  flex-wrap: nowrap;
  gap: 14px;
  min-width: 0;
  flex: 1 1 0;
}

.${playtimeReportsClass}__activity-mini-cover {
  width: 82px;
  height: 38px;
  border-radius: 3px;
  overflow: hidden;
  flex: 0 0 82px;
  position: relative;
  background: #0e141b;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.45);
  border: 1px solid rgba(255, 255, 255, 0.1);
}

.${playtimeReportsClass}__activity-title-block {
  display: flex;
  flex-direction: column;
  flex: 1 1 0;
  min-width: 0;
  gap: 4px;
}

.${playtimeReportsClass}__activity-title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 8px;
  min-width: 0;
}

.${playtimeReportsClass}__activity-title {
  font-size: 18px;
  font-weight: 700;
  line-height: 1.25;
  color: #ffffff;
  min-width: 0;
  overflow-wrap: anywhere;
}

.${playtimeReportsClass}__activity-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  background: rgba(255, 255, 255, 0.09);
  color: #dcdedf;
  flex: 0 0 auto;
  white-space: nowrap;
}

.${playtimeReportsClass}__activity-badge--accent {
  background: rgba(26, 159, 255, 0.2);
  color: #8fd3ff;
}

.${playtimeReportsClass}__activity-badge--merged {
  background: rgba(164, 92, 255, 0.2);
  color: #d6beff;
}

.${playtimeReportsClass}__activity-subtitle {
  font-size: 11px;
  font-weight: 600;
  color: #8b929a;
  letter-spacing: 0.03em;
  line-height: 1.3;
  text-transform: uppercase;
  min-width: 0;
  overflow-wrap: anywhere;
}

.${playtimeReportsClass}__activity-scroll-host {
  position: relative;
  min-height: 100%;
  width: 100%;
}

.${playtimeReportsClass}__hero-wash {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 140px;
  overflow: hidden;
  pointer-events: none;
  z-index: 0;
  -webkit-mask-image: linear-gradient(180deg, rgba(0, 0, 0, 0.85) 0%, rgba(0, 0, 0, 0.32) 52%, rgba(0, 0, 0, 0) 100%);
  mask-image: linear-gradient(180deg, rgba(0, 0, 0, 0.85) 0%, rgba(0, 0, 0, 0.32) 52%, rgba(0, 0, 0, 0) 100%);
}

.${playtimeReportsClass}__hero-wash-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  filter: blur(18px) saturate(1.1) brightness(0.42);
  transform: scale(1.12);
  opacity: 0.52;
  display: block;
}

.${playtimeReportsClass}__hero-wash-tint {
  width: 100%;
  height: 100%;
  opacity: 0.45;
}

.${playtimeReportsClass}__activity-body {
  position: relative;
  z-index: 1;
}

/* ======================== 12-MONTH ACTIVITY CHART ======================== */
.${playtimeReportsClass}__month-bars {
  display: grid;
  grid-template-columns: repeat(12, minmax(0, 1fr));
  gap: 6px;
  align-items: end;
  height: 66px;
}

/* Monthly columns can stack one segment per device; keep thin bars separable. */
.${playtimeReportsClass}__month-bars .${playtimeReportsClass}__daily-track,
.${playtimeReportsClass}__daily-bars.is-monthly .${playtimeReportsClass}__daily-track {
  border-radius: 3px;
  background: rgba(255, 255, 255, 0.055);
}

.${playtimeReportsClass}__month-bars .${playtimeReportsClass}__daily-stack,
.${playtimeReportsClass}__daily-bars.is-monthly .${playtimeReportsClass}__daily-stack {
  border-radius: 3px 3px 0 0;
}

.${playtimeReportsClass}__month-bars .${playtimeReportsClass}__daily-seg + .${playtimeReportsClass}__daily-seg,
.${playtimeReportsClass}__daily-bars.is-monthly .${playtimeReportsClass}__daily-seg + .${playtimeReportsClass}__daily-seg {
  border-bottom-color: rgba(9, 14, 19, 0.75);
}

.${playtimeReportsClass}__daily-col.is-month-filter {
  background: rgba(26, 159, 255, 0.18);
  box-shadow: inset 0 0 0 1px rgba(26, 159, 255, 0.5);
}

.${playtimeReportsClass}__daily-col.is-month-filter .${playtimeReportsClass}__daily-fill:not(.is-zero) {
  background: linear-gradient(180deg, #7cd0ff 0%, #2aa8ff 100%);
}

.${playtimeReportsClass}__daily-col.is-month-filter .${playtimeReportsClass}__daily-label {
  color: #ffffff;
}

.${playtimeReportsClass}__filter-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  background: rgba(26, 159, 255, 0.22);
  color: #c2e6ff;
  cursor: pointer;
  white-space: nowrap;
  scroll-margin-top: 20px;
  scroll-margin-bottom: 20px;
  transition: background 120ms ease, color 120ms ease;
}

.${playtimeReportsClass}__filter-chip:not(.DialogButton).gpfocus,
.${playtimeReportsClass}__filter-chip:not(.DialogButton):focus {
  background: #ffffff;
  color: #0e141b;
  outline: none;
}

.${playtimeReportsClass}__filter-chip.DialogButton,
.${playtimeReportsClass}__pill--clear.DialogButton {
  width: auto !important;
  min-width: 0 !important;
  height: 28px !important;
  padding: 0 10px !important;
  font-size: 11px !important;
  line-height: 1.2 !important;
  white-space: nowrap;
}

/* ======================== STEAMOS STORAGE SESSION ROWS ======================== */
.${playtimeReportsClass}__session-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.${playtimeReportsClass}__session-row {
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 14px;
  padding: 9px 12px;
  border-radius: 4px;
  color: #ffffff;
  cursor: pointer;
  scroll-margin-top: 20px;
  scroll-margin-bottom: 24px;
  transition: background-color 140ms ease;
}

.${playtimeReportsClass}__session-row.gpfocus,
.${playtimeReportsClass}__session-row:focus {
  background-color: #3d4450;
  outline: none;
}

.${playtimeReportsClass}__date-tile {
  width: 52px;
  height: 44px;
  flex: 0 0 52px;
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid rgba(255, 255, 255, 0.07);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  line-height: 1.05;
}

.${playtimeReportsClass}__date-tile.is-weekend {
  background: rgba(164, 92, 255, 0.14);
  border-color: rgba(164, 92, 255, 0.28);
}

.${playtimeReportsClass}__date-tile-month {
  font-size: 9px;
  font-weight: 800;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #8b929a;
}

.${playtimeReportsClass}__date-tile.is-weekend .${playtimeReportsClass}__date-tile-month {
  color: #c2a2ff;
}

.${playtimeReportsClass}__date-tile-day {
  font-size: 16px;
  font-weight: 800;
  color: #ffffff;
  font-variant-numeric: tabular-nums;
  margin-top: 1px;
}

.${playtimeReportsClass}__session-main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.${playtimeReportsClass}__session-top {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.${playtimeReportsClass}__session-range {
  font-size: 15px;
  font-weight: 500;
  color: #ffffff;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.${playtimeReportsClass}__session-weekday {
  font-size: 12px;
  font-weight: 600;
  color: #8b929a;
  flex: 0 0 auto;
}

.${playtimeReportsClass}__session-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 14px;
}

.${playtimeReportsClass}__session-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  display: inline-block;
  flex: 0 0 7px;
}

.${playtimeReportsClass}__tag-manual {
  padding: 1px 6px;
  border-radius: 3px;
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  background: rgba(255, 197, 61, 0.18);
  color: #ffd675;
  flex: 0 0 auto;
}

.${playtimeReportsClass}__session-bar-track {
  width: 100%;
  max-width: 300px;
  height: 3px;
  border-radius: 2px;
  background: rgba(255, 255, 255, 0.08);
  overflow: hidden;
  margin-top: 1px;
}

.${playtimeReportsClass}__session-bar-fill {
  height: 100%;
  border-radius: 2px;
  background: #1a9fff;
}

.${playtimeReportsClass}__session-bar-fill.is-weekend {
  background: #9b5cff;
}

.${playtimeReportsClass}__session-bar-fill.is-negative {
  background: #e67e22;
}

.${playtimeReportsClass}__session-right {
  flex: 0 0 auto;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  text-align: right;
}

.${playtimeReportsClass}__session-duration {
  font-size: 15px;
  font-weight: 700;
  color: #ffffff;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.${playtimeReportsClass}__session-duration.is-negative {
  color: #ffad66;
}

.${playtimeReportsClass}__session-share {
  font-size: 11px;
  font-weight: 600;
  color: #8b929a;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.${playtimeReportsClass}__session-row.gpfocus .${playtimeReportsClass}__meta-item,
.${playtimeReportsClass}__session-row:focus .${playtimeReportsClass}__meta-item,
.${playtimeReportsClass}__session-row.gpfocus .${playtimeReportsClass}__session-share,
.${playtimeReportsClass}__session-row:focus .${playtimeReportsClass}__session-share,
.${playtimeReportsClass}__session-row.gpfocus .${playtimeReportsClass}__session-weekday,
.${playtimeReportsClass}__session-row:focus .${playtimeReportsClass}__session-weekday {
  color: #dcdedf;
}

.${playtimeReportsClass}__pager {
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-top: 6px;
}

.${playtimeReportsClass}__pager-label {
  flex: 1 1 auto;
  min-width: 0;
  text-align: center;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.3;
  color: #8b929a;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}

/* ======================== STACKED DAILY BARS ======================== */
.${playtimeReportsClass}__daily-stack {
  width: 100%;
  display: flex;
  flex-direction: column-reverse;
  border-radius: 3px 3px 0 0;
  overflow: hidden;
  min-height: 2px;
}

.${playtimeReportsClass}__daily-stack.is-zero {
  height: 2px;
  background: rgba(255, 255, 255, 0.08);
}

.${playtimeReportsClass}__daily-col.is-weekend .${playtimeReportsClass}__daily-stack.is-zero {
  background: rgba(164, 92, 255, 0.28);
}

.${playtimeReportsClass}__daily-seg {
  width: 100%;
  min-height: 2px;
}

.${playtimeReportsClass}__daily-seg + .${playtimeReportsClass}__daily-seg {
  border-bottom: 1px solid rgba(14, 20, 27, 0.6);
}

.${playtimeReportsClass}__daily-breakdown {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 14px;
  padding-top: 6px;
  border-top: 1px solid rgba(255, 255, 255, 0.06);
}

.${playtimeReportsClass}__daily-breakdown-items {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 12px;
}

/* ======================== 24H DAY TIMELINE & EXPANDABLE DRAWERS (DAILY REPORT) ======================== */
/* One compact row by default; overlapping sessions grow the track and set lane
   offsets (inline top/height) on each block. */
.${playtimeReportsClass}__timeline-track {
  position: relative;
  height: 28px;
  border-radius: 3px;
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid rgba(255, 255, 255, 0.09);
  overflow: visible;
  transition: height 160ms ease;
}

.${playtimeReportsClass}__timeline-gridline {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 1px;
  background: rgba(255, 255, 255, 0.09);
  pointer-events: none;
}

.${playtimeReportsClass}__timeline-block {
  position: absolute;
  top: 5px;
  height: 18px;
  box-sizing: border-box;
  border-radius: 3px;
  cursor: pointer;
  z-index: 1;
  box-shadow: inset 0 0 0 1px rgba(8, 12, 17, 0.45);
  transition: filter 120ms ease, box-shadow 120ms ease, transform 120ms ease;
}

.${playtimeReportsClass}__timeline-block.is-selected {
  box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.82);
  filter: brightness(1.16);
  z-index: 2;
}

.${playtimeReportsClass}__timeline-block.gpfocus,
.${playtimeReportsClass}__timeline-block:focus {
  box-shadow: 0 0 0 2px #ffffff, 0 0 10px rgba(255, 255, 255, 0.35);
  filter: brightness(1.26) saturate(1.08);
  outline: none;
  z-index: 3;
}

.${playtimeReportsClass}__timeline-axis {
  display: flex;
  justify-content: space-between;
  gap: 2px;
  font-size: 10px;
  font-weight: 700;
  line-height: 1.2;
  color: #8b929a;
  font-variant-numeric: tabular-nums;
}

.${playtimeReportsClass}__timeline-axis span {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
}

.${playtimeReportsClass}__game-group {
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.025);
  border: 1px solid rgba(255, 255, 255, 0.06);
  overflow: hidden;
}

.${playtimeReportsClass}__game-group.is-highlighted {
  border-color: rgba(26, 159, 255, 0.48);
}

.${playtimeReportsClass}__drawer {
  padding: 8px 12px 10px;
  background: rgba(0, 0, 0, 0.22);
  border-top: 1px solid rgba(255, 255, 255, 0.06);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.${playtimeReportsClass}__drawer-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
  padding: 8px 10px;
  border-radius: 5px;
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid transparent;
}

.${playtimeReportsClass}__drawer-row.is-selected {
  background: rgba(26, 159, 255, 0.16);
  border-color: rgba(26, 159, 255, 0.45);
}

.${playtimeReportsClass}__drawer-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

/* ======================== MANAGE PLAYTIME & SESSION EDITOR MODALS ======================== */
.${playtimeReportsClass}__manage-modal {
  display: flex;
  flex-direction: column;
  width: min(660px, 88vw);
  max-width: 100%;
  /* Reserve Steam's top/bottom chrome (~80px) plus ModalPosition + DialogContent padding (~88px). */
  height: min(460px, calc(100vh - 168px));
  max-height: calc(100vh - 168px);
  min-width: 0;
  box-sizing: border-box;
  overflow: hidden;
}

.${playtimeReportsClass}__manage-modal .DialogHeader {
  margin-bottom: 2px !important;
  line-height: 24px !important;
  font-size: 20px !important;
  flex-shrink: 0;
}

.${playtimeReportsClass}__modal-subtitle {
  margin: 0 0 4px 0 !important;
  font-size: 12px !important;
  line-height: 1.3 !important;
  color: #8b929a !important;
  flex-shrink: 0;
}

.${playtimeReportsClass}__modal-tabs {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 2px 0 6px;
  margin-bottom: 6px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  flex-shrink: 0;
}

.${playtimeReportsClass}__modal-tabs-center {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  flex: 1 1 auto;
  min-width: 0;
}

.${playtimeReportsClass}__manage-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 2px 4px 6px;
  scroll-padding-top: 10px;
  scroll-padding-bottom: 14px;
  box-sizing: border-box;
}

.${playtimeReportsClass}__manage-modal .DialogControlsSection:not(:first-child) {
  margin-top: 8px !important;
}

.${playtimeReportsClass}__manage-modal .SettingsDialogSubHeader {
  line-height: 20px;
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: #8b929a;
  margin-bottom: 4px;
}

.${playtimeReportsClass}__adj-summary {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  align-items: center;
  gap: 6px 12px;
  padding: 7px 14px;
  border-radius: 2px;
  background: #23262e;
}

.${playtimeReportsClass}__adj-summary-label {
  font-size: 11px;
  font-weight: 600;
  color: #8b929a;
}

.${playtimeReportsClass}__adj-summary-value {
  font-size: 17px;
  font-weight: 700;
  color: #ffffff;
  font-variant-numeric: tabular-nums;
}

.${playtimeReportsClass}__adj-summary-delta {
  padding: 3px 9px;
  border-radius: 2px;
  font-size: 12px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  background: rgba(255, 255, 255, 0.06);
  color: #b8bcbf;
}

.${playtimeReportsClass}__adj-summary-delta.is-positive {
  background: rgba(91, 163, 43, 0.24);
  color: #b7e46b;
}

.${playtimeReportsClass}__adj-summary-delta.is-negative {
  background: rgba(236, 93, 94, 0.2);
  color: #ffb1a7;
}

.${playtimeReportsClass}__adj-summary-right {
  text-align: right;
}

.${playtimeReportsClass}__adj-nudges > button.DialogButton,
.${playtimeReportsClass}__stepper-row > button.DialogButton,
.${playtimeReportsClass}__adj-actions > button.DialogButton {
  min-width: 0 !important;
  width: 100%;
  box-sizing: border-box;
  padding-inline: 3px !important;
  min-height: 34px !important;
  padding-block: 5px !important;
}

.${playtimeReportsClass}__adj-nudges {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 6px;
}

.${playtimeReportsClass}__adj-steppers {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

.${playtimeReportsClass}__session-fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.${playtimeReportsClass}__stepper-box {
  background: #23262e;
  border-radius: 2px;
  padding: 6px 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.${playtimeReportsClass}__stepper-label {
  font-size: 11px;
  font-weight: 600;
  color: #8b929a;
  text-align: center;
}

.${playtimeReportsClass}__stepper-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(30px, auto) minmax(0, 1fr);
  align-items: center;
  gap: 5px;
}

.${playtimeReportsClass}__stepper-value {
  text-align: center;
  font-size: 17px;
  font-weight: 700;
  color: #ffffff;
  font-variant-numeric: tabular-nums;
}

.${playtimeReportsClass}__adj-actions {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

/* Native SteamOS Field-style interactive rows (#23262e resting -> #3d4450 light gray focus, per sp.css). */
.${playtimeReportsClass}__session-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  width: 100%;
  min-height: 50px;
  padding: 10px 14px;
  border-radius: 2px;
  background: #23262e;
  color: #dcdedf;
  cursor: pointer;
  box-sizing: border-box;
  transition: background-color 120ms ease, color 120ms ease;
}

.${playtimeReportsClass}__session-item:hover:not(.gpfocus):not(:focus) {
  background: #2d323c;
}

.${playtimeReportsClass}__session-item.gpfocus,
.${playtimeReportsClass}__session-item:focus {
  background: #3d4450;
  color: #ffffff;
  outline: none;
}

.${playtimeReportsClass}__session-item-main {
  flex: 1 1 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.${playtimeReportsClass}__session-item-title {
  font-size: 15px;
  font-weight: 500;
  line-height: 1.3;
  color: #ffffff;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.${playtimeReportsClass}__session-item-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 13px;
  color: #8b929a;
  line-height: 1.3;
}

.${playtimeReportsClass}__session-item.gpfocus .${playtimeReportsClass}__session-item-meta,
.${playtimeReportsClass}__session-item:focus .${playtimeReportsClass}__session-item-meta {
  color: #dcdedf;
}

.${playtimeReportsClass}__session-item-right {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
}

.${playtimeReportsClass}__session-item-duration {
  font-size: 15px;
  font-weight: 700;
  color: #ffffff;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.${playtimeReportsClass}__session-item-affordance {
  color: #8b929a;
  font-size: 18px;
  line-height: 1;
}

.${playtimeReportsClass}__session-item.gpfocus .${playtimeReportsClass}__session-item-affordance,
.${playtimeReportsClass}__session-item:focus .${playtimeReportsClass}__session-item-affordance {
  color: #ffffff;
}

.${playtimeReportsClass}__session-tag {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 2px;
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  background: rgba(102, 192, 244, 0.16);
  color: #66c0f4;
}

.${playtimeReportsClass}__session-tag--short {
  background: rgba(255, 197, 61, 0.18);
  color: #ffc53d;
}

.${playtimeReportsClass}__session-item.gpfocus .${playtimeReportsClass}__session-tag,
.${playtimeReportsClass}__session-item:focus .${playtimeReportsClass}__session-tag {
  background: rgba(102, 192, 244, 0.26);
  color: #c2e6ff;
}

.${playtimeReportsClass}__session-item.gpfocus .${playtimeReportsClass}__session-tag--short,
.${playtimeReportsClass}__session-item:focus .${playtimeReportsClass}__session-tag--short {
  background: rgba(255, 197, 61, 0.28);
  color: #ffe08a;
}

.${playtimeReportsClass}__picker-thumb {
  width: 78px;
  height: 36px;
  flex-shrink: 0;
}

.${playtimeReportsClass}__modal-footer {
  margin-top: 0 !important;
  padding-top: 8px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  flex-shrink: 0;
}

.${playtimeReportsClass}__modal-footer-two {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.${playtimeReportsClass}__modal-footer-single {
  display: flex;
  justify-content: flex-end;
}

.${playtimeReportsClass}__modal-footer-single > button.DialogButton {
  min-width: 160px;
  width: auto;
}

.${playtimeReportsClass}__adj-danger.DialogButton,
.${playtimeReportsClass}__adj-danger-field button.DialogButton {
  background: rgba(236, 93, 94, 0.18);
  color: #ffb1a7;
}

/* Native sp.css DialogButton.Destructive.gpfocus: #de3618 background, #ffffff text. */
.${playtimeReportsClass}__adj-danger.DialogButton.gpfocus,
.${playtimeReportsClass}__adj-danger.DialogButton:focus,
.${playtimeReportsClass}__adj-danger-field button.DialogButton.gpfocus,
.${playtimeReportsClass}__adj-danger-field button.DialogButton:focus {
  background: #de3618;
  color: #ffffff;
}

.${playtimeReportsClass}__inline-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 30px;
  padding: 0 11px;
  border: 0;
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.11);
  color: #ffffff;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: background 120ms ease, color 120ms ease;
}

.${playtimeReportsClass}__inline-btn.DialogButton {
  display: inline-flex !important;
  align-items: center !important;
  justify-content: center !important;
  gap: 5px !important;
  width: auto !important;
  min-width: 0 !important;
  height: 30px !important;
  padding: 0 11px !important;
  font-size: 12px !important;
  font-weight: 600 !important;
  line-height: 1.2 !important;
  white-space: nowrap;
}

.${playtimeReportsClass}__inline-btn--danger {
  background: rgba(224, 82, 82, 0.22);
  color: #ff9c9c;
}

/* ======================== TRACKING RULES (STEAMOS SETTINGS) ======================== */
.${playtimeReportsClass}__tracking-status-val {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 14px;
  font-weight: 600;
  color: #dcdedf;
  white-space: nowrap;
}

.${playtimeReportsClass}__tracking-dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 999px;
  flex-shrink: 0;
}

.${playtimeReportsClass}__tracking-dot--default { background: #a1bf07; }
.${playtimeReportsClass}__tracking-dot--pause { background: #ffc53d; }
.${playtimeReportsClass}__tracking-dot--hidden { background: #66c0f4; }
.${playtimeReportsClass}__tracking-dot--ignore { background: #ec5d5e; }

.${playtimeReportsClass}__tracking-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding: 10px 16px;
  min-height: 54px;
  border-radius: 2px;
  background: #23262e;
  box-sizing: border-box;
  transition: background 110ms ease;
}

.${playtimeReportsClass}__tracking-row--compact {
  padding: 8px 12px;
  min-height: 46px;
}

.${playtimeReportsClass}__tracking-row + .${playtimeReportsClass}__tracking-row {
  margin-top: 6px;
}

.${playtimeReportsClass}__tracking-row.gpfocuswithin,
.${playtimeReportsClass}__tracking-row:focus-within {
  background: #3d4450;
}

.${playtimeReportsClass}__tracking-row-left {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: 1 1 0;
  min-width: 0;
}

.${playtimeReportsClass}__tracking-row-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1 1 0;
  min-width: 0;
}

.${playtimeReportsClass}__tracking-row-name {
  font-size: 15px;
  font-weight: 500;
  line-height: 20px;
  color: #dcdedf;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.${playtimeReportsClass}__tracking-row.gpfocuswithin .${playtimeReportsClass}__tracking-row-name,
.${playtimeReportsClass}__tracking-row:focus-within .${playtimeReportsClass}__tracking-row-name {
  color: #ffffff;
}

.${playtimeReportsClass}__tracking-row-desc {
  font-size: 12.5px;
  line-height: 16px;
  color: #b8bcbf;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.${playtimeReportsClass}__tracking-row.gpfocuswithin .${playtimeReportsClass}__tracking-row-desc,
.${playtimeReportsClass}__tracking-row:focus-within .${playtimeReportsClass}__tracking-row-desc {
  color: #dcdedf;
}

.${playtimeReportsClass}__tracking-row-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.${playtimeReportsClass}__tracking-dropdown.DialogButton {
  display: inline-flex !important;
  align-items: center !important;
  justify-content: space-between !important;
  gap: 10px !important;
  min-width: 184px !important;
  width: auto !important;
  min-height: 36px !important;
  padding: 7px 12px !important;
  font-size: 14px !important;
  background: rgba(255, 255, 255, 0.1);
  color: #dcdedf;
}

.${playtimeReportsClass}__tracking-dropdown.DialogButton.gpfocus,
.${playtimeReportsClass}__tracking-dropdown.DialogButton:focus {
  background: #ffffff !important;
  color: #0e141b !important;
}

.${playtimeReportsClass}__tracking-remove-btn.DialogButton {
  display: inline-flex !important;
  align-items: center !important;
  justify-content: center !important;
  min-width: 36px !important;
  width: 36px !important;
  height: 36px !important;
  padding: 0 !important;
  background: rgba(255, 255, 255, 0.08);
  color: #b8bcbf;
}

.${playtimeReportsClass}__tracking-remove-btn.DialogButton.gpfocus,
.${playtimeReportsClass}__tracking-remove-btn.DialogButton:focus {
  background: #ffffff !important;
  color: #0e141b !important;
}

.${playtimeReportsClass}__tracking-effects {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.${playtimeReportsClass}__tracking-effect-tag {
  padding: 4px 9px;
  border-radius: 2px;
  background: rgba(255, 255, 255, 0.05);
  font-size: 11.5px;
  font-weight: 600;
  color: #b8bcbf;
  white-space: nowrap;
}

.${playtimeReportsClass}__tracking-effect-tag--on { color: #a1bf07; }
.${playtimeReportsClass}__tracking-effect-tag--off { color: #ffc53d; }
.${playtimeReportsClass}__tracking-effect-tag--hidden { color: #66c0f4; }
.${playtimeReportsClass}__tracking-effect-tag--excluded { color: #ffb1a7; }

/* Valve GameRecording RecordingModeOption cards (compact for 854x534 Steam Deck viewport) */
.${playtimeReportsClass}__tracking-mode-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.${playtimeReportsClass}__tracking-mode-card {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 10px 14px;
  border-radius: 3px;
  background: #23262e;
  color: #dcdedf;
  cursor: pointer;
  box-sizing: border-box;
  transition: background 120ms ease-out, color 100ms ease-out;
}

.${playtimeReportsClass}__tracking-mode-card.is-active {
  background: rgba(61, 68, 80, 0.63);
}

.${playtimeReportsClass}__tracking-mode-card.gpfocus,
.${playtimeReportsClass}__tracking-mode-card:focus {
  background: #ffffff;
  color: #0e141b;
  outline: none;
}

.${playtimeReportsClass}__tracking-pip {
  width: 18px;
  height: 18px;
  border-radius: 9px;
  background: #67707b;
  margin-top: 2px;
  flex-shrink: 0;
  box-sizing: border-box;
}

.${playtimeReportsClass}__tracking-mode-card.is-active .${playtimeReportsClass}__tracking-pip {
  border: 3px solid #dcdedf;
  background: #1a9fff;
}

.${playtimeReportsClass}__tracking-mode-card.gpfocus .${playtimeReportsClass}__tracking-pip,
.${playtimeReportsClass}__tracking-mode-card:focus .${playtimeReportsClass}__tracking-pip {
  border-color: #0e141b;
}

.${playtimeReportsClass}__tracking-mode-title {
  font-size: 14.5px;
  font-weight: 500;
  line-height: 19px;
}

.${playtimeReportsClass}__tracking-mode-desc {
  font-size: 12px;
  line-height: 15.5px;
  color: #b8bcbf;
  margin-top: 2px;
}

.${playtimeReportsClass}__tracking-mode-card.gpfocus .${playtimeReportsClass}__tracking-mode-desc,
.${playtimeReportsClass}__tracking-mode-card:focus .${playtimeReportsClass}__tracking-mode-desc {
  color: #384654;
}

.${playtimeReportsClass}__tracking-menu-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.${playtimeReportsClass}__tracking-menu-desc {
  font-size: 12px;
  opacity: 0.78;
}

.${playtimeReportsClass}__modal-footer--flat {
  margin-top: 0 !important;
  padding-top: 12px;
  border-top: 0;
  flex-shrink: 0;
}

/* ======================== LINKED GAMES MODAL (STEAMOS SETTINGS) ======================== */
.${playtimeReportsClass}__assoc-kpi {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  justify-content: center;
  gap: 1px;
  flex-shrink: 0;
  text-align: right;
}

.${playtimeReportsClass}__assoc-kpi-label {
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: #8b929a;
  white-space: nowrap;
}

.${playtimeReportsClass}__assoc-kpi-value {
  font-size: 15.5px;
  font-weight: 700;
  line-height: 1.2;
  color: #ffffff;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.${playtimeReportsClass}__session-item.is-selected {
  background: rgba(26, 159, 255, 0.14);
}

.${playtimeReportsClass}__session-item.is-selected.gpfocus,
.${playtimeReportsClass}__session-item.is-selected:focus {
  background: #3d4450;
}

.${playtimeReportsClass}__assoc-checkbox {
  width: 18px;
  height: 18px;
  border-radius: 3px;
  border: 2px solid #67707b;
  background: rgba(0, 0, 0, 0.22);
  color: transparent;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  box-sizing: border-box;
  transition: background-color 110ms ease, border-color 110ms ease, color 110ms ease;
}

.${playtimeReportsClass}__assoc-checkbox.is-checked {
  border-color: #1a9fff;
  background: #1a9fff;
  color: #ffffff;
}

.${playtimeReportsClass}__session-item.gpfocus .${playtimeReportsClass}__assoc-checkbox:not(.is-checked),
.${playtimeReportsClass}__session-item:focus .${playtimeReportsClass}__assoc-checkbox:not(.is-checked) {
  border-color: #dcdedf;
}

.${playtimeReportsClass}__assoc-existing-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  min-height: 46px;
  padding: 7px 12px;
  border-radius: 2px;
  background: rgba(35, 38, 46, 0.65);
  color: #b8bcbf;
  box-sizing: border-box;
  transition: background-color 110ms ease, color 110ms ease;
}

.${playtimeReportsClass}__assoc-existing-row.gpfocus,
.${playtimeReportsClass}__assoc-existing-row:focus {
  background: #3d4450;
  color: #ffffff;
  outline: none;
}

.${playtimeReportsClass}__tracking-mode-card--media {
  align-items: center;
}

.${playtimeReportsClass}__tracking-mode-card--media .${playtimeReportsClass}__tracking-pip {
  margin-top: 0;
}

/* ======================== LINKED GAMES PAGE (STEAMOS SETTINGS) ======================== */
.${playtimeReportsClass}__assoc-intro {
  margin: 0;
  font-size: 13.5px;
  line-height: 1.45;
  color: #b8bcbf;
  max-width: 74ch;
}

.${playtimeReportsClass}__assoc-groups {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.${playtimeReportsClass}__assoc-card {
  display: flex;
  flex-direction: column;
  border-radius: 2px;
  background: #23262e;
  overflow: hidden;
  transition: background-color 110ms ease;
}

.${playtimeReportsClass}__assoc-card.is-collapsed.gpfocuswithin,
.${playtimeReportsClass}__assoc-card.is-collapsed:focus-within,
.${playtimeReportsClass}__assoc-card.is-collapsed:hover {
  background: #3d4450;
}

.${playtimeReportsClass}__assoc-card-header-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 14px;
  box-sizing: border-box;
  transition: background-color 110ms ease;
}

.${playtimeReportsClass}__assoc-card-header-row.gpfocuswithin,
.${playtimeReportsClass}__assoc-card-header-row:focus-within,
.${playtimeReportsClass}__assoc-card-header-row:hover {
  background: #3d4450;
}

.${playtimeReportsClass}__assoc-card-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex: 1 1 0;
  min-width: 0;
  padding: 0;
  cursor: pointer;
  box-sizing: border-box;
}

.${playtimeReportsClass}__assoc-card-toggle.gpfocus,
.${playtimeReportsClass}__assoc-card-toggle:focus,
.${playtimeReportsClass}__assoc-card-toggle:hover {
  outline: none;
}

.${playtimeReportsClass}__assoc-card-identity {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: 1 1 0;
  min-width: 0;
}

.${playtimeReportsClass}__assoc-cover-lg {
  width: 92px;
  height: 43px;
}

.${playtimeReportsClass}__assoc-cover-sm {
  width: 64px;
  height: 30px;
}

.${playtimeReportsClass}__assoc-title-row {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
  min-width: 0;
}

.${playtimeReportsClass}__assoc-title {
  font-size: 16px;
  font-weight: 600;
  line-height: 1.25;
  color: #ffffff;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}

.${playtimeReportsClass}__assoc-meta {
  font-size: 12px;
  line-height: 1.3;
  color: #b8bcbf;
  margin-top: 2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.${playtimeReportsClass}__assoc-card-header-row.gpfocuswithin .${playtimeReportsClass}__assoc-meta,
.${playtimeReportsClass}__assoc-card-header-row:focus-within .${playtimeReportsClass}__assoc-meta,
.${playtimeReportsClass}__assoc-card.is-collapsed.gpfocuswithin .${playtimeReportsClass}__assoc-meta,
.${playtimeReportsClass}__assoc-card.is-collapsed:focus-within .${playtimeReportsClass}__assoc-meta {
  color: #dcdedf;
}

.${playtimeReportsClass}__assoc-chevron {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: #8b929a;
  flex-shrink: 0;
  transition: transform 140ms ease, color 110ms ease;
}

.${playtimeReportsClass}__assoc-chevron.is-open {
  transform: rotate(180deg);
  color: #dcdedf;
}

.${playtimeReportsClass}__assoc-card-header-row.gpfocuswithin .${playtimeReportsClass}__assoc-chevron,
.${playtimeReportsClass}__assoc-card-header-row:focus-within .${playtimeReportsClass}__assoc-chevron,
.${playtimeReportsClass}__assoc-card.is-collapsed.gpfocuswithin .${playtimeReportsClass}__assoc-chevron,
.${playtimeReportsClass}__assoc-card.is-collapsed:focus-within .${playtimeReportsClass}__assoc-chevron {
  color: #ffffff;
}

.${playtimeReportsClass}__assoc-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 6px;
  border-radius: 2px;
  font-size: 9.5px;
  font-weight: 800;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  white-space: nowrap;
  flex-shrink: 0;
}

.${playtimeReportsClass}__assoc-badge--main {
  background: rgba(26, 159, 255, 0.18);
  color: #66c0f4;
}

.${playtimeReportsClass}__assoc-badge--linked {
  background: rgba(255, 255, 255, 0.09);
  color: #b8bcbf;
}

.${playtimeReportsClass}__assoc-badge--merged {
  background: rgba(91, 163, 43, 0.22);
  color: #b5e674;
}

.${playtimeReportsClass}__assoc-card-right {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
}

.${playtimeReportsClass}__assoc-card-manage-slot {
  display: flex;
  align-items: center;
  flex-shrink: 0;
}

.${playtimeReportsClass}__assoc-manage-btn.DialogButton {
  display: inline-flex !important;
  align-items: center !important;
  justify-content: space-between !important;
  gap: 8px !important;
  width: auto !important;
  min-width: 104px !important;
  min-height: 36px !important;
  padding: 6px 12px !important;
  font-size: 14px !important;
  font-weight: 500 !important;
}

.${playtimeReportsClass}__assoc-share-strip {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 0 14px 10px;
}

.${playtimeReportsClass}__assoc-share-strip--compact {
  padding: 0 14px 8px;
}

.${playtimeReportsClass}__assoc-share-bar {
  display: flex;
  width: 100%;
  height: 6px;
  border-radius: 10px;
  overflow: hidden;
  background: #313640;
}

.${playtimeReportsClass}__assoc-share-strip:not(.${playtimeReportsClass}__assoc-share-strip--compact) .${playtimeReportsClass}__assoc-share-bar {
  height: 8px;
}

.${playtimeReportsClass}__assoc-share-seg {
  height: 100%;
  min-width: 4px;
}

.${playtimeReportsClass}__assoc-share-seg + .${playtimeReportsClass}__assoc-share-seg {
  box-shadow: inset 1.5px 0 0 rgba(26, 28, 33, 0.85);
}

.${playtimeReportsClass}__assoc-share-legend {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 12px;
  font-size: 11px;
  color: #8b929a;
}

.${playtimeReportsClass}__assoc-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 220px;
}

.${playtimeReportsClass}__assoc-legend-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #b8bcbf;
  font-weight: 600;
}

.${playtimeReportsClass}__assoc-legend-val {
  color: #8b929a;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.${playtimeReportsClass}__assoc-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
}

.${playtimeReportsClass}__assoc-members {
  display: flex;
  flex-direction: column;
  border-top: 1px solid rgba(255, 255, 255, 0.06);
  background: #1e2128;
}

.${playtimeReportsClass}__assoc-member-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-height: 50px;
  padding: 7px 14px;
  box-sizing: border-box;
  transition: background-color 110ms ease;
}

.${playtimeReportsClass}__assoc-member-row + .${playtimeReportsClass}__assoc-member-row {
  border-top: 1px solid rgba(255, 255, 255, 0.045);
}

.${playtimeReportsClass}__assoc-member-row.gpfocuswithin,
.${playtimeReportsClass}__assoc-member-row:focus-within,
.${playtimeReportsClass}__assoc-member-row.gpfocus,
.${playtimeReportsClass}__assoc-member-row:focus,
.${playtimeReportsClass}__assoc-member-row:hover {
  background: #3d4450;
  outline: none;
}

.${playtimeReportsClass}__assoc-member-left {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: 1 1 0;
  min-width: 0;
}

.${playtimeReportsClass}__assoc-member-text {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.${playtimeReportsClass}__assoc-member-name {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 14px;
  font-weight: 500;
  color: #dcdedf;
  min-width: 0;
}

.${playtimeReportsClass}__assoc-member-row.gpfocuswithin .${playtimeReportsClass}__assoc-member-name,
.${playtimeReportsClass}__assoc-member-row:focus-within .${playtimeReportsClass}__assoc-member-name {
  color: #ffffff;
}

.${playtimeReportsClass}__assoc-member-name-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.${playtimeReportsClass}__assoc-member-sub {
  font-size: 11.5px;
  color: #8b929a;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.${playtimeReportsClass}__assoc-member-row.gpfocuswithin .${playtimeReportsClass}__assoc-member-sub,
.${playtimeReportsClass}__assoc-member-row:focus-within .${playtimeReportsClass}__assoc-member-sub {
  color: #dcdedf;
}

.${playtimeReportsClass}__assoc-member-right {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
}

.${playtimeReportsClass}__assoc-member-metric {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  text-align: right;
  min-width: 72px;
}

.${playtimeReportsClass}__assoc-member-time {
  font-size: 13.5px;
  font-weight: 600;
  color: #dcdedf;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.${playtimeReportsClass}__assoc-member-share {
  font-size: 11px;
  color: #8b929a;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.${playtimeReportsClass}__assoc-member-btn.DialogButton {
  width: auto !important;
  min-width: 78px !important;
  min-height: 32px !important;
  padding: 5px 12px !important;
  font-size: 13px !important;
}

.${playtimeReportsClass}__assoc-help-value {
  font-size: 14px;
  font-weight: 500;
  color: #dcdedf;
  white-space: nowrap;
}

/* ======================== FINISHED REPORT COVER BADGES & ACTIVITY TOGGLE ======================== */
.${playtimeReportsClass}__cover-fin {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 4;
  opacity: var(--dm-pt-fin-opacity, 1);
  contain: layout style paint;
}

.${playtimeReportsClass}__cover-fin--focus {
  opacity: 0;
}

.${playtimeReportsClass}__game-row.gpfocus .${playtimeReportsClass}__cover-fin--focus,
.${playtimeReportsClass}__game-row:focus .${playtimeReportsClass}__cover-fin--focus,
.${playtimeReportsClass}__game-row:hover .${playtimeReportsClass}__cover-fin--focus {
  opacity: var(--dm-pt-fin-opacity, 1);
  transition: opacity 180ms cubic-bezier(0, 0.73, 0.48, 1);
}

.${playtimeReportsClass}__cover-fin-banner {
  position: absolute;
  top: 2px;
  left: 50%;
  transform: translateX(-50%);
  max-width: 90%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  padding: 1px 8px;
  border-radius: 999px;
  background-color: var(--dm-pt-fin-accent, #59bf40);
  color: var(--dm-pt-fin-fg, #0b160a);
  box-shadow: 0 1px 6px rgba(0, 0, 0, 0.55);
  font-size: 8.5px;
  font-weight: 800;
  line-height: 1.3;
  letter-spacing: 0.45px;
  text-transform: uppercase;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.${playtimeReportsClass}__cover-fin-banner svg {
  width: 8px;
  height: 8px;
  flex: 0 0 auto;
}

.${playtimeReportsClass}__cover-fin-sash {
  position: absolute;
  top: 9px;
  width: 76px;
  padding: 1.5px 0;
  text-align: center;
  background: linear-gradient(135deg, var(--dm-pt-fin-accent, #59bf40) 0%, rgba(var(--dm-pt-fin-rgb, 89, 191, 64), 0.86) 100%);
  color: var(--dm-pt-fin-fg, #0b160a);
  font-size: 7.5px;
  font-weight: 800;
  line-height: 1.2;
  letter-spacing: 0.6px;
  text-transform: uppercase;
  box-shadow: 0 2px 5px rgba(0, 0, 0, 0.6);
}

.${playtimeReportsClass}__cover-fin-sash--top-left {
  left: -21px;
  transform: rotate(-45deg);
}

.${playtimeReportsClass}__cover-fin-sash--top-right {
  right: -21px;
  transform: rotate(45deg);
}

.${playtimeReportsClass}__activity-fin-btn,
.${playtimeReportsClass}__activity-fin-btn.DialogButton {
  display: inline-flex !important;
  align-items: center !important;
  justify-content: center !important;
  gap: 7px !important;
  width: auto !important;
  min-width: 0 !important;
  height: 34px !important;
  padding: 0 14px !important;
  border-radius: 4px !important;
  border: 1px solid rgba(255, 255, 255, 0.16) !important;
  background: rgba(255, 255, 255, 0.09) !important;
  color: #dcdedf !important;
  font-size: 13px !important;
  font-weight: 700 !important;
  line-height: 1.2 !important;
  white-space: nowrap !important;
  cursor: pointer;
  flex: 0 0 auto !important;
  transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease, box-shadow 140ms ease, filter 140ms ease;
}

.${playtimeReportsClass}__activity-fin-btn.gpfocus,
.${playtimeReportsClass}__activity-fin-btn:focus,
.${playtimeReportsClass}__activity-fin-btn:hover,
.${playtimeReportsClass}__activity-fin-btn.DialogButton.gpfocus,
.${playtimeReportsClass}__activity-fin-btn.DialogButton:focus,
.${playtimeReportsClass}__activity-fin-btn.DialogButton:hover {
  background: #ffffff !important;
  border-color: #ffffff !important;
  color: #0e141b !important;
  outline: none;
}

.${playtimeReportsClass}__activity-fin-btn.is-finished,
.${playtimeReportsClass}__activity-fin-btn.DialogButton.is-finished {
  background: var(--dm-pt-fin-accent, #59bf40) !important;
  border-color: var(--dm-pt-fin-accent, #59bf40) !important;
  color: var(--dm-pt-fin-fg, #0b160a) !important;
}

.${playtimeReportsClass}__activity-fin-btn.is-finished.gpfocus,
.${playtimeReportsClass}__activity-fin-btn.is-finished:focus,
.${playtimeReportsClass}__activity-fin-btn.is-finished:hover,
.${playtimeReportsClass}__activity-fin-btn.DialogButton.is-finished.gpfocus,
.${playtimeReportsClass}__activity-fin-btn.DialogButton.is-finished:focus,
.${playtimeReportsClass}__activity-fin-btn.DialogButton.is-finished:hover {
  background: var(--dm-pt-fin-accent, #59bf40) !important;
  border-color: #ffffff !important;
  color: var(--dm-pt-fin-fg, #0b160a) !important;
  box-shadow: 0 0 0 2px #ffffff !important;
  filter: brightness(1.08);
}

.${playtimeReportsClass}__activity-fin-btn svg {
  width: 13px;
  height: 13px;
  flex: 0 0 auto;
}
`;
