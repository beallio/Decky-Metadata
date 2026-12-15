import { createElement, memo } from "react";
import { createPortal, flushSync } from "react-dom";
import { FaCheck, FaTrophy } from "react-icons/fa";
import { useT } from "../i18n";
import { protonDbBadgeController } from "../protondb/controller";
import {
  appIdFromCover,
  buildCoverFocusSelector,
  currentCoverSurface,
  findBigPictureCoverDocument,
  resolveCoverClasses,
  resolveNativeCreateRoot,
  type CoverSurface,
  type NativeRoot,
} from "../steam/coverOverlay";
import { subscribeNativeCssClasses } from "../steam/nativeCssClasses";
import { colors, fontFamily } from "../tokens";
import type {
  FinishedBadgeAccent,
  FinishedBadgeIcon,
  FinishedBadgePosition,
  FinishedBadgeSettings,
  FinishedBadgeStyle,
} from "../types";
import { finishedBadgeController } from "./controller";

const HOST_CLASS = "decky-metadata-finished-cover-host";
const STYLE_ID = "decky-metadata-finished-covers-style";

const ACCENT_TOKENS: Record<FinishedBadgeAccent, { bg: string; rgb: string; fg: string; glow: string }> = {
  green: { bg: colors.success, rgb: "91,163,43", fg: "#ffffff", glow: "rgba(91,163,43,.42)" },
  gold: { bg: colors.warning, rgb: "255,197,61", fg: colors.surfaceKnockout, glow: "rgba(255,197,61,.42)" },
  blue: { bg: colors.accent, rgb: "26,159,255", fg: "#ffffff", glow: "rgba(26,159,255,.45)" },
  platinum: { bg: "#d8e7ff", rgb: "216,231,255", fg: colors.surfaceKnockout, glow: "rgba(216,231,255,.4)" },
};

export type FinishedCoverSelectors = {
  cover: string;
  overlay: string;
  css: string;
};

export const buildFinishedCoverSelectors = (): FinishedCoverSelectors => {
  const resolved = resolveCoverClasses();
  const focusRules = buildCoverFocusSelector(resolved, "decky-metadata-finished-cover--focus");
  const accentCss = (Object.entries(ACCENT_TOKENS) as Array<[FinishedBadgeAccent, typeof ACCENT_TOKENS.green]>)
    .map(
      ([key, token]) =>
        `.decky-metadata-finished-cover--${key}{--dm-fin-accent:${token.bg};--dm-fin-rgb:${token.rgb};--dm-fin-fg:${token.fg};--dm-fin-glow:${token.glow}}`,
    )
    .join("\n");

  return {
    cover: resolved.cover,
    overlay: resolved.overlay,
    css: `
.${HOST_CLASS}{display:contents}
.decky-metadata-finished-cover{position:absolute;inset:0;pointer-events:none;z-index:3;opacity:1;font-family:${fontFamily}}
.decky-metadata-finished-cover--focus{opacity:0}
${focusRules}{opacity:1;transition:opacity .6s cubic-bezier(0,.73,.48,1)}
${accentCss}
.decky-metadata-finished-medallion{position:absolute;top:4px;width:24px;height:24px;padding:2px;box-sizing:border-box;border-radius:20px;background:rgba(0,0,0,.72);border:1.5px solid var(--dm-fin-accent);box-shadow:0 2px 6px rgba(0,0,0,.6),0 0 8px var(--dm-fin-glow);display:flex;align-items:center;justify-content:center;color:var(--dm-fin-accent)}
.decky-metadata-finished-medallion--top-left{left:4px}
.decky-metadata-finished-medallion--top-right{right:4px}
.decky-metadata-finished-medallion--top-left.decky-metadata-finished-offset{left:28px}
.decky-metadata-finished-medallion--top-right.decky-metadata-finished-offset{right:28px}
.decky-metadata-finished-banner-wrap{position:absolute;top:-2px;left:0;width:100%;display:flex;justify-content:center}
.decky-metadata-finished-banner{display:inline-flex;align-items:center;gap:4px;box-sizing:border-box;background:var(--dm-fin-accent);color:var(--dm-fin-fg);box-shadow:0 1px 8px 0 rgba(0,0,0,.55);max-width:90%;padding:2px 12px;font-weight:700;font-size:10px;line-height:20px;letter-spacing:.5px;text-transform:uppercase;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.decky-metadata-finished-clip{position:absolute;inset:0;overflow:hidden;border-radius:2px}
.decky-metadata-finished-sash{position:absolute;top:13px;width:104px;padding:2px 0;text-align:center;background:linear-gradient(135deg,var(--dm-fin-accent) 0%,rgba(var(--dm-fin-rgb),.82) 100%);color:var(--dm-fin-fg);font-size:8.5px;font-weight:800;letter-spacing:.8px;text-transform:uppercase;box-shadow:0 2px 6px rgba(0,0,0,.55)}
.decky-metadata-finished-sash--top-left{left:-28px;transform:rotate(-45deg)}
.decky-metadata-finished-sash--top-right{right:-28px;transform:rotate(45deg)}
.decky-metadata-finished-pill{position:absolute;top:4px;display:inline-flex;align-items:center;gap:4px;padding:3px 8px 3px 5px;border-radius:999px;background:rgba(0,0,0,.76);border:1px solid rgba(var(--dm-fin-rgb),.72);box-shadow:0 2px 8px rgba(0,0,0,.55);color:#fff;font-size:9.5px;font-weight:700;letter-spacing:.4px;text-transform:uppercase;line-height:1}
.decky-metadata-finished-pill--top-left{left:4px}
.decky-metadata-finished-pill--top-right{right:4px}
.decky-metadata-finished-pill--top-left.decky-metadata-finished-offset{left:28px}
.decky-metadata-finished-pill--top-right.decky-metadata-finished-offset{right:28px}
.decky-metadata-finished-pill-dot{width:13px;height:13px;border-radius:50%;background:var(--dm-fin-accent);color:var(--dm-fin-fg);display:flex;align-items:center;justify-content:center;flex:none}
.decky-metadata-finished-bookmark{position:absolute;top:-1px;width:24px;height:32px;filter:drop-shadow(0 3px 5px rgba(0,0,0,.62));display:flex;align-items:flex-start;justify-content:center;padding-top:5px;box-sizing:border-box}
.decky-metadata-finished-bookmark--top-left{left:8px}
.decky-metadata-finished-bookmark--top-right{right:8px}
.decky-metadata-finished-bookmark--top-left.decky-metadata-finished-offset{left:30px}
.decky-metadata-finished-bookmark--top-right.decky-metadata-finished-offset{right:30px}
.decky-metadata-finished-bookmark-bg{position:absolute;inset:0;width:100%;height:100%}
.decky-metadata-finished-bookmark-ico{position:relative;z-index:1;display:flex;align-items:center;justify-content:center;color:var(--dm-fin-fg)}
`,
  };
};

export const resolveFinishedPlacement = (
  settings: Pick<FinishedBadgeSettings, "style" | "coverPosition">,
  surface: CoverSurface,
): { position: FinishedBadgePosition; offset: boolean } => {
  const protonDb = protonDbBadgeController.getSnapshot();
  const sameCorner =
    settings.style !== "banner" &&
    protonDb.effectiveEnabled &&
    protonDb.settings[surface] &&
    protonDb.settings.coverPosition === settings.coverPosition;
  if (!sameCorner) return { position: settings.coverPosition, offset: false };
  if (settings.style === "sash") {
    return {
      position: settings.coverPosition === "top-left" ? "top-right" : "top-left",
      offset: false,
    };
  }
  return { position: settings.coverPosition, offset: true };
};

const renderIcon = (icon: FinishedBadgeIcon, size: number) =>
  icon === "trophy" ? <FaTrophy size={size} /> : <FaCheck size={size} />;

export const FinishedCoverBadge = memo(function FinishedCoverBadge({
  appId,
  finished,
  style,
  position,
  offset,
  accent,
  icon,
  focusOnly,
}: {
  appId: number;
  finished: boolean;
  style: FinishedBadgeStyle;
  position: FinishedBadgePosition;
  offset: boolean;
  accent: FinishedBadgeAccent;
  icon: FinishedBadgeIcon;
  focusOnly: boolean;
}) {
  const t = useT();
  if (!finished) return null;
  const label = t("finished.coverLabel");
  const ariaLabel = t("finished.coverAriaLabel");
  const offsetClass = offset ? " decky-metadata-finished-offset" : "";

  let content;
  if (style === "banner") {
    content = (
      <div className="decky-metadata-finished-banner-wrap">
        <div className="decky-metadata-finished-banner">
          {renderIcon(icon, 10)}
          <span>{label}</span>
        </div>
      </div>
    );
  } else if (style === "sash") {
    content = (
      <div className="decky-metadata-finished-clip">
        <div className={`decky-metadata-finished-sash decky-metadata-finished-sash--${position}`}>
          {label}
        </div>
      </div>
    );
  } else if (style === "pill") {
    content = (
      <div className={`decky-metadata-finished-pill decky-metadata-finished-pill--${position}${offsetClass}`}>
        <span className="decky-metadata-finished-pill-dot">{renderIcon(icon, 8)}</span>
        <span>{label}</span>
      </div>
    );
  } else if (style === "bookmark") {
    content = (
      <div className={`decky-metadata-finished-bookmark decky-metadata-finished-bookmark--${position}${offsetClass}`}>
        <svg className="decky-metadata-finished-bookmark-bg" viewBox="0 0 24 32" preserveAspectRatio="none" aria-hidden="true">
          <path d="M0 0 H24 V31 L12 24.5 L0 31 Z" fill="var(--dm-fin-accent)" />
          <path d="M1 1 H23 V29.2 L12 23.2 L1 29.2 Z" fill="none" stroke="rgba(255,255,255,0.28)" strokeWidth="1" />
        </svg>
        <span className="decky-metadata-finished-bookmark-ico">{renderIcon(icon, 12)}</span>
      </div>
    );
  } else {
    content = (
      <div className={`decky-metadata-finished-medallion decky-metadata-finished-medallion--${position}${offsetClass}`}>
        {renderIcon(icon, 12)}
      </div>
    );
  }

  return (
    <div
      className={`decky-metadata-finished-cover decky-metadata-finished-cover--${accent}${focusOnly ? " decky-metadata-finished-cover--focus" : ""}`}
      data-appid={appId}
      data-finished-style={style}
      data-finished-position={style === "banner" ? "top-center" : position}
      role="img"
      aria-label={ariaLabel}
    >
      {content}
    </div>
  );
});

type HostEntry = {
  host: HTMLElement;
  overlay: Element;
  appId: number;
  key: number;
  surface: CoverSurface;
  finished: boolean;
};

export const installFinishedCoverBadges = (): (() => void) => {
  const createRoot = resolveNativeCreateRoot();
  const hosts = new Map<Element, HostEntry>();
  const surfaces = new WeakMap<Element, CoverSurface>();
  const affected = new Set<Element>();
  let disposed = false;
  let document: Document | null = null;
  let root: NativeRoot | null = null;
  let style: HTMLStyleElement | null = null;
  let observer: MutationObserver | null = null;
  let renderQueued = false;
  let observerQueued = false;
  let nextKey = 0;
  let settings = finishedBadgeController.getSnapshot().settings;
  let selectors = buildFinishedCoverSelectors();

  const refreshSelectors = (): boolean => {
    const next = buildFinishedCoverSelectors();
    if (next.cover === selectors.cover && next.overlay === selectors.overlay && next.css === selectors.css) {
      return false;
    }
    selectors = next;
    if (style) style.textContent = selectors.css;
    return true;
  };

  const surfaceEnabled = (surface: CoverSurface | null): boolean =>
    settings.enabled && surface !== null && settings[surface];

  const queueRender = (): void => {
    if (disposed || !root || renderQueued) return;
    renderQueued = true;
    queueMicrotask(() => {
      renderQueued = false;
      if (disposed || !root) return;
      const renderRoot = root;
      flushSync(() =>
        renderRoot.render(
          Array.from(hosts.values(), (entry) => {
            const { position, offset } = resolveFinishedPlacement(settings, entry.surface);
            return createPortal(
              createElement(FinishedCoverBadge, {
                appId: entry.appId,
                finished: entry.finished,
                style: settings.style,
                position,
                offset,
                accent: settings.accent,
                icon: settings.icon,
                focusOnly: settings.focusOnly,
              }),
              entry.host,
              String(entry.key),
            );
          }),
        ),
      );
    });
  };

  const releaseEntry = (cover: Element, entry: HostEntry): void => {
    entry.host.remove();
    hosts.delete(cover);
    queueRender();
  };

  const reconcile = (cover: Element): void => {
    const existing = hosts.get(cover);
    const appId = appIdFromCover(cover);
    const overlay = cover.querySelector(selectors.overlay);
    const surface = existing?.surface ?? surfaces.get(cover) ?? currentCoverSurface();
    if (surface !== null) surfaces.set(cover, surface);
    const valid =
      cover.isConnected &&
      cover.ownerDocument === document &&
      appId !== null &&
      overlay !== null &&
      cover.contains(overlay) &&
      surfaceEnabled(surface);
    if (existing && (!valid || existing.overlay !== overlay || existing.host.parentElement !== overlay)) {
      releaseEntry(cover, existing);
    }
    if (!valid || !document || !overlay || appId === null || surface === null) return;
    const finished = finishedBadgeController.isGameFinished(appId);
    const current = hosts.get(cover);
    if (!current) {
      const host = document.createElement("div");
      host.className = HOST_CLASS;
      overlay.prepend(host);
      hosts.set(cover, { host, overlay, appId, key: nextKey++, surface, finished });
      queueRender();
    } else if (current.appId !== appId || current.finished !== finished) {
      current.appId = appId;
      current.finished = finished;
      queueRender();
    }
  };

  const collect = (node: Node): void => {
    if (node.nodeType !== 1) return;
    const element = node as Element;
    if (element.closest(`.${HOST_CLASS}`) && !element.classList.contains(HOST_CLASS)) return;
    const cover = element.closest(selectors.cover);
    if (cover) affected.add(cover);
    for (const child of element.querySelectorAll(selectors.cover)) affected.add(child);
  };

  const detachDocument = (): void => {
    observer?.disconnect();
    observer = null;
    affected.clear();
    root?.unmount();
    root = null;
    for (const entry of hosts.values()) entry.host.remove();
    hosts.clear();
    style?.remove();
    style = null;
    document = null;
  };

  const scan = (): void => {
    if (!document) return;
    for (const [cover, entry] of hosts) {
      if (
        !cover.isConnected ||
        !entry.overlay.isConnected ||
        entry.host.parentElement !== entry.overlay ||
        !cover.contains(entry.overlay)
      ) {
        releaseEntry(cover, entry);
      }
    }
    for (const cover of document.querySelectorAll(selectors.cover)) reconcile(cover);
  };

  const syncDocument = (): void => {
    if (disposed) return;
    const selectorsChanged = refreshSelectors();
    const nextDocument =
      settings.enabled && (settings.home || settings.library)
        ? findBigPictureCoverDocument(selectors.cover)
        : null;
    if (nextDocument === document) {
      if (selectorsChanged) scan();
      return;
    }
    detachDocument();
    if (!nextDocument?.body) return;
    document = nextDocument;
    root = createRoot(document.createElement("div"));
    style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = selectors.css;
    document.head.appendChild(style);
    const popup = document.defaultView;
    if (!popup) return;
    const Observer = Reflect.get(popup, "MutationObserver") as typeof MutationObserver;
    observer = new Observer((records) => {
      for (const record of records) {
        const target = record.target as Element;
        if (target.closest?.(`.${HOST_CLASS}`)) continue;
        collect(target);
        for (const node of record.addedNodes) collect(node);
        for (const node of record.removedNodes) collect(node);
      }
      if (observerQueued || disposed) return;
      observerQueued = true;
      queueMicrotask(() => {
        observerQueued = false;
        if (disposed || !document) return;
        for (const [cover, entry] of hosts) {
          if (
            !cover.isConnected ||
            !entry.overlay.isConnected ||
            entry.host.parentElement !== entry.overlay ||
            !cover.contains(entry.overlay)
          ) {
            affected.add(cover);
          }
        }
        const covers = Array.from(affected);
        affected.clear();
        for (const cover of covers) reconcile(cover);
      });
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["src", "data-id"],
    });
    scan();
  };

  const refreshSettings = (): void => {
    if (disposed) return;
    settings = finishedBadgeController.getSnapshot().settings;
    syncDocument();
    scan();
    queueRender();
  };

  const refreshFinishedStates = (): void => {
    if (disposed) return;
    let changed = false;
    for (const entry of hosts.values()) {
      const nextFinished = finishedBadgeController.isGameFinished(entry.appId);
      if (entry.finished !== nextFinished) {
        entry.finished = nextFinished;
        changed = true;
      }
    }
    if (changed) queueRender();
  };

  const unsubscribeSettings = finishedBadgeController.subscribe(refreshSettings);
  const unsubscribeFinished = finishedBadgeController.subscribeFinishedState(refreshFinishedStates);
  const unsubscribeProtonDb = protonDbBadgeController.subscribe(() => {
    if (!disposed) queueRender();
  });
  const unsubscribeClasses = subscribeNativeCssClasses(() => {
    if (!disposed) syncDocument();
  });
  const maintenance = setInterval(syncDocument, 1_000);
  refreshSettings();

  return () => {
    if (disposed) return;
    disposed = true;
    unsubscribeSettings();
    unsubscribeFinished();
    unsubscribeProtonDb();
    unsubscribeClasses();
    clearInterval(maintenance);
    detachDocument();
  };
};
