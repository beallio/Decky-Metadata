import { cloneElement, isValidElement } from "react";
import type { ReactElement } from "react";
import * as log from "../log";
import { safeAfterPatch, type Unpatch } from "./core";
import { findSteamUiDocumentMatch } from "./steamUiHost";
import { findLiveModuleChild, findSteamModuleBySource, findSteamVar } from "./steamUiModules";

type ModuleFinder = (predicate: (module: any) => any) => any;
type ModuleSourceFinder = (fragments: string[]) => any;
type SteamVarFinder = (predicate: (value: unknown) => boolean) => unknown;

export type RecentsCapsuleDependencies = {
  findModuleChild: ModuleFinder;
  findModuleBySource: ModuleSourceFinder;
  findSteamVar: SteamVarFinder;
  patchHomeRenderer: (target: any, handler: (args: any[], output: any) => any) => Unpatch;
  getCardDocument: () => any;
  scheduleRetry: (callback: () => void, delayMs: number) => number;
  cancelRetry: (retryId: number) => void;
  retryIntervalMs: number;
  maxResolutionAttempts: number;
  discoveryIntervalMs: number;
  maxDiscoveryAttempts: number;
};

const WRAPPED_MARKER = Symbol("deckyMetadataRecentsCapsule");
const FEATURED_WIDTH_RATIO_THRESHOLD = 1.1;
export const RECENTS_CAPSULE_ATTR = "data-dm-recents-capsule";
export const RECENTS_CAPSULE_STYLE_ID = "decky-metadata-recents-capsule-style";
// Specificity (0, 4, 2) beats CSS Loader zoom themes (typically 2-3 classes) without !important,
// keeping card 0 anchored to its left margin when bFeatured is disabled while still letting
// explicit !important user overrides win.
export const RECENTS_CAPSULE_CSS = `[${RECENTS_CAPSULE_ATTR}="1"] [role="listitem"][aria-posinset="1"] > div > div[style*="width"] { transform-origin: left bottom; }`;

type WrappedColumnWidth = ((index: number) => number) & {
  [WRAPPED_MARKER]?: symbol;
};

type PatchedCarouselProps = {
  propsObj: any;
  replacedPropsObj: boolean;
  origProps: any;
  origGetColumnWidth: (index: number) => number;
  wrappedGetColumnWidth: WrappedColumnWidth;
  origItemRenderer: (...args: any[]) => any;
  wrappedItemRenderer: (...args: any[]) => any;
};

const steamUiCardDocument = () =>
  findSteamUiDocumentMatch((doc) => (doc.querySelector("[data-id]") ? doc : undefined));

const defaultDependencies: RecentsCapsuleDependencies = {
  findModuleChild: findLiveModuleChild,
  findModuleBySource: findSteamModuleBySource,
  findSteamVar,
  patchHomeRenderer: (target, handler) => safeAfterPatch(target, "render", handler).unpatch,
  getCardDocument: steamUiCardDocument,
  scheduleRetry: (callback, delayMs) => window.setTimeout(callback, delayMs),
  cancelRetry: (retryId) => window.clearTimeout(retryId),
  retryIntervalMs: 500,
  maxResolutionAttempts: 240,
  discoveryIntervalMs: 500,
  maxDiscoveryAttempts: 20,
};

const hasWritableCallableMethod = (target: unknown, methodName: string): boolean => {
  if (!target || (typeof target !== "object" && typeof target !== "function")) return false;
  const descriptor = Object.getOwnPropertyDescriptor(target, methodName);
  return typeof descriptor?.value === "function" && descriptor.writable === true;
};

const sourceOfMethod = (target: unknown, methodName: string): string => {
  if (!target || (typeof target !== "object" && typeof target !== "function")) return "";
  const fn = Reflect.get(target, methodName);
  return typeof fn === "function" ? fn.toString() : "";
};

const isHomeCarouselTarget = (candidate: unknown): boolean => {
  if (!hasWritableCallableMethod(candidate, "render")) return false;
  const src = sourceOfMethod(candidate, "render");
  return (
    src.includes("VBC_") ||
    (src.includes("fnOnFocusedColumnChange") &&
      src.includes("focusedColumn") &&
      src.includes("setFocusedColumn"))
  );
};

const findTargetInModule = (mod: unknown): any | undefined => {
  if (!mod || typeof mod !== "object" || Array.isArray(mod)) return undefined;
  const byName = Reflect.get(mod, "Xd");
  if (isHomeCarouselTarget(byName)) return byName;
  const matches: unknown[] = [];
  for (const key of Object.keys(mod)) {
    try {
      const candidate = Reflect.get(mod, key);
      if (isHomeCarouselTarget(candidate)) matches.push(candidate);
    } catch {
      // Ignore lazy module getters.
    }
  }
  return matches.length === 1 ? matches[0] : undefined;
};

const resolveHomeCarouselTarget = (
  dependencies: Pick<
    RecentsCapsuleDependencies,
    "findModuleChild" | "findModuleBySource" | "findSteamVar"
  >,
): any | undefined => {
  try {
    const viaChild = dependencies.findModuleChild((module) => findTargetInModule(module));
    if (isHomeCarouselTarget(viaChild)) return viaChild;
  } catch {
    // Fall through to source / ESM variable lookups.
  }
  try {
    const bySource = findTargetInModule(dependencies.findModuleBySource(["VBC_"]));
    if (bySource) return bySource;
  } catch {
    // Fall through to ESM variable lookup.
  }
  try {
    const viaVar = dependencies.findSteamVar(isHomeCarouselTarget);
    if (isHomeCarouselTarget(viaVar)) return viaVar;
  } catch {
    // Module may not be loaded yet.
  }
  return undefined;
};

/**
 * Steam's BasicGameCarousel always appends a trailing "GoToLibrary" card at index `nNumItems - 1`
 * whose column width equals the native non-featured portrait capsule width (`nItemWidth`).
 */
export const isRecentGamesCarouselProps = (props: any): boolean => {
  if (!props || typeof props !== "object") return false;
  const count = Number(props.nNumItems);
  if (!Number.isInteger(count) || count <= 1) return false;
  if (typeof props.fnGetColumnWidth !== "function" || typeof props.fnItemRenderer !== "function") {
    return false;
  }
  if (typeof props.fnGetId !== "function") return false;
  try {
    return props.fnGetId(count - 1) === "GoToLibrary";
  } catch {
    return false;
  }
};

const resolveNormalColumnWidth = (
  getColumnWidth: (index: number) => number,
  numItems: number,
): number | null => {
  try {
    const candidate = getColumnWidth(numItems - 1);
    return typeof candidate === "number" && Number.isFinite(candidate) && candidate > 0
      ? candidate
      : null;
  } catch {
    return null;
  }
};

const shouldShrinkFeaturedWidth = (featuredWidth: number, normalWidth: number | null): normalWidth is number =>
  normalWidth !== null &&
  Number.isFinite(featuredWidth) &&
  featuredWidth > normalWidth * FEATURED_WIDTH_RATIO_THRESHOLD;

const unfeatureItemElement = (node: unknown, overrideWidth?: number): any => {
  if (!isValidElement(node)) return node;
  const props = node.props as { bFeatured?: unknown; nWidth?: unknown } | undefined;
  if (props?.bFeatured !== true) return node;
  const nextProps: { bFeatured: false; nWidth?: number } = { bFeatured: false };
  if (overrideWidth !== undefined && props.nWidth !== overrideWidth) {
    nextProps.nWidth = overrideWidth;
  }
  return cloneElement(node as ReactElement<any>, nextProps);
};

const reactFiberFor = (element: unknown): any => {
  try {
    const key = Object.keys(element as object).find(
      (name) => name.startsWith("__reactFiber$") || name.startsWith("__reactInternalInstance$"),
    );
    return key ? (element as Record<string, unknown>)[key] : undefined;
  } catch {
    return undefined;
  }
};

const assignRef = (ref: any, value: any): void => {
  if (typeof ref === "function") {
    ref(value);
  } else if (ref && typeof ref === "object") {
    ref.current = value;
  }
};

const recomputeCarousel = (carousel: any): void => {
  try {
    carousel?.m_refGrid?.recomputeGridSize?.({ columnIndex: 0, rowIndex: 0 });
  } catch {
    // A disposed virtual grid does not need recomputation.
  }
  try {
    carousel?.UpdateScrollArrows?.();
  } catch {
    // Optional UI arrow update.
  }
};

/**
 * Forces the Home screen's Recent Games featured tile (index 0) to use the same portrait
 * capsule component and column width as the rest of the carousel.
 */
export const installRecentsCapsulePatch = (
  provided: Partial<RecentsCapsuleDependencies> = {},
): Unpatch => {
  const dependencies = { ...defaultDependencies, ...provided };
  const instanceToken = Symbol("recentsCapsulePatch");
  let active = true;
  let cleaned = false;
  let homeUnpatch: Unpatch | undefined;
  let resolutionRetryId: number | undefined;
  let discoveryRetryId: number | undefined;
  let resolutionAttempts = 0;
  let discoveryAttempts = 0;

  const trackedCarousels = new Set<any>();
  const patchedInstances = new Map<any, PatchedCarouselProps>();
  const markedContainers = new Map<any, any>();
  const injectedStyles = new Set<any>();
  const unmountHooks = new Map<
    any,
    { orig: ((...args: any[]) => unknown) | undefined; hadOwn: boolean; wrapped: (...args: any[]) => unknown }
  >();
  const widthWrapperCache = new WeakMap<
    (index: number) => number,
    { fn: WrappedColumnWidth; numItems: number }
  >();
  const rawWidthByWrapper = new WeakMap<Function, (index: number) => number>();
  const rendererWrapperCache = new WeakMap<
    (...args: any[]) => any,
    (...args: any[]) => any
  >();
  const refWrapperCache = new WeakMap<object, (instance: any) => void>();
  let nullRefWrapper: ((instance: any) => void) | undefined;

  const ensureStyleInDocument = (doc: any): void => {
    if (!active || !doc || typeof doc.createElement !== "function") return;
    try {
      const existing = doc.getElementById?.(RECENTS_CAPSULE_STYLE_ID);
      if (existing) {
        if (existing.textContent !== RECENTS_CAPSULE_CSS) {
          existing.textContent = RECENTS_CAPSULE_CSS;
        }
        injectedStyles.add(existing);
        return;
      }
      const host = doc.head ?? doc.documentElement;
      if (!host || typeof host.appendChild !== "function") return;
      const style = doc.createElement("style");
      style.id = RECENTS_CAPSULE_STYLE_ID;
      style.textContent = RECENTS_CAPSULE_CSS;
      host.appendChild(style);
      injectedStyles.add(style);
    } catch {
      // Optional style injection; core width/bFeatured patch still applies.
    }
  };

  const isFeaturedCarousel = (carousel: any): boolean => {
    const props = carousel?.props;
    if (!isRecentGamesCarouselProps(props)) return false;
    const rawWidth = rawWidthByWrapper.get(props.fnGetColumnWidth) ?? props.fnGetColumnWidth;
    try {
      const origWidth = rawWidth(0);
      const normalWidth = resolveNormalColumnWidth(rawWidth, Number(props.nNumItems));
      return shouldShrinkFeaturedWidth(origWidth, normalWidth);
    } catch {
      return false;
    }
  };

  const unmarkCarouselContainer = (carousel: any): void => {
    const container = markedContainers.get(carousel);
    if (!container) return;
    markedContainers.delete(carousel);
    try {
      container.removeAttribute?.(RECENTS_CAPSULE_ATTR);
    } catch {
      // Best-effort DOM cleanup.
    }
  };

  const markCarouselContainer = (carousel: any): void => {
    if (!active || !isFeaturedCarousel(carousel)) {
      unmarkCarouselContainer(carousel);
      return;
    }
    const container = carousel?.m_refContainer?.current ?? carousel?.m_refGridElement;
    const previous = markedContainers.get(carousel);
    if (previous && previous !== container) {
      unmarkCarouselContainer(carousel);
    }
    if (!container || typeof container.setAttribute !== "function") return;
    try {
      container.setAttribute(RECENTS_CAPSULE_ATTR, "1");
      markedContainers.set(carousel, container);
      ensureStyleInDocument(container.ownerDocument ?? dependencies.getCardDocument());
    } catch {
      // Optional left-edge anchor styling.
    }
  };

  const restoreMountedProps = (carousel: any): boolean => {
    const record = patchedInstances.get(carousel);
    if (!record) return false;
    patchedInstances.delete(carousel);
    try {
      if (record.replacedPropsObj) {
        if (carousel.props === record.propsObj) {
          carousel.props = record.origProps;
        }
      } else if (carousel.props === record.propsObj) {
        if (carousel.props.fnGetColumnWidth === record.wrappedGetColumnWidth) {
          carousel.props.fnGetColumnWidth = record.origGetColumnWidth;
        }
        if (carousel.props.fnItemRenderer === record.wrappedItemRenderer) {
          carousel.props.fnItemRenderer = record.origItemRenderer;
        }
      }
    } catch {
      // Best-effort restore; inactive wrappers already pass through natively.
    }
    return true;
  };

  const restoreUnmountHook = (carousel: any): void => {
    const hook = unmountHooks.get(carousel);
    if (!hook) return;
    unmountHooks.delete(carousel);
    try {
      if (carousel.componentWillUnmount === hook.wrapped) {
        if (hook.hadOwn) {
          carousel.componentWillUnmount = hook.orig;
        } else {
          delete carousel.componentWillUnmount;
        }
      }
    } catch {
      // Best-effort restore.
    }
  };

  const untrackCarousel = (carousel: any): void => {
    if (!carousel) return;
    trackedCarousels.delete(carousel);
    unmarkCarouselContainer(carousel);
    restoreMountedProps(carousel);
    restoreUnmountHook(carousel);
  };

  const trackCarousel = (carousel: any): void => {
    if (!carousel || typeof carousel !== "object") return;
    trackedCarousels.add(carousel);
    markCarouselContainer(carousel);
    if (unmountHooks.has(carousel)) return;
    const hadOwn = Object.prototype.hasOwnProperty.call(carousel, "componentWillUnmount");
    const orig =
      typeof carousel.componentWillUnmount === "function"
        ? (carousel.componentWillUnmount as (...args: any[]) => unknown)
        : undefined;
    const wrapped = function (this: any, ...args: any[]) {
      untrackCarousel(carousel);
      return orig?.apply(this, args);
    };
    try {
      carousel.componentWillUnmount = wrapped;
      unmountHooks.set(carousel, { orig, hadOwn, wrapped });
    } catch {
      // Non-extensible/read-only instances still untrack via ref(null) when ref-tracked.
    }
  };

  const wrapColumnWidth = (
    original: (index: number) => number,
    numItems: number,
  ): WrappedColumnWidth => {
    const existing = widthWrapperCache.get(original);
    if (existing) {
      existing.numItems = numItems;
      return existing.fn;
    }
    const entry = {
      numItems,
      fn: ((index: number) => {
        const origWidth = original(index);
        if (!active || index !== 0) return origWidth;
        const normalWidth = resolveNormalColumnWidth(original, entry.numItems);
        return shouldShrinkFeaturedWidth(origWidth, normalWidth) ? normalWidth : origWidth;
      }) as WrappedColumnWidth,
    };
    entry.fn[WRAPPED_MARKER] = instanceToken;
    widthWrapperCache.set(original, entry);
    rawWidthByWrapper.set(entry.fn, original);
    return entry.fn;
  };

  const wrapItemRenderer = (original: (...args: any[]) => any): ((...args: any[]) => any) => {
    const existing = rendererWrapperCache.get(original);
    if (existing) return existing;
    const wrapped = (index: number, ...rest: any[]) => {
      const rendered = original(index, ...rest);
      if (!active || index !== 0) return rendered;
      return unfeatureItemElement(rendered);
    };
    rendererWrapperCache.set(original, wrapped);
    return wrapped;
  };

  const wrapRef = (originalRef: any): ((instance: any) => void) => {
    if (originalRef && (typeof originalRef === "function" || typeof originalRef === "object")) {
      const cached = refWrapperCache.get(originalRef);
      if (cached) return cached;
      let attached: any = null;
      const wrapped = (instance: any) => {
        try {
          assignRef(originalRef, instance);
        } catch {
          // Never block Steam's own carousel ref wiring.
        }
        if (!instance) {
          if (attached) {
            untrackCarousel(attached);
            attached = null;
          }
          return;
        }
        if (attached && attached !== instance) {
          untrackCarousel(attached);
        }
        if (active) {
          attached = instance;
          trackCarousel(instance);
        } else {
          attached = null;
        }
      };
      refWrapperCache.set(originalRef, wrapped);
      return wrapped;
    }
    if (!nullRefWrapper) {
      let attached: any = null;
      nullRefWrapper = (instance: any) => {
        if (!instance) {
          if (attached) {
            untrackCarousel(attached);
            attached = null;
          }
          return;
        }
        if (attached && attached !== instance) {
          untrackCarousel(attached);
        }
        if (active) {
          attached = instance;
          trackCarousel(instance);
        } else {
          attached = null;
        }
      };
    }
    return nullRefWrapper;
  };

  const patchMountedCarouselInstance = (carousel: any): boolean => {
    if (!active || !carousel || !isRecentGamesCarouselProps(carousel.props)) return false;
    trackCarousel(carousel);

    const widthFn = carousel.props.fnGetColumnWidth as WrappedColumnWidth;
    if (widthFn?.[WRAPPED_MARKER] === instanceToken) {
      recomputeCarousel(carousel);
      return true;
    }

    const origProps = carousel.props;
    const origGetColumnWidth = origProps.fnGetColumnWidth;
    const origItemRenderer = origProps.fnItemRenderer;
    const numItems = Number(origProps.nNumItems);
    const wrappedGetColumnWidth = wrapColumnWidth(origGetColumnWidth, numItems);
    const wrappedItemRenderer = wrapItemRenderer(origItemRenderer);

    // Steam's @bind defines GetCellColumnWidth/CellRenderer as non-writable own properties,
    // while carousel.props and its fnGetColumnWidth/fnItemRenderer properties are writable.
    let propsObj = origProps;
    let replacedPropsObj = false;
    try {
      if (Object.isFrozen(origProps)) {
        propsObj = {
          ...origProps,
          fnGetColumnWidth: wrappedGetColumnWidth,
          fnItemRenderer: wrappedItemRenderer,
        };
        carousel.props = propsObj;
        replacedPropsObj = true;
      } else {
        origProps.fnGetColumnWidth = wrappedGetColumnWidth;
        origProps.fnItemRenderer = wrappedItemRenderer;
      }
    } catch {
      return false;
    }

    if (carousel.props?.fnGetColumnWidth !== wrappedGetColumnWidth) {
      return false;
    }

    patchedInstances.set(carousel, {
      propsObj,
      replacedPropsObj,
      origProps,
      origGetColumnWidth,
      wrappedGetColumnWidth,
      origItemRenderer,
      wrappedItemRenderer,
    });
    recomputeCarousel(carousel);
    return true;
  };

  const patchTarget = (target: any): boolean => {
    if (!active || homeUnpatch || !target) return false;
    try {
      const unpatch = dependencies.patchHomeRenderer(target, (_args, output) => {
        if (!active || !isValidElement(output)) return output;
        const props = (output as ReactElement<any>).props;
        if (!isRecentGamesCarouselProps(props)) return output;
        const numItems = Number(props.nNumItems);
        const originalRef =
          props.ref !== undefined
            ? props.ref
            : Object.getOwnPropertyDescriptor(output, "ref")?.value;
        return cloneElement(output as ReactElement<any>, {
          ref: wrapRef(originalRef),
          fnGetColumnWidth: wrapColumnWidth(props.fnGetColumnWidth, numItems),
          fnItemRenderer: wrapItemRenderer(props.fnItemRenderer),
        });
      });
      if (typeof unpatch === "function") {
        homeUnpatch = unpatch;
        return true;
      }
    } catch (error) {
      log.warn("patch", "recents capsule patch install failed", error);
    }
    return false;
  };

  const discoverMountedCarousels = (): boolean => {
    if (!active) return false;
    let foundAny = false;
    try {
      const doc = dependencies.getCardDocument();
      const cards = doc?.querySelectorAll?.("[data-id]");
      if (!cards) return false;
      const seenCarousels = new Set<any>();
      for (const card of Array.from(cards) as unknown[]) {
        let fiber = reactFiberFor(card);
        for (let depth = 0; fiber && depth < 24; depth += 1, fiber = fiber.return) {
          const carousel = fiber.stateNode;
          if (
            carousel &&
            !seenCarousels.has(carousel) &&
            carousel.m_refGrid &&
            isRecentGamesCarouselProps(carousel.props)
          ) {
            seenCarousels.add(carousel);
            if (!homeUnpatch) {
              for (let anc = fiber.return, steps = 0; anc && steps < 4; anc = anc.return, steps += 1) {
                if (isHomeCarouselTarget(anc.type) && patchTarget(anc.type)) {
                  break;
                }
              }
            }
            if (patchMountedCarouselInstance(carousel)) {
              foundAny = true;
            }
            break;
          }
        }
      }
    } catch {
      // Optional live DOM discovery; future Home renders are still patched via VBC_.
    }
    return foundAny;
  };

  const scheduleDiscoveryRetry = () => {
    if (
      !active ||
      discoveryRetryId !== undefined ||
      discoveryAttempts >= dependencies.maxDiscoveryAttempts
    ) {
      return;
    }
    discoveryRetryId = dependencies.scheduleRetry(() => {
      discoveryRetryId = undefined;
      if (!active) return;
      discoveryAttempts += 1;
      if (!discoverMountedCarousels()) {
        scheduleDiscoveryRetry();
      }
    }, dependencies.discoveryIntervalMs);
  };

  const scheduleResolutionRetry = () => {
    if (
      !active ||
      homeUnpatch !== undefined ||
      resolutionRetryId !== undefined ||
      resolutionAttempts >= dependencies.maxResolutionAttempts
    ) {
      return;
    }
    resolutionRetryId = dependencies.scheduleRetry(() => {
      resolutionRetryId = undefined;
      tryInstall();
    }, dependencies.retryIntervalMs);
  };

  const tryInstall = () => {
    if (!active || homeUnpatch) return;
    resolutionAttempts += 1;
    const target = resolveHomeCarouselTarget(dependencies);
    if (target && patchTarget(target)) {
      if (!discoverMountedCarousels()) {
        scheduleDiscoveryRetry();
      }
      return;
    }
    if (discoverMountedCarousels() && homeUnpatch) {
      return;
    }
    scheduleResolutionRetry();
  };

  tryInstall();

  return () => {
    if (cleaned) return;
    cleaned = true;
    active = false;
    if (resolutionRetryId !== undefined) {
      dependencies.cancelRetry(resolutionRetryId);
      resolutionRetryId = undefined;
    }
    if (discoveryRetryId !== undefined) {
      dependencies.cancelRetry(discoveryRetryId);
      discoveryRetryId = undefined;
    }
    const unpatch = homeUnpatch;
    homeUnpatch = undefined;
    try {
      unpatch?.();
    } catch (error) {
      log.warn("patch", "recents capsule unpatch failed", error);
    }
    const refreshed = new Set<any>();
    for (const carousel of Array.from(patchedInstances.keys())) {
      restoreMountedProps(carousel);
      restoreUnmountHook(carousel);
      recomputeCarousel(carousel);
      refreshed.add(carousel);
    }
    patchedInstances.clear();
    for (const carousel of Array.from(trackedCarousels)) {
      restoreUnmountHook(carousel);
      if (refreshed.has(carousel)) continue;
      recomputeCarousel(carousel);
    }
    for (const carousel of Array.from(markedContainers.keys())) {
      unmarkCarouselContainer(carousel);
    }
    markedContainers.clear();
    for (const style of Array.from(injectedStyles)) {
      try {
        style.remove?.();
      } catch {
        // Best-effort style cleanup.
      }
    }
    injectedStyles.clear();
    for (const carousel of Array.from(unmountHooks.keys())) {
      restoreUnmountHook(carousel);
    }
    trackedCarousels.clear();
  };
};
