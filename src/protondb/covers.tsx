import { createElement, memo } from "react";
import { createPortal } from "react-dom";
import { useT } from "../i18n";
import { getNativeOverview, getOverview, subscribeMetadataMatchChanges } from "../steam/core";
import { subscribeNativeCssClasses } from "../steam/nativeCssClasses";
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
import type { ProtonDbBadgeSettings, ProtonDbTier } from "../types";
import { protonDbBadgeController } from "./controller";
import { getResolvedProtonDbAppId, resolveProtonDbAppId } from "./identity";
import { protonDbTierLabel, ProtonDbIcon } from "./Icon";
import { PROTONDB_RATING_TTL_MS } from "./ratings";

const HOST_CLASS = "decky-metadata-protondb-cover-host";
const STYLE_ID = "decky-metadata-protondb-covers-style";
// Longer than the gap between rows while a direction is held.
const SCROLL_PAUSE_MS = 250;

type CoverSelectors = {
  cover: string;
  footer: string;
  overlay: string;
  css: string;
};

export const buildCoverSelectors = (): CoverSelectors => {
  const resolved = resolveCoverClasses();
  const focusRules = buildCoverFocusSelector(resolved, "decky-metadata-protondb-cover--focus");
  return {
    cover: resolved.cover,
    footer: resolved.footer,
    overlay: resolved.overlay,
    css: `
.${HOST_CLASS}{display:contents}
.decky-metadata-protondb-cover{width:20px;height:20px;padding:2px;border-radius:20px;background:rgba(0,0,0,.7);display:flex;align-items:center;justify-content:center;pointer-events:none;opacity:1;contain:layout style paint}
.decky-metadata-protondb-cover--bottom-left{flex-shrink:0}
.decky-metadata-protondb-cover--top-left{position:absolute;top:4px;left:4px}
.decky-metadata-protondb-cover--top-right{position:absolute;top:4px;right:4px}
.decky-metadata-protondb-cover--focus{opacity:0}
${focusRules}{opacity:1;transition:opacity .18s cubic-bezier(0,.73,.48,1)}
`,
  };
};

type HostEntry = {
  host: HTMLElement | null;
  parent: Element;
  appId: number;
  key: number;
  surface: CoverSurface;
  sourceId: number | null;
  revision: number;
  tier: ProtonDbTier | null;
  disposeRating?: () => void;
};

const CoverIcon = memo(function CoverIcon({ appId, sourceId, tier, position, focusOnly }: {
  appId: number; sourceId: number | null; tier: ProtonDbTier | null;
  position: ProtonDbBadgeSettings["coverPosition"]; focusOnly: boolean;
}) {
  const t = useT();
  if (!tier || sourceId === null) return null;
  const tierLabel = protonDbTierLabel(tier);
  return (
    <div className={`decky-metadata-protondb-cover decky-metadata-protondb-cover--${position}${focusOnly ? " decky-metadata-protondb-cover--focus" : ""}`}
      data-appid={appId} data-protondb-appid={sourceId} data-protondb-tier={tier}
      role="img" aria-label={t("protondb.coverAriaLabel", { tier: tierLabel })}>
      <ProtonDbIcon tier={tier} size={16} />
    </div>
  );
});

export const installProtonDbCoverBadges = (): (() => void) => {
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
  let settings = protonDbBadgeController.getSnapshot().settings;
  let selectors = buildCoverSelectors();

  const refreshSelectors = (): boolean => {
    const next = buildCoverSelectors();
    if (next.cover === selectors.cover && next.footer === selectors.footer &&
        next.overlay === selectors.overlay && next.css === selectors.css) return false;
    selectors = next;
    if (style) style.textContent = selectors.css;
    return true;
  };

  const surfaceEnabled = (surface: CoverSurface | null): boolean => {
    const snapshot = protonDbBadgeController.getSnapshot();
    return snapshot.effectiveEnabled && surface !== null && snapshot.settings[surface];
  };

  const syncEntryHost = (entry: HostEntry): void => {
    const shouldMount = entry.tier !== null && entry.sourceId !== null && entry.parent.isConnected;
    if (shouldMount) {
      if (!entry.host && document) {
        const host = document.createElement("div");
        host.className = HOST_CLASS;
        entry.parent.prepend(host);
        entry.host = host;
      } else if (entry.host && entry.host.parentElement !== entry.parent) {
        entry.parent.prepend(entry.host);
      }
    } else if (entry.host) {
      entry.host.remove();
      entry.host = null;
    }
  };

  let renderDirty = false;
  let inFrameBatch = false;

  const flushRenderNow = (): void => {
    cancelRender?.();
    cancelRender = null;
    renderDirty = false;
    if (disposed || !root) return;
    const portals = [];
    for (const entry of hosts.values()) {
      if (!entry.host || !entry.tier || entry.sourceId === null) continue;
      portals.push(createPortal(
        createElement(CoverIcon, {
          appId: entry.appId, sourceId: entry.sourceId, tier: entry.tier,
          position: settings.coverPosition, focusOnly: settings.focusOnly,
        }), entry.host, String(entry.key),
      ));
    }
    root.render(portals);
  };

  const queueRender = (): void => {
    if (disposed || !root) return;
    renderDirty = true;
    if (inFrameBatch || cancelRender !== null) return;
    cancelRender = scheduleCoverFrame(document, flushRenderNow);
  };

  const releaseEntry = (cover: Element, entry: HostEntry): void => {
    entry.revision += 1;
    entry.disposeRating?.();
    entry.disposeRating = undefined;
    const hadHost = entry.host !== null;
    entry.host?.remove();
    entry.host = null;
    hosts.delete(cover);
    if (hadHost) queueRender();
  };

  // Scrolling a large library mounts thousands of covers. Only those still shown when it
  // pauses may use the network; saved ratings show at once.
  const waitingLoads = new Set<() => void>();
  let pauseTimer: ReturnType<typeof setTimeout> | undefined;
  const loadAfterScroll = (load: () => void): void => {
    waitingLoads.add(load);
    clearTimeout(pauseTimer);
    pauseTimer = setTimeout(() => {
      const loads = Array.from(waitingLoads);
      waitingLoads.clear();
      loads.forEach((run) => run());
    }, SCROLL_PAUSE_MS);
  };

  const loadTier = (cover: Element, entry: HostEntry, overview: unknown): void => {
    const revision = ++entry.revision;
    entry.disposeRating?.();
    entry.disposeRating = undefined;
    const hadHost = entry.host !== null;
    entry.sourceId = null;
    entry.tier = null;
    syncEntryHost(entry);
    if (hadHost) queueRender();
    const isCurrent = () =>
      !disposed && surfaceEnabled(entry.surface) && hosts.get(cover) === entry && entry.revision === revision;
    const applySource = (sourceId: number | null): void => {
      if (!isCurrent() || sourceId === null) return;
      entry.sourceId = sourceId;
      const refresh = () => {
        if (disposed || hosts.get(cover) !== entry || entry.revision !== revision) return;
        const tier = protonDbBadgeController.getRating(sourceId).tier;
        if (entry.tier === tier) return;
        entry.tier = tier;
        syncEntryHost(entry);
        queueRender();
      };
      const subscribe = () => {
        if (!isCurrent()) return;
        entry.disposeRating = protonDbBadgeController.subscribeRating(sourceId, refresh);
        refresh();
      };
      const { status, updatedAt } = protonDbBadgeController.getRating(sourceId);
      if (status === "ready" && updatedAt !== null && Date.now() - updatedAt < PROTONDB_RATING_TTL_MS) {
        subscribe();
      } else {
        refresh();
        loadAfterScroll(subscribe);
      }
    };
    const knownId = getResolvedProtonDbAppId(entry.appId, overview);
    if (knownId !== undefined) applySource(knownId);
    else loadAfterScroll(() => {
      if (isCurrent()) void resolveProtonDbAppId(entry.appId, overview).then(applySource);
    });
  };

  const resolveParent = (cover: Element): Element | null => {
    if (settings.coverPosition === "bottom-left") {
      const footer = cover.querySelector(selectors.footer);
      const overlay = footer?.closest(selectors.overlay);
      return footer && overlay && cover.contains(overlay) ? footer : null;
    }
    const overlay = cover.querySelector(selectors.overlay);
    return overlay && cover.contains(overlay) ? overlay : null;
  };

  const reconcile = (cover: Element): void => {
    const existing = hosts.get(cover);
    const appId = appIdFromCover(cover);
    const parent = resolveParent(cover);
    const surface = existing?.surface ?? surfaces.get(cover) ?? currentCoverSurface();
    if (surface !== null) surfaces.set(cover, surface);
    const valid = cover.isConnected && cover.ownerDocument === document && appId !== null &&
      parent !== null && surfaceEnabled(surface);
    if (existing && !valid) {
      releaseEntry(cover, existing);
      return;
    }
    if (!valid || !document || !parent || appId === null || surface === null) return;
    if (!existing) {
      const overview = getNativeOverview(appId) ?? getOverview(appId);
      const entry: HostEntry = {
        host: null, parent, appId, surface, key: nextKey++, revision: 0, sourceId: null, tier: null,
      };
      hosts.set(cover, entry);
      loadTier(cover, entry, overview);
      return;
    }
    if (existing.parent !== parent) {
      existing.parent = parent;
      syncEntryHost(existing);
      if (existing.host) queueRender();
    } else if (existing.host && existing.host.parentElement !== parent) {
      syncEntryHost(existing);
    }
    if (existing.appId !== appId) {
      existing.appId = appId;
      loadTier(cover, existing, getNativeOverview(appId) ?? getOverview(appId));
    }
  };

  const detachDocument = (): void => {
    clearTimeout(pauseTimer);
    waitingLoads.clear();
    stopMutations?.();
    stopMutations = null;
    cancelRender?.();
    cancelRender = null;
    root?.unmount();
    root = null;
    for (const entry of hosts.values()) {
      entry.revision += 1;
      entry.disposeRating?.();
      entry.host?.remove();
      entry.host = null;
    }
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
        !cover.contains(entry.parent) ||
        (entry.host !== null && entry.host.parentElement !== entry.parent)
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
    const snapshot = protonDbBadgeController.getSnapshot();
    const nextDocument = snapshot.effectiveEnabled && (settings.home || settings.library)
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
    stopMutations = subscribeCoverMutations(document, selectors.cover, HOST_CLASS, (covers) => {
      if (disposed || !document) return;
      inFrameBatch = true;
      try {
        pruneDisconnected();
        for (const cover of covers) reconcile(cover);
      } finally {
        inFrameBatch = false;
      }
      if (renderDirty) flushRenderNow();
    });
    scan();
  };

  const refreshSettings = (): void => {
    if (disposed) return;
    settings = protonDbBadgeController.getSnapshot().settings;
    syncDocument();
    scan();
    queueRender();
  };
  const unsubscribe = protonDbBadgeController.subscribe(refreshSettings);
  const unsubscribeRoute = subscribeCoverRouteChanges(() => {
    if (disposed) return;
    syncDocument();
  });
  const unsubscribeClasses = subscribeNativeCssClasses(() => {
    if (disposed) return;
    syncDocument();
  });
  const unsubscribeMatch = subscribeMetadataMatchChanges(appId => {
    if (disposed) return;
    for (const [cover, entry] of hosts) {
      if (entry.appId === appId) loadTier(cover, entry, getNativeOverview(appId) ?? getOverview(appId));
    }
  });
  const maintenance = setInterval(syncDocument, 2_000);
  refreshSettings();
  return () => {
    if (disposed) return;
    disposed = true;
    unsubscribe();
    unsubscribeRoute();
    unsubscribeClasses();
    unsubscribeMatch();
    clearInterval(maintenance);
    detachDocument();
  };
};
