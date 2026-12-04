import { cloneElement, isValidElement } from "react";
import type { ReactElement } from "react";
import * as log from "../log";
import { safeAfterPatch, type Unpatch } from "./core";
import { findSteamUiDocumentMatch } from "./steamUiHost";
import { findLiveModuleChild, findSteamModuleBySource } from "./steamUiModules";

type ModuleFinder = (predicate: (module: any) => any) => any;
type ModuleSourceFinder = (fragments: string[]) => any;

export type RecentsCapsuleDependencies = {
  findModuleChild: ModuleFinder;
  findModuleBySource: ModuleSourceFinder;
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

type WrappedColumnWidth = ((index: number) => number) & {
  [WRAPPED_MARKER]?: symbol;
};

type PatchedCarouselInstance = {
  origGetCellColumnWidth: (arg: any) => number;
  wrappedGetCellColumnWidth: (arg: any) => number;
  origCellRenderer: (arg: any) => any;
  wrappedCellRenderer: (arg: any) => any;
};

const steamUiCardDocument = () =>
  findSteamUiDocumentMatch((doc) => (doc.querySelector("[data-id]") ? doc : undefined));

const defaultDependencies: RecentsCapsuleDependencies = {
  findModuleChild: findLiveModuleChild,
  findModuleBySource: findSteamModuleBySource,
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

const resolveHomeCarouselTarget = (
  dependencies: Pick<RecentsCapsuleDependencies, "findModuleChild" | "findModuleBySource">,
): any | undefined => {
  let homeModule: any;
  try {
    homeModule = dependencies.findModuleChild((module) =>
      typeof module?.Xd?.render === "function" && module.Xd.render.toString().includes("VBC_")
        ? module
        : undefined,
    );
  } catch {
    homeModule = undefined;
  }
  homeModule ??= dependencies.findModuleBySource(["VBC_"]);
  if (!homeModule || typeof homeModule !== "object" || Array.isArray(homeModule)) {
    return undefined;
  }
  const byName = homeModule.Xd;
  if (hasWritableCallableMethod(byName, "render") && sourceOfMethod(byName, "render").includes("VBC_")) {
    return byName;
  }
  const matches: unknown[] = [];
  for (const key of Object.keys(homeModule)) {
    try {
      const candidate = Reflect.get(homeModule, key);
      if (
        hasWritableCallableMethod(candidate, "render") &&
        sourceOfMethod(candidate, "render").includes("VBC_")
      ) {
        matches.push(candidate);
      }
    } catch {
      // Ignore lazy module getters.
    }
  }
  return matches.length === 1 ? matches[0] : undefined;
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

const refreshCarouselAfterInstanceChange = (carousel: any): void => {
  if (typeof carousel?.forceUpdate === "function") {
    try {
      let callbackRan = false;
      carousel.forceUpdate(() => {
        callbackRan = true;
        recomputeCarousel(carousel);
      });
      if (!callbackRan) {
        recomputeCarousel(carousel);
      }
      return;
    } catch {
      // Fall back to direct grid recomputation.
    }
  }
  recomputeCarousel(carousel);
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
  const patchedInstances = new Map<any, PatchedCarouselInstance>();
  const unmountHooks = new Map<
    any,
    { orig: ((...args: any[]) => unknown) | undefined; hadOwn: boolean; wrapped: (...args: any[]) => unknown }
  >();
  const widthWrapperCache = new WeakMap<
    (index: number) => number,
    { fn: WrappedColumnWidth; numItems: number }
  >();
  const rendererWrapperCache = new WeakMap<
    (...args: any[]) => any,
    (...args: any[]) => any
  >();
  const refWrapperCache = new WeakMap<object, (instance: any) => void>();
  let nullRefWrapper: ((instance: any) => void) | undefined;

  const restoreInstanceMethods = (carousel: any): boolean => {
    const record = patchedInstances.get(carousel);
    if (!record) return false;
    patchedInstances.delete(carousel);
    try {
      if (carousel.GetCellColumnWidth === record.wrappedGetCellColumnWidth) {
        carousel.GetCellColumnWidth = record.origGetCellColumnWidth;
      }
      if (carousel.CellRenderer === record.wrappedCellRenderer) {
        carousel.CellRenderer = record.origCellRenderer;
      }
    } catch {
      // Best-effort restore.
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
    restoreInstanceMethods(carousel);
    restoreUnmountHook(carousel);
  };

  const trackCarousel = (carousel: any): void => {
    if (!carousel || typeof carousel !== "object") return;
    trackedCarousels.add(carousel);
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

    if (patchedInstances.has(carousel)) {
      recomputeCarousel(carousel);
      return true;
    }

    if (
      typeof carousel.GetCellColumnWidth !== "function" ||
      typeof carousel.CellRenderer !== "function"
    ) {
      return false;
    }

    const origGetCellColumnWidth = carousel.GetCellColumnWidth;
    const origCellRenderer = carousel.CellRenderer;

    const wrappedGetCellColumnWidth = (arg: any) => {
      if (
        !active ||
        arg?.index !== 0 ||
        (carousel.props?.fnGetColumnWidth as WrappedColumnWidth)?.[WRAPPED_MARKER] === instanceToken ||
        !isRecentGamesCarouselProps(carousel.props)
      ) {
        return origGetCellColumnWidth.call(carousel, arg);
      }
      const origWidth = carousel.props.fnGetColumnWidth(0);
      const normalWidth = resolveNormalColumnWidth(
        carousel.props.fnGetColumnWidth,
        Number(carousel.props.nNumItems),
      );
      if (!shouldShrinkFeaturedWidth(origWidth, normalWidth)) {
        return origGetCellColumnWidth.call(carousel, arg);
      }
      const margin = Number(carousel.props.nItemMarginX) || 0;
      return normalWidth + margin;
    };

    const wrappedCellRenderer = (arg: any) => {
      const cell = origCellRenderer.call(carousel, arg);
      if (
        !active ||
        arg?.columnIndex !== 0 ||
        (carousel.props?.fnGetColumnWidth as WrappedColumnWidth)?.[WRAPPED_MARKER] === instanceToken ||
        !isRecentGamesCarouselProps(carousel.props) ||
        !isValidElement(cell)
      ) {
        return cell;
      }
      const origWidth = carousel.props.fnGetColumnWidth(0);
      const normalWidth = resolveNormalColumnWidth(
        carousel.props.fnGetColumnWidth,
        Number(carousel.props.nNumItems),
      );
      if (!shouldShrinkFeaturedWidth(origWidth, normalWidth)) {
        return cell;
      }
      const cellProps = (cell as ReactElement<{ children?: unknown }>).props;
      const updatedChild = unfeatureItemElement(cellProps?.children, normalWidth);
      if (updatedChild === cellProps?.children) return cell;
      return cloneElement(cell as ReactElement<any>, { children: updatedChild });
    };

    try {
      carousel.GetCellColumnWidth = wrappedGetCellColumnWidth;
      carousel.CellRenderer = wrappedCellRenderer;
    } catch {
      return false;
    }

    patchedInstances.set(carousel, {
      origGetCellColumnWidth,
      wrappedGetCellColumnWidth,
      origCellRenderer,
      wrappedCellRenderer,
    });
    refreshCarouselAfterInstanceChange(carousel);
    return true;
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
    if (!target) {
      scheduleResolutionRetry();
      return;
    }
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
        if (!discoverMountedCarousels()) {
          scheduleDiscoveryRetry();
        }
        return;
      }
    } catch (error) {
      log.warn("patch", "recents capsule patch install failed", error);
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
      restoreInstanceMethods(carousel);
      restoreUnmountHook(carousel);
      try {
        refreshCarouselAfterInstanceChange(carousel);
        refreshed.add(carousel);
      } catch {
        // Best-effort cleanup of mounted carousel.
      }
    }
    patchedInstances.clear();
    for (const carousel of Array.from(trackedCarousels)) {
      restoreUnmountHook(carousel);
      if (refreshed.has(carousel)) continue;
      recomputeCarousel(carousel);
    }
    for (const carousel of Array.from(unmountHooks.keys())) {
      restoreUnmountHook(carousel);
    }
    trackedCarousels.clear();
  };
};
