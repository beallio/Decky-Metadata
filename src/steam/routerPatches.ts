import { routerHook } from "@decky/api";
import { findInReactTree, findModuleChild } from "@decky/ui";
import { findSteamVar } from "./steamUiModules";
import { cloneElement, createElement, type ReactElement, useEffect, useState } from "react";
import { frontendLog } from "../backend";
import * as log from "../log";
import {
  GAME_ACTIVITY_ROUTES,
  GAME_DETAIL_ROUTES,
  Unpatch,
  appIdFromReactTree,
  compatibilityLifecycleSnapshot,
  currentGameDetailAppId,
  currentRoutePath,
  gameDetailAppIdFromPath,
  getOverview,
  isNonSteamApp,
  isCompatibilityLifecycleCurrent,
  isCurrentGameDetailRoute,
  metadataCache,
  metadataState,
  notifyCompatibilityRevision,
  overviewFromReactTree,
  patchMethod,
  createRouteRenderPatcher,
  safeAfterPatch,
  armRouteShield,
  clearRouteShield,
} from "./core";
import {
  flushDeferredCompatibilityPublications,
  isBypassTraceEnabled,
  publishDeferredEditorCompatibility,
} from "./metadataPatch";
import {
  findChildElements,
  isInfoSectionBoundary,
  isQuickLinksElement,
  isReactElement,
} from "./reactTreeWalk";
import { type QuickLinkDescriptor, transformMatchedQuickLinks } from "./quickLinkPolicy";
import { resolveQuickLinkResources } from "./quickLinkResources";
import { cachedStoreUnavailable, storeUnavailableInCountry } from "./storeAvailability";
import { accountStoreCountry } from "./storeCountry";

type RouterPatchDeps = {
  ensureMetadataCache: () => Promise<void>;
  applyMetadata: (appId: number) => boolean;
  tryEnrichScreenshotsForApp: (appId: number) => Promise<void>;
  tryFetchMetadataForApp: (appId: number) => Promise<void>;
  refreshDeckyNativeActivityForApp: (appId: number) => Promise<any>;
};

const isNeverOnSteam = (appId: number): boolean => {
  try {
    const metadata = metadataCache[String(appId)];
    if (!metadata) return false;
    return !(Number(metadata.steam_appid) > 0);
  } catch (_error) {
    return false;
  }
};

// The quick-links row is not reachable from the route render tree. Steam's page
// host mounts Game Info through several function-component boundaries, so this
// hooks the class that registers the info section. Its output contains the
// function boundary whose render creates the native quick-links component.

const NullQuickLinks = () => null;
const QUICK_LINK_RUNTIME_KEY = "__deckyMetadataQuickLinkRuntime";

type QuickLinkRuntime = {
  owner: number;
  renderInfoSection?: (original: any, props: any) => any;
  renderQuickLinks?: (original: any, props: any) => any;
};

const quickLinkRuntime = (): QuickLinkRuntime => {
  const host = globalThis as Record<string, unknown>;
  const current = host[QUICK_LINK_RUNTIME_KEY] as QuickLinkRuntime | undefined;
  if (current && typeof current === "object") return current;
  const runtime: QuickLinkRuntime = { owner: 0 };
  host[QUICK_LINK_RUNTIME_KEY] = runtime;
  return runtime;
};

export const installNonSteamQuickLinkPolicy = (unpatchers: Unpatch[]) => {
  // Discover Steam's config before the first quick-link render.
  accountStoreCountry();
  const maxAttempts = 5;
  let attempts = 0;
  let cancelled = false;
  let retryId: number | undefined;
  let policyUnpatch: Unpatch | undefined;
  let quickLinkResources: ReturnType<typeof resolveQuickLinkResources> | undefined;
  // Steam can retain these element objects while Decky replaces a plugin in
  // place. Retained wrappers must call the current import's policy, rather
  // than mutating a live React tree during the old import's teardown.
  const runtime = quickLinkRuntime();
  const runtimeOwner = runtime.owner + 1;
  runtime.owner = runtimeOwner;
  const infoSectionWrapperCache = new Map<any, any>();
  const nativeQuickLinksWrapperCache = new Map<any, any>();

  const clearRetry = () => {
    if (retryId !== undefined) {
      window.clearTimeout(retryId);
      retryId = undefined;
    }
  };

  const isSectionClass = (candidate: any): boolean =>
    typeof candidate === "function" &&
    candidate.prototype?.isReactComponent &&
    typeof candidate.prototype.render === "function" &&
    String(candidate.prototype.render).includes("RegisterSection");

  const findSectionClass = () =>
    findModuleChild((module: any) => {
      if (typeof module !== "object") return undefined;
      for (const prop in module) {
        try {
          if (isSectionClass(module[prop])) return module[prop];
        } catch {
          continue;
        }
      }
      return undefined;
    }) ?? findSteamVar(isSectionClass);

  const warnFingerprintMiss = () => {
    const fields = { attempt: attempts, maxAttempts };
    log.warn("patch", "non-Steam quick-links section target not found", fields);
    void frontendLog(
      "patch",
      "non-Steam quick-links section target not found",
      fields,
      "warning"
    ).catch(() => undefined);
  };

  const warnPolicyFailure = (message: string, fields: Record<string, unknown>) => {
    log.warn("patch", message, fields);
    void frontendLog("patch", message, fields, "warning").catch(() => undefined);
  };

  const policyWrapperFor = (original: any) => {
    // A retained React element can be rendered more than once before its
    // parent remounts. Reusing its policy wrapper avoids an unbounded chain.
    if (original?.__dmQuickLinksWrapper === true) return original;
    let wrapper = nativeQuickLinksWrapperCache.get(original);
    if (wrapper) return wrapper;
    wrapper = (props: any) => {
      const activePolicy = quickLinkRuntime().renderQuickLinks;
      return activePolicy ? activePolicy(original, props) : original(props);
    };
    wrapper.__dmQuickLinksWrapper = true;
    nativeQuickLinksWrapperCache.set(original, wrapper);
    return wrapper;
  };

  // Keep plugin hooks off Steam's retained wrapper: it also renders without a policy on unload.
  const MatchedQuickLinks = ({ appId, nativeOutput }: {
    appId: number;
    nativeOutput: ReactElement<{ links: QuickLinkDescriptor[] }>;
  }) => {
    const metadata = metadataCache[String(appId)];
    const steamAppid = Number(metadata?.steam_appid);
    const country = steamAppid > 0 && metadata.steam_store_state !== "delisted" ? accountStoreCountry() : null;
    const unavailable = country ? cachedStoreUnavailable(steamAppid, country) : undefined;
    const [, setRevision] = useState(0);
    useEffect(() => {
      if (!country || unavailable !== undefined) return;
      let mounted = true;
      void storeUnavailableInCountry(steamAppid, country).then((restricted) => {
        if (restricted && mounted && !cancelled && runtime.owner === runtimeOwner) {
          setRevision((revision) => revision + 1);
        }
      });
      return () => { mounted = false; };
    }, [steamAppid, country, unavailable]);

    if (!(steamAppid > 0)) return nativeOutput;
    try {
      quickLinkResources ??= resolveQuickLinkResources();
      const links = transformMatchedQuickLinks(
        nativeOutput.props.links,
        {
          isNonSteamShortcut: true,
          steamAppid,
          steamStoreState: metadata.steam_store_state || "unknown",
          storeUnavailableInCountry: unavailable ?? false,
          hasDlc: Array.isArray(metadata.steam_dlc_appids) && metadata.steam_dlc_appids.length > 0,
          hasPointsShop: metadata.has_points_shop === true,
        },
        quickLinkResources,
      );
      return cloneElement(nativeOutput, { links });
    } catch (error) {
      warnPolicyFailure("matched quick-links transformation failed", {
        appId,
        error: error instanceof Error ? error.message : String(error),
      });
      return nativeOutput;
    }
  };

  const renderQuickLinks: QuickLinkRuntime["renderQuickLinks"] = (original, props) => {
    const nativeOutput = original(props);
    if (!isNonSteamApp(props?.overview)) return nativeOutput;
    const appId = Number(props.overview.appid);
    if (!isReactElement(nativeOutput) || !Array.isArray(nativeOutput.props?.links)) {
      warnPolicyFailure("matched quick-links output shape changed", { appId });
      return nativeOutput;
    }
    return createElement(MatchedQuickLinks, { appId, nativeOutput });
  };

  const renderInfoSection = (original: any, props: any) => {
    const rendered = original(props);
    try {
      const renderedAppId = Number(props?.overview?.appid);
      const metadata = metadataCache[String(renderedAppId)];
      if (!metadata || !isNonSteamApp(props?.overview)) return rendered;
      const linkRows: any[] = [];
      findChildElements(rendered, isQuickLinksElement, linkRows);
      if (linkRows.length === 0) {
        warnPolicyFailure("non-Steam quick-links row shape changed", {
          appId: renderedAppId,
        });
      }
      for (const row of linkRows) {
        row.type = isNeverOnSteam(renderedAppId)
          ? NullQuickLinks
          : policyWrapperFor(row.type);
      }
    } catch (error) {
      warnPolicyFailure("non-Steam quick-links section traversal failed", {
        appId: Number(props?.overview?.appid) || 0,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return rendered;
  };

  runtime.renderQuickLinks = renderQuickLinks;
  runtime.renderInfoSection = renderInfoSection;

  const tryInstall = () => {
    retryId = undefined;
    if (cancelled || policyUnpatch) return;
    attempts += 1;
    const sectionClass = findSectionClass();
    if (!sectionClass?.prototype?.render) {
      warnFingerprintMiss();
      if (attempts < maxAttempts) {
        retryId = window.setTimeout(tryInstall, 500);
      }
      return;
    }

    policyUnpatch = safeAfterPatch(
      sectionClass.prototype,
      "render",
      function (this: any, _args: any[], ret: any) {
        try {
          if (this?.props?.name !== "info") return ret;
          const boundaries: any[] = [];
          findChildElements(ret, isInfoSectionBoundary, boundaries);
          for (const element of boundaries) {
            const appId = Number(element.props?.overview?.appid);
            if (!metadataCache[String(appId)] || !isNonSteamApp(element.props?.overview)) continue;
            const original = element.type;
            let wrapper = infoSectionWrapperCache.get(original);
            if (!wrapper) {
              wrapper = (props: any) => {
                const activePolicy = quickLinkRuntime().renderInfoSection;
                return activePolicy ? activePolicy(original, props) : original(props);
              };
              wrapper.__dmQuickLinksWrapper = true;
              infoSectionWrapperCache.set(original, wrapper);
            }
            element.type = wrapper;
          }
        } catch (error) {
          warnPolicyFailure("non-Steam quick-links boundary traversal failed", {
            error: error instanceof Error ? error.message : String(error),
          });
        }
        return ret;
      }
    ).unpatch;
  };

  unpatchers.push(() => {
    cancelled = true;
    clearRetry();
    policyUnpatch?.();
    policyUnpatch = undefined;
    if (runtime.owner === runtimeOwner) {
      runtime.renderQuickLinks = undefined;
      runtime.renderInfoSection = undefined;
    }
    infoSectionWrapperCache.clear();
    nativeQuickLinksWrapperCache.clear();
    quickLinkResources = undefined;
  });
  tryInstall();
};

export const installRouterRenderPatches = (unpatchers: Unpatch[], deps: RouterPatchDeps) => {
  const {
    ensureMetadataCache,
    applyMetadata,
    tryEnrichScreenshotsForApp,
    tryFetchMetadataForApp,
    refreshDeckyNativeActivityForApp,
  } = deps;
  GAME_DETAIL_ROUTES.forEach((route) => {
    const renderPatcher = createRouteRenderPatcher<unknown[], unknown>((_args, ret) => {
      const props = ret && typeof ret === "object" ? Reflect.get(ret, "props") : undefined;
      const children = props && typeof props === "object" ? Reflect.get(props, "children") : undefined;
      const childProps = children && typeof children === "object" ? Reflect.get(children, "props") : undefined;
      const renderedOverview = childProps && typeof childProps === "object" ? Reflect.get(childProps, "overview") : undefined;
      const overview = renderedOverview || overviewFromReactTree(ret);
      const appId = Number(overview?.appid || appIdFromReactTree(ret) || currentGameDetailAppId());
      const appOverview = overview || getOverview(appId);
      if (appId && isNonSteamApp(appOverview)) {
        const lifecycleGeneration = compatibilityLifecycleSnapshot();
        const previousAppId = metadataState.lastObservedGameDetailAppId;
        metadataState.lastObservedGameDetailAppId = appId;
        if (metadataCache[String(appId)]) {
          // `route` is a Decky template (for example `:appid`), not an
          // authoritative path. Replacing a history listener's concrete
          // return shield with that template makes stale editor browser
          // tokens fail the exact-app check during the first Game Info
          // render. Keep the shield's identity concrete.
          const shieldPath = route.replace(":appid", String(appId));
          armRouteShield(appId, shieldPath, "route-render");
          if (isBypassTraceEnabled()) {
            void frontendLog("trace", "reentry shield armed", { appId, trigger: "route-render", path: shieldPath }).catch(() => undefined);
          }
        } else {
          if (isBypassTraceEnabled()) {
            void frontendLog("trace", "reentry shield skip", { trigger: "route-render", path: route, appId, reason: "no-metadata-cache" }).catch(() => undefined);
          }
        }
        // An editor Save or Remove wrote this overview while Steam still
        // had editor route tokens. Publish its replacement only after this
        // exact Game Info tree has re-entered (under the shield when a
        // record exists). Remove deletes the record, but the restored
        // non-observable compat nibble still needs this publication.
        publishDeferredEditorCompatibility(appId);
        void ensureMetadataCache().then(() => {
          if (!isCompatibilityLifecycleCurrent(lifecycleGeneration)) return;
          if (applyMetadata(appId)) notifyCompatibilityRevision();
          void tryEnrichScreenshotsForApp(appId);
          void tryFetchMetadataForApp(appId);
        });
        if (previousAppId !== appId) {
          void refreshDeckyNativeActivityForApp(appId);
        }
      }
      return ret;
    });
    const patch = routerHook.addPatch(route, (tree: any) => {
      renderPatcher.patch(findInReactTree(tree, (x: any) => x?.renderFunc));
      return tree;
    });
    unpatchers.push(() => {
      renderPatcher.release();
      routerHook.removePatch(route, patch);
    });
  });

  GAME_ACTIVITY_ROUTES.forEach((route) => {
    const renderPatcher = createRouteRenderPatcher<unknown[], unknown>((_args, ret) => {
      const treeAppId = appIdFromReactTree(ret);
      const appId = currentGameDetailAppId() || treeAppId;
      const overview = overviewFromReactTree(ret) || getOverview(appId);
      if (appId && isNonSteamApp(overview)) {
        const lifecycleGeneration = compatibilityLifecycleSnapshot();
        metadataState.lastObservedGameDetailAppId = appId;
        void ensureMetadataCache().then(() => {
          if (!isCompatibilityLifecycleCurrent(lifecycleGeneration)) return;
          if (applyMetadata(appId)) notifyCompatibilityRevision();
        });
        void refreshDeckyNativeActivityForApp(appId);
      }
      return ret;
    });
    const patch = routerHook.addPatch(route, (tree: any) => {
      renderPatcher.patch(findInReactTree(tree, (x: any) => x?.renderFunc));
      return tree;
    });
    unpatchers.push(() => {
      renderPatcher.release();
      routerHook.removePatch(route, patch);
    });
  });

};

export const installGameDetailReentryShield = (unpatchers: Unpatch[]) => {
  const shieldUnpatchers: Unpatch[] = [];
  let cancelled = false;
  let retryId: number | undefined;
  let attempts = 0;

  const clearRetry = () => {
    if (retryId !== undefined) {
      window.clearTimeout(retryId);
      retryId = undefined;
    }
  };

  const mainWindowHistory = () =>
    (window as any)?.SteamUIStore?.m_WindowStore?.MainWindowInstance?.m_history ??
    (globalThis as any)?.Router?.WindowStore?.GamepadUIMainWindowInstance?.m_history;

  const armShieldForPath = (path: string, trigger: string, history?: any) => {
    try {
      const appId = gameDetailAppIdFromPath(path);
      const historySnapshot = history && Array.isArray(history.entries) ? {
        index: history.index,
        entriesLength: history.entries.length,
        destination: path
      } : undefined;

      if (appId <= 0) {
        if (isBypassTraceEnabled()) {
          void frontendLog("trace", "reentry shield skip", { trigger, path, reason: "no-appid", historySnapshot }).catch(() => undefined);
        }
        return;
      }
      const overview = getOverview(appId);
      if (!isNonSteamApp(overview)) {
        if (isBypassTraceEnabled()) {
          void frontendLog("trace", "reentry shield skip", { trigger, path, appId, reason: "not-nonsteam", historySnapshot }).catch(() => undefined);
        }
        return;
      }
      if (!metadataCache[String(appId)]) {
        if (isBypassTraceEnabled()) {
          void frontendLog("trace", "reentry shield skip", { trigger, path, appId, reason: "no-metadata-cache", historySnapshot }).catch(() => undefined);
        }
        return;
      }
      armRouteShield(appId, path, trigger);
      if (isBypassTraceEnabled()) {
        void frontendLog("trace", "reentry shield armed", { appId, trigger, path, historySnapshot }).catch(() => undefined);
      }
    } catch (_error) {
      // Steam navigation must continue even if the shield probe fails.
    }
  };

  const destinationPath = (history: any, targetIndex: number): string => {
    if (!Array.isArray(history?.entries) || !Number.isInteger(history?.index)) return "";
    if (targetIndex < 0 || targetIndex >= history.entries.length) return "";
    const entry = history.entries[targetIndex];
    return String(entry?.pathname || entry?.location?.pathname || "");
  };

  const patchHistoryMethod = (history: any, methodName: "goBack" | "go") => {
    const unpatch = patchMethod(history, methodName, (_thisValue, original, args) => {
      try {
        const index = Number(history?.index);
        const offset = methodName === "goBack" ? -1 : Number(args[0]);
        if (Number.isInteger(index) && Number.isFinite(offset)) {
          armShieldForPath(destinationPath(history, index + offset), methodName, history);
        }
      } catch (_error) {
        // Fall through to native navigation.
      }
      return original(...args);
    });
    shieldUnpatchers.push(() => {
      try {
        unpatch();
      } catch (_error) {
        // Best effort teardown.
      }
    });
  };

  const listenToHistory = (history: any) => {
    try {
      const unlisten = history.listen((location: any) => {
        // This callback's new location is authoritative. currentRoutePath()
        // can still contain the departing Game Info path while Steam commits
        // its browser tokens, so it must not keep the held update queued. The
        // callback's query and hash can carry the selected tab, so preserve
        // them instead of falling back to stale browser tokens.
        const routeContext = [location?.pathname, location?.search, location?.hash]
          .filter(Boolean)
          .join(" ");
        flushDeferredCompatibilityPublications(routeContext);
        armShieldForPath(location?.pathname || "", "listen", history);
      });
      if (typeof unlisten === "function") {
        shieldUnpatchers.push(() => {
          try {
            unlisten();
          } catch (_error) {
            // Best effort teardown.
          }
        });
      }
    } catch (_error) {
      // Optional fallback only.
    }
  };

  const tryInstall = () => {
    if (cancelled) return;
    const history = mainWindowHistory();
    if (
      history &&
      (typeof history.goBack === "function" ||
        typeof history.go === "function" ||
        typeof history.listen === "function")
    ) {
      clearRetry();
      if (typeof history.goBack === "function") patchHistoryMethod(history, "goBack");
      if (typeof history.go === "function") patchHistoryMethod(history, "go");
      if (typeof history.listen === "function") listenToHistory(history);
      return;
    }
    attempts += 1;
    if (attempts < 30) {
      retryId = window.setTimeout(tryInstall, 500);
    }
  };

  tryInstall();

  unpatchers.push(() => {
    cancelled = true;
    clearRetry();
    clearRouteShield();
    shieldUnpatchers.splice(0).reverse().forEach((unpatch) => {
      try {
        unpatch();
      } catch (_error) {
        // Best effort teardown.
      }
    });
  });
};
