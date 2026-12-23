import { createModuleMapping, findClassModule, Router } from "@decky/ui";
import type { ReactNode } from "react";
import { getNativeCssClass } from "./nativeCssClasses";
import { findSteamUiDocumentMatch } from "./steamUiHost";
import { coverSurfaceForPath, type CoverSurface } from "./coverSurface";

export { coverSurfaceForPath, type CoverSurface };

export type NativeRoot = { render(children: ReactNode): void; unmount(): void };
export type NativeRootCreator = (container: HTMLElement) => NativeRoot;

// Classic classes are the stable fallback when neither the runtime module nor
// CSS Loader translations resolve.
export const CLASSIC_BOX_CLASS = "WYgDg9NyCcMIVuMyZ_NBC";
export const CLASSIC_COVER_CLASS = "_1pwP4eeP1zQD7PEgmsep0W";
export const CLASSIC_FOOTER_CLASS = "_3BPFqWN5T-x8njyrRYM1CX";
export const CLASSIC_OVERLAY_CLASS = "_2GRcKrPZsMSF6glMPRMZei";

const APP_ID_FROM_SRC = /\/(?:assets|customimages|librarycache)\/(\d+)/;

type CoverClassModule = {
  LibraryItemBox?: string;
  Draggable?: string;
  LibraryItemIcons?: string;
  LibraryItemOverlayInnerArea?: string;
};

export type ResolvedCoverClasses = {
  boxClasses: string[];
  coverClasses: string[];
  cover: string;
  footer: string;
  overlay: string;
};

let libraryClassModule: CoverClassModule | undefined;

const getLibraryClassModule = (): CoverClassModule | undefined => {
  if (!libraryClassModule) {
    try {
      const found = findClassModule((module) => module.LibraryItemBox && module.LibraryItemIcons);
      if (found && typeof found === "object") libraryClassModule = found as CoverClassModule;
    } catch {
      // Steam's class registry may not be ready yet; retry on the next build.
    }
  }
  return libraryClassModule;
};

const uniqueStrings = (values: Array<string | undefined>): string[] =>
  Array.from(new Set(values.filter((value): value is string => Boolean(value))));

const classSelector = (classes: Array<string | undefined>): string =>
  uniqueStrings(classes).map((value) => `.${value}`).join(", ");

export const resolveCoverClasses = (): ResolvedCoverClasses => {
  const moduleClasses = getLibraryClassModule();
  const boxClasses = uniqueStrings([
    moduleClasses?.LibraryItemBox,
    getNativeCssClass("libraryItemBox"),
    CLASSIC_BOX_CLASS,
  ]);
  const coverClasses = uniqueStrings([
    moduleClasses?.Draggable,
    getNativeCssClass("libraryItemDraggable"),
    CLASSIC_COVER_CLASS,
  ]);
  const footerClasses = [
    moduleClasses?.LibraryItemIcons,
    getNativeCssClass("libraryItemIcons"),
    CLASSIC_FOOTER_CLASS,
  ];
  const overlayClasses = [
    moduleClasses?.LibraryItemOverlayInnerArea,
    getNativeCssClass("libraryItemOverlayInnerArea"),
    CLASSIC_OVERLAY_CLASS,
  ];
  return {
    boxClasses,
    coverClasses,
    cover: classSelector(coverClasses),
    footer: classSelector(footerClasses),
    overlay: classSelector(overlayClasses),
  };
};

export const buildCoverFocusSelector = (
  resolved: Pick<ResolvedCoverClasses, "boxClasses" | "coverClasses">,
  targetClass: string,
): string =>
  [
    ...resolved.boxClasses.map((box) => `.${box}.gpfocus .${targetClass}`),
    ...resolved.coverClasses.flatMap((cover) => [
      `.${cover}.gpfocuswithin .${targetClass}`,
      `.${cover}:focus-within .${targetClass}`,
      `.${cover}:hover .${targetClass}`,
    ]),
  ].join(",\n");

export const currentCoverPathname = (): string | undefined => {
  const mainWindow = Router.WindowStore?.GamepadUIMainWindowInstance as unknown as {
    m_history?: { location?: { pathname?: string } };
  } | undefined;
  return mainWindow?.m_history?.location?.pathname;
};

export const currentCoverSurface = (): CoverSurface | null =>
  coverSurfaceForPath(currentCoverPathname());

export const subscribeCoverRouteChanges = (listener: () => void): (() => void) => {
  try {
    const mainWindow = Router.WindowStore?.GamepadUIMainWindowInstance as unknown as {
      m_history?: { listen?: (cb: () => void) => (() => void) | void };
    } | undefined;
    const unlisten = mainWindow?.m_history?.listen?.(listener);
    if (typeof unlisten === "function") return unlisten;
  } catch {
    // History listener is optional; mutation observer & periodic sync still cover changes.
  }
  return () => undefined;
};

const validAppId = (raw: unknown): number | null => {
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 && id <= 0xffffffff ? id : null;
};

/**
 * Fallback for covers whose artwork is missing/default and that carry no `data-id`.
 * Reads only scalar `appid` / `navKey` props off the cover element's own fiber chain
 * (bounded to 4 ancestors, never touching MobX store collections).
 */
const appIdFromOwnFiber = (cover: Element): number | null => {
  try {
    const fiberKey = Object.keys(cover).find(
      (key) => key.startsWith("__reactFiber$") || key.startsWith("__reactInternalInstance$"),
    );
    let fiber: any = fiberKey ? (cover as unknown as Record<string, unknown>)[fiberKey] : undefined;
    for (let depth = 0; fiber && depth < 5; depth += 1) {
      const props = fiber.memoizedProps;
      if (props && typeof props === "object") {
        const direct = validAppId(props.appid ?? props.app?.appid ?? props.overview?.appid);
        if (direct !== null) return direct;
        if (typeof props.navKey === "string" && props.navKey.startsWith("appportrait_")) {
          const fromNav = validAppId(props.navKey.slice("appportrait_".length));
          if (fromNav !== null) return fromNav;
        }
      }
      fiber = fiber.return;
    }
  } catch {
    // Fiber inspection is optional.
  }
  return null;
};

export const appIdFromCover = (cover: Element): number | null => {
  const tileId = cover.closest("[data-id]")?.getAttribute("data-id");
  const fromTile = validAppId(tileId);
  if (fromTile !== null) return fromTile;
  const img = cover.querySelector("img");
  const imageId = img?.getAttribute("src")?.match(APP_ID_FROM_SRC)?.[1];
  const fromImg = validAppId(imageId);
  if (fromImg !== null) return fromImg;
  return appIdFromOwnFiber(cover);
};

export const resolveNativeCreateRoot = (): NativeRootCreator => {
  const creators = new Set<NativeRootCreator>();
  for (const module of createModuleMapping((value) => typeof value?.createRoot === "function").values()) {
    creators.add(module.createRoot);
  }
  if (creators.size !== 1) {
    throw new Error(`Expected one native React createRoot export; found ${creators.size}`);
  }
  return creators.values().next().value as NativeRootCreator;
};

export const findBigPictureCoverDocument = (coverSelector: string): Document | null => {
  // Steam translates the window title, so compare the window itself.
  const mainWindow = Router.WindowStore?.GamepadUIMainWindowInstance as unknown as {
    m_BrowserWindow?: { document?: Document };
  } | undefined;
  const mainDocument = mainWindow?.m_BrowserWindow?.document;
  return findSteamUiDocumentMatch((candidate) =>
    candidate === mainDocument || candidate.querySelector(coverSelector)
      ? (candidate as Document)
      : undefined,
  ) ?? null;
};

/** Coalesce DOM/portal work to at most once per animation frame in the popup window. */
export const scheduleCoverFrame = (doc: Document | null, callback: () => void): (() => void) => {
  const raf = doc?.defaultView?.requestAnimationFrame;
  const cancelRaf = doc?.defaultView?.cancelAnimationFrame;
  if (typeof raf === "function") {
    const id = raf.call(doc!.defaultView, callback);
    return () => {
      if (typeof cancelRaf === "function") cancelRaf.call(doc!.defaultView, id);
    };
  }
  let cancelled = false;
  queueMicrotask(() => {
    if (!cancelled) callback();
  });
  return () => {
    cancelled = true;
  };
};

type SharedDocumentObserver = {
  observer: MutationObserver;
  listeners: Set<(covers: Element[]) => void>;
  coverSelector: string;
  ignoredHostClasses: Set<string>;
  ignoredHostSelectors: Set<string>;
  affected: Set<Element>;
  needsPrune: boolean;
  cancelFrame: (() => void) | null;
};

const sharedObservers = new WeakMap<Document, SharedDocumentObserver>();

const isIgnoredHostNode = (
  node: Element,
  ignoredClasses: Set<string>,
  ignoredSelectors: Set<string>,
): boolean => {
  const classList = node.classList;
  if (classList) {
    for (const cls of ignoredClasses) {
      if (classList.contains(cls)) return true;
    }
  }
  for (const selector of ignoredSelectors) {
    if (node.closest(selector)) return true;
  }
  return false;
};

/**
 * Share ONE `document.body` MutationObserver across all cover-badge overlays
 * (ProtonDB + Finished) and coalesce incrementally discovered covers into a single
 * animation frame so rapid Library/Home scrolling triggers at most one small batch
 * per frame without full-grid `querySelectorAll` sweeps.
 */
export const subscribeCoverMutations = (
  doc: Document,
  coverSelector: string,
  ignoredHostClass: string | readonly string[],
  listener: (covers: Element[]) => void,
): (() => void) => {
  const hostClasses = Array.isArray(ignoredHostClass) ? ignoredHostClass : [ignoredHostClass];
  let entry = sharedObservers.get(doc);
  if (!entry) {
    const popup = doc.defaultView;
    if (!popup || !doc.body) return () => undefined;
    const Observer = Reflect.get(popup, "MutationObserver") as typeof MutationObserver;
    const affected = new Set<Element>();
    const listeners = new Set<(covers: Element[]) => void>();
    const ignoredHostClasses = new Set<string>(hostClasses);
    const ignoredHostSelectors = new Set<string>(hostClasses.map((cls) => `.${cls}`));

    const state: SharedDocumentObserver = {
      observer: null as unknown as MutationObserver,
      listeners,
      coverSelector,
      ignoredHostClasses,
      ignoredHostSelectors,
      affected,
      needsPrune: false,
      cancelFrame: null,
    };

    const collectTargetCover = (node: Node): boolean => {
      if (node.nodeType !== 1) return false;
      const el = node as Element;
      if (isIgnoredHostNode(el, state.ignoredHostClasses, state.ignoredHostSelectors)) return false;
      const cover = el.closest(state.coverSelector);
      if (cover) {
        state.affected.add(cover);
        return true;
      }
      return false;
    };

    const collectSubtree = (node: Node): void => {
      if (node.nodeType !== 1) return;
      const el = node as Element;
      if (isIgnoredHostNode(el, state.ignoredHostClasses, state.ignoredHostSelectors)) return;
      const cover = el.closest(state.coverSelector);
      if (cover) {
        state.affected.add(cover);
        return;
      }
      if (el.childElementCount > 0) {
        const descendants = el.querySelectorAll(state.coverSelector);
        for (let i = 0; i < descendants.length; i += 1) {
          state.affected.add(descendants[i]);
        }
      }
    };

    const observer = new Observer((records) => {
      const checkedTargets = new Set<Node>();
      for (let i = 0; i < records.length; i += 1) {
        const record = records[i];
        const target = record.target;
        if (target.nodeType === 1 && isIgnoredHostNode(target as Element, state.ignoredHostClasses, state.ignoredHostSelectors)) {
          continue;
        }
        if (record.type === "attributes") {
          if (!checkedTargets.has(target)) {
            checkedTargets.add(target);
            collectSubtree(target);
          }
          continue;
        }
        if (!checkedTargets.has(target)) {
          checkedTargets.add(target);
          collectTargetCover(target);
        }
        for (let j = 0; j < record.addedNodes.length; j += 1) {
          collectSubtree(record.addedNodes[j]);
        }
        if (!state.needsPrune) {
          for (let j = 0; j < record.removedNodes.length; j += 1) {
            const removed = record.removedNodes[j];
            if (
              removed.nodeType === 1 &&
              !isIgnoredHostNode(removed as Element, state.ignoredHostClasses, state.ignoredHostSelectors)
            ) {
              state.needsPrune = true;
              break;
            }
          }
        }
      }
      if ((state.affected.size === 0 && !state.needsPrune) || state.cancelFrame !== null) return;
      state.cancelFrame = scheduleCoverFrame(doc, () => {
        state.cancelFrame = null;
        const batch = Array.from(state.affected);
        const prune = state.needsPrune;
        state.affected.clear();
        state.needsPrune = false;
        if (batch.length === 0 && !prune) return;
        for (const cb of Array.from(state.listeners)) {
          try {
            cb(batch);
          } catch {
            // One cover overlay error must not disrupt sibling overlays.
          }
        }
      });
    });

    observer.observe(doc.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["src", "data-id"],
    });
    state.observer = observer;
    sharedObservers.set(doc, state);
    entry = state;
  } else {
    entry.coverSelector = coverSelector;
    for (const cls of hostClasses) {
      entry.ignoredHostClasses.add(cls);
      entry.ignoredHostSelectors.add(`.${cls}`);
    }
  }

  entry.listeners.add(listener);
  return () => {
    const current = sharedObservers.get(doc);
    if (!current) return;
    current.listeners.delete(listener);
    if (current.listeners.size === 0) {
      current.cancelFrame?.();
      current.cancelFrame = null;
      current.observer.disconnect();
      current.affected.clear();
      current.needsPrune = false;
      sharedObservers.delete(doc);
    }
  };
};

/** Test-only reset for the cached Steam CSS class module. */
export const resetCoverClassModuleCacheForTests = (): void => {
  libraryClassModule = undefined;
};
