import { createElement, memo } from "react";
import { createPortal, flushSync } from "react-dom";
import { useT } from "../i18n";
import { getNativeOverview, getOverview, subscribeMetadataMatchChanges } from "../steam/core";
import { subscribeNativeCssClasses } from "../steam/nativeCssClasses";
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
import type { ProtonDbBadgeSettings, ProtonDbTier } from "../types";
import { protonDbBadgeController } from "./controller";
import { getResolvedProtonDbAppId, resolveProtonDbAppId } from "./identity";
import { protonDbTierLabel, ProtonDbIcon } from "./Icon";

const HOST_CLASS = "decky-metadata-protondb-cover-host";
const STYLE_ID = "decky-metadata-protondb-covers-style";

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
.decky-metadata-protondb-cover{width:20px;height:20px;padding:2px;border-radius:20px;background:rgba(0,0,0,.7);display:flex;align-items:center;justify-content:center;pointer-events:none;opacity:1}
.decky-metadata-protondb-cover--bottom-left{flex-shrink:0}
.decky-metadata-protondb-cover--top-left{position:absolute;top:4px;left:4px}
.decky-metadata-protondb-cover--top-right{position:absolute;top:4px;right:4px}
.decky-metadata-protondb-cover--focus{opacity:0}
${focusRules}{opacity:1;transition:opacity .6s cubic-bezier(0,.73,.48,1)}
`,
  };
};

type HostEntry = {
  host: HTMLElement; footer: Element; appId: number; key: number;
  name: string; surface: CoverSurface; sourceId: number | null; revision: number;
  tier: ProtonDbTier | null; disposeRating?: () => void;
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
  const affected = new Set<Element>();
  let disposed = false;
  let document: Document | null = null;
  let root: NativeRoot | null = null;
  let style: HTMLStyleElement | null = null;
  let observer: MutationObserver | null = null;
  let renderQueued = false;
  let observerQueued = false;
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

  const queueRender = (): void => {
    if (disposed || !root || renderQueued) return;
    renderQueued = true;
    queueMicrotask(() => {
      renderQueued = false;
      if (disposed || !root) return;
      const renderRoot = root;
      // Mutation-observer work runs after Steam's commit. Flush these portals
      // before paint instead of leaving them behind React's concurrent queue.
      flushSync(() => renderRoot.render(Array.from(hosts.values(), entry => createPortal(
        createElement(CoverIcon, {
          appId: entry.appId, sourceId: entry.sourceId, tier: entry.tier,
          position: settings.coverPosition, focusOnly: settings.focusOnly,
        }), entry.host, String(entry.key),
      ))));
    });
  };

  const releaseEntry = (cover: Element, entry: HostEntry): void => {
    entry.revision += 1;
    entry.disposeRating?.();
    entry.disposeRating = undefined;
    entry.host.remove();
    hosts.delete(cover);
    queueRender();
  };

  const loadTier = (cover: Element, entry: HostEntry, overview: unknown): void => {
    const revision = ++entry.revision;
    entry.disposeRating?.();
    entry.disposeRating = undefined;
    entry.sourceId = null;
    entry.tier = null;
    queueRender();
    const applySource = (sourceId: number | null): void => {
      if (disposed || !surfaceEnabled(entry.surface) || hosts.get(cover) !== entry || entry.revision !== revision || sourceId === null) return;
      entry.sourceId = sourceId;
      const refresh = () => {
        if (disposed || hosts.get(cover) !== entry || entry.revision !== revision) return;
        const tier = protonDbBadgeController.getRating(sourceId).tier;
        if (entry.tier === tier) return;
        entry.tier = tier;
        queueRender();
      };
      entry.disposeRating = protonDbBadgeController.subscribeRating(sourceId, refresh);
      refresh();
    };
    const knownId = getResolvedProtonDbAppId(entry.appId, overview);
    if (knownId !== undefined) applySource(knownId);
    else void resolveProtonDbAppId(entry.appId, overview).then(applySource);
  };

  const reconcile = (cover: Element): void => {
    const existing = hosts.get(cover);
    const appId = appIdFromCover(cover);
    const footer = cover.querySelector(selectors.footer);
    const overlay = footer?.closest(selectors.overlay);
    const surface = existing?.surface ?? surfaces.get(cover) ?? currentCoverSurface();
    if (surface !== null) surfaces.set(cover, surface);
    const valid = cover.isConnected && cover.ownerDocument === document && appId !== null &&
      footer && overlay && cover.contains(overlay) && surfaceEnabled(surface);
    if (existing && (!valid || existing.footer !== footer || existing.host.parentElement !== footer)) {
      releaseEntry(cover, existing);
    }
    if (!valid || !document || !footer || appId === null || surface === null) return;
    const overview = getNativeOverview(appId) ?? getOverview(appId);
    const name = overview?.display_name ?? "";
    let entry = hosts.get(cover);
    if (!entry) {
      const host = document.createElement("div");
      host.className = HOST_CLASS;
      footer.prepend(host);
      entry = { host, footer, appId, name, surface, key: nextKey++, revision: 0, sourceId: null, tier: null };
      hosts.set(cover, entry);
      loadTier(cover, entry, overview);
    } else if (entry.appId !== appId || entry.name !== name) {
      entry.appId = appId;
      entry.name = name;
      loadTier(cover, entry, overview);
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
    for (const entry of hosts.values()) {
      entry.revision += 1;
      entry.disposeRating?.();
      entry.host.remove();
    }
    hosts.clear();
    style?.remove();
    style = null;
    document = null;
  };

  const scan = (): void => {
    if (!document) return;
    for (const [cover, entry] of hosts) {
      if (!cover.isConnected || !entry.footer.isConnected || entry.host.parentElement !== entry.footer || !cover.contains(entry.footer)) {
        releaseEntry(cover, entry);
      }
    }
    for (const cover of document.querySelectorAll(selectors.cover)) reconcile(cover);
  };

  const syncDocument = (): void => {
    if (disposed) return;
    const selectorsChanged = refreshSelectors();
    const snapshot = protonDbBadgeController.getSnapshot();
    // Observe Steam's main document even on Game Info so the next cover mount
    // is handled in the same turn, not by the one-second discovery fallback.
    const nextDocument = snapshot.effectiveEnabled && (settings.home || settings.library)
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
    observer = new Observer(records => {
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
          if (!cover.isConnected || !entry.footer.isConnected || entry.host.parentElement !== entry.footer || !cover.contains(entry.footer)) affected.add(cover);
        }
        const covers = Array.from(affected);
        affected.clear();
        for (const cover of covers) reconcile(cover);
      });
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["src", "data-id"] });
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
  const maintenance = setInterval(syncDocument, 1_000);
  refreshSettings();
  return () => {
    if (disposed) return;
    disposed = true;
    unsubscribe();
    unsubscribeClasses();
    unsubscribeMatch();
    clearInterval(maintenance);
    detachDocument();
  };
};
