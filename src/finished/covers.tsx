import { createElement, memo } from "react";
import type { CSSProperties } from "react";
import { createPortal } from "react-dom";
import { FaCheck, FaCrown, FaFlag, FaMedal, FaStar, FaTrophy } from "react-icons/fa";
import { useT } from "../i18n";
import { protonDbBadgeController } from "../protondb/controller";
import {
  appIdFromCover,
  buildCoverFocusSelector,
  currentCoverPathname,
  currentCoverSurface,
  findBigPictureCoverDocument,
  resolveCoverClasses,
  resolveNativeCreateRoot,
  scheduleCoverFrame,
  subscribeCoverMutations,
  subscribeCoverRouteChanges,
  type CoverSurface,
  type NativeRoot,
} from "../steam/coverOverlay";
import { subscribeNativeCssClasses } from "../steam/nativeCssClasses";
import { fontFamily } from "../tokens";
import type {
  FinishedBadgeAccent,
  FinishedBadgeIcon,
  FinishedBadgePosition,
  FinishedBadgeSettings,
  FinishedBadgeStyle,
} from "../types";
import { resolveAccentPalette } from "./colors";
import { finishedBadgeController } from "./controller";

const HOST_CLASS = "decky-metadata-finished-cover-host";
const BANNER_HOST_CLASS = "decky-metadata-finished-banner-host";
const STYLE_ID = "decky-metadata-finished-covers-style";

export type FinishedCoverSelectors = {
  cover: string;
  overlay: string;
  css: string;
};

export const buildFinishedCoverSelectors = (): FinishedCoverSelectors => {
  const resolved = resolveCoverClasses();
  const focusRules = buildCoverFocusSelector(resolved, "decky-metadata-finished-cover--focus");
  // Float the Top banner proud above Steam's 3D focus lift, matching native AppPortraitBannerContainer.
  const bannerFocusTransform = [
    ...resolved.boxClasses.map((box) => `.${box}:focus ~ .${BANNER_HOST_CLASS}`),
    ...resolved.boxClasses.map((box) => `.${box}.gpfocus ~ .${BANNER_HOST_CLASS}`),
    ...resolved.coverClasses.map((cover) => `.${cover}.gpfocuswithin > .${BANNER_HOST_CLASS}`),
  ].join(",\n");
  const bannerHoverTransform = resolved.coverClasses
    .map((cover) => `.${cover}:hover > .${BANNER_HOST_CLASS}`)
    .join(",\n");

  return {
    cover: resolved.cover,
    overlay: resolved.overlay,
    css: `
.${HOST_CLASS}{display:contents}
.${BANNER_HOST_CLASS}{position:absolute;width:100%;top:-2px;left:0;display:flex;justify-content:center;pointer-events:none;z-index:20;transition:transform .32s cubic-bezier(0,.73,.48,1)}
${bannerHoverTransform}{transform:translateZ(12px)}
${bannerFocusTransform}{transform:translateZ(28px)}
.decky-metadata-finished-cover{position:absolute;inset:0;pointer-events:none;z-index:3;opacity:var(--dm-fin-opacity,1);font-family:${fontFamily}}
.decky-metadata-finished-cover--banner{position:static;inset:auto;width:100%;display:flex;justify-content:center;z-index:20}
.decky-metadata-finished-cover--focus{opacity:0}
${focusRules}{opacity:var(--dm-fin-opacity,1);transition:opacity .6s cubic-bezier(0,.73,.48,1)}
.decky-metadata-finished-medallion{position:absolute;top:4px;width:24px;height:24px;padding:2px;box-sizing:border-box;border-radius:20px;background:rgba(14,20,27,.56);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);border:1.5px solid var(--dm-fin-accent);box-shadow:0 2px 6px rgba(0,0,0,.55),0 0 8px var(--dm-fin-glow);display:flex;align-items:center;justify-content:center;color:var(--dm-fin-accent)}
.decky-metadata-finished-medallion--top-left{left:4px}
.decky-metadata-finished-medallion--top-right{right:4px}
.decky-metadata-finished-medallion--top-left.decky-metadata-finished-offset{left:28px}
.decky-metadata-finished-medallion--top-right.decky-metadata-finished-offset{right:28px}
.decky-metadata-finished-banner{display:inline-flex;align-items:center;justify-content:center;gap:4px;box-sizing:border-box;background-color:var(--dm-fin-accent);color:var(--dm-fin-fg);box-shadow:0 1px 8px 0 rgba(0,0,0,.55);max-width:90%;margin:auto;padding:2px 12px;font-weight:700;font-size:10px;line-height:20px;letter-spacing:.5px;text-transform:uppercase;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:center;pointer-events:none}
.decky-metadata-finished-clip{position:absolute;inset:0;overflow:hidden;border-radius:2px}
.decky-metadata-finished-sash{position:absolute;top:13px;width:104px;padding:2px 0;text-align:center;background:linear-gradient(135deg,var(--dm-fin-accent) 0%,rgba(var(--dm-fin-rgb),.84) 100%);color:var(--dm-fin-fg);font-size:8.5px;font-weight:800;letter-spacing:.8px;text-transform:uppercase;box-shadow:0 2px 6px rgba(0,0,0,.55)}
.decky-metadata-finished-sash--top-left{left:-28px;transform:rotate(-45deg)}
.decky-metadata-finished-sash--top-right{right:-28px;transform:rotate(45deg)}
.decky-metadata-finished-pill{position:absolute;top:4px;display:inline-flex;align-items:center;gap:5px;padding:3px 8px 3px 6px;border-radius:999px;background:rgba(20,26,36,.42);backdrop-filter:blur(10px) saturate(150%);-webkit-backdrop-filter:blur(10px) saturate(150%);border:1px solid rgba(var(--dm-fin-rgb),.72);box-shadow:0 2px 8px rgba(0,0,0,.4);color:#fff;text-shadow:0 1px 2px rgba(0,0,0,.65);font-size:9.5px;font-weight:700;letter-spacing:.4px;text-transform:uppercase;line-height:1}
.decky-metadata-finished-pill--no-icon{padding:4px 9px}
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

export const effectiveFinishedIcon = (
  style: FinishedBadgeStyle,
  icon: FinishedBadgeIcon,
): FinishedBadgeIcon => {
  if (style === "medallion" && icon === "none") return "check";
  return icon;
};

const renderIcon = (icon: FinishedBadgeIcon, size: number) => {
  switch (icon) {
    case "none":
      return null;
    case "trophy":
      return <FaTrophy size={size} />;
    case "star":
      return <FaStar size={size} />;
    case "crown":
      return <FaCrown size={size} />;
    case "flag":
      return <FaFlag size={size} />;
    case "medal":
      return <FaMedal size={size} />;
    case "check":
    default:
      return <FaCheck size={size} />;
  }
};

export const FinishedCoverBadge = memo(function FinishedCoverBadge({
  appId,
  finished,
  style,
  position,
  offset,
  accent,
  customAccentColor,
  icon,
  opacity = 100,
  focusOnly,
}: {
  appId: number;
  finished: boolean;
  style: FinishedBadgeStyle;
  position: FinishedBadgePosition;
  offset: boolean;
  accent: FinishedBadgeAccent;
  customAccentColor?: string | null;
  icon: FinishedBadgeIcon;
  opacity?: number;
  focusOnly: boolean;
}) {
  const t = useT();
  if (!finished) return null;
  const label = t("finished.coverLabel");
  const ariaLabel = t("finished.coverAriaLabel");
  const offsetClass = offset ? " decky-metadata-finished-offset" : "";
  const resolvedIcon = effectiveFinishedIcon(style, icon);
  const palette = resolveAccentPalette(accent, customAccentColor);
  const clampedOpacity = Math.max(20, Math.min(100, Number.isFinite(opacity) ? opacity : 100)) / 100;
  const cssVars = {
    "--dm-fin-accent": palette.hex,
    "--dm-fin-rgb": palette.rgb,
    "--dm-fin-fg": palette.fg,
    "--dm-fin-glow": palette.glow,
    "--dm-fin-opacity": String(clampedOpacity),
  } as CSSProperties;

  let content;
  if (style === "banner") {
    const iconNode = renderIcon(resolvedIcon, 10);
    content = (
      <div className="decky-metadata-finished-banner">
        {iconNode}
        <span>{label}</span>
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
    const iconNode = renderIcon(resolvedIcon, 8);
    content = (
      <div
        className={`decky-metadata-finished-pill decky-metadata-finished-pill--${position}${offsetClass}${iconNode ? "" : " decky-metadata-finished-pill--no-icon"}`}
      >
        {iconNode ? <span className="decky-metadata-finished-pill-dot">{iconNode}</span> : null}
        <span>{label}</span>
      </div>
    );
  } else if (style === "bookmark") {
    const iconNode = renderIcon(resolvedIcon, 12);
    content = (
      <div className={`decky-metadata-finished-bookmark decky-metadata-finished-bookmark--${position}${offsetClass}`}>
        <svg className="decky-metadata-finished-bookmark-bg" viewBox="0 0 24 32" preserveAspectRatio="none" aria-hidden="true">
          <path d="M0 0 H24 V31 L12 24.5 L0 31 Z" fill="var(--dm-fin-accent)" />
          <path d="M1 1 H23 V29.2 L12 23.2 L1 29.2 Z" fill="none" stroke="rgba(255,255,255,0.28)" strokeWidth="1" />
        </svg>
        {iconNode ? <span className="decky-metadata-finished-bookmark-ico">{iconNode}</span> : null}
      </div>
    );
  } else {
    content = (
      <div className={`decky-metadata-finished-medallion decky-metadata-finished-medallion--${position}${offsetClass}`}>
        {renderIcon(resolvedIcon, 12)}
      </div>
    );
  }

  return (
    <div
      className={`decky-metadata-finished-cover${style === "banner" ? " decky-metadata-finished-cover--banner" : ""}${focusOnly ? " decky-metadata-finished-cover--focus" : ""}`}
      style={cssVars}
      data-appid={appId}
      data-finished-style={style}
      data-finished-position={style === "banner" ? "top-center" : position}
      data-finished-accent={palette.hex}
      role="img"
      aria-label={ariaLabel}
    >
      {content}
    </div>
  );
});

type HostEntry = {
  host: HTMLElement;
  parent: Element;
  floating: boolean;
  appId: number;
  key: number;
  surface: CoverSurface;
};

export const installFinishedCoverBadges = (): (() => void) => {
  const createRoot = resolveNativeCreateRoot();
  const hosts = new Map<Element, HostEntry>();
  const surfaces = new WeakMap<Element, CoverSurface>();
  let disposed = false;
  let document: Document | null = null;
  let root: NativeRoot | null = null;
  let style: HTMLStyleElement | null = null;
  let stopMutations: (() => void) | null = null;
  let cancelRender: (() => void) | null = null;
  let lastPathname = currentCoverPathname();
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
    if (disposed || !root || cancelRender !== null) return;
    cancelRender = scheduleCoverFrame(document, () => {
      cancelRender = null;
      if (disposed || !root) return;
      root.render(
        Array.from(hosts.values(), (entry) => {
          const { position, offset } = resolveFinishedPlacement(settings, entry.surface);
          return createPortal(
            createElement(FinishedCoverBadge, {
              appId: entry.appId,
              finished: true,
              style: settings.style,
              position,
              offset,
              accent: settings.accent,
              customAccentColor: settings.customAccentColor,
              icon: settings.icon,
              opacity: settings.opacity,
              focusOnly: settings.focusOnly,
            }),
            entry.host,
            String(entry.key),
          );
        }),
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
    const surface = existing?.surface ?? surfaces.get(cover) ?? currentCoverSurface();
    if (surface !== null) surfaces.set(cover, surface);
    const finished = appId !== null && finishedBadgeController.isGameFinished(appId);
    const floating = settings.style === "banner";
    const parent = floating ? cover : cover.querySelector(selectors.overlay);
    const valid =
      finished &&
      cover.isConnected &&
      cover.ownerDocument === document &&
      appId !== null &&
      parent !== null &&
      (parent === cover || cover.contains(parent)) &&
      surfaceEnabled(surface);
    if (
      existing &&
      (!valid || existing.parent !== parent || existing.floating !== floating || existing.host.parentElement !== parent)
    ) {
      releaseEntry(cover, existing);
    }
    if (!valid || !document || !parent || appId === null || surface === null) return;
    const current = hosts.get(cover);
    if (!current) {
      const host = document.createElement("div");
      host.className = floating ? BANNER_HOST_CLASS : HOST_CLASS;
      if (floating) {
        parent.append(host);
      } else {
        parent.prepend(host);
      }
      hosts.set(cover, { host, parent, floating, appId, key: nextKey++, surface });
      queueRender();
    } else if (current.appId !== appId) {
      current.appId = appId;
      queueRender();
    }
  };

  const detachDocument = (): void => {
    stopMutations?.();
    stopMutations = null;
    cancelRender?.();
    cancelRender = null;
    root?.unmount();
    root = null;
    for (const entry of hosts.values()) entry.host.remove();
    hosts.clear();
    style?.remove();
    style = null;
    document = null;
  };

  const pruneDisconnected = (): void => {
    for (const [cover, entry] of hosts) {
      if (
        !cover.isConnected ||
        !entry.parent.isConnected ||
        entry.host.parentElement !== entry.parent ||
        (entry.parent !== cover && !cover.contains(entry.parent))
      ) {
        releaseEntry(cover, entry);
      }
    }
  };

  const scan = (): void => {
    if (!document) return;
    pruneDisconnected();
    for (const cover of document.querySelectorAll(selectors.cover)) reconcile(cover);
  };

  const syncDocument = (): void => {
    if (disposed) return;
    const selectorsChanged = refreshSelectors();
    const pathname = currentCoverPathname();
    const routeChanged = pathname !== lastPathname;
    lastPathname = pathname;
    const nextDocument =
      settings.enabled && (settings.home || settings.library)
        ? findBigPictureCoverDocument(selectors.cover)
        : null;
    if (nextDocument === document) {
      if (selectorsChanged || routeChanged) scan();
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
    // Register both host classes so neither embedded nor floating banner hosts re-trigger mutations.
    const stop1 = subscribeCoverMutations(document, selectors.cover, HOST_CLASS, (covers) => {
      if (disposed || !document) return;
      pruneDisconnected();
      for (const cover of covers) reconcile(cover);
    });
    const stop2 = subscribeCoverMutations(document, selectors.cover, BANNER_HOST_CLASS, () => undefined);
    stopMutations = () => {
      stop1();
      stop2();
    };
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
    scan();
  };

  const unsubscribeSettings = finishedBadgeController.subscribe(refreshSettings);
  const unsubscribeFinished = finishedBadgeController.subscribeFinishedState(refreshFinishedStates);
  const unsubscribeRoute = subscribeCoverRouteChanges(() => {
    if (!disposed) syncDocument();
  });
  const unsubscribeProtonDb = protonDbBadgeController.subscribe(() => {
    if (!disposed) queueRender();
  });
  const unsubscribeClasses = subscribeNativeCssClasses(() => {
    if (!disposed) syncDocument();
  });
  const maintenance = setInterval(syncDocument, 2_000);
  refreshSettings();

  return () => {
    if (disposed) return;
    disposed = true;
    unsubscribeSettings();
    unsubscribeFinished();
    unsubscribeRoute();
    unsubscribeProtonDb();
    unsubscribeClasses();
    clearInterval(maintenance);
    detachDocument();
  };
};
