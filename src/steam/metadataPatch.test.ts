import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { autorun, makeObservable, observable, runInAction } from "mobx";
import type { MetadataData } from "../types";

const mocks = vi.hoisted(() => ({
  afterPatch: vi.fn((target: Record<string, unknown>, method: string, handler: Function) => {
    const original = target[method] as Function;
    target[method] = function (this: unknown, ...args: unknown[]) {
      return handler.call(this, args, original.apply(this, args));
    };
    return { unpatch: () => { target[method] = original; } };
  }),
  getAllMetadata: vi.fn(),
  metadataRevision: { current: null as string | null },
  getMetadata: vi.fn(),
  getCompatibilityDefault: vi.fn(),
  getCompatibilityDefaultScope: vi.fn(),
  getCompatibilityStatusShown: vi.fn(),
  autoFetchMetadata: vi.fn(),
  fetchMetadata: vi.fn(),
  saveMetadata: vi.fn(),
}));

vi.mock("@decky/ui", () => ({ afterPatch: mocks.afterPatch, findModuleChild: vi.fn() }));
vi.mock("../backend", () => ({
  autoFetchMetadata: mocks.autoFetchMetadata,
  fetchMetadata: mocks.fetchMetadata,
  frontendLog: vi.fn(() => Promise.resolve()),
  // Tests set the records; `metadataRevision` turns on the "nothing changed" reply.
  getMetadataIfChanged: async (known: string | null) => {
    const records = await mocks.getAllMetadata();
    const revision = mocks.metadataRevision.current;
    return { revision, records: revision !== null && revision === known ? null : records };
  },
  getMetadata: mocks.getMetadata,
  saveMetadataIfUnchanged: mocks.saveMetadata,
  getCompatibilityDefault: mocks.getCompatibilityDefault,
  getCompatibilityDefaultScope: mocks.getCompatibilityDefaultScope,
  getCompatibilityStatusShown: mocks.getCompatibilityStatusShown,
  saveMetadata: mocks.saveMetadata,
}));
vi.mock("../log", () => ({ error: vi.fn(), info: vi.fn(), warn: vi.fn() }));

import {
  compatibilityRevisionSnapshot,
  deckyNativeActivityCache,
  metadataCache,
  metadataState,
  subscribeCompatibilityRevision,
} from "./core";
import { frontendLog } from "../backend";
import { setPlaytimeOverviewProvider } from "../playtime/overviewProvider";
import { refreshDeckyNativeActivityForApp } from "./activity";
import {
  applyMetadata,
  effectiveCompatibilityCategory,
  hasEffectiveCompatibilityPolicy,
  flushDeferredCompatibilityPublications,
  installMetadataPatches,
  applyCompatibilityDefault,
  beginCompatibilityLifecycle,
  cancelCompatibilityDefaultLoad,
  ensureCompatibilityDefault,
  ensureMetadataCache,
  loadStartupMetadata,
  refreshCompatibilitySurfaces,
  refreshMetadataCache,
  setConfirmedCompatibilityDefault,
  setConfirmedCompatibilityDefaultScope,
  setConfirmedCompatibilityStatusShown,
  startMetadataBootstrap,
  tryEnrichScreenshotsForApp,
  tryFetchMetadataForApp,
  restoreAllCompatibilityBaselines,
  retainCompatibilityBaselinesForReload,
  setBypassTraceEnabled,
} from "./metadataPatch";

type Overview = {
  appid: number;
  app_type: number;
  BIsShortcut: (...args: unknown[]) => boolean;
  BIsModOrShortcut: (...args: unknown[]) => boolean;
  icon_hash?: string;
  icon_data?: string;
  library_capsule?: string;
  library_hero?: string;
  library_logo?: string;
  steam_hw_compat_category_packed?: number;
};

const matchedShortcutAppId = 2155012430;
const matchedSteamAppId = 55150;
let unpatchers: Array<() => void> = [];

const setRoute = (pathname: string, browserPathname = pathname, browserHref?: string) => {
  const host = globalThis as Record<string, unknown>;
  host.Router = {
    WindowStore: { GamepadUIMainWindowInstance: { m_history: { location: { pathname } } } },
  };
  host.window = { location: { pathname: browserPathname, href: browserHref } };
};

const installWithOverview = (route: string, browserPathname = route, browserHref?: string) => {
  setRoute(route, browserPathname, browserHref);
  const original = vi.fn(function (this: Overview) { return this === overview; });
  const overview = Object.assign(Object.create({
    BIsShortcut: () => true,
    BIsModOrShortcut: original,
  }), {
    appid: matchedShortcutAppId,
    app_type: 1073741824,
  }) as Overview;
  const requestIconData = vi.fn();
  const appStore = {
    allApps: [overview],
    GetAppOverviewByAppID: (appId: number) => appId === matchedShortcutAppId ? overview : null,
    GetIconURLForApp: (candidate: Overview) => {
      if (candidate.icon_hash) return `https://example.invalid/${candidate.icon_hash}.jpg`;
      if (candidate.icon_data) return `data:image/png;base64,${candidate.icon_data}`;
      if (candidate.BIsModOrShortcut() && candidate.icon_data === undefined) {
        requestIconData(candidate.appid);
      }
      return null;
    },
  };
  (globalThis as Record<string, unknown>).appStore = appStore;
  (globalThis as Record<string, unknown>).appDetailsStore = {};
  metadataCache[String(matchedShortcutAppId)] = { steam_appid: matchedSteamAppId } as any;
  metadataState.bypassCounter = 0;
  metadataState.routeShield = null;
  unpatchers = [];
  installMetadataPatches(unpatchers);
  return { appStore, original, overview, requestIconData };
};

beforeEach(() => {
  mocks.getCompatibilityDefaultScope.mockResolvedValue("all");
  mocks.getCompatibilityStatusShown.mockResolvedValue(true);
});

afterEach(() => {
  unpatchers.splice(0).reverse().forEach((unpatch) => unpatch());
  setPlaytimeOverviewProvider(null);
  Object.keys(metadataCache).forEach((key) => delete metadataCache[key]);
  metadataState.bypassCounter = 0;
  metadataState.routeShield = null;
  metadataState.compatibilityBaselines = {};
  metadataState.compatibilityBaselineBits = 10;
  metadataState.compatibilityPendingLegacyBits.clear();
  metadataState.compatibilityDefault = null;
  metadataState.compatibilityDefaultLoaded = false;
  metadataState.compatibilityDefaultScope = "all";
  metadataState.compatibilityStatusShown = true;
  metadataState.compatibilityDefaultGeneration = 0;
  metadataState.compatibilityLifecycleGeneration = 0;
  metadataState.compatibilityDefaultLoadPromise = null;
  metadataState.metadataLoaded = false;
  metadataState.metadataLoadPromise = null;
  metadataState.metadataRequestOwners.clear();
  metadataState.screenshotRequestOwners.clear();
  metadataState.loadingMetadata.clear();
  metadataState.loadingScreenshots.clear();
  mocks.autoFetchMetadata.mockReset();
  mocks.fetchMetadata.mockReset();
  mocks.saveMetadata.mockReset();
  metadataState.compatibilityRevision = 0;
  deckyNativeActivityCache().clear();
  delete (globalThis as Record<string, unknown>).appStore;
  delete (globalThis as Record<string, unknown>).appActivityStore;
  delete (globalThis as Record<string, unknown>).appDetailsStore;
  delete (globalThis as Record<string, unknown>).appInfoStore;
  delete (globalThis as Record<string, unknown>).Router;
  delete (globalThis as Record<string, unknown>).window;
  mocks.afterPatch.mockClear();
  mocks.getAllMetadata.mockReset();
  mocks.metadataRevision.current = null;
  mocks.getMetadata.mockReset();
  mocks.getCompatibilityDefault.mockReset();
  mocks.getCompatibilityDefaultScope.mockReset();
  mocks.getCompatibilityDefaultScope.mockResolvedValue("all");
  mocks.getCompatibilityStatusShown.mockReset();
  mocks.getCompatibilityStatusShown.mockResolvedValue(true);
  vi.useRealTimers();
});

describe("installMetadataPatches BIsModOrShortcut wiring", () => {
  it("logs only changed answers and the open game page, not every matched game", () => {
    const { original, overview } = installWithOverview("/library/home");
    original.mockReturnValue(true);
    const others = [1, 2, 3].map((offset) => {
      const appid = matchedShortcutAppId + offset;
      metadataCache[String(appid)] = { steam_appid: matchedSteamAppId } as any;
      return Object.assign(Object.create(Object.getPrototypeOf(overview)), { appid, app_type: 1073741824 }) as Overview;
    });
    const loggedApps = () => vi.mocked(frontendLog).mock.calls
      .filter(([, message]) => message === "BIsModOrShortcut decision")
      .map(([, , details]) => details?.appId);
    setBypassTraceEnabled(true);
    vi.mocked(frontendLog).mockClear();
    try {
      expect(others.map((other) => other.BIsModOrShortcut())).toEqual([true, true, true]);
      expect(loggedApps()).toEqual([]);

      // The editor route is not a game page, but the plugin changes the answer there.
      setRoute(`/decky-metadata/${matchedShortcutAppId}`);
      expect(overview.BIsModOrShortcut()).toBe(false);
      expect(loggedApps()).toEqual([matchedShortcutAppId]);

      // Without saved metadata the answer stays the same, but this is the open page.
      setRoute(`/library/app/${matchedShortcutAppId}`);
      delete metadataCache[String(matchedShortcutAppId)];
      expect(overview.BIsModOrShortcut()).toBe(true);
      expect(loggedApps()).toEqual([matchedShortcutAppId, matchedShortcutAppId]);
    } finally {
      setBypassTraceEnabled(false);
    }
  });

  it("keeps the editor app's matched render identity through a packed-changing save", () => {
    const { overview } = installWithOverview(
      `/decky-metadata/${matchedShortcutAppId}`,
      `/routes/decky-metadata/${matchedShortcutAppId}`,
      `https://steamloopback.host/routes/decky-metadata/${matchedShortcutAppId}`,
    );
    Object.assign(overview, { steam_hw_compat_category_packed: 0xa0 });
    metadataCache[String(matchedShortcutAppId)] = compatibilityMetadata(3, 3) as any;

    expect(applyMetadata(matchedShortcutAppId)).toBe(true);
    expect(overview.steam_hw_compat_category_packed).toBe(0xaf);
    // Steam renders the rich matched Game Info tree only when this reports
    // native-app identity for the exact editor app.
    expect(overview.BIsModOrShortcut()).toBe(false);
  });

  it("keeps different and unmatched shortcuts native while an editor route is current", () => {
    const { overview } = installWithOverview(
      `/decky-metadata/${matchedShortcutAppId}`,
      `/routes/decky-metadata/${matchedShortcutAppId}`,
      `https://steamloopback.host/routes/decky-metadata/${matchedShortcutAppId}`,
    );
    const otherAppId = matchedShortcutAppId + 1;
    metadataCache[String(otherAppId)] = { steam_appid: matchedSteamAppId + 1 } as any;

    expect(overview.BIsModOrShortcut()).toBe(false);
    overview.appid = otherAppId;
    expect(overview.BIsModOrShortcut()).toBe(true);

    delete metadataCache[String(otherAppId)];
    expect(overview.BIsModOrShortcut()).toBe(true);
  });

  it("requests cold shortcut icon data on Library Home without artwork writes", () => {
    const { appStore, overview, requestIconData } = installWithOverview("/routes/library/home");
    const artworkBefore = { ...overview };

    expect(appStore.GetIconURLForApp(overview)).toBeNull();
    expect(requestIconData).toHaveBeenCalledExactlyOnceWith(matchedShortcutAppId);
    expect(appStore.GetAppOverviewByAppID(matchedSteamAppId)).toBe(overview);
    expect(overview).toMatchObject(artworkBefore);
  });

  it("requests cold shortcut icon data without changing matched Game Info identity", () => {
    const { appStore, overview, requestIconData } = installWithOverview(
      `/routes/library/app/${matchedShortcutAppId}/tab/GameInfo`,
    );

    expect(overview.BIsModOrShortcut()).toBe(false);
    expect(appStore.GetIconURLForApp(overview)).toBeNull();
    expect(requestIconData).toHaveBeenCalledExactlyOnceWith(matchedShortcutAppId);
    expect(overview.BIsModOrShortcut()).toBe(false);
  });

  it("spoofs only the overview's own current matched detail route and preserves off-detail budgets", () => {
    const { overview } = installWithOverview(`/routes/library/app/${matchedShortcutAppId}`);
    expect(overview.BIsModOrShortcut()).toBe(false);

    setRoute("/routes/library/home");
    metadataState.bypassCounter = 4;
    metadataState.routeShield = {
      appId: matchedShortcutAppId,
      path: "/routes/library/app/2155012430",
      trigger: "test",
      armedAt: Date.now(),
      remaining: 1,
      seqId: 1,
    };
    expect(overview.BIsModOrShortcut()).toBe(true);
    expect(metadataState.bypassCounter).toBe(4);
    expect(metadataState.routeShield?.remaining).toBe(1);
  });

  it("fails closed for an ambiguous Home transition without spending its armed budgets", () => {
    const { overview } = installWithOverview(`/routes/library/app/${matchedShortcutAppId}`);
    metadataState.bypassCounter = 4;
    metadataState.routeShield = {
      appId: matchedShortcutAppId,
      path: `/routes/library/app/${matchedShortcutAppId}`,
      trigger: "test",
      armedAt: Date.now(),
      remaining: 1,
      seqId: 1,
    };
    setRoute("/routes/library/home", `/routes/library/app/${matchedShortcutAppId}`);

    expect(overview.BIsModOrShortcut()).toBe(true);
    expect(metadataState.bypassCounter).toBe(4);
    expect(metadataState.routeShield?.remaining).toBe(1);
  });

  it.each([
    `/app/${matchedShortcutAppId}/controllerconfigurator/layouts`,
    `/routes/app/${matchedShortcutAppId}/controllerconfigurator/layouts`,
  ])("fails closed for an ambiguous controller transition without spending its armed budgets: %s", (controllerPath) => {
    const { overview } = installWithOverview(`/routes/library/app/${matchedShortcutAppId}`);
    metadataState.bypassCounter = 4;
    metadataState.routeShield = {
      appId: matchedShortcutAppId,
      path: `/routes/library/app/${matchedShortcutAppId}`,
      trigger: "test",
      armedAt: Date.now(),
      remaining: 1,
      seqId: 1,
    };
    setRoute(controllerPath, `/routes/library/app/${matchedShortcutAppId}`);

    expect(overview.BIsModOrShortcut()).toBe(true);
    expect(metadataState.bypassCounter).toBe(4);
    expect(metadataState.routeShield?.remaining).toBe(1);
  });

  it("preserves receiver, arguments, return value, and unload restoration", () => {
    const { original, overview } = installWithOverview("/routes/library/home");
    expect(overview.BIsModOrShortcut("sentinel")).toBe(true);
    expect(original).toHaveBeenLastCalledWith("sentinel");
    unpatchers.splice(0).reverse().forEach((unpatch) => unpatch());
    expect(overview.BIsModOrShortcut("restored")).toBe(true);
    expect(original).toHaveBeenLastCalledWith("restored");
  });
});

/**
 * Spy on publication through the map's prototype setter, where Steam's
 * ObservableMap keeps `set`. An instance-level spy looks like a foreign
 * decorator, which compatibility publication deliberately bypasses.
 */
const spyOnMapSet = <K, V>(overviews: Map<K, V>) => {
  Object.setPrototypeOf(overviews, Object.create(Map.prototype));
  return vi.spyOn(Object.getPrototypeOf(overviews) as Map<K, V>, "set");
};

const compatibilityMetadata = (
  category?: MetadataData["deck_compat_category"],
  override?: MetadataData["deck_compat_override"],
  steamAppId?: MetadataData["steam_appid"],
): MetadataData => ({
  title: "Example",
  id: "example",
  description: "",
  store_categories: [],
  steam_dlc_appids: [],
  has_points_shop: false,
  // Stored records always carry news; only the all-records summary leaves it out.
  steam_news: [],
  deck_compat_category: category,
  deck_compat_override: override,
  steam_appid: steamAppId,
});

const activityMetadata = (title: string, gid: string, steamNews = true) => ({
  ...compatibilityMetadata(null, null),
  steam_appid: 55150,
  steam_news: steamNews ? [{
    id: gid,
    gid,
    title,
    summary: `${title} summary`,
    date: 1700000000,
    url: `https://store.steampowered.com/news/app/55150/view/${gid}`,
  }] : [],
});

const incomingOverview = (appId: number, packed: number, nonSteam = true) => {
  let currentPacked = packed;
  return {
    appid: () => appId,
    app_type: () => nonSteam ? 1073741824 : 0,
    steam_hw_compat_category_packed: () => currentPacked,
    set_steam_hw_compat_category_packed: (nextPacked: number) => {
      currentPacked = nextPacked;
    },
  };
};

const installCompatibilityOverview = (appId: number, packed: number, nonSteam = true) => {
  const overview = {
    appid: appId,
    app_type: nonSteam ? 1073741824 : 0,
    BIsShortcut: () => nonSteam,
    BIsModOrShortcut: () => nonSteam,
    steam_hw_compat_category_packed: packed,
  };
  const host = globalThis as Record<string, unknown>;
  host.appStore = {
    allApps: [overview],
    GetAppOverviewByAppID: (candidate: number) => candidate === appId ? overview : null,
  };
  host.appDetailsStore = {};
  return overview;
};

// Issue #129: these count work, not time, so they catch a per-game cost on any machine.
describe("large library", () => {
  const size = 2600;
  class LibraryOverview {
    app_type = 1073741824;
    steam_hw_compat_category_packed = 0;
    constructor(public appid = 0) {}
    BIsShortcut() { return true; }
    BIsModOrShortcut() { return true; }
  }
  const installLibrary = () => {
    const overviews = observable.map(
      Array.from({ length: size }, (_, index): [number, LibraryOverview] => [100_000 + index, new LibraryOverview(100_000 + index)]),
      { deep: false },
    );
    const GetAppData = vi.fn(() => undefined);
    const host = globalThis as Record<string, unknown>;
    host.appStore = {
      m_mapApps: overviews,
      get allApps() { return Array.from(overviews.values()); },
      GetAppOverviewByAppID: (appId: number) => overviews.get(appId) ?? null,
    };
    host.appDetailsStore = { GetAppData };
    setRoute("/library/home");
    host.window = globalThis;
    const records = Object.fromEntries(
      Array.from(overviews.keys(), (appId) => [appId, compatibilityMetadata(3, null)]),
    );
    mocks.getAllMetadata.mockResolvedValue(records);
    mocks.getCompatibilityDefault.mockResolvedValue(null);
    return { overviews, GetAppData };
  };
  const watchLibrary = (overviews: { values: () => Iterable<LibraryOverview> }) => {
    let runs = 0;
    const stop = autorun(() => {
      Array.from(overviews.values());
      runs += 1;
    });
    return { stop, runs: () => runs };
  };

  it("lets Steam's collections recompute once for a whole-library publication", async () => {
    const { overviews } = installLibrary();
    const watcher = watchLibrary(overviews);
    await refreshMetadataCache();
    watcher.stop();
    expect(watcher.runs()).toBe(2);
    expect(Array.from(overviews.values()).every((item) => item.steam_hw_compat_category_packed === 0x2f)).toBe(true);
  });

  it("publishes a batch past a foreign setter and survives a changed merge", async () => {
    const { overviews } = installLibrary();
    const originals = Array.from(overviews.values());
    const foreignSet = vi.fn();
    Object.assign(overviews, { set: foreignSet });
    const merge = vi.spyOn(Object.getPrototypeOf(overviews) as { merge: () => void }, "merge")
      .mockImplementation(() => { throw new Error("changed merge"); });
    try {
      await refreshMetadataCache();
    } finally {
      merge.mockRestore();
    }
    expect(foreignSet).not.toHaveBeenCalled();
    expect(Array.from(overviews.values()).every((item, index) => item !== originals[index])).toBe(true);
  });

  it("stops touching settled games between bootstrap passes but applies a replaced one", async () => {
    vi.useFakeTimers();
    const { overviews, GetAppData } = installLibrary();
    const stop = startMetadataBootstrap();
    await vi.advanceTimersByTimeAsync(1_000);
    GetAppData.mockClear();
    const watcher = watchLibrary(overviews);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(GetAppData).not.toHaveBeenCalled();
    expect(watcher.runs()).toBe(1);
    watcher.stop();

    overviews.set(100_000, new LibraryOverview(100_000));
    await vi.advanceTimersByTimeAsync(500);
    expect(overviews.get(100_000)?.steam_hw_compat_category_packed).toBe(0x2f);
    stop();
  });

  it.each(["rt_original_release_date", "rt_steam_release_date", "m_setStoreCategories"])(
    "retries an unrated game until Steam accepts %s",
    async (field) => {
      vi.useFakeTimers();
      const { overviews } = installLibrary();
      const overview = overviews.get(100_000)!;
      let value: unknown;
      let writable = false;
      Object.defineProperty(overview, field, {
        configurable: true,
        get: () => value,
        set: (next: unknown) => {
          if (!writable) throw new Error("overview is not writable yet");
          value = next;
        },
      });
      mocks.getAllMetadata.mockResolvedValue({
        100_000: { ...compatibilityMetadata(null, null), release_date: "2008-04-09", store_categories: [2] },
      });
      const stop = startMetadataBootstrap();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(value).toBeUndefined();
      writable = true;
      await vi.advanceTimersByTimeAsync(500);
      expect(value).toEqual(field === "m_setStoreCategories" ? new Set([2]) : expect.any(Number));
      stop();
    },
  );

  it("touches no game when a refresh finds nothing changed", async () => {
    const { overviews, GetAppData } = installLibrary();
    mocks.metadataRevision.current = "first";
    await refreshMetadataCache();
    const record = metadataCache["100000"];
    GetAppData.mockClear();
    const watcher = watchLibrary(overviews);

    await refreshMetadataCache();
    expect(GetAppData).not.toHaveBeenCalled();
    expect(watcher.runs()).toBe(1);
    watcher.stop();
    expect(metadataCache["100000"]).toBe(record);

    mocks.metadataRevision.current = "second";
    mocks.getAllMetadata.mockResolvedValue({ 100_000: compatibilityMetadata(1, null) });
    await refreshMetadataCache();
    expect(overviews.get(100_000)?.steam_hw_compat_category_packed).toBe(0x15);
    expect(metadataCache["100001"]).toBeUndefined();
  });

  it("shares one full metadata load across startup work", async () => {
    vi.useFakeTimers();
    installLibrary();
    const ready = loadStartupMetadata();
    const stop = startMetadataBootstrap();
    await ready;
    await vi.advanceTimersByTimeAsync(2_000);
    stop();
    expect(mocks.getAllMetadata).toHaveBeenCalledTimes(1);

    // An in-place reload keeps the old cache and must still replace it.
    await loadStartupMetadata();
    expect(mocks.getAllMetadata).toHaveBeenCalledTimes(2);
  });
});

describe("observable metadata screenshots", () => {
  it("keeps gallery readers stable across repeated application and still displays changed images", () => {
    const appId = 9470;
    installCompatibilityOverview(appId, 0xa0);
    const appData: any = observable({ details: { vecScreenShots: [], nScreenshots: 0 } });
    (globalThis as Record<string, unknown>).appDetailsStore = { GetAppData: () => appData };
    const saved: MetadataData = {
      title: "Gallery Game",
      id: "gallery",
      source: "Manual",
      description: "Gallery description",
      store_categories: [],
      steam_dlc_appids: [],
      has_points_shop: false,
      screenshots: [
        { url: "" },
        ...Array.from({ length: 12 }, (_, index) => ({ url: `https://example.invalid/${index}.png` })),
      ],
    };
    metadataCache[String(appId)] = saved;
    runInAction(() => applyMetadata(appId));
    const galleryFrames: string[][] = [];
    const stop = autorun(() => {
      galleryFrames.push(appData.screenshots.rgScreenshots.map((image: any) => image.strImageURL));
      appData.details.vecScreenShots.map((image: any) => image.strImageURL);
    });
    try {
      runInAction(() => applyMetadata(appId));
      metadataCache[String(appId)] = { ...saved, screenshots: saved.screenshots!.map((image) => ({ ...image })) };
      runInAction(() => applyMetadata(appId));
      expect(galleryFrames).toEqual([
        Array.from({ length: 10 }, (_, index) => `https://example.invalid/${index}.png`),
      ]);
      expect(appData.details.nScreenshots).toBe(10);

      const updated = saved.screenshots!.map((image) => ({ ...image }));
      updated[1] = { url: "https://example.invalid/new.png" };
      metadataCache[String(appId)] = { ...saved, screenshots: updated };
      runInAction(() => applyMetadata(appId));
      expect(galleryFrames).toEqual([
        Array.from({ length: 10 }, (_, index) => `https://example.invalid/${index}.png`),
        ["https://example.invalid/new.png", ...Array.from({ length: 9 }, (_, index) => `https://example.invalid/${index + 1}.png`)],
      ]);
    } finally {
      stop();
    }
  });
});

describe("GetAppData PlayTime overview lookup", () => {
  it("does not look up details without PlayTime entries and uses the native map when on", () => {
    const appIds = [91003, 91004, 91005];
    const unlistedAppId = 91006;
    const overviews = new Map(appIds.map((appid) => [appid, { appid, app_type: 1073741824 }]));
    const mapGet = vi.spyOn(overviews, "get");
    let scans = 0;
    const host = globalThis as Record<string, unknown>;
    host.appStore = {
      m_mapApps: overviews,
      get allApps() {
        scans++;
        return [...overviews.values()];
      },
      GetAppOverviewByAppID: (appId: number) => overviews.get(appId) ?? null,
    };
    const detailsStore = { GetAppData: vi.fn((_appId: number) => ({ details: null })) };
    host.appDetailsStore = detailsStore;
    unpatchers = [];
    installMetadataPatches(unpatchers);
    scans = 0;

    for (const appId of appIds) detailsStore.GetAppData(appId);
    expect(scans).toBe(0);

    setPlaytimeOverviewProvider({
      get: () => undefined,
      appIds: () => [unlistedAppId],
      isMergedPlaytimeEnabled: () => false,
    });
    mapGet.mockClear();
    for (const appId of [...appIds, unlistedAppId]) detailsStore.GetAppData(appId);
    expect(scans).toBe(0);
    expect(mapGet).not.toHaveBeenCalledWith(unlistedAppId);
  });
  it("uses the current overview when refreshing observed PlayTime details", () => {
    const appId = 91006;
    const initial = {
      appid: appId,
      app_type: 1073741824,
      minutes_playtime_forever: 20,
      BIsShortcut: () => true,
      BIsModOrShortcut: () => true,
    };
    const details = { nPlaytimeForever: 8 };
    const overviews = new Map([[appId, initial]]);
    const detailsStore = Object.create({
      GetAppData: vi.fn(() => ({ details })),
    });
    const host = globalThis as Record<string, unknown>;
    host.appStore = { m_mapApps: overviews, allApps: [initial] };
    host.appDetailsStore = detailsStore;
    unpatchers = [];
    installMetadataPatches(unpatchers);
    detailsStore.GetAppData(appId);

    const provider = {
      get: (id: number) => id === appId
        ? { secondsForever: 90, secondsLastTwoWeeks: 30, lastPlayedUnix: 1234, isMerged: false }
        : undefined,
      appIds: () => [appId],
      isMergedPlaytimeEnabled: () => false,
    };
    setPlaytimeOverviewProvider(provider);
    expect(details.nPlaytimeForever).toBe(2);

    overviews.set(appId, {
      appid: appId,
      app_type: 1,
      minutes_playtime_forever: 40,
      BIsShortcut: () => false,
      BIsModOrShortcut: () => false,
    });
    setPlaytimeOverviewProvider(provider);
    expect(details.nPlaytimeForever).toBe(8);
  });

});

describe("compatibility metadata application", () => {
  // NonSteamLaunchers writes Steam's own playtime back on every overview lookup (issue #134).
  it.each([["plain", false], ["observable", true]])(
    "settles a game page when another plugin rewrites playtime on each lookup (%s overview)",
    async (_name, isObservable) => {
      const appId = 91010;
      class NativeOverview {
        appid = appId;
        app_type = 1073741824;
        minutes_playtime_forever = 0;
        minutes_playtime_last_two_weeks = 0;
        rt_last_time_played = 100;
        constructor() {
          if (isObservable) makeObservable(this, { minutes_playtime_forever: observable, rt_last_time_played: observable });
        }
        BIsShortcut() { return true; }
        BIsModOrShortcut() { return true; }
      }
      const overviews = observable.map<number, NativeOverview>([[appId, new NativeOverview()]], { deep: false });
      const lookup = (id: number) => {
        const overview = overviews.get(id);
        if (overview) runInAction(() => {
          overview.minutes_playtime_forever = 0;
          overview.rt_last_time_played = 100;
        });
        return overview ?? null;
      };
      const host = globalThis as Record<string, unknown>;
      host.appStore = { allApps: [overviews.get(appId)], m_mapApps: overviews, GetAppOverviewByAppID: lookup };
      host.appDetailsStore = {};
      metadataCache[String(appId)] = compatibilityMetadata(null, null);
      unpatchers = [];
      installMetadataPatches(unpatchers);
      setPlaytimeOverviewProvider({
        get: (id) => id === appId
          ? { secondsForever: 3600, secondsLastTwoWeeks: 0, lastPlayedUnix: 1234, isMerged: false }
          : undefined,
        appIds: () => [appId],
        isMergedPlaytimeEnabled: () => false,
      });
      expect(overviews.get(appId)?.minutes_playtime_forever).toBe(60);

      let renders = 0;
      const stop = autorun(() => {
        renders += 1;
        const overview = (host.appStore as { GetAppOverviewByAppID: typeof lookup }).GetAppOverviewByAppID(appId);
        void overview?.minutes_playtime_forever;
        if (renders < 50) queueMicrotask(() => { runInAction(() => applyMetadata(appId)); });
      });
      for (let turn = 0; turn < 200; turn += 1) await Promise.resolve();
      stop();
      setPlaytimeOverviewProvider(null);
      expect(renders).toBeLessThan(5);
    },
  );

  it("names a field that another plugin keeps changing back, only on its open page with debug logging on", () => {
    const appId = 91000;
    const overview = Object.assign(installCompatibilityOverview(appId, 0), { metacritic_score: 20 });
    metadataCache[String(appId)] = { ...compatibilityMetadata(null, null), rating: 2 };
    const now = vi.spyOn(Date, "now");
    const lines = () => vi.mocked(frontendLog).mock.calls
      .filter(([, message, details]) => message === "steam field changed" && details?.field === "metacritic_score")
      .map(([, , details]) => details);
    const redraw = (times: number, startMs: number) => {
      for (let index = 0; index < times; index += 1) {
        now.mockReturnValue(startMs + index * 30);
        overview.metacritic_score = 20;
        applyMetadata(appId);
      }
    };
    vi.mocked(frontendLog).mockClear();
    try {
      setRoute(`/library/app/${appId}`);
      redraw(3, 1_000_000);
      expect(lines()).toEqual([]);

      setBypassTraceEnabled(true);
      setRoute("/library/home");
      redraw(3, 1_010_000);
      expect(lines()).toEqual([]);

      setRoute(`/library/app/${appId}`);
      redraw(35, 1_020_000);
      expect(lines()).toEqual([
        { appId, field: "metacritic_score", previous: "20", next: "2", result: "2", changes: 1 },
        { appId, field: "metacritic_score", previous: "20", next: "2", result: "2", changes: 34 },
      ]);

      // A settled page writes nothing more.
      now.mockReturnValue(1_030_000);
      applyMetadata(appId);
      expect(lines()).toHaveLength(2);

      // A write that another plugin blocks still names the field.
      Object.defineProperty(overview, "metacritic_score", { get: () => 20, set: () => undefined });
      now.mockReturnValue(1_040_000);
      applyMetadata(appId);
      expect(lines()[2]).toMatchObject({ previous: "20", next: "2", result: "20" });
    } finally {
      setBypassTraceEnabled(false);
      now.mockRestore();
    }
  });

  it("reapplies PlayTime provider changes through native map publication and restores Steam's values", () => {
    const appId = 91001;
    class PlaytimeOverview {
      appid: number;
      app_type = 1073741824;
      minutes_playtime_forever = 20;
      minutes_playtime_last_two_weeks = 5;
      rt_last_time_locally_played = 101;
      rt_last_time_played = 102;
      rt_last_time_played_or_installed = 103;

      constructor(id: number) {
        this.appid = id;
      }

      BIsShortcut() { return true; }
      BIsModOrShortcut() { return true; }
    }

    const initial = new PlaytimeOverview(appId);
    const overviews = new Map([[appId, initial]]);
    const nativeSet = vi.fn((key: number, value: PlaytimeOverview) => {
      Map.prototype.set.call(overviews, key, value);
      return overviews;
    });
    const foreignSet = vi.fn((key: number, value: PlaytimeOverview) => {
      Map.prototype.set.call(overviews, key, value);
      return overviews;
    });
    Object.assign(overviews, { originalSet: nativeSet });
    overviews.set = foreignSet;
    const details = { nPlaytimeForever: 8 };
    const detailsStore = Object.create({
      GetAppData: vi.fn(() => ({ details })),
    });
    const appStore = {
      allApps: [initial],
      m_mapApps: overviews,
      GetAppOverviewByAppID: (id: number) => overviews.get(id) ?? null,
    };
    const host = globalThis as Record<string, unknown>;
    host.appStore = appStore;
    host.appDetailsStore = detailsStore;
    unpatchers = [];
    installMetadataPatches(unpatchers);
    detailsStore.GetAppData(appId);

    let entry = { secondsForever: 90, secondsLastTwoWeeks: 30, lastPlayedUnix: 1234, isMerged: false };
    const provider = {
      get: (id: number) => id === appId ? entry : undefined,
      appIds: () => [appId],
      isMergedPlaytimeEnabled: () => false,
    };
    setPlaytimeOverviewProvider(provider);

    let current = overviews.get(appId)!;
    expect(current.minutes_playtime_forever).toBe(2);
    expect(typeof current.minutes_playtime_forever).toBe("number");
    expect(current.minutes_playtime_last_two_weeks).toBe(1);
    expect(current.rt_last_time_played_or_installed).toBe(1234);
    expect(details.nPlaytimeForever).toBe(2);
    expect(foreignSet).not.toHaveBeenCalled();
    expect(nativeSet).toHaveBeenCalled();

    entry = { secondsForever: 180, secondsLastTwoWeeks: 60, lastPlayedUnix: 5678, isMerged: false };
    setPlaytimeOverviewProvider(provider);
    current = overviews.get(appId)!;
    expect(current.minutes_playtime_forever).toBe(3);
    expect(current.rt_last_time_locally_played).toBe(5678);
    expect(details.nPlaytimeForever).toBe(3);

    setPlaytimeOverviewProvider(null);
    current = overviews.get(appId)!;
    expect(current).toMatchObject({
      minutes_playtime_forever: 20,
      minutes_playtime_last_two_weeks: 5,
      rt_last_time_locally_played: 101,
      rt_last_time_played: 102,
      rt_last_time_played_or_installed: 103,
    });
    expect(details.nPlaytimeForever).toBe(8);
    expect(foreignSet).not.toHaveBeenCalled();
  });

  it("applies compatibility and PlayTime to each incoming overview", () => {
    const appId = 91002;
    const overview = installCompatibilityOverview(appId, 0);
    metadataCache[String(appId)] = compatibilityMetadata(2, null);
    let currentPacked = 0;
    let detailsValue = 11;
    const readDetailsValue = vi.fn(() => detailsValue);
    const details = {
      get nPlaytimeForever() { return readDetailsValue(); },
      set nPlaytimeForever(value: number) { detailsValue = value; },
    };
    const detailsStore = Object.create({ GetAppData: vi.fn(() => ({ details })) });
    const infoStore = { OnAppOverviewChange: vi.fn() };
    const host = globalThis as Record<string, unknown>;
    host.appDetailsStore = detailsStore;
    host.appInfoStore = infoStore;
    const appStore = host.appStore as { m_mapApps?: Map<number, typeof overview> };
    appStore.m_mapApps = new Map([[appId, overview]]);
    unpatchers = [];
    installMetadataPatches(unpatchers);
    detailsStore.GetAppData(appId);
    setPlaytimeOverviewProvider({
      get: (id) => id === appId
        ? { secondsForever: 90, secondsLastTwoWeeks: 30, lastPlayedUnix: 4321, isMerged: false }
        : undefined,
      appIds: () => [appId],
      isMergedPlaytimeEnabled: () => false,
    });

    const values: Record<string, number> = {
      minutes_playtime_forever: 4,
      minutes_playtime_last_two_weeks: 2,
      rt_last_time_locally_played: 1,
      rt_last_time_played: 2,
      rt_last_time_played_or_installed: 3,
    };
    const incoming: Record<string, unknown> = {
      appid: () => appId,
      app_type: () => 1073741824,
      steam_hw_compat_category_packed: () => currentPacked,
      set_steam_hw_compat_category_packed: (value: number) => { currentPacked = value; },
    };
    for (const field of Object.keys(values)) {
      incoming[field] = () => values[field];
      incoming[`set_${field}`] = (value: number) => { values[field] = value; };
    }
    infoStore.OnAppOverviewChange([incoming]);

    expect(currentPacked).not.toBe(0);
    expect(values).toEqual({
      minutes_playtime_forever: 2,
      minutes_playtime_last_two_weeks: 1,
      rt_last_time_locally_played: 4321,
      rt_last_time_played: 4321,
      rt_last_time_played_or_installed: 4321,
    });
    expect(typeof values.minutes_playtime_forever).toBe("number");
    const readsAfterRefresh = readDetailsValue.mock.calls.length;
    detailsStore.GetAppData(appId);
    expect(readDetailsValue).toHaveBeenCalledTimes(readsAfterRefresh);
    expect(details.nPlaytimeForever).toBe(2);
  });

  it("refreshes and restores only provider or snapshot app IDs", () => {
    const appId = 91003;
    class Overview {
      appid = appId;
      app_type = 1073741824;
      minutes_playtime_forever = 20;
      minutes_playtime_last_two_weeks = 5;
      rt_last_time_locally_played = 101;
      rt_last_time_played = 102;
      rt_last_time_played_or_installed = 103;
      BIsShortcut() { return true; }
      BIsModOrShortcut() { return true; }
    }
    const initial = new Overview();
    const unrelated = Object.assign(new Overview(), { appid: appId + 1 });
    const overviews = new Map([[appId, initial], [appId + 1, unrelated]]);
    const entries = vi.spyOn(overviews, "entries");
    const get = vi.spyOn(overviews, "get");
    const host = globalThis as Record<string, unknown>;
    host.appStore = { allApps: [initial, unrelated], m_mapApps: overviews };
    host.appDetailsStore = {};
    host.appInfoStore = {};
    unpatchers = [];
    installMetadataPatches(unpatchers);
    setPlaytimeOverviewProvider({
      get: (id) => id === appId
        ? { secondsForever: 60, secondsLastTwoWeeks: 30, lastPlayedUnix: 1234, isMerged: false }
        : undefined,
      appIds: () => [appId],
      isMergedPlaytimeEnabled: () => false,
    });
    expect(overviews.get(appId)?.minutes_playtime_forever).toBe(1);

    unpatchers.pop()?.();
    expect(overviews.get(appId)?.minutes_playtime_forever).toBe(20);
    expect(entries).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalledWith(appId + 1);
  });

  it("restores observed details when the app map is unavailable at unpatch", () => {
    const appId = 91004;
    class Overview {
      appid = appId;
      app_type = 1073741824;
      minutes_playtime_forever = 20;
      minutes_playtime_last_two_weeks = 5;
      rt_last_time_locally_played = 101;
      rt_last_time_played = 102;
      rt_last_time_played_or_installed = 103;
      BIsShortcut() { return true; }
      BIsModOrShortcut() { return true; }
    }
    const overview = new Overview();
    const details = { nPlaytimeForever: 8 };
    const getAppData = vi.fn((_id: number) => ({ details }));
    const detailsStore: { GetAppData: typeof getAppData } = Object.create({ GetAppData: getAppData });
    const host = globalThis as Record<string, unknown>;
    host.appStore = { allApps: [overview], m_mapApps: new Map([[appId, overview]]) };
    host.appDetailsStore = detailsStore;
    host.appInfoStore = {};
    unpatchers = [];
    installMetadataPatches(unpatchers);
    detailsStore.GetAppData(appId);
    setPlaytimeOverviewProvider({
      get: (id) => id === appId
        ? { secondsForever: 60, secondsLastTwoWeeks: 30, lastPlayedUnix: 1234, isMerged: false }
        : undefined,
      appIds: () => [appId],
      isMergedPlaytimeEnabled: () => false,
    });
    expect(details.nPlaytimeForever).toBe(1);

    const appStore = host.appStore as { m_mapApps?: Map<number, Overview> };
    appStore.m_mapApps = undefined;
    unpatchers.pop()?.();
    expect(details.nPlaytimeForever).toBe(8);
  });

  it("uses manual and Follow Valve choices before the global default and preserves explicit Unknown", () => {
    expect(effectiveCompatibilityCategory(compatibilityMetadata(3, 0) as any, 2)).toBe(0);
    expect(effectiveCompatibilityCategory(compatibilityMetadata(2, "valve") as any, 3)).toBe(2);
    expect(effectiveCompatibilityCategory(compatibilityMetadata(null, "valve") as any, 3)).toBeNull();
    expect(effectiveCompatibilityCategory(compatibilityMetadata(2, null) as any, 3)).toBe(3);
    expect(effectiveCompatibilityCategory(compatibilityMetadata(2, null) as any, null)).toBe(2);
    expect(effectiveCompatibilityCategory(undefined, 1)).toBe(1);
    expect(effectiveCompatibilityCategory(undefined, null)).toBeNull();
  });

  it("defers getter-triggered compatibility map publication until after the render call", async () => {
    const descriptionsAppId = 9401;
    const associationsAppId = 9402;
    const descriptionsOverview = installCompatibilityOverview(descriptionsAppId, 0xa0);
    const associationsOverview = installCompatibilityOverview(associationsAppId, 0xa0);
    const overviews = new Map([
      [descriptionsAppId, descriptionsOverview],
      [associationsAppId, associationsOverview],
    ]);
    const publications: number[] = [];
    Object.assign(overviews, {
      originalSet: (appId: number, overview: object) => {
        publications.push(appId);
        return Map.prototype.set.call(overviews, appId, overview);
      },
    });
    (globalThis as Record<string, unknown>).appStore = {
      allApps: [descriptionsOverview, associationsOverview],
      m_mapApps: overviews,
      GetAppOverviewByAppID: (appId: number) => overviews.get(appId) ?? null,
    };
    setRoute("/library/home");
    metadataCache[String(descriptionsAppId)] = compatibilityMetadata(3, 3);
    metadataCache[String(associationsAppId)] = compatibilityMetadata(3, 3);
    const detailsProto = {
      GetDescriptions: vi.fn((_appId: number) => ({ native: true })),
      GetAssociations: vi.fn((_appId: number) => ({ native: true })),
    };
    const details = Object.create(detailsProto) as typeof detailsProto;
    (globalThis as Record<string, unknown>).appDetailsStore = details;
    unpatchers = [];
    installMetadataPatches(unpatchers);

    details.GetDescriptions(descriptionsAppId);
    expect(descriptionsOverview.steam_hw_compat_category_packed).toBe(0xaf);
    expect(publications).toEqual([]);
    await Promise.resolve();
    expect(publications).toEqual([descriptionsAppId]);
    expect(overviews.get(descriptionsAppId)).not.toBe(descriptionsOverview);
    details.GetDescriptions(descriptionsAppId);
    await Promise.resolve();
    expect(publications).toEqual([descriptionsAppId]);

    details.GetAssociations(associationsAppId);
    expect(associationsOverview.steam_hw_compat_category_packed).toBe(0xaf);
    expect(publications).toEqual([descriptionsAppId]);
    await Promise.resolve();
    expect(publications).toEqual([descriptionsAppId, associationsAppId]);
    expect(overviews.get(associationsAppId)).not.toBe(associationsOverview);
  });

  it("applies a numeric default to exact no-record shortcuts without creating metadata", () => {
    const appId = 8999;
    const overview = installCompatibilityOverview(appId, 0xab);
    metadataState.compatibilityDefault = 3;

    expect(applyCompatibilityDefault()).toBe(true);
    expect(overview.steam_hw_compat_category_packed).toBe(0xaf);
    expect(metadataCache[String(appId)]).toBeUndefined();
  });

  it("loads and applies the global default at startup without opening the QAM", async () => {
    vi.useFakeTimers();
    const appId = 8994;
    const overview = installCompatibilityOverview(appId, 0xa0);
    mocks.getAllMetadata.mockResolvedValue({});
    mocks.getCompatibilityDefault.mockResolvedValue(3);
    (globalThis as Record<string, unknown>).window = globalThis;

    const stop = startMetadataBootstrap();
    await vi.advanceTimersByTimeAsync(0);

    expect(overview.steam_hw_compat_category_packed).toBe(0xaf);
    expect(metadataCache[String(appId)]).toBeUndefined();
    stop();
    await Promise.resolve();
  });

  it("restores the native baseline for a Follow Valve shortcut with no category", () => {
    const appId = 8998;
    const overview = installCompatibilityOverview(appId, 0x9b);
    metadataState.compatibilityDefault = 3;
    metadataCache[String(appId)] = compatibilityMetadata(null, "valve") as any;

    expect(applyMetadata(appId)).toBe(false);
    expect(overview.steam_hw_compat_category_packed).toBe(0x9b);
  });

  it("reapplies all native shortcuts once after a confirmed default change", () => {
    const appId = 8997;
    const overview = installCompatibilityOverview(appId, 0xa0);
    const observed: number[] = [];
    const unsubscribe = subscribeCompatibilityRevision(() => observed.push(overview.steam_hw_compat_category_packed));

    setConfirmedCompatibilityDefault(2);

    expect(overview.steam_hw_compat_category_packed).toBe(0xaa);
    expect(observed).toEqual([0xaa]);
    unsubscribe();
  });

  it("does not let a late initial setting response replace a confirmed save", async () => {
    const appId = 8996;
    const overview = installCompatibilityOverview(appId, 0xa0);
    let resolveLoad!: (value: 0 | 1 | 2 | 3 | null) => void;
    mocks.getCompatibilityDefault.mockReturnValue(new Promise((resolve) => {
      resolveLoad = resolve;
    }));

    const pending = ensureCompatibilityDefault();
    setConfirmedCompatibilityDefault(3);
    resolveLoad(null);
    await pending;

    expect(metadataState.compatibilityDefault).toBe(3);
    expect(overview.steam_hw_compat_category_packed).toBe(0xaf);
  });

  it("does not apply a late global-save acknowledgement after the plugin dismounts", () => {
    const appId = 89961;
    const overview = installCompatibilityOverview(appId, 0xa0);
    const lifecycle = beginCompatibilityLifecycle();

    cancelCompatibilityDefaultLoad();
    setConfirmedCompatibilityDefault(3, lifecycle);

    expect(metadataState.compatibilityDefaultLoaded).toBe(false);
    expect(overview.steam_hw_compat_category_packed).toBe(0xa0);
  });

  it("makes a late default response inert after dismount cleanup begins", async () => {
    const appId = 8995;
    const overview = installCompatibilityOverview(appId, 0xa0);
    let resolveLoad!: (value: 0 | 1 | 2 | 3 | null) => void;
    mocks.getCompatibilityDefault.mockReturnValue(new Promise((resolve) => {
      resolveLoad = resolve;
    }));

    const pending = ensureCompatibilityDefault();
    cancelCompatibilityDefaultLoad();
    resolveLoad(3);
    await pending;

    expect(metadataState.compatibilityDefaultLoaded).toBe(false);
    expect(overview.steam_hw_compat_category_packed).toBe(0xa0);
  });

  it("does not resume bootstrap work after a pending metadata load stops", async () => {
    vi.useFakeTimers();
    const appId = 89951;
    const overview = installCompatibilityOverview(appId, 0xa0);
    let resolveMetadata!: (value: Record<string, any>) => void;
    mocks.getAllMetadata.mockReturnValue(new Promise((resolve) => {
      resolveMetadata = resolve;
    }));
    mocks.getCompatibilityDefault.mockResolvedValue(3);
    (globalThis as Record<string, unknown>).window = globalThis;

    const stop = startMetadataBootstrap();
    stop();
    resolveMetadata({});
    await vi.advanceTimersByTimeAsync(0);

    expect(mocks.getCompatibilityDefault).toHaveBeenCalled();
    expect(metadataState.compatibilityDefaultLoaded).toBe(false);
    expect(metadataCache[String(appId)]).toBeUndefined();
    expect(overview.steam_hw_compat_category_packed).toBe(0xa0);
  });

  it.each([
    [0, 0xa0],
    [1, 0xa5],
    [2, 0xaa],
    [3, 0xaf],
  ] as const)("writes user category %i into the Deck field and preserves native device bits", (category, packed) => {
    const appId = 9000 + category;
    const overview = installCompatibilityOverview(appId, 0xab);
    metadataCache[String(appId)] = compatibilityMetadata(null, category) as any;

    expect(applyMetadata(appId)).toBe(true);
    expect(overview.steam_hw_compat_category_packed).toBe(packed);
    expect(applyMetadata(appId)).toBe(false);
  });

  it("preserves distinct native device categories for manual and global choices", () => {
    const baseline = 0x1c00 | 0x2d2;
    const manualAppId = 90041;
    const manual = installCompatibilityOverview(manualAppId, baseline);
    metadataCache[String(manualAppId)] = compatibilityMetadata(null, 3);
    expect(applyMetadata(manualAppId)).toBe(true);
    expect(manual.steam_hw_compat_category_packed).toBe(0x1c00 | 0x2df);
    expect(manual.steam_hw_compat_category_packed & 0x3f0).toBe(0x2d0);

    const defaultAppId = 90042;
    const inherited = installCompatibilityOverview(defaultAppId, baseline);
    metadataState.compatibilityDefault = 2;
    expect(applyCompatibilityDefault()).toBe(true);
    expect(inherited.steam_hw_compat_category_packed).toBe(0x1c00 | 0x2da);
    expect(inherited.steam_hw_compat_category_packed & 0x3f0).toBe(0x2d0);
  });

  it("leaves an unrated Steam Frame unrated for a manual Verified choice", () => {
    const appId = 90043;
    const overview = installCompatibilityOverview(appId, 0x10);
    metadataCache[String(appId)] = compatibilityMetadata(null, 3);
    expect(applyMetadata(appId)).toBe(true);
    expect(overview.steam_hw_compat_category_packed).toBe(0x1f);
    expect(overview.steam_hw_compat_category_packed & 0x300).toBe(0);
  });

  it("preserves packed bits at and above bit 10", () => {
    const appId = 9004;
    const overview = installCompatibilityOverview(appId, 0x1c00 | 0x2aa);
    metadataCache[String(appId)] = compatibilityMetadata(null, 3) as any;

    expect(applyMetadata(appId)).toBe(true);
    expect(overview.steam_hw_compat_category_packed).toBe(0x1c00 | 0x2af);

    delete metadataCache[String(appId)];
    applyMetadata(appId);
    expect(overview.steam_hw_compat_category_packed).toBe(0x1c00 | 0x2aa);
  });

  it("writes Valve's per-device categories for a Valve-sourced deck category", () => {
    const appId = 9005;
    const overview = installCompatibilityOverview(appId, 0x2a5);
    metadataCache[String(appId)] = {
      ...compatibilityMetadata(3, "valve"),
      steamos_compat_category: 1,
      steam_machine_compat_category: 2,
      steam_frame_compat_category: 1,
    } as any;

    expect(applyMetadata(appId)).toBe(true);
    expect(overview.steam_hw_compat_category_packed).toBe(0x19f);

    delete metadataCache[String(appId)];
    applyMetadata(appId);
    expect(overview.steam_hw_compat_category_packed).toBe(0x2a5);
  });

  it("writes Valve device categories when the Deck category is absent", () => {
    const appId = 90051;
    const overview = installCompatibilityOverview(appId, 0x2a5);
    const metadata: MetadataData = {
      ...compatibilityMetadata(null, "valve"),
      steamos_compat_category: 1,
      steam_machine_compat_category: 3,
      steam_frame_compat_category: 2,
    };
    metadataCache[String(appId)] = metadata;
    expect(hasEffectiveCompatibilityPolicy(metadata)).toBe(true);

    expect(applyMetadata(appId)).toBe(true);
    expect(overview.steam_hw_compat_category_packed).toBe(0x2d5);
    expect(overview.steam_hw_compat_category_packed & 0x0f).toBe(0x05);

    delete metadataCache[String(appId)];
    applyMetadata(appId);
    expect(overview.steam_hw_compat_category_packed).toBe(0x2a5);
  });

  it("falls back to the mapped deck category for a legacy record or an unreadable value", () => {
    const missingAppId = 9006;
    const missing = installCompatibilityOverview(missingAppId, 0);
    metadataCache[String(missingAppId)] = compatibilityMetadata(3, "valve") as any;
    applyMetadata(missingAppId);
    // SteamOS maps Deck Verified to Compatible; Machine and Frame keep native 0.
    expect(missing.steam_hw_compat_category_packed).toBe(0x2f);

    // SteamOS has no Verified value; a stale 3 keeps Steam's native bits, which
    // are Compatible here, and the absent Machine/Frame keys keep native too.
    const staleAppId = 9007;
    const stale = installCompatibilityOverview(staleAppId, 0xa0);
    metadataCache[String(staleAppId)] = {
      ...compatibilityMetadata(3, "valve"),
      steamos_compat_category: 3,
    } as any;
    applyMetadata(staleAppId);
    expect(stale.steam_hw_compat_category_packed).toBe(0xaf);

    const partialAppId = 9008;
    const partial = installCompatibilityOverview(partialAppId, 0x2aa);
    metadataCache[String(partialAppId)] = {
      ...compatibilityMetadata(2, "valve"),
      steamos_compat_category: 1,
    } as any;
    applyMetadata(partialAppId);
    expect(partial.steam_hw_compat_category_packed).toBe(0x29a);
  });

  it("keeps native machine and frame bits for a legacy record", () => {
    // Absent Machine/Frame keys never inherit Deck: Valve can rate them lower.
    const appId = 9017;
    const overview = installCompatibilityOverview(appId, 0x140);
    metadataCache[String(appId)] = compatibilityMetadata(3, "valve") as any;

    expect(applyMetadata(appId)).toBe(true);
    expect(overview.steam_hw_compat_category_packed).toBe(0x16f);
  });

  it("keeps Steam's own bits for a device Valve has no rating for", () => {
    // Wobbly Life: Valve rates Deck, SteamOS and Steam Machine, but the Frame is null.
    const appId = 1211020;
    const overview = installCompatibilityOverview(appId, 0);
    metadataCache[String(appId)] = {
      ...compatibilityMetadata(3, "valve"),
      steamos_compat_category: 2,
      steam_machine_compat_category: 3,
      steam_frame_compat_category: null,
    };

    expect(applyMetadata(appId)).toBe(true);
    expect(overview.steam_hw_compat_category_packed).toBe(0xef);
  });

  it("keeps native SteamOS bits when Valve returns an explicit null", () => {
    const nativeAppId = 9014;
    const native = installCompatibilityOverview(nativeAppId, 0x20);
    metadataCache[String(nativeAppId)] = {
      ...compatibilityMetadata(3, "valve"),
      steamos_compat_category: null,
      steam_machine_compat_category: 3,
      steam_frame_compat_category: 3,
    };
    applyMetadata(nativeAppId);
    expect(native.steam_hw_compat_category_packed).toBe(0x3ef);

    const unknownAppId = 9015;
    const unknown = installCompatibilityOverview(unknownAppId, 0);
    metadataCache[String(unknownAppId)] = {
      ...compatibilityMetadata(3, "valve"),
      steamos_compat_category: null,
      steam_machine_compat_category: 3,
      steam_frame_compat_category: 3,
    };
    applyMetadata(unknownAppId);
    expect(unknown.steam_hw_compat_category_packed).toBe(0x3cf);
  });

  it("uses the stored baseline for an explicit null after a previous write", () => {
    const appId = 9016;
    const overview = installCompatibilityOverview(appId, 0x2a5);
    metadataCache[String(appId)] = compatibilityMetadata(null, 3);
    expect(applyMetadata(appId)).toBe(true);
    expect(overview.steam_hw_compat_category_packed).toBe(0x2af);

    metadataCache[String(appId)] = {
      ...compatibilityMetadata(3, "valve"),
      steamos_compat_category: null,
      steam_machine_compat_category: 3,
      steam_frame_compat_category: null,
    };
    expect(applyMetadata(appId)).toBe(true);
    expect(overview.steam_hw_compat_category_packed).toBe(0x2ef);
  });

  it("applies a user choice to the Deck field only even when Valve data disagrees", () => {
    const appId = 9009;
    const overview = installCompatibilityOverview(appId, 0x2a5);
    metadataCache[String(appId)] = {
      ...compatibilityMetadata(3, 2),
      steamos_compat_category: 3,
      steam_machine_compat_category: 3,
      steam_frame_compat_category: 3,
    } as any;

    expect(applyMetadata(appId)).toBe(true);
    expect(overview.steam_hw_compat_category_packed).toBe(0x2aa);
  });

  it("upgrades an old 4-bit runtime baseline before writing", () => {
    const appId = 9010;
    const overview = installCompatibilityOverview(appId, 0x2a5);
    delete metadataState.compatibilityBaselineBits;
    metadataState.compatibilityBaselines[String(appId)] = 0x05;
    metadataCache[String(appId)] = compatibilityMetadata(null, 3) as any;

    expect(applyMetadata(appId)).toBe(true);
    expect(metadataState.compatibilityBaselineBits).toBe(10);
    expect(overview.steam_hw_compat_category_packed).toBe(0x2af);

    delete metadataCache[String(appId)];
    applyMetadata(appId);
    expect(overview.steam_hw_compat_category_packed).toBe(0x2a5);
  });

  it("upgrades an old 4-bit held value before reconciling Game Info", () => {
    const appId = 9011;
    const overview = installCompatibilityOverview(appId, 0x2a9);
    setRoute(`/library/app/${appId}/tab/GameInfo`);
    delete metadataState.compatibilityBaselineBits;
    metadataState.deferredCompatibilityUpdates.set(appId, { appId, heldPacked: 0x09 });
    metadataState.compatibilityDefault = 2;
    metadataState.compatibilityDefaultLoaded = true;

    expect(applyCompatibilityDefault()).toBe(false);
    expect(metadataState.compatibilityBaselineBits).toBe(10);
    expect(metadataState.deferredCompatibilityUpdates.get(appId)?.heldPacked).toBe(0x2a9);
    expect(overview.steam_hw_compat_category_packed).toBe(0x2a9);

    setRoute("/library/home");
    flushDeferredCompatibilityPublications();
    expect(overview.steam_hw_compat_category_packed).toBe(0x2aa);

    metadataState.compatibilityDefault = null;
    applyMetadata(appId);
    expect(overview.steam_hw_compat_category_packed).toBe(0x2a9);
  });

  it("keeps a legacy baseline whose overview is missing and converts it on the incoming overview", () => {
    const appId = 9012;
    const initial = installCompatibilityOverview(appId, 0x2a3);
    const host = globalThis as Record<string, unknown>;
    const appInfoStore = { OnAppOverviewChange: vi.fn() };
    let liveOverview = initial;
    const appStore = {
      allApps: [initial],
      GetAppOverviewByAppID: (candidate: number) => candidate === appId ? liveOverview : null,
    };
    host.appStore = appStore;
    host.appDetailsStore = {};
    host.appInfoStore = appInfoStore;
    unpatchers = [];
    installMetadataPatches(unpatchers);

    // An in-place reload adopted a 4-bit runtime while no overview was listed.
    appStore.allApps = [];
    delete metadataState.compatibilityBaselineBits;
    metadataState.compatibilityBaselines[String(appId)] = 0x05;
    metadataCache[String(appId)] = compatibilityMetadata(2, null);

    restoreAllCompatibilityBaselines();
    expect(metadataState.compatibilityBaselineBits).toBe(10);
    expect(metadataState.compatibilityBaselines[String(appId)]).toBe(0x05);
    expect(metadataState.compatibilityPendingLegacyBits.has(appId)).toBe(true);

    // Steam later sends the native overview with the injected nibble still set.
    appInfoStore.OnAppOverviewChange([incomingOverview(appId, 0x2a3)]);
    expect(metadataState.compatibilityBaselines[String(appId)]).toBe(0x2a5);
    expect(metadataState.compatibilityPendingLegacyBits.has(appId)).toBe(false);

    liveOverview = { ...initial, steam_hw_compat_category_packed: 0x2aa };
    appStore.allApps = [liveOverview];
    restoreAllCompatibilityBaselines();
    expect(liveOverview.steam_hw_compat_category_packed).toBe(0x2a0 | 0x05);
  });

  it("keeps a legacy held value whose overview is missing and converts it on the incoming overview", () => {
    const appId = 9013;
    const initial = installCompatibilityOverview(appId, 0x2a9);
    const host = globalThis as Record<string, unknown>;
    const appInfoStore = { OnAppOverviewChange: vi.fn() };
    let liveOverview = initial;
    const appStore = {
      allApps: [initial],
      GetAppOverviewByAppID: (candidate: number) => candidate === appId ? liveOverview : null,
    };
    host.appStore = appStore;
    host.appDetailsStore = {};
    host.appInfoStore = appInfoStore;
    unpatchers = [];
    installMetadataPatches(unpatchers);

    appStore.allApps = [];
    delete metadataState.compatibilityBaselineBits;
    metadataState.deferredCompatibilityUpdates.set(appId, { appId, heldPacked: 0x09 });
    metadataCache[String(appId)] = compatibilityMetadata(null, 3);

    restoreAllCompatibilityBaselines();
    expect(metadataState.compatibilityBaselineBits).toBe(10);
    expect(metadataState.deferredCompatibilityUpdates.get(appId)?.heldPacked).toBe(0x09);
    expect(metadataState.compatibilityPendingLegacyBits.has(appId)).toBe(true);

    setRoute(`/library/app/${appId}/tab/GameInfo`);
    appInfoStore.OnAppOverviewChange([incomingOverview(appId, 0x2a9)]);
    expect(metadataState.deferredCompatibilityUpdates.get(appId)?.heldPacked).toBe(0x2a9);
    expect(metadataState.compatibilityPendingLegacyBits.has(appId)).toBe(false);

    liveOverview = { ...initial, steam_hw_compat_category_packed: 0x2a9 };
    appStore.allApps = [liveOverview];
    setRoute("/library/home");
    flushDeferredCompatibilityPublications();
    expect(liveOverview.steam_hw_compat_category_packed).toBe(0x2af);

    restoreAllCompatibilityBaselines();
    expect(liveOverview.steam_hw_compat_category_packed).toBe(0x2a0 | 0x09);
  });

  it("restores the original packed value after metadata removal", () => {
    const appId = 9100;
    const overview = installCompatibilityOverview(appId, 0x9b);
    metadataCache[String(appId)] = compatibilityMetadata(3, null) as any;
    applyMetadata(appId);

    delete metadataCache[String(appId)];
    applyMetadata(appId);

    expect(overview.steam_hw_compat_category_packed).toBe(0x9b);
  });

  it("takes back store categories the user unchecks or whose record is removed", () => {
    const appId = 9105;
    const overview: any = installCompatibilityOverview(appId, 0x9b);
    overview.m_setStoreCategories = new Set<number>([22]);
    metadataCache[String(appId)] = { ...compatibilityMetadata(null, null), store_categories: [1, 2, 22] };
    applyMetadata(appId);
    expect([...overview.m_setStoreCategories].sort((a, b) => a - b)).toEqual([1, 2, 22]);

    metadataCache[String(appId)] = { ...compatibilityMetadata(null, null), store_categories: [2] };
    applyMetadata(appId);
    expect([...overview.m_setStoreCategories].sort((a, b) => a - b)).toEqual([2, 22]);

    delete metadataCache[String(appId)];
    applyMetadata(appId);
    // Steam's own category stays; only the plugin-added ones go.
    expect([...overview.m_setStoreCategories]).toEqual([22]);
  });

  it("recomputes inheritance instead of restoring baseline when metadata removal leaves a global default", () => {
    const appId = 9101;
    const overview = installCompatibilityOverview(appId, 0x9b);
    metadataCache[String(appId)] = compatibilityMetadata(2, 3) as any;
    applyMetadata(appId);
    metadataState.compatibilityDefault = 1;

    delete metadataCache[String(appId)];
    applyMetadata(appId);

    expect(overview.steam_hw_compat_category_packed).toBe(0x95);
  });

  it("removes a prior positive category when the confirmed default is explicit Unknown", () => {
    const appId = 9102;
    const overview = installCompatibilityOverview(appId, 0xa0);
    setConfirmedCompatibilityDefault(3);
    expect(overview.steam_hw_compat_category_packed).toBe(0xaf);

    setConfirmedCompatibilityDefault(0);
    expect(overview.steam_hw_compat_category_packed).toBe(0xa0);
  });

  it("publishes scope-only changes with real entry replacements", () => {
    const steamAppId = 9111;
    const noSteamAppId = 9112;
    const bareAppId = 9113;
    class NativeOverview {
      appid = 0;
      app_type = 1073741824;
      steam_hw_compat_category_packed = 0;
      BIsShortcut() { return true; }
      BIsModOrShortcut() { return true; }
    }
    const steamMatched = Object.assign(new NativeOverview(), {
      appid: steamAppId, steam_hw_compat_category_packed: 0xa0,
    });
    const noSteam = Object.assign(new NativeOverview(), {
      appid: noSteamAppId, steam_hw_compat_category_packed: 0xb9,
    });
    const bare = Object.assign(new NativeOverview(), {
      appid: bareAppId, steam_hw_compat_category_packed: 0xb9,
    });
    const overviews = new Map([[steamAppId, steamMatched], [noSteamAppId, noSteam], [bareAppId, bare]]);
    const host = globalThis as Record<string, unknown>;
    host.appStore = {
      get allApps() { return Array.from(overviews.values()); },
      m_mapApps: overviews,
      GetAppOverviewByAppID: (candidate: number) => overviews.get(candidate) ?? null,
    };
    host.appDetailsStore = {};
    metadataCache[String(steamAppId)] = compatibilityMetadata(2, null, 55150);
    metadataCache[String(noSteamAppId)] = compatibilityMetadata(1, null);
    setConfirmedCompatibilityDefault(3);
    const defaultBare = overviews.get(bareAppId);
    const defaultSteam = overviews.get(steamAppId);
    const defaultNoSteam = overviews.get(noSteamAppId);
    expect(defaultBare?.steam_hw_compat_category_packed).toBe(0xbf);
    expect(defaultSteam?.steam_hw_compat_category_packed).toBe(0xaf);
    expect(defaultNoSteam?.steam_hw_compat_category_packed).toBe(0xbf);

    setConfirmedCompatibilityDefaultScope("steam");
    const restoredBare = overviews.get(bareAppId);
    expect(restoredBare).not.toBe(defaultBare);
    expect(restoredBare?.steam_hw_compat_category_packed).toBe(0xb9);
    expect(overviews.get(steamAppId)).toBe(defaultSteam);
    expect(overviews.get(noSteamAppId)).not.toBe(defaultNoSteam);
    expect(overviews.get(noSteamAppId)?.steam_hw_compat_category_packed).toBe(0x95);

    setConfirmedCompatibilityDefaultScope("no-steam");
    expect(overviews.get(steamAppId)).not.toBe(defaultSteam);
    expect(overviews.get(steamAppId)?.steam_hw_compat_category_packed).toBe(0xaa);
    expect(overviews.get(noSteamAppId)?.steam_hw_compat_category_packed).toBe(0xbf);
    expect(overviews.get(bareAppId)).toBe(restoredBare);
    setConfirmedCompatibilityDefaultScope("metadata");
    expect(overviews.get(steamAppId)?.steam_hw_compat_category_packed).toBe(0xaf);
    expect(overviews.get(noSteamAppId)?.steam_hw_compat_category_packed).toBe(0xbf);
    expect(overviews.get(bareAppId)?.steam_hw_compat_category_packed).toBe(0xb9);
    setConfirmedCompatibilityDefaultScope("all");
    expect(overviews.get(bareAppId)?.steam_hw_compat_category_packed).toBe(0xbf);
    expect(metadataCache[String(bareAppId)]).toBeUndefined();
  });

  it("partitions records by Steam ID and keeps overrides ahead of every scope", () => {
    const steamRecord = compatibilityMetadata(2, null, "55150");
    const ignSteamRecord = { ...compatibilityMetadata(1, null, 480), source: "IGN" };
    const providerOnlyRecord = { ...compatibilityMetadata(2, null), source: "IGN" };
    const manualRecord = compatibilityMetadata(1, null);
    for (const metadata of [steamRecord, ignSteamRecord]) {
      expect(effectiveCompatibilityCategory(metadata, 3, "steam")).toBe(3);
      expect(effectiveCompatibilityCategory(metadata, 3, "no-steam")).toBe(metadata.deck_compat_category);
    }
    for (const metadata of [providerOnlyRecord, manualRecord]) {
      expect(effectiveCompatibilityCategory(metadata, 3, "steam")).toBe(metadata.deck_compat_category);
      expect(effectiveCompatibilityCategory(metadata, 3, "no-steam")).toBe(3);
    }
    expect(effectiveCompatibilityCategory(steamRecord, 3, "metadata")).toBe(3);
    expect(effectiveCompatibilityCategory(providerOnlyRecord, 3, "metadata")).toBe(3);
    expect(effectiveCompatibilityCategory(undefined, 3, "metadata")).toBeNull();
    expect(effectiveCompatibilityCategory(undefined, 3, "all")).toBe(3);
    expect(effectiveCompatibilityCategory(compatibilityMetadata(3, 0), 2, "steam")).toBe(0);
    expect(effectiveCompatibilityCategory(compatibilityMetadata(2, "valve"), 3, "no-steam")).toBe(2);
    expect(effectiveCompatibilityCategory(compatibilityMetadata(2, null, 55150), 3, "no-steam")).toBe(2);
  });

  it("returns a shortcut to its native baseline when metadata becomes excluded", () => {
    const appId = 9114;
    const overview = installCompatibilityOverview(appId, 0x90);
    metadataCache[String(appId)] = compatibilityMetadata(null, null, 55150);
    metadataState.compatibilityDefaultScope = "steam";
    setConfirmedCompatibilityDefault(1);
    expect(overview.steam_hw_compat_category_packed).toBe(0x95);

    metadataCache[String(appId)] = compatibilityMetadata(null, null);
    applyMetadata(appId);

    expect(overview.steam_hw_compat_category_packed).toBe(0x90);
  });

  it("holds the active Game Info value when the scope changes and applies it after the exit", () => {
    const appId = 9115;
    const overview = installCompatibilityOverview(appId, 0xa0);
    setRoute("/library/home");
    setConfirmedCompatibilityDefault(3);
    expect(overview.steam_hw_compat_category_packed).toBe(0xaf);

    setRoute(`/library/app/${appId}/tab/GameInfo`);
    setConfirmedCompatibilityDefaultScope("steam");
    expect(overview.steam_hw_compat_category_packed).toBe(0xaf);

    setRoute("/library/home");
    flushDeferredCompatibilityPublications();

    expect(overview.steam_hw_compat_category_packed).toBe(0xa0);
  });

  it("loads the scope with the default before either applies", async () => {
    const appId = 9116;
    const overview = installCompatibilityOverview(appId, 0xa0);
    let resolveScope: (value: "steam" | "no-steam" | "metadata" | "all") => void = () => undefined;
    mocks.getCompatibilityDefault.mockResolvedValue(3);
    mocks.getCompatibilityDefaultScope.mockReturnValue(
      new Promise<"steam" | "no-steam" | "metadata" | "all">((resolve) => { resolveScope = resolve; })
    );

    const pending = ensureCompatibilityDefault();
    await Promise.resolve();
    expect(metadataState.compatibilityDefaultLoaded).toBe(false);
    expect(overview.steam_hw_compat_category_packed).toBe(0xa0);

    resolveScope("steam");
    await pending;

    expect(metadataState.compatibilityDefaultLoaded).toBe(true);
    expect(metadataState.compatibilityDefaultScope).toBe("steam");
    expect(overview.steam_hw_compat_category_packed).toBe(0xa0);
  });

  it("rejects an invalid scope response without publishing a half-loaded default", async () => {
    const appId = 9117;
    const overview = installCompatibilityOverview(appId, 0xa0);
    mocks.getCompatibilityDefault.mockResolvedValue(3);
    mocks.getCompatibilityDefaultScope.mockResolvedValue("invalid");

    await expect(ensureCompatibilityDefault()).rejects.toThrow("invalid compatibility default scope response");

    expect(metadataState.compatibilityDefaultLoaded).toBe(false);
    expect(metadataState.compatibilityDefault).toBeNull();
    expect(overview.steam_hw_compat_category_packed).toBe(0xa0);
  });

  it("restores Steam's own bits for Valve, fixed and inherited shortcuts when status visibility turns off", () => {
    const valveAppId = 9201;
    const fixedAppId = 9202;
    const inheritedAppId = 9203;
    const makeOverview = (appId: number, packed: number) => ({
      appid: appId,
      app_type: 1073741824,
      BIsShortcut: () => true,
      BIsModOrShortcut: () => true,
      steam_hw_compat_category_packed: packed,
    });
    const valve = makeOverview(valveAppId, 0x1ca2);
    const fixed = makeOverview(fixedAppId, 0x1c90);
    const inherited = makeOverview(inheritedAppId, 0x1c81);
    const overviewsMap = new Map([[valveAppId, valve], [fixedAppId, fixed], [inheritedAppId, inherited]]);
    const host = globalThis as Record<string, unknown>;
    host.appStore = {
      allApps: [valve, fixed, inherited],
      GetAppOverviewByAppID: (candidate: number) => overviewsMap.get(candidate) ?? null,
    };
    host.appDetailsStore = {};
    metadataCache[String(valveAppId)] = compatibilityMetadata(2, "valve", 55150);
    metadataCache[String(fixedAppId)] = compatibilityMetadata(null, 3);
    metadataState.compatibilityDefault = 2;
    metadataState.compatibilityDefaultLoaded = true;

    applyCompatibilityDefault();
    expect(valve.steam_hw_compat_category_packed).toBe(0x1caa);
    expect(fixed.steam_hw_compat_category_packed).toBe(0x1c9f);
    expect(inherited.steam_hw_compat_category_packed).toBe(0x1c8a);

    setConfirmedCompatibilityStatusShown(false);

    expect(valve.steam_hw_compat_category_packed).toBe(0x1ca2);
    expect(fixed.steam_hw_compat_category_packed).toBe(0x1c90);
    expect(inherited.steam_hw_compat_category_packed).toBe(0x1c81);
  });

  it("reapplies the same Valve, fixed and inherited choices when status visibility turns on again", () => {
    const valveAppId = 9211;
    const fixedAppId = 9212;
    const inheritedAppId = 9213;
    const makeOverview = (appId: number, packed: number) => ({
      appid: appId,
      app_type: 1073741824,
      BIsShortcut: () => true,
      BIsModOrShortcut: () => true,
      steam_hw_compat_category_packed: packed,
    });
    const valve = makeOverview(valveAppId, 0x1ca2);
    const fixed = makeOverview(fixedAppId, 0x1c90);
    const inherited = makeOverview(inheritedAppId, 0x1c81);
    const overviewsMap = new Map([[valveAppId, valve], [fixedAppId, fixed], [inheritedAppId, inherited]]);
    const host = globalThis as Record<string, unknown>;
    host.appStore = {
      allApps: [valve, fixed, inherited],
      GetAppOverviewByAppID: (candidate: number) => overviewsMap.get(candidate) ?? null,
    };
    host.appDetailsStore = {};
    metadataCache[String(valveAppId)] = compatibilityMetadata(2, "valve", 55150);
    metadataCache[String(fixedAppId)] = compatibilityMetadata(null, 3);
    metadataState.compatibilityDefault = 2;
    metadataState.compatibilityDefaultLoaded = true;

    applyCompatibilityDefault();
    setConfirmedCompatibilityStatusShown(false);
    setConfirmedCompatibilityStatusShown(true);

    expect(valve.steam_hw_compat_category_packed).toBe(0x1caa);
    expect(fixed.steam_hw_compat_category_packed).toBe(0x1c9f);
    expect(inherited.steam_hw_compat_category_packed).toBe(0x1c8a);
  });

  it("never writes compatibility bits while the saved status visibility loads off after metadata", async () => {
    const appId = 9220;
    let packed = 0x1ca2;
    const writes: number[] = [];
    const overview = {
      appid: appId,
      app_type: 1073741824,
      BIsShortcut: () => true,
      BIsModOrShortcut: () => true,
      get steam_hw_compat_category_packed() { return packed; },
      set steam_hw_compat_category_packed(value: number) {
        writes.push(value);
        packed = value;
      },
    };
    const host = globalThis as Record<string, unknown>;
    host.appStore = {
      allApps: [overview],
      GetAppOverviewByAppID: (candidate: number) => candidate === appId ? overview : null,
    };
    host.appDetailsStore = {};
    mocks.getAllMetadata.mockResolvedValue({ [appId]: compatibilityMetadata(null, 3) });
    const status = Promise.withResolvers<boolean>();
    mocks.getCompatibilityStatusShown.mockReturnValue(status.promise);

    const pending = refreshMetadataCache();
    await Promise.resolve();
    expect(writes).toEqual([]);
    expect(packed).toBe(0x1ca2);

    status.resolve(false);
    await pending;

    expect(writes).toEqual([]);
    expect(packed).toBe(0x1ca2);
    expect(metadataCache[String(appId)]?.deck_compat_override).toBe(3);
  });

  it("keeps a saved hidden status across a new lifecycle until the next load confirms it", () => {
    setConfirmedCompatibilityStatusShown(false);

    beginCompatibilityLifecycle();

    expect(metadataState.compatibilityStatusShown).toBe(false);
  });

  it("applies metadata when the status visibility load fails", async () => {
    const appId = 9222;
    const overview = installCompatibilityOverview(appId, 0xa0);
    mocks.getAllMetadata.mockResolvedValue({ [appId]: compatibilityMetadata(2, null) });
    mocks.getCompatibilityStatusShown.mockRejectedValue(new Error("settings unavailable"));

    await refreshMetadataCache();

    expect(overview.steam_hw_compat_category_packed).toBe(0xaa);
  });

  it("leaves Steam's incoming overview bits alone when status visibility is off", async () => {
    const appId = 9221;
    const overview = installCompatibilityOverview(appId, 0x1ca2);
    metadataCache[String(appId)] = compatibilityMetadata(null, 3);
    const infoStore = { OnAppOverviewChange: vi.fn() };
    const host = globalThis as Record<string, unknown>;
    host.appInfoStore = infoStore;
    unpatchers = [];
    installMetadataPatches(unpatchers);
    mocks.getCompatibilityDefault.mockResolvedValue(3);
    mocks.getCompatibilityStatusShown.mockResolvedValue(false);

    await ensureCompatibilityDefault();
    const incoming = incomingOverview(appId, 0x1ca2);
    infoStore.OnAppOverviewChange([incoming]);

    expect(incoming.steam_hw_compat_category_packed()).toBe(0x1ca2);
    expect(overview.steam_hw_compat_category_packed).toBe(0x1ca2);
  });

  it("holds the active Game Info value when status visibility turns off and restores it after the exit", () => {
    const appId = 9231;
    const overview = installCompatibilityOverview(appId, 0xa0);
    setRoute("/library/home");
    setConfirmedCompatibilityDefault(3);
    expect(overview.steam_hw_compat_category_packed).toBe(0xaf);

    setRoute(`/library/app/${appId}/tab/GameInfo`);
    setConfirmedCompatibilityStatusShown(false);
    expect(overview.steam_hw_compat_category_packed).toBe(0xaf);

    setRoute("/library/home");
    flushDeferredCompatibilityPublications();

    expect(overview.steam_hw_compat_category_packed).toBe(0xa0);
  });

  it("recomputes scoped eligibility when a metadata refresh removes a Steam ID", async () => {
    const appId = 9118;
    const overview = installCompatibilityOverview(appId, 0xa0);
    metadataState.compatibilityDefaultScope = "steam";
    metadataState.compatibilityDefault = 3;
    metadataCache[String(appId)] = compatibilityMetadata(2, null, 55150);
    applyMetadata(appId);
    expect(overview.steam_hw_compat_category_packed).toBe(0xaf);
    mocks.getAllMetadata.mockResolvedValue({ [appId]: compatibilityMetadata(2, null) });

    await refreshMetadataCache();

    expect(overview.steam_hw_compat_category_packed).toBe(0xaa);
  });

  it("restores the captured native value after a reloaded editor clears a Steam ID", () => {
    const appId = 9121;
    const unrelatedAppId = 9122;
    const overview = installCompatibilityOverview(appId, 0x80);
    const unrelated = {
      appid: unrelatedAppId,
      app_type: 1073741824,
      BIsShortcut: () => true,
      BIsModOrShortcut: () => true,
      steam_hw_compat_category_packed: 0x91,
    };
    (globalThis as Record<string, unknown>).appStore = {
      allApps: [overview, unrelated],
      GetAppOverviewByAppID: (candidate: number) =>
        candidate === appId ? overview : candidate === unrelatedAppId ? unrelated : null,
    };
    (globalThis as Record<string, unknown>).appDetailsStore = {};
    const record = {
      ...compatibilityMetadata(null, null),
      title: "User title",
      source: "Steam",
      steam_appid: null,
    } as any;
    metadataCache[String(appId)] = record;
    metadataState.compatibilityDefault = 3;
    metadataState.compatibilityDefaultLoaded = true;
    metadataState.compatibilityDefaultScope = "no-steam";

    // The editor is entered after the reload. A no-ID record first inherits
    // the default, then its Steam match and scope change. Clearing that match
    // must resolve from the acknowledged record, not its former Steam data.
    expect(applyMetadata(appId)).toBe(true);
    expect(overview.steam_hw_compat_category_packed).toBe(0x8f);
    record.steam_appid = 15100;
    record.deck_compat_category = 2;
    expect(applyMetadata(appId)).toBe(true);
    expect(overview.steam_hw_compat_category_packed).toBe(0xaa);
    setConfirmedCompatibilityDefaultScope("steam");
    expect(overview.steam_hw_compat_category_packed).toBe(0x8f);

    retainCompatibilityBaselinesForReload();
    cancelCompatibilityDefaultLoad();
    beginCompatibilityLifecycle();
    metadataState.compatibilityDefault = 3;
    metadataState.compatibilityDefaultLoaded = true;
    metadataState.compatibilityDefaultScope = "steam";
    record.steam_appid = null;
    record.deck_compat_category = null;

    expect(applyMetadata(appId)).toBe(true);
    expect(overview.steam_hw_compat_category_packed).toBe(0x80);
    expect(unrelated.steam_hw_compat_category_packed).toBe(0x91);
    expect(record).toEqual(expect.objectContaining({
      title: "User title",
      source: "Steam",
      steam_appid: null,
      deck_compat_category: null,
    }));

    setConfirmedCompatibilityDefaultScope("no-steam");
    expect(overview.steam_hw_compat_category_packed).toBe(0x8f);
    setConfirmedCompatibilityDefaultScope("steam");
    expect(overview.steam_hw_compat_category_packed).toBe(0x80);
  });

  it("restores compatibility when a backend cache refresh removes the record", async () => {
    const appId = 9200;
    const overview = installCompatibilityOverview(appId, 0x4d);
    metadataCache[String(appId)] = compatibilityMetadata(1, null) as any;
    applyMetadata(appId);
    mocks.getAllMetadata.mockResolvedValue({});

    await refreshMetadataCache();

    expect(overview.steam_hw_compat_category_packed).toBe(0x4d);
  });

  it("publishes a revision when Follow Valve availability changes without a packed write", async () => {
    const appId = 9201;
    const overview = installCompatibilityOverview(appId, 0x2aa);
    metadataState.metadataLoaded = true;
    metadataState.compatibilityDefaultLoaded = true;
    metadataCache[String(appId)] = compatibilityMetadata(null, "valve") as any;
    mocks.getAllMetadata.mockResolvedValue({
      [appId]: compatibilityMetadata(2, "valve"),
    });
    const revisions: number[] = [];
    const unsubscribe = subscribeCompatibilityRevision(() => revisions.push(compatibilityRevisionSnapshot()));

    await refreshMetadataCache();

    expect(overview.steam_hw_compat_category_packed).toBe(0x2aa);
    expect(revisions).toEqual([1]);
    unsubscribe();
  });

  it("publishes a revision when a device-only Valve rating becomes available", async () => {
    const appId = 9202;
    const overview = installCompatibilityOverview(appId, 0xc0);
    metadataState.metadataLoaded = true;
    metadataState.compatibilityDefaultLoaded = true;
    metadataCache[String(appId)] = compatibilityMetadata(null, "valve") as any;
    mocks.getAllMetadata.mockResolvedValue({
      [appId]: {
        ...compatibilityMetadata(null, "valve"),
        steam_machine_compat_category: 3,
      },
    });
    const revisions: number[] = [];
    const unsubscribe = subscribeCompatibilityRevision(() => revisions.push(compatibilityRevisionSnapshot()));

    await refreshMetadataCache();

    expect(overview.steam_hw_compat_category_packed).toBe(0xc0);
    expect(revisions).toEqual([1]);
    unsubscribe();
  });

  it("keeps global-only baselines out of an empty metadata refresh batch", async () => {
    const overviews = Array.from({ length: 5_000 }, (_, index) => ({
      appid: 93000 + index,
      app_type: 1073741824,
      BIsShortcut: () => true,
      BIsModOrShortcut: () => true,
      steam_hw_compat_category_packed: 0xa0,
    }));
    let allAppsReads = 0;
    const host = globalThis as Record<string, unknown>;
    host.appStore = {
      get allApps() {
        allAppsReads += 1;
        return overviews;
      },
      GetAppOverviewByAppID: (appId: number) => overviews.find((overview) => overview.appid === appId),
    };
    host.appDetailsStore = {};
    metadataState.compatibilityDefault = 3;
    metadataState.compatibilityDefaultLoaded = true;
    applyCompatibilityDefault();
    allAppsReads = 0;
    mocks.getAllMetadata.mockResolvedValue({});

    await refreshMetadataCache();

    expect(allAppsReads).toBeLessThanOrEqual(1);
  });

  it("retries a failed baseline restoration on a later empty refresh", async () => {
    const appId = 93001;
    const overview = installCompatibilityOverview(appId, 0x9b);
    let packed = 0x9b;
    let writable = true;
    Object.defineProperty(overview, "steam_hw_compat_category_packed", {
      configurable: true,
      get: () => packed,
      set: (value: number) => {
        if (!writable) throw new Error("overview is temporarily read-only");
        packed = value;
      },
    });
    metadataCache[String(appId)] = compatibilityMetadata(3, null) as any;
    applyMetadata(appId);
    expect(packed).toBe(0xaf);

    writable = false;
    mocks.getAllMetadata.mockResolvedValue({});
    await refreshMetadataCache();
    expect(packed).toBe(0xaf);

    writable = true;
    await refreshMetadataCache();
    expect(packed).toBe(0x9b);
  });

  it("does not mutate after dismount when a per-app metadata fetch completes", async () => {
    const appId = 93002;
    installCompatibilityOverview(appId, 0xa0);
    metadataState.metadataLoaded = true;
    beginCompatibilityLifecycle();
    let resolveFetch!: (metadata: Record<string, any> | null) => void;
    mocks.autoFetchMetadata.mockReturnValue(new Promise((resolve) => {
      resolveFetch = resolve;
    }));

    const pending = tryFetchMetadataForApp(appId);
    await Promise.resolve();
    cancelCompatibilityDefaultLoad();
    resolveFetch(compatibilityMetadata(2, null));
    await pending;

    expect(metadataCache[String(appId)]).toBeUndefined();

    beginCompatibilityLifecycle();
    mocks.autoFetchMetadata.mockResolvedValue(compatibilityMetadata(2, null));
    await tryFetchMetadataForApp(appId);
    expect(metadataCache[String(appId)]).toEqual(compatibilityMetadata(2, null));
  });

  it("keeps the current metadata-cache request owned after an older reload request settles", async () => {
    let resolveFirst!: (value: Record<string, MetadataData>) => void;
    let resolveSecond!: (value: Record<string, MetadataData>) => void;
    mocks.getAllMetadata
      .mockReturnValueOnce(new Promise((resolve) => { resolveFirst = resolve; }))
      .mockReturnValueOnce(new Promise((resolve) => { resolveSecond = resolve; }));

    const first = ensureMetadataCache();
    await Promise.resolve();
    beginCompatibilityLifecycle();
    const second = ensureMetadataCache();
    await Promise.resolve();
    const currentRequest = metadataState.metadataLoadPromise;

    resolveFirst({});
    await first;

    expect(metadataState.metadataLoadPromise).toBe(currentRequest);
    const third = ensureMetadataCache();
    await Promise.resolve();
    expect(mocks.getAllMetadata).toHaveBeenCalledTimes(2);

    resolveSecond({});
    await Promise.all([second, third]);
    expect(metadataState.metadataLoadPromise).toBeNull();
  });

  it("keeps the current per-app metadata guard after an older reload fetch settles", async () => {
    const appId = 93004;
    installCompatibilityOverview(appId, 0xa0);
    metadataState.metadataLoaded = true;
    let resolveFirst!: (value: Record<string, any> | null) => void;
    let resolveSecond!: (value: Record<string, any> | null) => void;
    mocks.autoFetchMetadata
      .mockReturnValueOnce(new Promise((resolve) => { resolveFirst = resolve; }))
      .mockReturnValueOnce(new Promise((resolve) => { resolveSecond = resolve; }));

    beginCompatibilityLifecycle();
    const first = tryFetchMetadataForApp(appId);
    await Promise.resolve();
    beginCompatibilityLifecycle();
    const second = tryFetchMetadataForApp(appId);
    await Promise.resolve();

    resolveFirst(null);
    await first;

    expect(metadataState.loadingMetadata.has(appId)).toBe(true);
    const third = tryFetchMetadataForApp(appId);
    await Promise.resolve();
    expect(mocks.autoFetchMetadata).toHaveBeenCalledTimes(2);

    resolveSecond(null);
    await Promise.all([second, third]);
    expect(metadataState.loadingMetadata.has(appId)).toBe(false);
  });

  it("keeps the current per-app screenshot guard after an older reload fetch settles", async () => {
    const appId = 93005;
    installCompatibilityOverview(appId, 0xa0);
    metadataState.metadataLoaded = true;
    const existing = {
      ...compatibilityMetadata(null, null),
      source: "IGN",
      source_url: "https://example.invalid/game",
      screenshots: [],
    } as any;
    metadataCache[String(appId)] = existing;
    let resolveFirst!: (value: Record<string, any> | null) => void;
    let resolveSecond!: (value: Record<string, any> | null) => void;
    mocks.fetchMetadata
      .mockReturnValueOnce(new Promise((resolve) => { resolveFirst = resolve; }))
      .mockReturnValueOnce(new Promise((resolve) => { resolveSecond = resolve; }));
    // Each call snapshots the full record before its fetch starts.
    const settle = async () => { for (let tick = 0; tick < 5; tick += 1) await Promise.resolve(); };

    beginCompatibilityLifecycle();
    const first = tryEnrichScreenshotsForApp(appId);
    await settle();
    beginCompatibilityLifecycle();
    const second = tryEnrichScreenshotsForApp(appId);
    await settle();

    resolveFirst(null);
    await first;

    expect(metadataState.loadingScreenshots.has(appId)).toBe(true);
    const third = tryEnrichScreenshotsForApp(appId);
    await settle();
    expect(mocks.fetchMetadata).toHaveBeenCalledTimes(2);

    const saved = { ...existing, screenshots: [{ url: "https://example.invalid/shot.png" }] };
    mocks.saveMetadata.mockResolvedValue(saved);
    resolveSecond({ screenshots: saved.screenshots });
    await Promise.all([second, third]);
    expect(metadataState.loadingScreenshots.has(appId)).toBe(false);
  });

  it("does not start a late screenshot save after dismount", async () => {
    const appId = 93003;
    installCompatibilityOverview(appId, 0xa0);
    metadataState.metadataLoaded = true;
    const existing = {
      ...compatibilityMetadata(null, null),
      source: "IGN",
      source_url: "https://example.invalid/game",
      screenshots: [],
    } as any;
    metadataCache[String(appId)] = existing;
    beginCompatibilityLifecycle();
    let resolveFetch!: (metadata: Record<string, any> | null) => void;
    mocks.fetchMetadata.mockReturnValue(new Promise((resolve) => {
      resolveFetch = resolve;
    }));

    const pending = tryEnrichScreenshotsForApp(appId);
    await Promise.resolve();
    cancelCompatibilityDefaultLoad();
    resolveFetch({ screenshots: [{ url: "https://example.invalid/shot.png" }] });
    await pending;

    expect(mocks.saveMetadata).not.toHaveBeenCalled();
    expect(metadataCache[String(appId)]).toBe(existing);

    beginCompatibilityLifecycle();
    const saved = { ...existing, screenshots: [{ url: "https://example.invalid/shot.png" }] };
    mocks.fetchMetadata.mockResolvedValue({ screenshots: saved.screenshots });
    mocks.saveMetadata.mockResolvedValue(saved);
    await tryEnrichScreenshotsForApp(appId);
    expect(mocks.saveMetadata).toHaveBeenCalledWith(appId, expect.objectContaining({ screenshots: saved.screenshots }), existing);
    expect(metadataCache[String(appId)]).toBe(saved);
  });

  it("saves screenshots over the full record when the cache holds an all-records summary", async () => {
    const appId = 93006;
    installCompatibilityOverview(appId, 0xa0);
    metadataState.metadataLoaded = true;
    const full = {
      ...activityMetadata("Kept news", "52345678901234567"),
      source: "IGN",
      source_url: "https://example.invalid/game",
      screenshots: [],
    } as any;
    const { steam_news: _news, ...summary } = full;
    metadataCache[String(appId)] = summary;
    beginCompatibilityLifecycle();
    const shots = [{ url: "https://example.invalid/shot.png" }];
    mocks.fetchMetadata.mockResolvedValue({ screenshots: shots });
    mocks.getMetadata.mockResolvedValue(full);
    mocks.saveMetadata.mockImplementation(async (_appId, value) => value);
    await tryEnrichScreenshotsForApp(appId);
    // The news survives the save, and the guard compares against the full stored record.
    expect(mocks.saveMetadata).toHaveBeenCalledWith(appId, { ...full, screenshots: shots }, full);
    expect(metadataCache[String(appId)]?.steam_news?.[0]?.title).toBe("Kept news");
  });

  it("compares a screenshot save with the full record read before the fetch", async () => {
    const appId = 93007;
    installCompatibilityOverview(appId, 0xa0);
    metadataState.metadataLoaded = true;
    const before = {
      ...activityMetadata("Old game news", "62345678901234567"),
      source: "IGN",
      source_url: "https://example.invalid/old-game",
      screenshots: [],
    } as any;
    const { steam_news: _news, ...summary } = before;
    metadataCache[String(appId)] = summary;
    beginCompatibilityLifecycle();
    mocks.getMetadata.mockResolvedValue(before);
    // A scan re-matches the game on the backend while the old game's screenshots load.
    mocks.fetchMetadata.mockImplementation(async () => {
      mocks.getMetadata.mockResolvedValue({ ...before, source_url: "https://example.invalid/new-game" });
      return { screenshots: [{ url: "https://example.invalid/old-shot.png" }] };
    });
    mocks.saveMetadata.mockResolvedValue(null);
    await tryEnrichScreenshotsForApp(appId);
    expect(mocks.fetchMetadata).toHaveBeenCalledWith("https://example.invalid/old-game");
    expect(mocks.saveMetadata).toHaveBeenCalledWith(appId, expect.anything(), before);
  });

  /** Backend stand-in: the guarded save commits only while `expected` equals the stored record. */
  const storedRecord = (initial: any) => {
    const backend = { stored: initial };
    mocks.getMetadata.mockImplementation(async () => backend.stored);
    mocks.saveMetadata.mockImplementation(async (_appId, value, expected) => {
      if (JSON.stringify(expected) !== JSON.stringify(backend.stored)) return null;
      backend.stored = value;
      return value;
    });
    return backend;
  };

  it("keeps newer Activity news when a Steam-matched game's record changes during the request", async () => {
    const appId = 93004;
    installCompatibilityOverview(appId, 0xa0);
    metadataState.metadataLoaded = true;
    const existing = {
      ...activityMetadata("Old news", "82345678901234567"),
      source: "IGN",
      source_url: "https://example.invalid/game",
      steam_appid: 55150,
      steam_news_enriched_at: 1,
      screenshots: [],
    } as any;
    metadataCache[String(appId)] = existing;
    const backend = storedRecord(existing);
    beginCompatibilityLifecycle();
    let resolveFetch!: (metadata: Record<string, any> | null) => void;
    mocks.fetchMetadata.mockReturnValue(new Promise((resolve) => {
      resolveFetch = resolve;
    }));
    const pending = tryEnrichScreenshotsForApp(appId);
    await Promise.resolve();
    // The route's Activity refresh stores newer news with a new timestamp and caches it.
    const newer = { ...activityMetadata("New news", "92345678901234567"), source: "IGN", source_url: existing.source_url, steam_appid: 55150, steam_news_enriched_at: 2, screenshots: [] } as any;
    backend.stored = newer;
    metadataCache[String(appId)] = structuredClone(newer);
    const shots = [{ url: "https://example.invalid/shot.png" }];
    resolveFetch({ screenshots: shots });
    await pending;
    expect(backend.stored).toEqual({ ...newer, screenshots: shots });
    expect(metadataCache[String(appId)]?.steam_news?.[0]?.title).toBe("New news");
    expect(metadataCache[String(appId)]?.screenshots).toEqual(shots);
  });

  it("stops the fill-in when the game is re-matched or its record removed during the request", async () => {
    const appId = 93009;
    installCompatibilityOverview(appId, 0xa0);
    metadataState.metadataLoaded = true;
    const existing = {
      ...compatibilityMetadata(null, null),
      source: "IGN",
      source_url: "https://example.invalid/game",
      steam_news: [],
      screenshots: [],
    } as any;
    for (const change of ["re-match", "remove"] as const) {
      metadataCache[String(appId)] = existing;
      const backend = storedRecord(existing);
      mocks.saveMetadata.mockClear();
      beginCompatibilityLifecycle();
      let resolveFetch!: (metadata: Record<string, any> | null) => void;
      mocks.fetchMetadata.mockReturnValue(new Promise((resolve) => {
        resolveFetch = resolve;
      }));
      const pending = tryEnrichScreenshotsForApp(appId);
      await Promise.resolve();
      backend.stored = change === "remove" ? null : { ...existing, source_url: "https://example.invalid/other-game" };
      resolveFetch({ screenshots: [{ url: "https://example.invalid/shot.png" }] });
      await pending;
      // Only the first, rejected save; no screenshots of the old game land on the new state.
      expect(mocks.saveMetadata).toHaveBeenCalledTimes(1);
      expect(backend.stored?.screenshots ?? []).toEqual([]);
    }
  });

  it("saves screenshots when an Activity refresh replaces the cache entry with the same record", async () => {
    const appId = 93008;
    installCompatibilityOverview(appId, 0xa0);
    metadataState.metadataLoaded = true;
    const existing = {
      ...activityMetadata("Kept news", "72345678901234567"),
      source: "IGN",
      source_url: "https://example.invalid/game",
      screenshots: [],
    } as any;
    metadataCache[String(appId)] = existing;
    beginCompatibilityLifecycle();
    let resolveFetch!: (metadata: Record<string, any> | null) => void;
    mocks.fetchMetadata.mockReturnValue(new Promise((resolve) => {
      resolveFetch = resolve;
    }));
    const shots = [{ url: "https://example.invalid/shot.png" }];
    mocks.saveMetadata.mockImplementation(async (_appId, value) => value);
    const pending = tryEnrichScreenshotsForApp(appId);
    await Promise.resolve();
    // The route's Activity refresh returns the unchanged record as a new object.
    metadataCache[String(appId)] = structuredClone(existing);
    resolveFetch({ screenshots: shots });
    await pending;
    expect(mocks.saveMetadata).toHaveBeenCalledWith(appId, { ...existing, screenshots: shots }, existing);
    expect(metadataCache[String(appId)]?.screenshots).toEqual(shots);
  });

  it("keeps the cache when the backend rejects a screenshot save over a record it changed", async () => {
    const appId = 93005;
    installCompatibilityOverview(appId, 0xa0);
    metadataState.metadataLoaded = true;
    const existing = {
      ...compatibilityMetadata(null, null),
      source: "IGN",
      source_url: "https://example.invalid/game",
      screenshots: [],
    } as any;
    metadataCache[String(appId)] = existing;
    beginCompatibilityLifecycle();
    mocks.fetchMetadata.mockResolvedValue({ screenshots: [{ url: "https://example.invalid/shot.png" }] });
    // A metadata scan committed a newer record the frontend cache has not seen; the backend
    // compares against the snapshot under its storage lock and returns null.
    mocks.saveMetadata.mockResolvedValue(null);
    await tryEnrichScreenshotsForApp(appId);
    expect(mocks.saveMetadata).toHaveBeenCalledWith(appId, expect.anything(), existing);
    expect(metadataCache[String(appId)]).toBe(existing);
  });

  it("retries cached metadata when its native overview appears after the first bootstrap pass", async () => {
    vi.useFakeTimers();
    const appId = 9261;
    const overview = {
      appid: appId,
      app_type: 1073741824,
      BIsShortcut: () => true,
      BIsModOrShortcut: () => true,
      steam_hw_compat_category_packed: 0xa0,
      metacritic_score: 0,
    };
    const host = globalThis as Record<string, unknown>;
    const appStore = {
      allApps: [] as any[],
      GetAppOverviewByAppID: (candidate: number) => appStore.allApps.find((item) => item.appid === candidate),
    };
    host.appStore = appStore;
    host.appDetailsStore = { GetAppData: () => ({ descriptionsData: {}, associationData: {} }) };
    mocks.getAllMetadata.mockResolvedValue({
      [appId]: { ...compatibilityMetadata(2, null), rating: 88 },
    });
    mocks.getCompatibilityDefault.mockResolvedValue(null);
    (globalThis as Record<string, unknown>).window = globalThis;

    const stop = startMetadataBootstrap();
    await vi.advanceTimersByTimeAsync(0);
    appStore.allApps = [overview];
    await vi.advanceTimersByTimeAsync(500);

    expect(overview.steam_hw_compat_category_packed).toBe(0xaa);
    expect(overview.metacritic_score).toBe(88);
    stop();
  });

  it("clears injected Activity when removal or an empty save applies metadata", async () => {
    const appId = 9220;
    installCompatibilityOverview(appId, 0xa0);
    const store = {
      m_mapAppActivity: new Map<number, any>(),
    };
    (globalThis as Record<string, unknown>).appActivityStore = store;

    metadataCache[String(appId)] = activityMetadata("Old plugin card", "12345678901234567") as any;
    await refreshDeckyNativeActivityForApp(appId, store);
    expect(store.m_mapAppActivity.get(appId)).toMatchObject({ __deckyNativeActivity: true });

    delete metadataCache[String(appId)];
    applyMetadata(appId);
    expect(store.m_mapAppActivity.get(appId)).toBeUndefined();

    metadataCache[String(appId)] = activityMetadata("Old plugin card", "12345678901234567") as any;
    await refreshDeckyNativeActivityForApp(appId, store);
    mocks.getAllMetadata.mockResolvedValue({});
    await refreshMetadataCache();
    expect(store.m_mapAppActivity.get(appId)).toBeUndefined();

    metadataCache[String(appId)] = activityMetadata("Old plugin card", "12345678901234567") as any;
    await refreshDeckyNativeActivityForApp(appId, store);
    metadataCache[String(appId)] = activityMetadata("", "", false) as any;
    applyMetadata(appId);
    expect(store.m_mapAppActivity.get(appId)).toBeUndefined();
  });

  it("loads a summary's news once for overlapping requests and keeps Activity when the read fails", async () => {
    const appId = 9222;
    installCompatibilityOverview(appId, 0xa0);
    const store = { m_mapAppActivity: new Map<number, any>() };
    (globalThis as Record<string, unknown>).appActivityStore = store;
    const full = activityMetadata("Shown plugin card", "72345678901234567") as any;
    metadataCache[String(appId)] = full;
    await refreshDeckyNativeActivityForApp(appId, store);
    const shown = store.m_mapAppActivity.get(appId);
    expect(shown).toMatchObject({ __deckyNativeActivity: true });

    const { steam_news: _news, ...summary } = full;
    metadataCache[String(appId)] = summary;
    let rejectRead!: (error: Error) => void;
    mocks.getMetadata.mockReturnValue(new Promise((_resolve, reject) => { rejectRead = reject; }));
    const refreshes = [1, 2, 3].map(() => refreshDeckyNativeActivityForApp(appId, store));
    for (let tick = 0; tick < 5; tick += 1) await Promise.resolve();
    expect(mocks.getMetadata).toHaveBeenCalledTimes(1);
    rejectRead(new Error("backend unavailable"));
    await Promise.all(refreshes);
    expect(store.m_mapAppActivity.get(appId)).toBe(shown);

    // A failed read must not let the screenshot fill-in save the news-free summary.
    Object.assign(summary, { source: "IGN", source_url: "https://example.invalid/game", screenshots: [] });
    metadataState.metadataLoaded = true;
    beginCompatibilityLifecycle();
    mocks.getMetadata.mockRejectedValue(new Error("backend unavailable"));
    await tryEnrichScreenshotsForApp(appId);
    expect(mocks.fetchMetadata).not.toHaveBeenCalled();
    expect(mocks.saveMetadata).not.toHaveBeenCalled();
  });

  it("keeps Activity for an all-records summary until its news loads", async () => {
    const appId = 9221;
    installCompatibilityOverview(appId, 0xa0);
    const store = { m_mapAppActivity: new Map<number, any>() };
    (globalThis as Record<string, unknown>).appActivityStore = store;
    const full = activityMetadata("Lazy plugin card", "42345678901234567") as any;
    const { steam_news: _news, ...summary } = full;
    metadataCache[String(appId)] = summary;
    // Applying a summary must not read its missing news as "no news".
    applyMetadata(appId);
    mocks.getMetadata.mockResolvedValue(full);
    await refreshDeckyNativeActivityForApp(appId, store);
    expect(mocks.getMetadata).toHaveBeenCalledWith(appId);
    expect(store.m_mapAppActivity.get(appId)).toMatchObject({ __deckyNativeActivity: true });
    expect(metadataCache[String(appId)]).toBe(full);
    metadataCache[String(appId)] = summary;
    applyMetadata(appId);
    expect(store.m_mapAppActivity.get(appId)).toMatchObject({ __deckyNativeActivity: true });
  });

  it("publishes one revision after a cache refresh applies the complete batch", async () => {
    const appId = 9250;
    const overview = installCompatibilityOverview(appId, 0xa0);
    metadataState.compatibilityDefaultLoaded = true;
    mocks.getAllMetadata.mockResolvedValue({
      [appId]: compatibilityMetadata(2, null),
    });
    const observedPackedValues: number[] = [];
    const unsubscribe = subscribeCompatibilityRevision(() => {
      observedPackedValues.push(overview.steam_hw_compat_category_packed);
    });

    await refreshMetadataCache();

    expect(compatibilityRevisionSnapshot()).toBe(1);
    expect(observedPackedValues).toEqual([0xaa]);
    unsubscribe();

    await refreshMetadataCache();
    expect(observedPackedValues).toEqual([0xaa]);
  });

  it("publishes once when a delayed bootstrap tick can finally write compatibility", async () => {
    vi.useFakeTimers();
    const appId = 9260;
    const overview = installCompatibilityOverview(appId, 0xa0);
    let packed = 0xa0;
    let writable = false;
    Object.defineProperty(overview, "steam_hw_compat_category_packed", {
      configurable: true,
      get: () => packed,
      set: (value: number) => {
        if (!writable) throw new Error("overview is not writable yet");
        packed = value;
      },
    });
    mocks.getAllMetadata.mockResolvedValue({
      [appId]: compatibilityMetadata(2, null),
    });
    mocks.getCompatibilityDefault.mockResolvedValue(null);
    (globalThis as Record<string, unknown>).window = globalThis;

    const stop = startMetadataBootstrap();
    await vi.advanceTimersByTimeAsync(0);
    // The settings load publishes its own confirmed-policy revision; only the
    // deferred compatibility write is under test here.
    const revisionAfterLoad = compatibilityRevisionSnapshot();
    expect(packed).toBe(0xa0);

    writable = true;
    await vi.advanceTimersByTimeAsync(500);
    expect(packed).toBe(0xaa);
    expect(compatibilityRevisionSnapshot()).toBe(revisionAfterLoad + 1);

    await vi.advanceTimersByTimeAsync(500);
    expect(compatibilityRevisionSnapshot()).toBe(revisionAfterLoad + 1);
    stop();
  });

  it("restores every plugin-mutated shortcut during dismount cleanup", () => {
    const appId = 9300;
    const overview = installCompatibilityOverview(appId, 0xe6);
    metadataCache[String(appId)] = compatibilityMetadata(2, null) as any;
    applyMetadata(appId);

    restoreAllCompatibilityBaselines();

    expect(overview.steam_hw_compat_category_packed).toBe(0xe6);
  });

  it("does not change official Steam games", () => {
    const appId = 9400;
    const overview = installCompatibilityOverview(appId, 0x57, false);
    metadataCache[String(appId)] = compatibilityMetadata(3, 0) as any;

    applyMetadata(appId);

    expect(overview.steam_hw_compat_category_packed).toBe(0x57);
  });

  it("does not follow a patched official AppID alias when applying or restoring", () => {
    const officialAppId = 55150;
    const shortcutAppId = 2155012430;
    const official = {
      appid: officialAppId,
      app_type: 0,
      BIsShortcut: () => false,
      BIsModOrShortcut: () => false,
      steam_hw_compat_category_packed: 0x5a,
    };
    const shortcut = {
      appid: shortcutAppId,
      app_type: 1073741824,
      BIsShortcut: () => true,
      BIsModOrShortcut: () => true,
      steam_hw_compat_category_packed: 0x6b,
    };
    const host = globalThis as Record<string, unknown>;
    host.appStore = {
      allApps: [official, shortcut],
      GetAppOverviewByAppID: (appId: number) =>
        appId === officialAppId ? shortcut : appId === shortcutAppId ? shortcut : null,
    };
    host.appDetailsStore = {};
    metadataCache[String(officialAppId)] = compatibilityMetadata(3, 0) as any;
    metadataState.compatibilityBaselines[String(officialAppId)] = 0x0f;

    applyMetadata(officialAppId);
    restoreAllCompatibilityBaselines();

    expect(official.steam_hw_compat_category_packed).toBe(0x5a);
    expect(shortcut.steam_hw_compat_category_packed).toBe(0x6b);
  });

  it("reapplies a positive category to a native AppOverview replacement before Steam publishes it", () => {
    const appId = 9450;
    const initial = installCompatibilityOverview(appId, 0xab);
    metadataCache[String(appId)] = compatibilityMetadata(2, null) as any;
    applyMetadata(appId);

    let currentOverview: any = initial;
    const host = globalThis as Record<string, unknown>;
    const appInfoStore = { OnAppOverviewChange: vi.fn() };
    const appStore = {
      allApps: [initial],
      GetAppOverviewByAppID: (candidate: number) => candidate === appId ? currentOverview : null,
      UpdateAppOverview: (incoming: any) => {
        appInfoStore.OnAppOverviewChange([incoming]);
        currentOverview = {
          ...initial,
          steam_hw_compat_category_packed: incoming.steam_hw_compat_category_packed(),
        };
        appStore.allApps = [currentOverview];
        return currentOverview;
      },
    };
    host.appStore = appStore;
    host.appDetailsStore = {};
    host.appInfoStore = appInfoStore;
    unpatchers = [];
    installMetadataPatches(unpatchers);

    const replacementInput = incomingOverview(appId, 0);
    const observedRevisions: number[] = [];
    const unsubscribe = subscribeCompatibilityRevision(() => {
      observedRevisions.push(currentOverview.steam_hw_compat_category_packed);
    });

    expect((host.appStore as any).UpdateAppOverview(replacementInput)).toBe(currentOverview);
    expect(currentOverview.steam_hw_compat_category_packed).toBe(0xaa);
    expect(observedRevisions).toEqual([0xaa]);

    (host.appStore as any).UpdateAppOverview(incomingOverview(appId, 0xaa));
    expect(observedRevisions).toEqual([0xaa]);

    restoreAllCompatibilityBaselines();
    expect(currentOverview.steam_hw_compat_category_packed).toBe(0xab);
    unsubscribe();
  });

  it("continues compatibility installation when UpdateAppOverview is read-only", async () => {
    const appId = 9453;
    const initial = installCompatibilityOverview(appId, 0xab);
    metadataCache[String(appId)] = compatibilityMetadata(2, null) as any;
    applyMetadata(appId);

    let currentOverview: any = initial;
    const host = globalThis as Record<string, unknown>;
    const appInfoStore = { OnAppOverviewChange: vi.fn() };
    const appStore = {
      allApps: [initial],
      GetAppOverviewByAppID: (candidate: number) => candidate === appId ? currentOverview : null,
    } as Record<string, any>;
    Object.defineProperty(appStore, "UpdateAppOverview", {
      configurable: true,
      writable: false,
      value: (incoming: any) => {
        appInfoStore.OnAppOverviewChange([incoming]);
        currentOverview = {
          ...initial,
          steam_hw_compat_category_packed: incoming.steam_hw_compat_category_packed(),
        };
        appStore.allApps = [currentOverview];
        return currentOverview;
      },
    });
    host.appStore = appStore;
    host.appDetailsStore = {};
    host.appInfoStore = appInfoStore;
    unpatchers = [];

    expect(() => installMetadataPatches(unpatchers)).not.toThrow();
    const observedRevisions: number[] = [];
    const unsubscribe = subscribeCompatibilityRevision(() => {
      observedRevisions.push(currentOverview.steam_hw_compat_category_packed);
    });

    expect(appStore.UpdateAppOverview(incomingOverview(appId, 0))).toBe(currentOverview);
    await Promise.resolve();

    expect(currentOverview.steam_hw_compat_category_packed).toBe(0xaa);
    expect(observedRevisions).toEqual([0xaa]);
    unsubscribe();
  });

  it.each([false, true])("publishes a constructor-valid %s native AppOverview replacement after the completed change", (observable) => {
    const appId = observable ? 9452 : 9451;
    let constructions = 0;
    let restoreCalls = 0;
    class TestAppOverview {
      LOG_CHANGE: { owner: number };
      appid = appId;
      app_type = 1073741824;
      steam_hw_compat_category_packed = 0xa0;

      constructor() {
        const owner = ++constructions;
        this.LOG_CHANGE = { owner };
        Object.defineProperty(this, "constructorState", {
          configurable: false,
          enumerable: false,
          value: { owner },
        });
      }

      BHasObservables() {
        return observable;
      }

      GetPreservedState() {
        return undefined;
      }

      RestorePreservedState() {
        restoreCalls += 1;
      }

      BIsShortcut() {
        return true;
      }

      BIsModOrShortcut() {
        return true;
      }

      nativeApi() {
        return `${this.appid}:${this.steam_hw_compat_category_packed}`;
      }
    }

    const original = new TestAppOverview();
    let packedAtFirstPublication: number | undefined;
    const overviews = new Map([[appId, original]]);
    const set = overviews.set.bind(overviews);
    spyOnMapSet(overviews).mockImplementation((key, value) => {
      if (packedAtFirstPublication === undefined) {
        packedAtFirstPublication = original.steam_hw_compat_category_packed;
      }
      return set(key, value);
    });
    const host = globalThis as Record<string, unknown>;
    host.appStore = {
      allApps: [original],
      m_mapApps: overviews,
      GetAppOverviewByAppID: (candidate: number) => candidate === appId ? original : null,
    };
    host.appDetailsStore = {};
    metadataCache[String(appId)] = compatibilityMetadata(2, null) as any;

    expect(applyMetadata(appId)).toBe(true);

    const current = overviews.get(appId) as TestAppOverview;
    expect(current).toBeInstanceOf(TestAppOverview);
    expect(current).not.toBe(original);
    expect(constructions).toBe(2);
    expect(packedAtFirstPublication).toBe(0xaa);
    expect(current.BHasObservables()).toBe(observable);
    expect(current.nativeApi()).toBe(`${appId}:${0xaa}`);
    expect(current.LOG_CHANGE.owner).toBe(2);
    expect((current as any).constructorState).toEqual({ owner: 2 });
    expect(restoreCalls).toBe(1);
  });

  it("publishes a compatibility replacement through a preserved native map setter", () => {
    const appId = 9453;
    class NativeOverview {
      appid = appId;
      app_type = 1073741824;
      steam_hw_compat_category_packed = 0xa0;

      BIsShortcut() {
        return true;
      }

      BIsModOrShortcut() {
        return true;
      }

      GetPreservedState() {
        return undefined;
      }

      RestorePreservedState() {}
    }

    const original = new NativeOverview();
    const overviews: any = new Map([[appId, original]]);
    const nativeSet = vi.fn((key: number, value: NativeOverview) =>
      Map.prototype.set.call(overviews, key, value)
    );
    const foreignSet = vi.fn((key: number, value: NativeOverview) => nativeSet(key, value));
    overviews.originalSet = nativeSet;
    overviews.set = foreignSet;
    const host = globalThis as Record<string, unknown>;
    host.appStore = { allApps: [original], m_mapApps: overviews };
    host.appDetailsStore = {};
    metadataCache[String(appId)] = compatibilityMetadata(3, null) as any;

    expect(applyMetadata(appId)).toBe(true);

    expect(foreignSet).not.toHaveBeenCalled();
    expect(nativeSet).toHaveBeenCalledWith(appId, expect.any(NativeOverview));
    expect(overviews.get(appId)).not.toBe(original);
    expect(overviews.get(appId).steam_hw_compat_category_packed).toBe(0xaf);
  });

  it("settles when a foreign instance setter decorator rewrites the compatibility nibble", () => {
    const appId = 94551;
    class NativeOverview {
      appid = appId;
      app_type = 1073741824;
      steam_hw_compat_category_packed = 0xa0;

      BIsShortcut() {
        return true;
      }

      BIsModOrShortcut() {
        return true;
      }

      GetPreservedState() {
        return undefined;
      }

      RestorePreservedState() {}
    }

    const original = new NativeOverview();
    const overviews: Map<number, NativeOverview> & { __unifideckOriginalSet?: Map<number, NativeOverview>["set"] } =
      new Map([[appId, original]]);
    // Unifideck 0.8.0 replaces the instance setter, keeps the native one under
    // its own name, and writes its own Deck category (2) into bits 0-1.
    const nativeSet = overviews.set.bind(overviews);
    const decorator = vi.fn((key: number, value: NativeOverview) => {
      value.steam_hw_compat_category_packed = (value.steam_hw_compat_category_packed & ~0x3) | 2;
      return nativeSet(key, value);
    });
    overviews.__unifideckOriginalSet = nativeSet;
    overviews.set = decorator;
    const host = globalThis as Record<string, unknown>;
    host.appStore = {
      get allApps() {
        return [...overviews.values()];
      },
      m_mapApps: overviews,
    };
    host.appDetailsStore = {};
    metadataCache[String(appId)] = compatibilityMetadata(3, null);

    expect(applyMetadata(appId)).toBe(true);
    expect(decorator).not.toHaveBeenCalled();
    expect(overviews.get(appId)).not.toBe(original);
    expect(overviews.get(appId)?.steam_hw_compat_category_packed).toBe(0xaf);
    // A render re-entering applyMetadata must find nothing left to publish.
    expect(applyMetadata(appId)).toBe(false);
  });

  it("does not republish an unchanged default after a retained in-place reload", () => {
    const appId = 9454;
    class NativeOverview {
      appid = appId;
      app_type = 1073741824;
      steam_hw_compat_category_packed = 0xa0;

      BIsShortcut() {
        return true;
      }

      BIsModOrShortcut() {
        return true;
      }

      GetPreservedState() {
        return undefined;
      }

      RestorePreservedState() {}
    }

    const original = new NativeOverview();
    const overviews = new Map<number, NativeOverview>([[appId, original]]);
    const set = overviews.set.bind(overviews);
    const publish = spyOnMapSet(overviews).mockImplementation((key, value) => set(key, value));
    const host = globalThis as Record<string, unknown>;
    host.appStore = {
      allApps: [original],
      m_mapApps: overviews,
      GetAppOverviewByAppID: (candidate: number) => overviews.get(candidate) ?? null,
    };
    host.appDetailsStore = {};

    setConfirmedCompatibilityDefault(3);
    const published = overviews.get(appId) as NativeOverview;
    host.appStore = {
      ...(host.appStore as object),
      allApps: [published],
    };
    expect(publish).toHaveBeenCalledTimes(1);

    retainCompatibilityBaselinesForReload();
    Object.keys(metadataState.compatibilityBaselines).forEach((key) =>
      delete metadataState.compatibilityBaselines[key]
    );
    metadataState.compatibilityDefault = null;
    metadataState.compatibilityDefaultLoaded = false;
    beginCompatibilityLifecycle();
    setConfirmedCompatibilityDefault(3);

    expect(metadataState.compatibilityBaselines[String(appId)]).toBe(0xa0);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(overviews.get(appId)).toBe(published);
  });

  it("publishes an old editor callback's deferred update through the current module instance", async () => {
    const appId = 94541;
    class NativeOverview {
      appid = appId;
      app_type = 1073741824;
      steam_hw_compat_category_packed = 0xa0;

      BIsShortcut() {
        return true;
      }

      BIsModOrShortcut() {
        return true;
      }

      GetPreservedState() {
        return undefined;
      }

      RestorePreservedState() {}
    }

    const oldModule = await import("./metadataPatch");
    vi.resetModules();
    const currentModule = await import("./metadataPatch");
    const currentCore = await import("./core");
    const original = new NativeOverview();
    const overviews = new Map<number, NativeOverview>([[appId, original]]);
    const set = overviews.set.bind(overviews);
    const publish = spyOnMapSet(overviews).mockImplementation((key, value) => set(key, value));
    const host = globalThis as Record<string, unknown>;
    host.appStore = {
      allApps: [original],
      m_mapApps: overviews,
      GetAppOverviewByAppID: (candidate: number) => overviews.get(candidate) ?? null,
    };
    host.appDetailsStore = {};
    currentModule.beginCompatibilityLifecycle();
    currentCore.metadataState.compatibilityDefault = 3;
    currentCore.metadataState.compatibilityDefaultLoaded = true;
    currentCore.metadataCache[String(appId)] = compatibilityMetadata(2, 2) as any;

    expect(oldModule.applyMetadata(appId, { publishCompatibility: false })).toBe(true);
    expect(publish).not.toHaveBeenCalled();

    expect(currentModule.publishDeferredEditorCompatibility(appId)).toBe(true);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(overviews.get(appId)).not.toBe(original);
    expect(overviews.get(appId)?.steam_hw_compat_category_packed).toBe(0xaa);
  });

  it("holds an active Game Info compatibility value until the view exits", () => {
    const appId = 9455;
    class NativeOverview {
      appid = appId;
      app_type = 1073741824;
      steam_hw_compat_category_packed = 0xa0;

      BIsShortcut() {
        return true;
      }

      BIsModOrShortcut() {
        return true;
      }

      GetPreservedState() {
        return undefined;
      }

      RestorePreservedState() {}
    }

    const original = new NativeOverview();
    const overviews = new Map<number, NativeOverview>([[appId, original]]);
    const set = overviews.set.bind(overviews);
    const publish = spyOnMapSet(overviews).mockImplementation((key, value) => set(key, value));
    const host = globalThis as Record<string, unknown>;
    host.appStore = {
      allApps: [original],
      m_mapApps: overviews,
      GetAppOverviewByAppID: (candidate: number) => overviews.get(candidate) ?? null,
    };
    host.appDetailsStore = {};
    setRoute(`/library/app/${appId}/tab/GameInfo`);
    metadataCache[String(appId)] = compatibilityMetadata(3, null) as any;
    metadataState.compatibilityDefault = 3;
    metadataState.compatibilityDefaultLoaded = true;

    expect(applyMetadata(appId)).toBe(false);
    expect(original.steam_hw_compat_category_packed).toBe(0xa0);
    expect(publish).not.toHaveBeenCalled();
    expect(overviews.get(appId)).toBe(original);

    setRoute("/library/home");
    flushDeferredCompatibilityPublications();

    expect(publish).toHaveBeenCalledWith(appId, expect.any(NativeOverview));
    expect(overviews.get(appId)).not.toBe(original);
    expect(overviews.get(appId)?.steam_hw_compat_category_packed).toBe(0xaf);
  });

  it("holds the active Game Info status while other shortcuts use the latest policy", () => {
    class NativeOverview {
      appid = 0;
      app_type = 1073741824;
      steam_hw_compat_category_packed = 0;

      BIsShortcut() {
        return true;
      }

      BIsModOrShortcut() {
        return true;
      }

      GetPreservedState() {
        return undefined;
      }

      RestorePreservedState() {}
    }

    const activeAppId = 9456;
    const otherAppId = 9457;
    const active = new NativeOverview();
    active.appid = activeAppId;
    active.steam_hw_compat_category_packed = 0xa0;
    const other = new NativeOverview();
    other.appid = otherAppId;
    other.steam_hw_compat_category_packed = 0xb0;
    const overviews = new Map<number, NativeOverview>([
      [activeAppId, active],
      [otherAppId, other],
    ]);
    const host = globalThis as Record<string, unknown>;
    host.appStore = {
      allApps: [active, other],
      m_mapApps: overviews,
      GetAppOverviewByAppID: (appId: number) => overviews.get(appId) ?? null,
    };
    host.appDetailsStore = {};
    setRoute(`/library/app/${activeAppId}/tab/GameInfo`);

    setConfirmedCompatibilityDefault(3);

    expect(active.steam_hw_compat_category_packed).toBe(0xa0);
    expect(overviews.get(otherAppId)?.steam_hw_compat_category_packed).toBe(0xbf);

    host.appStore = {
      ...(host.appStore as object),
      allApps: [active, overviews.get(otherAppId)],
    };
    setConfirmedCompatibilityDefault(2);

    expect(active.steam_hw_compat_category_packed).toBe(0xa0);
    expect(overviews.get(otherAppId)?.steam_hw_compat_category_packed).toBe(0xba);

    // Closing QAM leaves the exact Game Info tab selected, so the held status
    // must not be released. The direct history location is authoritative even
    // while currentRoutePath() still contains the stale Game Info route.
    flushDeferredCompatibilityPublications(`/library/app/${activeAppId}/tab/GameInfo`);
    expect(active.steam_hw_compat_category_packed).toBe(0xa0);

    flushDeferredCompatibilityPublications(`/library/app/${activeAppId}/tab/Activity`);
    expect(overviews.get(activeAppId)?.steam_hw_compat_category_packed).toBe(0xaa);
  });

  it("releases an active update with a newer editor choice instead of replaying the old default", () => {
    const appId = 9458;
    const overview = installCompatibilityOverview(appId, 0xa0);
    setRoute(`/library/app/${appId}/tab/GameInfo`);

    setConfirmedCompatibilityDefault(3);
    expect(overview.steam_hw_compat_category_packed).toBe(0xa0);

    // Navigating to the editor is a real Game Info exit. Its later Save must
    // win over the global default that originally queued this update.
    metadataCache[String(appId)] = compatibilityMetadata(null, 1) as any;
    flushDeferredCompatibilityPublications(`/decky-metadata/${appId}`);

    expect(overview.steam_hw_compat_category_packed).toBe(0xa5);
  });

  it("keeps the held packed value on an incoming active-view replacement, then applies after exit", () => {
    const appId = 9459;
    const initial = installCompatibilityOverview(appId, 0x0a);
    let currentOverview: any = initial;
    const host = globalThis as Record<string, unknown>;
    const appInfoStore = { OnAppOverviewChange: vi.fn() };
    const appStore = {
      allApps: [initial],
      GetAppOverviewByAppID: (candidate: number) => candidate === appId ? currentOverview : null,
      UpdateAppOverview: (incoming: any) => {
        appInfoStore.OnAppOverviewChange([incoming]);
        currentOverview = {
          ...currentOverview,
          steam_hw_compat_category_packed: incoming.steam_hw_compat_category_packed(),
        };
        appStore.allApps = [currentOverview];
        return currentOverview;
      },
    };
    host.appStore = appStore;
    host.appDetailsStore = {};
    host.appInfoStore = appInfoStore;
    setRoute(`/library/app/${appId}/tab/GameInfo`);
    metadataState.compatibilityDefault = 3;
    metadataState.compatibilityDefaultLoaded = true;
    unpatchers = [];
    installMetadataPatches(unpatchers);

    appStore.UpdateAppOverview(incomingOverview(appId, 0));
    expect(currentOverview.steam_hw_compat_category_packed).toBe(0x0a);

    flushDeferredCompatibilityPublications(`/library/app/${appId}/tab/Activity`);
    expect(currentOverview.steam_hw_compat_category_packed).toBe(0x0f);
  });

  it("preserves the held category when repeated global changes return to it before an active replacement", () => {
    const appId = 9464;
    const initial = installCompatibilityOverview(appId, 0x9a);
    let currentOverview: any = initial;
    const host = globalThis as Record<string, unknown>;
    const appInfoStore = { OnAppOverviewChange: vi.fn() };
    const appStore = {
      allApps: [initial],
      GetAppOverviewByAppID: (candidate: number) => candidate === appId ? currentOverview : null,
      UpdateAppOverview: (incoming: any) => {
        appInfoStore.OnAppOverviewChange([incoming]);
        currentOverview = {
          ...currentOverview,
          steam_hw_compat_category_packed: incoming.steam_hw_compat_category_packed(),
        };
        appStore.allApps = [currentOverview];
        return currentOverview;
      },
    };
    host.appStore = appStore;
    host.appDetailsStore = {};
    host.appInfoStore = appInfoStore;
    setRoute(`/library/app/${appId}/tab/GameInfo`);
    metadataState.compatibilityDefaultLoaded = true;
    unpatchers = [];
    installMetadataPatches(unpatchers);

    setConfirmedCompatibilityDefault(3);
    setConfirmedCompatibilityDefault(2);
    appStore.UpdateAppOverview(incomingOverview(appId, 0x70));

    expect(currentOverview.steam_hw_compat_category_packed).toBe(0x9a);
  });

  it("preserves the held numeric Unknown category on an incoming active replacement", () => {
    const appId = 9465;
    const initial = installCompatibilityOverview(appId, 0xb0);
    let currentOverview: any = initial;
    const host = globalThis as Record<string, unknown>;
    const appInfoStore = { OnAppOverviewChange: vi.fn() };
    const appStore = {
      allApps: [initial],
      GetAppOverviewByAppID: (candidate: number) => candidate === appId ? currentOverview : null,
      UpdateAppOverview: (incoming: any) => {
        appInfoStore.OnAppOverviewChange([incoming]);
        currentOverview = {
          ...currentOverview,
          steam_hw_compat_category_packed: incoming.steam_hw_compat_category_packed(),
        };
        appStore.allApps = [currentOverview];
        return currentOverview;
      },
    };
    host.appStore = appStore;
    host.appDetailsStore = {};
    host.appInfoStore = appInfoStore;
    setRoute(`/library/app/${appId}/tab/GameInfo`);
    metadataState.compatibilityDefault = 0;
    metadataState.compatibilityDefaultLoaded = true;
    unpatchers = [];
    installMetadataPatches(unpatchers);

    appStore.UpdateAppOverview(incomingOverview(appId, 0xaf));

    expect(currentOverview.steam_hw_compat_category_packed).toBe(0xb0);
  });

  it("reconciles the retained held value when the latest reload policy collapses pending work", () => {
    const appId = 9460;
    const overview = installCompatibilityOverview(appId, 0x2aa);
    setRoute(`/library/app/${appId}/tab/GameInfo`);
    setConfirmedCompatibilityDefault(3);
    expect(overview.steam_hw_compat_category_packed).toBe(0x2aa);

    retainCompatibilityBaselinesForReload();
    cancelCompatibilityDefaultLoad();
    const replacement = {
      ...overview,
      steam_hw_compat_category_packed: 0x2aa,
    };
    const set = vi.fn();
    const host = globalThis as Record<string, unknown>;
    host.appStore = {
      allApps: [replacement],
      GetAppOverviewByAppID: (candidate: number) => candidate === appId ? replacement : null,
      m_mapApps: {
        get: (candidate: number) => candidate === appId ? replacement : undefined,
        set,
      },
    };
    beginCompatibilityLifecycle();
    // Returning to the held Playable value removes the pending update. The
    // replacement still needs that retained held value before Game Info exits.
    metadataState.compatibilityDefault = 2;
    metadataState.compatibilityDefaultLoaded = true;

    expect(applyCompatibilityDefault()).toBe(false);
    expect(replacement.steam_hw_compat_category_packed).toBe(0x2aa);
    expect(set).not.toHaveBeenCalled();

    flushDeferredCompatibilityPublications(`/library/app/${appId}/tab/Activity`);
    expect(replacement.steam_hw_compat_category_packed).toBe(0x2aa);
  });

  it("reconciles a retained held value on an incoming reload replacement when pending work collapses", () => {
    const appId = 9466;
    const initial = installCompatibilityOverview(appId, 0x2aa);
    setRoute(`/library/app/${appId}/tab/GameInfo`);
    setConfirmedCompatibilityDefault(3);

    retainCompatibilityBaselinesForReload();
    cancelCompatibilityDefaultLoad();
    let currentOverview: any = {
      ...initial,
      steam_hw_compat_category_packed: 0x2aa,
    };
    const host = globalThis as Record<string, unknown>;
    const appInfoStore = { OnAppOverviewChange: vi.fn() };
    const appStore = {
      allApps: [currentOverview],
      GetAppOverviewByAppID: (candidate: number) => candidate === appId ? currentOverview : null,
      UpdateAppOverview: (incoming: any) => {
        appInfoStore.OnAppOverviewChange([incoming]);
        currentOverview = {
          ...currentOverview,
          steam_hw_compat_category_packed: incoming.steam_hw_compat_category_packed(),
        };
        appStore.allApps = [currentOverview];
        return currentOverview;
      },
    };
    host.appStore = appStore;
    host.appDetailsStore = {};
    host.appInfoStore = appInfoStore;
    beginCompatibilityLifecycle();
    metadataState.compatibilityDefault = 2;
    metadataState.compatibilityDefaultLoaded = true;
    unpatchers = [];
    installMetadataPatches(unpatchers);

    appStore.UpdateAppOverview(incomingOverview(appId, 0x2aa));
    expect(currentOverview.steam_hw_compat_category_packed).toBe(0x2aa);

    flushDeferredCompatibilityPublications(`/library/app/${appId}/tab/Activity`);
    expect(currentOverview.steam_hw_compat_category_packed).toBe(0x2aa);
  });

  it("clears a held update on real teardown instead of writing it later", () => {
    const appId = 9461;
    const overview = installCompatibilityOverview(appId, 0xa0);
    setRoute(`/library/app/${appId}/tab/GameInfo`);
    setConfirmedCompatibilityDefault(3);
    expect(overview.steam_hw_compat_category_packed).toBe(0xa0);

    cancelCompatibilityDefaultLoad();
    metadataState.compatibilityDefault = 3;
    metadataState.compatibilityDefaultLoaded = true;
    flushDeferredCompatibilityPublications(`/library/home`);

    expect(overview.steam_hw_compat_category_packed).toBe(0xa0);
  });

  it("publishes only changed native shortcuts after a completed global batch", () => {
    class NativeOverview {
      appid = 0;
      app_type = 1073741824;
      steam_hw_compat_category_packed = 0;

      BIsShortcut() {
        return this.app_type === 1073741824;
      }

      BIsModOrShortcut() {
        return this.app_type === 1073741824;
      }
    }

    const first = new NativeOverview();
    first.appid = 9455;
    first.steam_hw_compat_category_packed = 0xa0;
    const second = new NativeOverview();
    second.appid = 9456;
    second.steam_hw_compat_category_packed = 0xb1;
    const official = new NativeOverview();
    official.appid = matchedSteamAppId;
    official.app_type = 0;
    official.steam_hw_compat_category_packed = 0xc2;
    const overviews = new Map([
      [first.appid, first],
      [second.appid, second],
      [official.appid, official],
    ]);
    const publications: Array<{ appId: number; first: number; second: number }> = [];
    const set = overviews.set.bind(overviews);
    spyOnMapSet(overviews).mockImplementation((appId, overview) => {
      publications.push({
        appId,
        first: first.steam_hw_compat_category_packed,
        second: second.steam_hw_compat_category_packed,
      });
      return set(appId, overview);
    });
    const host = globalThis as Record<string, unknown>;
    host.appStore = { allApps: [first, second, official], m_mapApps: overviews };
    host.appDetailsStore = {};
    const revisions: number[] = [];
    const unsubscribe = subscribeCompatibilityRevision(() => revisions.push(compatibilityRevisionSnapshot()));

    setConfirmedCompatibilityDefault(3);

    expect(first.steam_hw_compat_category_packed).toBe(0xaf);
    expect(second.steam_hw_compat_category_packed).toBe(0xbf);
    expect(official.steam_hw_compat_category_packed).toBe(0xc2);
    expect(publications).toEqual([
      { appId: first.appid, first: 0xaf, second: 0xbf },
      { appId: second.appid, first: 0xaf, second: 0xbf },
    ]);
    expect(overviews.get(first.appid)).not.toBe(first);
    expect(overviews.get(second.appid)).not.toBe(second);
    expect(overviews.get(official.appid)).toBe(official);
    expect(revisions).toEqual([1]);
    unsubscribe();
  });

  it.each([
    ["an official Steam game", false, undefined],
    ["missing metadata", true, undefined],
    ["unresolved Automatic metadata", true, compatibilityMetadata(null, null)],
    ["explicit Unknown metadata", true, compatibilityMetadata(null, 0)],
  ])("does not mutate compatibility state for %s", (_label, native, metadata) => {
    const appId = 9460;
    const currentOverview = installCompatibilityOverview(appId, 0, native);
    if (metadata) metadataCache[String(appId)] = metadata as any;
    const host = globalThis as Record<string, unknown>;
    const appInfoStore = { OnAppOverviewChange: vi.fn() };
    const appStore = host.appStore as any;
    appStore.UpdateAppOverview = (incoming: any) => {
      appInfoStore.OnAppOverviewChange([incoming]);
      return currentOverview;
    };
    host.appInfoStore = appInfoStore;
    unpatchers = [];
    installMetadataPatches(unpatchers);
    const observedRevisions: number[] = [];
    const unsubscribe = subscribeCompatibilityRevision(() => {
      observedRevisions.push(currentOverview.steam_hw_compat_category_packed);
    });

    expect(appStore.UpdateAppOverview(incomingOverview(appId, 0, native))).toBe(currentOverview);
    expect(currentOverview.steam_hw_compat_category_packed).toBe(0);
    expect(observedRevisions).toEqual([]);
    unsubscribe();
  });

  it("publishes a revision without replacing the current route", () => {
    const replace = vi.fn();
    const host = globalThis as Record<string, unknown>;
    host.Router = {
      WindowStore: {
        GamepadUIMainWindowInstance: {
          m_history: {
            location: {
              pathname: "/routes/library/app/2155012430",
              search: "?tab=GameInfo",
              hash: "#compatibility",
              state: { source: "test" },
            },
            replace,
          },
        },
      },
    };

    expect(refreshCompatibilitySurfaces()).toBe(1);
    expect(replace).not.toHaveBeenCalled();
  });

  it("does not fail when Steam's router history is absent", () => {
    expect(() => refreshCompatibilitySurfaces()).not.toThrow();
  });
});


describe("native release date clearing", () => {
  it("clears a saved shortcut date without clearing native or missing-field dates", () => {
    class NativeOverview {
      appid = 0;
      app_type = 1073741824;
      rt_original_release_date = 1207724400;
      rt_steam_release_date = 1207724400;
      BIsShortcut() { return this.app_type === 1073741824; }
      BIsModOrShortcut() { return this.BIsShortcut(); }
      GetCanonicalReleaseDate() { return this.rt_original_release_date; }
    }
    const matched = Object.assign(new NativeOverview(), { appid: matchedShortcutAppId });
    const native = Object.assign(new NativeOverview(), { appid: matchedSteamAppId, app_type: 0 });
    const missingDate = Object.assign(new NativeOverview(), { appid: matchedShortcutAppId + 1 });
    const unmatched = Object.assign(new NativeOverview(), { appid: matchedShortcutAppId + 2 });
    const overviews = new Map([matched, native, missingDate, unmatched].map(item => [item.appid, item]));
    const host = globalThis as Record<string, unknown>;
    host.appStore = { allApps: [...overviews.values()], GetAppOverviewByAppID: (id: number) => overviews.get(id) };
    host.appDetailsStore = { GetAppData: () => ({ details: {} }) };
    setRoute(`/library/app/${matchedShortcutAppId}/tab/GameInfo`);
    const savedMetadata: MetadataData = { title: "Saved", id: "date", source: "Manual", description: "Untouched", store_categories: [], steam_dlc_appids: [], has_points_shop: false, steam_appid: matchedSteamAppId, release_date: "2024-03-10" };
    metadataCache[String(matched.appid)] = savedMetadata;
    metadataCache[String(native.appid)] = { ...savedMetadata, release_date: null };
    metadataCache[String(missingDate.appid)] = { title: "No date", id: "missing", source: "Manual", description: "", store_categories: [], steam_dlc_appids: [], has_points_shop: false, steam_appid: matchedSteamAppId };
    installMetadataPatches(unpatchers);
    applyMetadata(matched.appid);
    const shownDay = new Date(matched.GetCanonicalReleaseDate() * 1000);
    expect([shownDay.getFullYear(), shownDay.getMonth() + 1, shownDay.getDate()]).toEqual([2024, 3, 10]);
    expect([matched.rt_original_release_date, matched.rt_steam_release_date]).toEqual([matched.GetCanonicalReleaseDate(), matched.GetCanonicalReleaseDate()]);
    metadataCache[String(matched.appid)] = { ...savedMetadata, release_date: null };
    applyMetadata(matched.appid);
    expect(matched.GetCanonicalReleaseDate()).toBe(0);
    expect([matched.rt_original_release_date, matched.rt_steam_release_date]).toEqual([0, 0]);
    for (const overview of [native, missingDate, unmatched]) {
      applyMetadata(overview.appid);
      expect(overview.GetCanonicalReleaseDate()).toBe(1207724400);
      expect([overview.rt_original_release_date, overview.rt_steam_release_date]).toEqual([1207724400, 1207724400]);
    }
  });
  it("reprojects cached fields on timezone notification without changing metadata and unregisters on unload", () => {
    const originalZone = process.env.TZ;
    const listeners = new Set<() => void>();
    const host = globalThis as Record<string, unknown>;
    class NativeOverview {
      appid = matchedShortcutAppId;
      app_type = 1073741824;
      rt_original_release_date = 1207724400;
      rt_steam_release_date = 1207724400;
      __cachedReleaseYearString: string | undefined = "2008";
      BIsShortcut() { return true; }
      GetCanonicalReleaseDate() { return this.rt_original_release_date; }
      GetCanonicalReleaseYear() {
        return this.__cachedReleaseYearString ??= String(new Date(this.GetCanonicalReleaseDate() * 1000).getFullYear());
      }
    }
    const overview = new NativeOverview();
    const metadata: MetadataData = { title: "Saved", id: "date", source: "Manual", description: "Untouched", store_categories: [], steam_dlc_appids: [], has_points_shop: false, release_date: "2024-03-10" };
    try {
      process.env.TZ = "America/Los_Angeles";
      host.SteamClient = { Settings: { RegisterForTimeZoneChange: (callback: () => void) => {
        listeners.add(callback);
        return { unregister: () => listeners.delete(callback) };
      } } };
      host.appStore = { allApps: [overview] };
      host.appDetailsStore = {};
      metadataCache[String(overview.appid)] = metadata;
      installMetadataPatches(unpatchers);
      applyMetadata(overview.appid);
      expect(overview.rt_original_release_date).toBe(1710057600);
      expect(overview.GetCanonicalReleaseYear()).toBe("2024");
      process.env.TZ = "Asia/Tokyo";
      listeners.forEach(listener => listener());
      expect(overview.GetCanonicalReleaseDate()).toBe(1709996400);
      expect([overview.rt_original_release_date, overview.rt_steam_release_date]).toEqual([1709996400, 1709996400]);
      expect(metadata.release_date).toBe("2024-03-10");
      unpatchers.splice(0).reverse().forEach(unpatch => unpatch());
      process.env.TZ = "UTC";
      listeners.forEach(listener => listener());
      expect([overview.rt_original_release_date, overview.rt_steam_release_date]).toEqual([1709996400, 1709996400]);
    } finally {
      if (originalZone === undefined) delete process.env.TZ;
      else process.env.TZ = originalZone;
      delete host.SteamClient;
    }
  });
  it("repaints a mounted date after bootstrap when its numeric fields were already current", async () => {
    vi.useFakeTimers();
    const host = globalThis as Record<string, unknown>;
    class NativeOverview {
      appid = matchedShortcutAppId;
      app_type = 1073741824;
      rt_original_release_date = 1207724400;
      rt_steam_release_date = 1207724400;
      BIsShortcut() { return true; }
      GetCanonicalReleaseDate() { return this.rt_original_release_date; }
    }
    const overview = new NativeOverview();
    class NativeDateView {
      props = { overview };
      label = "";
      forceUpdate() {
        this.label = new Date(this.props.overview.GetCanonicalReleaseDate() * 1000).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
      }
    }
    const view = new NativeDateView();
    const element = { isConnected: true, getClientRects: () => [1], __reactFiber$date: { stateNode: view, return: null } };
    setRoute(`/library/app/${matchedShortcutAppId}/tab/GameInfo`);
    host.window = { location: { pathname: `/library/app/${matchedShortcutAppId}/tab/GameInfo` }, setTimeout };
    host.appStore = { allApps: [overview], GetAppOverviewByAppID: () => overview };
    host.appDetailsStore = {};
    vi.stubGlobal("document", { querySelector: () => element, querySelectorAll: () => [element] });
    vi.stubGlobal("DFL", { findModuleChild: (predicate: (module: unknown) => unknown) => predicate({ InnerContainer: "nativeInner", GameDescription: "nativeDescription", DescriptionStatsCtn: "nativeStats" }) });
    mocks.getAllMetadata.mockResolvedValue({ [matchedShortcutAppId]: { title: "Saved", id: "date", source: "Manual", description: "", store_categories: [], release_date: "2008-04-09", steam_dlc_appids: [], has_points_shop: false } });
    mocks.getCompatibilityDefault.mockResolvedValue(null);
    const stop = startMetadataBootstrap();
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(view.label).toBe("Apr 9, 2008");
    } finally {
      stop();
      vi.unstubAllGlobals();
    }
  });

  it("discovers and patches AppDetailsSections.GetSections via DFL.findVar on Rolldown builds", () => {
    class RolldownAppDetailsSections {
      props: { overview: { appid: number; app_type: number; BIsShortcut: () => boolean; BIsModOrShortcut: () => boolean } };
      constructor(overview: { appid: number; app_type: number; BIsShortcut: () => boolean; BIsModOrShortcut: () => boolean }) {
        this.props = { overview };
      }
      GetSections() {
        return new Set<string>(["info", "activity"]);
      }
    }
    const overview = {
      appid: matchedShortcutAppId,
      app_type: 1073741824,
      BIsShortcut: () => true,
      BIsModOrShortcut: () => true,
    };
    const host = globalThis as Record<string, unknown>;
    host.appStore = { allApps: [overview], GetAppOverviewByAppID: () => overview };
    host.appDetailsStore = { GetAppData: () => ({ details: {} }) };
    vi.stubGlobal("DFL", {
      findVar: (predicate: (candidate: unknown) => boolean) =>
        predicate(RolldownAppDetailsSections) ? RolldownAppDetailsSections : undefined,
    });
    metadataCache[String(matchedShortcutAppId)] = {
      title: "Saved",
      id: "shots",
      source: "Manual",
      description: "",
      store_categories: [],
      steam_dlc_appids: [],
      has_points_shop: false,
      screenshots: [{ url: "https://example.invalid/shot1.jpg" }],
    };
    try {
      installMetadataPatches(unpatchers);
      const instance = new RolldownAppDetailsSections(overview);
      expect(instance.GetSections().has("screenshots")).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
