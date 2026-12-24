// Shows Steam's own mini achievement stat beside Play Time. The Gaming Mode game
// page passes no onSeek, and Valve's MiniAchievements row renders nothing without
// it (ValveSoftware/steam-for-linux#13540), so one is supplied here. See NOTICE.
import { routerHook } from "@decky/api";
import { findClassModule, findInReactTree } from "@decky/ui";
import * as log from "../log";
import { createRouteRenderPatcher, GAME_DETAIL_ROUTES } from "./core";
import { getNativeCssClass, subscribeNativeCssClasses } from "./nativeCssClasses";
import { steamUiDocuments, type SteamUiDocument } from "./steamUiHost";

// No gap above 250 ms while a slow first page can still mount its stats section.
const CAPTURE_RETRY_DELAYS_MS = [0, 50, 250, 250, 250, 250, 250, 500, 500, 1000] as const;
const MAX_FIBER_DEPTH = 12;
const MAX_ROOT_ASCENT = 64;
const MAX_CHILD_DOM_DEPTH = 8;
const MAX_FIBER_NODES = 25_000;
const CLASS_COMPONENT_TAG = 1;
const HOST_ROOT_TAG = 3;

type StatsInstance = {
  props?: unknown;
  forceUpdate?: () => void;
  BUserHasContentToClaim?: unknown;
};

type PatchedStats = { instance: WeakRef<StatsInstance>; raw: () => unknown };
type FoundStats = { instance: StatsInstance; section?: unknown; type?: unknown };
type DiscoveryPath = "class" | "fiber";

// Valve's row only checks this for truthiness and opens My Achievements itself.
const NOOP_SEEK = (): void => {};

const createStatsClassesLookup = () => {
  let cache: Record<string, string> | undefined;
  return (): Record<string, string> => {
    if (!cache?.GameStatsSection) {
      try {
        const found: unknown = findClassModule((module) => module.GameStat && module.Playtime);
        if (found && typeof found === "object") cache = found as Record<string, string>;
      } catch {
        // A failed lookup keeps the previous classes and retries on the next use.
      }
    }
    const translatedSection = getNativeCssClass("gameStatsSection");
    const translatedPlayBar = getNativeCssClass("playBar");
    if (!cache?.GameStatsSection && translatedSection) {
      return {
        ...cache,
        GameStatsSection: translatedSection,
        ...(translatedPlayBar ? { PlayBar: translatedPlayBar } : {}),
      };
    }
    return cache ?? {};
  };
};

// Repeated reads must return the same object so prop comparisons stay stable.
const seekProps = new WeakMap<object, object>();

// Shortcuts get the callback too: Valve's row hides itself when Steam has no
// achievements for the app, and a plugin such as Emuchievements can supply them.
const withSeek = (raw: unknown): unknown => {
  if (!raw || typeof raw !== "object") return raw;
  if (Reflect.get(raw, "onSeek")) return raw;
  const cached = seekProps.get(raw);
  if (cached) return cached;
  const injected = { ...(raw as Record<string, unknown>), onSeek: NOOP_SEEK };
  seekProps.set(raw, injected);
  return injected;
};

const isStatsInstance = (candidate: unknown): candidate is StatsInstance =>
  Boolean(
    candidate &&
      typeof candidate === "object" &&
      typeof Reflect.get(candidate, "BUserHasContentToClaim") === "function" &&
      typeof Reflect.get(candidate, "forceUpdate") === "function",
  );

/** The mounted stats component that owns a rendered section, from its fiber. */
const ownerFromSection = (section: unknown): { instance: StatsInstance; type: unknown } | undefined => {
  if (!section || typeof section !== "object") return undefined;
  const key = Object.keys(section).find(
    (name) => name.startsWith("__reactFiber$") || name.startsWith("__reactInternalInstance$"),
  );
  let fiber: unknown = key ? Reflect.get(section, key) : undefined;
  for (let depth = 0; fiber && typeof fiber === "object" && depth < MAX_FIBER_DEPTH; depth += 1) {
    const stateNode: unknown = Reflect.get(fiber, "stateNode");
    if (isStatsInstance(stateNode)) {
      return { instance: stateNode, type: Reflect.get(fiber, "type") };
    }
    fiber = Reflect.get(fiber, "return");
  }
  return undefined;
};

/** First rendered DOM host element below a component fiber. */
const domChildOfFiber = (fiber: object): unknown => {
  let cursor: unknown = Reflect.get(fiber, "child");
  for (let depth = 0; cursor && typeof cursor === "object" && depth < MAX_CHILD_DOM_DEPTH; depth += 1) {
    const stateNode: unknown = Reflect.get(cursor, "stateNode");
    if (stateNode && typeof stateNode === "object" && Reflect.get(stateNode, "nodeType") === 1) {
      return stateNode;
    }
    cursor = Reflect.get(cursor, "child");
  }
  return undefined;
};

const readReactRootFromElement = (element: unknown): { start: object; dedupeKey: object } | undefined => {
  if (!element || typeof element !== "object") return undefined;
  const keys = Object.keys(element);
  const containerKey = keys.find((name) => name.startsWith("__reactContainer$"));
  const fiberKey =
    containerKey ??
    keys.find((name) => name.startsWith("__reactFiber$") || name.startsWith("__reactInternalInstance$"));
  if (!fiberKey) return undefined;
  let fiber: unknown = Reflect.get(element, fiberKey);
  if (!fiber || typeof fiber !== "object") return undefined;

  // Walk up to HostRoot (tag === 3) so we read FiberRoot.current (live committed tree,
  // never a stale alternate held by __reactContainer$ after React swaps trees).
  let hostRoot: object | undefined;
  let cursor: unknown = fiber;
  for (let steps = 0; cursor && typeof cursor === "object" && steps < MAX_ROOT_ASCENT; steps += 1) {
    if (Reflect.get(cursor, "tag") === HOST_ROOT_TAG) {
      hostRoot = cursor;
      break;
    }
    cursor = Reflect.get(cursor, "return");
  }
  if (hostRoot) {
    const rootState: unknown = Reflect.get(hostRoot, "stateNode");
    if (rootState && typeof rootState === "object") {
      const current: unknown = Reflect.get(rootState, "current");
      if (current && typeof current === "object") {
        return { start: current, dedupeKey: rootState };
      }
    }
    return { start: hostRoot, dedupeKey: hostRoot };
  }
  return { start: fiber, dedupeKey: fiber };
};

const collectDocumentRoots = (uiDocument: SteamUiDocument): Array<{ start: object; dedupeKey: object }> => {
  const elements: unknown[] = [];
  try {
    const popupTarget = uiDocument.getElementById?.("popup_target");
    if (popupTarget?.children) {
      elements.push(...Array.from(popupTarget.children));
    }
  } catch {
    // Optional lookup.
  }
  try {
    const root = uiDocument.getElementById?.("root");
    if (root) elements.push(root);
  } catch {
    // Optional lookup.
  }
  try {
    const body = uiDocument.body;
    if (body) {
      elements.push(body);
      if (body.children) elements.push(...Array.from(body.children));
    }
  } catch {
    // Optional lookup.
  }

  const roots: Array<{ start: object; dedupeKey: object }> = [];
  for (const element of elements) {
    const found = readReactRootFromElement(element);
    if (found) roots.push(found);
  }
  return roots;
};

/**
 * Bounded iterative React fiber walk fallback for builds where CSS class names
 * are unavailable or stale (e.g. Steam Rolldown without CSS Loader).
 * Reads only child/sibling/tag/type on fibers and inspects stateNode strictly on
 * class component fibers (tag === 1) so MobX stores are never touched.
 */
const findStatsByFiber = (
  documents: SteamUiDocument[],
  knownStatsType: unknown,
): { matches: FoundStats[]; discoveredType: unknown } => {
  const matches: FoundStats[] = [];
  const seenRoots = new Set<object>();
  const seenInstances = new Set<StatsInstance>();
  let statsType = knownStatsType;
  let visited = 0;
  let hitLimit = false;

  for (const uiDocument of documents) {
    for (const root of collectDocumentRoots(uiDocument)) {
      if (seenRoots.has(root.dedupeKey)) continue;
      seenRoots.add(root.dedupeKey);
      const stack: object[] = [root.start];
      while (stack.length > 0) {
        if (visited >= MAX_FIBER_NODES) {
          hitLimit = true;
          break;
        }
        const fiber = stack.pop()!;
        visited += 1;

        if (Reflect.get(fiber, "tag") === CLASS_COMPONENT_TAG) {
          const fiberType: unknown = Reflect.get(fiber, "type");
          if (statsType !== undefined) {
            if (fiberType === statsType) {
              const stateNode: unknown = Reflect.get(fiber, "stateNode");
              if (isStatsInstance(stateNode) && !seenInstances.has(stateNode)) {
                seenInstances.add(stateNode);
                matches.push({ instance: stateNode, section: domChildOfFiber(fiber), type: fiberType });
              }
            }
          } else {
            const stateNode: unknown = Reflect.get(fiber, "stateNode");
            if (isStatsInstance(stateNode) && !seenInstances.has(stateNode)) {
              seenInstances.add(stateNode);
              statsType = fiberType;
              matches.push({ instance: stateNode, section: domChildOfFiber(fiber), type: fiberType });
            }
          }
        }

        const sibling: unknown = Reflect.get(fiber, "sibling");
        if (sibling && typeof sibling === "object") stack.push(sibling);
        const child: unknown = Reflect.get(fiber, "child");
        if (child && typeof child === "object") stack.push(child);
      }
      if (hitLimit) break;
    }
    if (hitLimit) break;
  }

  if (hitLimit) {
    log.debug("miniAchievements", "achievement stat fiber walk hit node limit", { limit: MAX_FIBER_NODES });
  }
  return { matches, discoveredType: statsType };
};

const rerender = (instance: StatsInstance): void => {
  try {
    instance.forceUpdate?.();
  } catch (error) {
    log.debug("miniAchievements", "achievement stat rerender failed", error);
  }
};

/** Install the onSeek supply and return its disposer. */
export function installMiniAchievementsPatch(): () => void {
  const statsClasses = createStatsClassesLookup();
  const unpatchers: Array<() => void> = [];
  const patched = new WeakSet<StatsInstance>();
  const patchedStats = new Set<PatchedStats>();
  let observer: MutationObserver | undefined;
  let observedSection: unknown;
  let statsType: unknown;
  let lastDiscoveryPath: DiscoveryPath | undefined;
  let captureTimer: ReturnType<typeof setTimeout> | undefined;
  let captureAttempt = 0;
  let disposed = false;

  const recordDiscoveryPath = (path: DiscoveryPath): void => {
    if (lastDiscoveryPath === path) return;
    lastDiscoveryPath = path;
    log.debug("miniAchievements", path === "class" ? "found via class" : "found via fiber");
  };

  const patchInstance = (instance: StatsInstance): void => {
    if (patched.has(instance)) return;
    // React owns this property; if it is not reassignable the accessor cannot survive.
    const descriptor = Object.getOwnPropertyDescriptor(instance, "props");
    if (!descriptor || !("value" in descriptor) || !descriptor.configurable) {
      log.debug("miniAchievements", "achievement stat props are not patchable");
      return;
    }
    let raw = descriptor.value;
    try {
      Object.defineProperty(instance, "props", {
        configurable: true,
        enumerable: true,
        get: () => withSeek(raw),
        set: (value: unknown) => {
          raw = value;
        },
      });
    } catch (error) {
      log.debug("miniAchievements", "achievement stat props patch failed", error);
      return;
    }
    patched.add(instance);
    patchedStats.add({ instance: new WeakRef(instance), raw: () => raw });
    rerender(instance);
  };

  const observeSection = (section: unknown): void => {
    if (section === observedSection) return;
    observer?.disconnect();
    observedSection = section;
    if (!section || typeof section !== "object") return;
    const ownerDocument = Reflect.get(section, "ownerDocument");
    const view = ownerDocument && typeof ownerDocument === "object" ? Reflect.get(ownerDocument, "defaultView") : undefined;
    const Constructor = view ? Reflect.get(view, "MutationObserver") : undefined;
    if (typeof Constructor !== "function") return;
    const classes = statsClasses();
    const closest = Reflect.get(section, "closest");
    const playBar = classes.PlayBar && typeof closest === "function" ? closest.call(section, `.${classes.PlayBar}`) : null;
    const scope = playBar ?? Reflect.get(section, "parentElement") ?? section;
    observer = new Constructor(() => requestSync());
    try {
      // A subtree watch survives Steam replacing the stats section itself.
      (observer as MutationObserver).observe(scope as Node, { childList: true, subtree: true });
    } catch {
      observer = undefined;
    }
  };

  const sync = (): boolean => {
    if (disposed) return true;
    try {
      // Fast path: avoid re-scanning DOM/fibers on unrelated play-bar mutations
      // while the currently observed stats section stays connected and patched.
      if (observedSection && typeof observedSection === "object" && Reflect.get(observedSection, "isConnected") === true) {
        const current = ownerFromSection(observedSection);
        if (current && patched.has(current.instance)) return true;
      }

      const documents = steamUiDocuments();
      const sectionClass = statsClasses().GameStatsSection;
      let found = false;
      let firstSection: unknown = undefined;

      if (sectionClass) {
        for (const uiDocument of documents) {
          let sections: ArrayLike<unknown>;
          try {
            sections = uiDocument.querySelectorAll(`.${sectionClass}`);
          } catch {
            continue;
          }
          const list = Array.from(sections);
          if (firstSection === undefined) firstSection = list[0];
          for (const section of list) {
            const owner = ownerFromSection(section);
            if (!owner) continue;
            found = true;
            if (owner.type !== undefined) statsType = owner.type;
            patchInstance(owner.instance);
          }
        }
        if (found) recordDiscoveryPath("class");
      }

      if (!found) {
        const fallback = findStatsByFiber(documents, statsType);
        if (fallback.discoveredType !== undefined) statsType = fallback.discoveredType;
        for (const match of fallback.matches) {
          found = true;
          if (firstSection === undefined && match.section !== undefined) firstSection = match.section;
          patchInstance(match.instance);
        }
        if (found) recordDiscoveryPath("fiber");
      }

      observeSection(firstSection);
      for (const entry of patchedStats) if (!entry.instance.deref()) patchedStats.delete(entry);
      return found;
    } catch (error) {
      log.warn("miniAchievements", "achievement stat sync failed", error);
      return true;
    }
  };

  const scheduleSync = (): void => {
    if (disposed || captureTimer !== undefined) return;
    const delay = CAPTURE_RETRY_DELAYS_MS[captureAttempt];
    if (delay === undefined) return;
    captureTimer = setTimeout(() => {
      captureTimer = undefined;
      if (sync() || disposed) return;
      captureAttempt += 1;
      scheduleSync();
    }, delay);
  };

  /** A route render replaces the page, so its retry burst starts over at once. */
  const requestSync = (): void => {
    if (disposed) return;
    captureAttempt = 0;
    if (captureTimer !== undefined) {
      clearTimeout(captureTimer);
      captureTimer = undefined;
    }
    scheduleSync();
  };

  const unsubscribeClasses = subscribeNativeCssClasses(() => {
    if (!disposed) requestSync();
  });
  unpatchers.push(unsubscribeClasses);
  requestSync();

  for (const route of GAME_DETAIL_ROUTES) {
    const renderPatcher = createRouteRenderPatcher<unknown[], unknown>((_args, rendered) => {
      requestSync();
      return rendered;
    });
    try {
      const patch = routerHook.addPatch(route, (tree) => {
        try {
          renderPatcher.patch(findInReactTree(tree, (node) => node?.renderFunc));
        } catch (error) {
          log.warn("miniAchievements", "achievement stat patch failed", error);
        }
        return tree;
      });
      unpatchers.push(() => {
        renderPatcher.release();
        routerHook.removePatch(route, patch);
      });
    } catch (error) {
      log.warn("miniAchievements", "achievement stat route hook failed", error);
    }
  }

  return () => {
    if (disposed) return;
    disposed = true;
    statsType = undefined;
    lastDiscoveryPath = undefined;
    observer?.disconnect();
    observer = undefined;
    observedSection = undefined;
    if (captureTimer !== undefined) {
      clearTimeout(captureTimer);
      captureTimer = undefined;
    }
    for (const entry of patchedStats) {
      const instance = entry.instance.deref();
      if (!instance) continue;
      try {
        // Hand the latest real props back so Valve's row hides without a reload.
        Object.defineProperty(instance, "props", {
          value: entry.raw(),
          writable: true,
          configurable: true,
          enumerable: true,
        });
      } catch (error) {
        log.debug("miniAchievements", "achievement stat props restore failed", error);
      }
      rerender(instance);
    }
    patchedStats.clear();
    for (const unpatch of unpatchers.splice(0)) {
      try {
        unpatch();
      } catch {
        // Steam may already have released the route.
      }
    }
  };
}
