import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ afterPatch: vi.fn() }));
vi.mock("@decky/ui", () => ({ afterPatch: mocks.afterPatch, findInReactTree: vi.fn() }));

import * as core from "./core";

const isCurrentGameDetailRoute = (routeContext: string, appId: number) =>
  (core as Record<string, unknown>).isCurrentGameDetailRoute as
    | ((context: string, id: number) => boolean)
    | undefined;

const isCurrentMatchedRenderRoute = (routeContext: string, appId: number) =>
  (core as Record<string, unknown>).isCurrentMatchedRenderRoute as
    | ((context: string, id: number) => boolean)
    | undefined;

describe("app ID parsers", () => {
  it("ignores malformed percent escapes in route and visible-label text", () => {
    expect(core.activityAppIdFromUrl("/library/appnews/55150?title=Battery 85%")).toBe(55150);
    expect(core.gameDetailAppIdFromPath("Battery 85%")).toBe(0);
  });
});

describe("patchMethod ownership", () => {
  it("keeps a later wrapper installed and makes its inner patch pass through on unpatch", () => {
    const target = { run: (value: string) => `original:${value}` };
    const unpatch = core.patchMethod(target, "run", (_thisValue, original, args) => `patched:${original(...args)}`);
    const deckyWrapper = target.run;
    target.run = (value) => `later:${deckyWrapper(value)}`;

    unpatch();

    expect(target.run("test")).toBe("later:original:test");
  });

  it("skips absent methods safely", () => {
    for (const target of [undefined, {}]) {
      const unpatch = core.patchMethod(target, "run", (_thisValue, original) => original());
      expect(unpatch).not.toThrow();
    }
  });
});

describe("safeAfterPatch", () => {
  it("stops its handler when another plugin's wrapper blocks the unpatch", () => {
    mocks.afterPatch.mockImplementation((
      target: Record<string, (...args: unknown[]) => unknown>,
      method: string,
      handler: (args: unknown[], ret: unknown) => unknown,
    ) => {
      const original = target[method];
      target[method] = (...args: unknown[]) => handler(args, original(...args));
      return { unpatch: () => { throw new TypeError("broken patch chain"); } };
    });
    try {
      const target = { read: () => "native" };
      const { unpatch } = core.safeAfterPatch(target, "read", () => "plugin");
      expect(target.read()).toBe("plugin");
      expect(unpatch).not.toThrow();
      expect(target.read()).toBe("native");
    } finally {
      mocks.afterPatch.mockReset();
    }
  });
});

describe("route render patch lifecycle", () => {
  it("patches three hook callbacks once across cloned targets and tolerates a foreign wrapper", () => {
    const unpatches: Array<() => void> = [];
    mocks.afterPatch.mockImplementation((
      target: Record<string, unknown>,
      method: string,
      handler: (args: unknown[], rendered: unknown) => unknown,
    ) => {
      const original = target[method];
      if (typeof original !== "function") throw new Error("missing render");
      const patched = function (this: unknown, ...args: unknown[]) {
        return handler(args, Reflect.apply(original, this, args));
      };
      Object.defineProperty(patched, "__deckyPatch", { value: { original } });
      target[method] = patched;
      const patch: { object: unknown; original: unknown; patchedFunction: unknown; unpatch: () => void } = {
        object: target,
        original,
        patchedFunction: patched,
        unpatch: () => undefined,
      };
      patch.unpatch = vi.fn(() => {
        if (!patch.object || typeof patch.object !== "object" || Reflect.get(patch.object, method) !== patched) {
          throw new TypeError("foreign wrapper");
        }
        Reflect.set(patch.object, method, original);
      });
      unpatches.push(patch.unpatch);
      return patch;
    });

    const originalRender = () => null;
    const routeProps: Record<string, unknown> = { renderFunc: originalRender };
    const patchers = Array.from({ length: 3 }, () =>
      core.createRouteRenderPatcher<unknown[], unknown>((_args, rendered) => rendered),
    );
    try {
      patchers.forEach((patcher) => patcher.patch(routeProps));
      patchers.forEach((patcher) => patcher.patch(routeProps));
      expect(mocks.afterPatch).toHaveBeenCalledTimes(3);

      const nextRouteProps: Record<string, unknown> = { renderFunc: originalRender };
      patchers.forEach((patcher) => patcher.patch(nextRouteProps));
      expect(mocks.afterPatch).toHaveBeenCalledTimes(3);

      const chainedRouteProps: Record<string, unknown> = { renderFunc: nextRouteProps.renderFunc };
      patchers.forEach((patcher) => patcher.patch(chainedRouteProps));
      expect(mocks.afterPatch).toHaveBeenCalledTimes(3);

      const latestRender = chainedRouteProps.renderFunc;
      if (typeof latestRender !== "function") throw new Error("missing chained render");
      chainedRouteProps.renderFunc = (...args: unknown[]) => Reflect.apply(latestRender, chainedRouteProps, args);
      expect(() => patchers.forEach((patcher) => patcher.patch(chainedRouteProps))).not.toThrow();
      expect(mocks.afterPatch).toHaveBeenCalledTimes(3);

      expect(() => patchers.forEach((patcher) => patcher.release())).not.toThrow();
      unpatches.forEach((unpatch) => expect(unpatch).toHaveBeenCalledTimes(1));
    } finally {
      patchers.forEach((patcher) => patcher.release());
      mocks.afterPatch.mockReset();
    }
  });
  it("runs only the current patch when a foreign wrapper blocks release", () => {
    mocks.afterPatch.mockImplementation((
      target: Record<string, unknown>,
      method: string,
      handler: (args: unknown[], rendered: unknown) => unknown,
    ) => {
      const original = target[method] as (...args: unknown[]) => unknown;
      const patched = (...args: unknown[]) => handler(args, original(...args));
      target[method] = patched;
      return {
        object: target,
        original,
        patchedFunction: patched,
        unpatch: () => {
          if (target[method] !== patched) throw new TypeError("foreign wrapper");
          target[method] = original;
        },
      };
    });
    const handler = vi.fn((_args: unknown[], rendered: unknown) => rendered);
    const patcher = core.createRouteRenderPatcher(handler);
    const oldTarget = { renderFunc: () => "old" };
    patcher.patch(oldTarget);
    const oldPatched = oldTarget.renderFunc;
    oldTarget.renderFunc = () => (oldPatched as () => string)();

    const nextTarget = { renderFunc: () => "new" };
    patcher.patch(nextTarget);
    oldTarget.renderFunc();
    nextTarget.renderFunc();

    expect(handler).toHaveBeenCalledTimes(1);
    patcher.release();
    mocks.afterPatch.mockReset();
  });
});

describe("isCurrentGameDetailRoute", () => {
  it.each([
    "/library/app/55150",
    "/library/details/55150/tab/GameInfo",
    "/library/all/app/55150",
    "/routes/library/app/55150",
    "/routes/library/details/55150/activity",
    "/routes/library/collection/app/55150",
    "/routes/library/app/55150 ?tab=GameInfo #activity https://steamloopback.host/routes/library/app/55150?tab=GameInfo#activity",
    "/routes/library/app/55150 https://steamloopback.host/routes/library/details/55150?tab=GameInfo",
    "/routes/library/app/55150 /routes/library/app/55150",
  ])("accepts only recognized library detail routes: %s", (routeContext) => {
    const classifier = isCurrentGameDetailRoute(routeContext, 55150);
    expect(typeof classifier).toBe("function");
    expect(classifier?.(routeContext, 55150)).toBe(true);
  });

  it.each([
    "/library/home",
    "/routes/library/home",
    "/controllerconfig/55150",
    "/library/collections?appid=55150",
    "/library/app/55151",
    "/library/app/551500",
    "?appid=55150",
    "https://store.steampowered.com/app/55150",
    "",
    "not a route",
    "/library/app/not-an-appid",
    "/routes/library/app/55150 /routes/library/home",
    "/routes/library/home /routes/library/app/55150",
    "/routes/library/app/55150 /routes/library/app/55151",
    "/routes/library/app/55151 /routes/library/app/55150",
    "/routes/library/app/55150 /controllerconfig/55150",
    "/app/55150/controllerconfigurator/layouts",
    "/routes/app/55150/controllerconfigurator/layouts",
    "/app/55150/controllerconfigurator/layouts /routes/library/app/55150",
    "/routes/library/app/55150 /app/55150/controllerconfigurator/layouts",
    "/routes/app/55150/controllerconfigurator/layouts /routes/library/app/55150",
    "/routes/library/app/55150 /routes/app/55150/controllerconfigurator/layouts",
  ])("rejects a non-current or malformed route context: %s", (routeContext) => {
    const classifier = isCurrentGameDetailRoute(routeContext, 55150);
    expect(typeof classifier).toBe("function");
    expect(classifier?.(routeContext, 55150)).toBe(false);
  });
});

describe("isCurrentMatchedRenderRoute", () => {
  it.each([
    "/decky-metadata/55150",
    "/decky-metadata/55150?source=context-menu",
    "https://steamloopback.host/decky-metadata/55150?source=context-menu",
    "/decky-metadata/55150 ?source=context-menu #editor",
    "/decky-metadata/55150 /routes/decky-metadata/55150 https://steamloopback.host/routes/decky-metadata/55150",
  ])("treats only this plugin editor route as this app's render detail: %s", (routeContext) => {
    const classifier = isCurrentMatchedRenderRoute(routeContext, 55150);
    expect(typeof classifier).toBe("function");
    expect(classifier?.(routeContext, 55150)).toBe(true);
  });

  it.each([
    "/decky-metadata/55151",
    "/routes/decky-metadata/55151 https://steamloopback.host/routes/decky-metadata/55151",
    "/decky-metadata/55150/extra",
    "/library/home",
    "/decky-metadata/55150 /library/app/55150",
    "/decky-metadata/55150 /decky-metadata/55151",
    "/decky-metadata-settings",
    "/routes/decky-metadata-settings https://steamloopback.host/routes/decky-metadata-settings",
  ])("does not treat another or ambiguous route as this app's render detail: %s", (routeContext) => {
    const classifier = isCurrentMatchedRenderRoute(routeContext, 55150);
    expect(typeof classifier).toBe("function");
    expect(classifier?.(routeContext, 55150)).toBe(false);
  });
});

describe("currentRoutePath", () => {
  it("keeps the browser location when Steam's shared context does not expose Router", () => {
    const host = globalThis as Record<string, unknown>;
    const originalRouter = host.Router;
    const originalWindow = host.window;
    delete host.Router;
    host.window = { location: { pathname: "/routes/library/app/55150", search: "?tab=GameInfo", hash: "#activity" } };
    try {
      expect(core.currentRoutePath()).toContain("/routes/library/app/55150");
      expect(core.isCurrentGameDetailRoute(core.currentRoutePath(), 55150)).toBe(true);
    } finally {
      if (originalRouter === undefined) delete host.Router;
      else host.Router = originalRouter;
      if (originalWindow === undefined) delete host.window;
      else host.window = originalWindow;
    }
  });
});

describe("metadata match revisions", () => {
  it("publishes every saved Steam ID change independently of compatibility revisions", () => {
    const appId = 0x80000044;
    const listener = vi.fn();
    const unsubscribe = core.subscribeMetadataMatchChanges(listener);
    const startMatchRevision = core.metadataMatchRevisionSnapshot();
    const startCompatibilityRevision = core.compatibilityRevisionSnapshot();
    try {
      core.setMetadataCacheEntry(appId, { steam_appid: 55150 } as any);
      core.setMetadataCacheEntry(appId, { steam_appid: 55151 } as any);
      core.setMetadataCacheEntry(appId, { steam_appid: 55151, title: "Unrelated" } as any);

      expect(core.metadataMatchRevisionSnapshot()).toBe(startMatchRevision + 2);
      expect(core.compatibilityRevisionSnapshot()).toBe(startCompatibilityRevision);
      expect(listener.mock.calls.map(([changedAppId]) => changedAppId)).toEqual([appId, appId]);

      core.removeMetadataCacheEntry(appId);
      expect(core.metadataMatchRevisionSnapshot()).toBe(startMatchRevision + 3);
      expect(listener).toHaveBeenCalledTimes(3);
    } finally {
      unsubscribe();
      delete core.metadataCache[String(appId)];
    }
  });

  it("does not publish a match revision for new metadata without a saved Steam ID", () => {
    const appId = 0x80000046;
    const listener = vi.fn();
    const unsubscribe = core.subscribeMetadataMatchChanges(listener);
    const startMatchRevision = core.metadataMatchRevisionSnapshot();
    try {
      core.replaceMetadataCacheEntries({ [String(appId)]: { title: "New record" } as any });
      expect(core.metadataMatchRevisionSnapshot()).toBe(startMatchRevision);
      expect(listener).not.toHaveBeenCalled();

      core.replaceMetadataCacheEntries({ [String(appId)]: { steam_appid: 55152 } as any });
      expect(core.metadataMatchRevisionSnapshot()).toBe(startMatchRevision + 1);
      expect(listener).toHaveBeenCalledWith(appId, startMatchRevision + 1);
    } finally {
      unsubscribe();
      delete core.metadataCache[String(appId)];
    }
  });

  it("ignores malformed and shortcut-domain saved Steam IDs", () => {
    const appId = 0x80000045;
    const listener = vi.fn();
    const unsubscribe = core.subscribeMetadataMatchChanges(listener);
    const startMatchRevision = core.metadataMatchRevisionSnapshot();
    try {
      core.setMetadataCacheEntry(appId, { steam_appid: "not-an-id" } as any);
      core.setMetadataCacheEntry(appId, { steam_appid: 0x80000045 } as any);
      expect(core.metadataMatchRevisionSnapshot()).toBe(startMatchRevision);
      expect(listener).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
      delete core.metadataCache[String(appId)];
    }
  });

});

describe("normalizedTabText", () => {
  it("ignores trademark marks so a rendered store name still matches its cleaned metadata title", () => {
    const rendered = core.normalizedTabText("STAR WARS\u2122: The Force Unleashed\u2122 II");
    const storedTitle = core.normalizedTabText("STAR WARS: The Force Unleashed II");
    expect(rendered).toContain(storedTitle);
  });

  it("ignores registered and copyright marks the same way", () => {
    expect(core.normalizedTabText("Warhammer 40,000\u00ae: Space Marine\u00a9")).toContain(
      core.normalizedTabText("Warhammer 40,000: Space Marine")
    );
  });
});

describe("getNativeOverview", () => {
  it("uses the exact allApps entry instead of a patched AppID getter alias", () => {
    const host = globalThis as Record<string, unknown>;
    const originalAppStore = host.appStore;
    const officialAppId = 55150;
    const shortcutAppId = 2155012430;
    const officialOverview = { appid: officialAppId, app_type: 0 };
    const shortcutOverview = { appid: shortcutAppId, app_type: 1073741824 };
    host.appStore = {
      allApps: [officialOverview, shortcutOverview],
      GetAppOverviewByAppID: (appId: number) =>
        appId === officialAppId ? shortcutOverview : null,
    };

    try {
      expect(core.getOverview(officialAppId)).toBe(shortcutOverview);
      expect(core.getNativeOverview(officialAppId)).toBe(officialOverview);
      expect(core.getNativeOverview(shortcutAppId)).toBe(shortcutOverview);
    } finally {
      if (originalAppStore === undefined) delete host.appStore;
      else host.appStore = originalAppStore;
    }
  });

  it("does not scan allApps when the native map has no entry", () => {
    const host = globalThis as Record<string, unknown>;
    const originalAppStore = host.appStore;
    let scans = 0;
    host.appStore = {
      m_mapApps: new Map(),
      get allApps() {
        scans++;
        return [{ appid: 55150 }];
      },
    };
    try {
      expect(core.getNativeOverview(55150)).toBeNull();
      expect(scans).toBe(0);
    } finally {
      if (originalAppStore === undefined) delete host.appStore;
      else host.appStore = originalAppStore;
    }
  });
});

describe("isNativeSteamGame", () => {
  it("matches native Steam games, demos, and betas while excluding shortcuts and non-game app types", () => {
    expect(core.isNativeSteamGame({ appid: 65540, app_type: 1 })).toBe(true);
    expect(core.isNativeSteamGame({ appid: 65540, app_type: 8 })).toBe(true);
    expect(core.isNativeSteamGame({ appid: 65540, app_type: 65536 })).toBe(true);

    // Non-game Steam app types: Invalid (0), Application (2), Tool/Proton (4), Video (2048), MusicAlbum (8192).
    for (const appType of [0, 2, 4, 2048, 8192]) {
      expect(core.isNativeSteamGame({ appid: 228980, app_type: appType })).toBe(false);
    }
    // Shortcuts and out-of-range AppIDs never qualify as native Steam games.
    expect(core.isNativeSteamGame({ appid: 3_000_000_000, app_type: 1073741824, BIsShortcut: () => true })).toBe(false);
    expect(core.isNativeSteamGame({ appid: 0x80000000, app_type: 1 })).toBe(false);
    expect(core.isNativeSteamGame({ appid: 0, app_type: 1 })).toBe(false);
    expect(core.isNativeSteamGame(null)).toBe(false);
  });
});

describe("in-place reload compatibility runtime", () => {
  it("keeps a retained editor callback on the current cache and scope after a reload", async () => {
    const host = globalThis as Record<string, unknown>;
    const runtimeKey = "__deckyMetadataCompatibilityRuntime";
    const appId = 3245664592;
    delete host[runtimeKey];

    try {
      vi.resetModules();
      const retiring = await import("./core");
      retiring.metadataCache[String(appId)] = {
        steam_appid: 15100,
        deck_compat_category: 2,
      } as any;
      retiring.metadataState.compatibilityDefault = 3;
      retiring.metadataState.compatibilityDefaultScope = "steam";
      const observed = vi.fn();
      retiring.subscribeCompatibilityRevision(() => {
        observed({
          metadata: retiring.metadataCache[String(appId)],
          scope: retiring.metadataState.compatibilityDefaultScope,
        });
      });

      // `importPlugin` creates a new bundle lifetime. A retained editor from
      // the previous one must see its cleared ID and the later scope-only
      // revision, not its private pre-reload cache and policy.
      vi.resetModules();
      const active = await import("./core");
      active.metadataCache[String(appId)] = {
        steam_appid: null,
        deck_compat_category: null,
      } as any;
      active.metadataState.compatibilityDefaultScope = "no-steam";
      active.notifyCompatibilityRevision();

      expect(active.metadataCache).toBe(retiring.metadataCache);
      expect(active.metadataState).toBe(retiring.metadataState);
      expect(observed).toHaveBeenCalledWith({
        metadata: expect.objectContaining({ steam_appid: null, deck_compat_category: null }),
        scope: "no-steam",
      });
    } finally {
      delete host[runtimeKey];
      vi.resetModules();
    }
  });
});
