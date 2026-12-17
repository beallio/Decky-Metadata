import { getNativeCssClassCandidates } from "../backend";
import * as log from "../log";
import {
  createSheetScanState,
  selectActiveCssClasses,
  setNativeCssClasses,
  type StyleSheetLike,
} from "./nativeCssClasses";
import { steamUiDocuments } from "./steamUiHost";

const REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000;

function collectSteamStyleSheets(): StyleSheetLike[] {
  const sheets: StyleSheetLike[] = [];
  for (const doc of steamUiDocuments()) {
    let list: StyleSheetList | undefined;
    try {
      list = doc.styleSheets;
    } catch {
      continue;
    }
    if (!list) continue;
    for (let i = 0; i < list.length; i += 1) {
      const sheet = list[i];
      if (sheet) sheets.push(sheet as unknown as StyleSheetLike);
    }
  }
  return sheets;
}

/**
 * Start background hydration, stylesheet observation, and periodic 6-hour feed
 * refresh for native Steam CSS classes. Returns a disposer for `onDismount`.
 */
export function startNativeCssClasses(): () => void {
  let disposed = false;
  let candidates: Record<string, string[]> = {};
  const scanState = createSheetScanState();
  let loggedFallback = false;
  const observers: MutationObserver[] = [];
  const loadCleanups: Array<() => void> = [];
  const observedHeads = new WeakSet<object>();
  let refreshTimer: ReturnType<typeof setInterval> | undefined;

  const reconcile = (): void => {
    if (disposed || Object.keys(candidates).length === 0) return;
    attachHeadObservers();
    const result = selectActiveCssClasses(candidates, collectSteamStyleSheets(), scanState);
    if (result.usedFallback && !loggedFallback) {
      loggedFallback = true;
      log.debug("patch", "native CSS classes fell back to first candidates (no readable Steam sheets yet)");
    }
    setNativeCssClasses(result.classes);
  };

  const watchAddedLink = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    const tag = Reflect.get(node, "tagName");
    if (typeof tag !== "string" || tag.toUpperCase() !== "LINK") return;
    const add = Reflect.get(node, "addEventListener");
    const remove = Reflect.get(node, "removeEventListener");
    if (typeof add !== "function" || typeof remove !== "function") return;
    const onLoad = () => {
      try {
        remove.call(node, "load", onLoad);
      } catch {
        // Ignore detached elements.
      }
      reconcile();
    };
    try {
      add.call(node, "load", onLoad, { once: true });
      loadCleanups.push(() => {
        try {
          remove.call(node, "load", onLoad);
        } catch {
          // Ignore detached elements.
        }
      });
    } catch {
      // Ignore non-standard elements.
    }
  };

  const attachHeadObservers = (): void => {
    for (const doc of steamUiDocuments()) {
      const head = doc.head;
      if (!head || typeof head !== "object" || observedHeads.has(head)) continue;
      const view = doc.defaultView;
      const ObserverCtor = view ? Reflect.get(view, "MutationObserver") : undefined;
      if (typeof ObserverCtor !== "function") continue;
      try {
        const observer = new ObserverCtor((mutations: MutationRecord[]) => {
          let sawStyleChange = false;
          for (const mutation of mutations) {
            for (const added of Array.from(mutation.addedNodes)) {
              const tag = added && typeof added === "object" ? Reflect.get(added, "tagName") : undefined;
              if (typeof tag === "string" && (tag.toUpperCase() === "LINK" || tag.toUpperCase() === "STYLE")) {
                sawStyleChange = true;
                watchAddedLink(added);
              }
            }
          }
          if (sawStyleChange) reconcile();
        }) as MutationObserver;
        observer.observe(head, { childList: true });
        observedHeads.add(head);
        observers.push(observer);
      } catch {
        // Ignore documents whose head cannot be observed.
      }
    }
  };

  const loadCandidates = async (refresh: boolean): Promise<void> => {
    try {
      const next = await getNativeCssClassCandidates(refresh);
      if (disposed || !next || typeof next !== "object") return;
      candidates = next;
      reconcile();
    } catch (error) {
      log.debug("patch", "native CSS class candidates load failed", { refresh, error });
    }
  };

  attachHeadObservers();
  // Fast local load (bundled + disk cache + CSS Loader), then non-blocking TTL-gated feed refresh.
  void loadCandidates(false).then(() => {
    if (!disposed) void loadCandidates(true);
  });
  refreshTimer = setInterval(() => {
    if (!disposed) void loadCandidates(true);
  }, REFRESH_INTERVAL_MS);

  return () => {
    if (disposed) return;
    disposed = true;
    if (refreshTimer !== undefined) {
      clearInterval(refreshTimer);
      refreshTimer = undefined;
    }
    for (const observer of observers.splice(0)) {
      try {
        observer.disconnect();
      } catch {
        // Ignore closed windows.
      }
    }
    for (const cleanup of loadCleanups.splice(0)) cleanup();
  };
}
