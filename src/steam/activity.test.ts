import { autorun, observable } from "mobx";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MetadataData, NativePartnerEvent } from "../types";

const mocks = vi.hoisted(() => ({
  currentSteamLanguage: vi.fn(async () => "english"),
  getSteamTextLanguage: vi.fn(async () => "auto"),
  accountStoreCountry: vi.fn((): string | null => null),
  refreshSteamActivityForApp: vi.fn(),
}));

vi.mock("@decky/ui", async () => ({
  findModuleChild: vi.fn(),
  ...await import("../../node_modules/@decky/ui/dist/utils/patcher.js"),
}));
vi.mock("./storeCountry", () => ({ accountStoreCountry: mocks.accountStoreCountry }));
vi.mock("../i18n", () => ({
  currentSteamLanguage: mocks.currentSteamLanguage,
  t: (key: string) => key,
}));
vi.mock("../backend", () => ({
  frontendLog: vi.fn(() => Promise.resolve()),
  getCommunityFallbackPage: vi.fn(),
  getSteamTextLanguage: mocks.getSteamTextLanguage,
  refreshSteamActivityForApp: mocks.refreshSteamActivityForApp,
}));
vi.mock("../log", () => ({ error: vi.fn(), info: vi.fn(), warn: vi.fn() }));

import {
  clearDeckyNativeActivityForApp,
  configureActivityMetadataLoader,
  deckyNativePartnerEventDiscussionUrl,
  deckyNativePartnerEventForGid,
  installNativeActivityStorePatch,
  installCommunityFeedPatch,
  installNativeNewsHistoryRedirects,
  installNativePartnerEventStorePatch,
  installNewsVoteBlock,
  isPublishedFileVoteService,
  refreshDeckyNativeActivityForApp,
  steamHttpHelperFromModule,
  steamActivityPayloadForApp,
} from "./activity";
import {
  compatibilityRevisionSnapshot,
  deckyNativeActivityCache,
  deckyNativePartnerEventCache,
  metadataCache,
  metadataState,
  patchInstallStatus,
  removeMetadataCacheEntry,
} from "./core";
const makeMetadata = (
  compatibilityOverride: number | null,
  compatibilityCategory: number | null,
  perDevice: Partial<Pick<MetadataData,
    "steamos_compat_category" | "steam_machine_compat_category" | "steam_frame_compat_category">> = {},
): MetadataData => ({
  title: "Example",
  id: "example",
  description: "",
  store_categories: [],
  steam_dlc_appids: [],
  has_points_shop: false,
  steam_news: [],
  steam_news_enriched_at: 0,
  deck_compat_override: compatibilityOverride,
  deck_compat_category: compatibilityCategory,
  ...perDevice,
} as MetadataData);

const makeNewsMetadata = (title: string, gid: string): MetadataData => ({
  ...makeMetadata(null, null),
  steam_appid: 55150,
  steam_news: [{
    id: gid,
    gid,
    title,
    summary: `${title} summary`,
    date: 1700000000,
    url: `https://store.steampowered.com/news/app/55150/view/${gid}`,
  }],
});

const activityNewsTitle = (activity: any) => activity?.appActivityByDay?.[0]?.events?.[0]?.eventModel?.GetNameWithFallback?.();

type RepaintActivity = {
  appActivityByDay?: Array<{ events?: Array<{ preview?: { strSummary?: string } }> }>;
};

const installShortcut = (appId: number) => {
  const overview = {
    appid: appId,
    app_type: 1073741824,
    BIsShortcut: () => true,
    BIsModOrShortcut: () => true,
    steam_hw_compat_category_packed: 0,
  };
  (globalThis as Record<string, unknown>).appStore = {
    GetAppOverviewByAppID: (candidate: number) => candidate === appId ? overview : null,
  };
};

afterEach(() => {
  const host = globalThis as Record<string, unknown>;
  const eventIdsByApp = host.__deckyNativePartnerEventIdsByApp as Map<number, Set<string>> | undefined;
  eventIdsByApp?.forEach((_ids, appId) => clearDeckyNativeActivityForApp(appId));
  Array.from(deckyNativeActivityCache().keys()).forEach((appId) => clearDeckyNativeActivityForApp(appId));
  Object.keys(metadataCache).forEach((key) => delete metadataCache[key]);
  deckyNativeActivityCache().clear();
  deckyNativePartnerEventCache().clear();
  eventIdsByApp?.clear();
  metadataState.compatibilityRevision = 0;
  metadataState.compatibilityLifecycleGeneration = 0;
  patchInstallStatus.activity = "pending";
  mocks.refreshSteamActivityForApp.mockReset();
  mocks.currentSteamLanguage.mockReset();
  mocks.currentSteamLanguage.mockResolvedValue("english");
  configureActivityMetadataLoader(async () => undefined, () => false);
  delete host.appStore;
  delete host.appActivityStore;
  delete host.appDetailsStore;
  delete host.SteamClient;
  delete host.partnerEventStore;
  delete host.__deckyNativePartnerEventStore;
});

describe("activity compatibility refresh", () => {
  it("applies and publishes changed compatibility metadata", async () => {
    const appId = 9601;
    installShortcut(appId);
    metadataCache[String(appId)] = makeMetadata(null, 1);
    const refreshed = makeMetadata(null, 2);
    mocks.refreshSteamActivityForApp.mockResolvedValue(refreshed);
    const applyMetadata = vi.fn(() => true);
    configureActivityMetadataLoader(async () => undefined, applyMetadata);

    await steamActivityPayloadForApp(appId);
    await vi.waitFor(() => expect(applyMetadata).toHaveBeenCalledWith(appId));

    expect(metadataCache[String(appId)]).toBe(refreshed);
    expect(compatibilityRevisionSnapshot()).toBe(1);
  });

  it("does not apply or publish unchanged compatibility metadata", async () => {
    const appId = 9602;
    installShortcut(appId);
    metadataCache[String(appId)] = makeMetadata(3, 1);
    const refreshed = makeMetadata(3, 1);
    mocks.refreshSteamActivityForApp.mockResolvedValue(refreshed);
    const applyMetadata = vi.fn(() => true);
    configureActivityMetadataLoader(async () => undefined, applyMetadata);

    await steamActivityPayloadForApp(appId);
    await vi.waitFor(() => {
      expect(mocks.refreshSteamActivityForApp).toHaveBeenCalledWith(appId, "english");
      expect(metadataCache[String(appId)]).toBe(refreshed);
    });

    expect(applyMetadata).not.toHaveBeenCalled();
    expect(compatibilityRevisionSnapshot()).toBe(0);
  });

  it("applies and publishes a change limited to a per-device category", async () => {
    const appId = 9613;
    installShortcut(appId);
    metadataCache[String(appId)] = makeMetadata(null, 1, { steamos_compat_category: 2 });
    const refreshed = makeMetadata(null, 1, { steamos_compat_category: 1 });
    mocks.refreshSteamActivityForApp.mockResolvedValue(refreshed);
    const applyMetadata = vi.fn(() => true);
    configureActivityMetadataLoader(async () => undefined, applyMetadata);

    await steamActivityPayloadForApp(appId);
    await vi.waitFor(() => expect(applyMetadata).toHaveBeenCalledWith(appId));

    expect(metadataCache[String(appId)]).toBe(refreshed);
    expect(compatibilityRevisionSnapshot()).toBe(1);
  });

  it("rebuilds native Activity when only the news body language changed", async () => {
    const appId = 9609;
    const gid = "12345678901234567";
    installShortcut(appId);
    metadataCache[String(appId)] = makeNewsMetadata("Unchanged headline", gid);
    const translated = makeNewsMetadata("Unchanged headline", gid);
    translated.steam_news![0] = {
      ...translated.steam_news![0],
      summary: "Corps traduit",
      body: "Corps traduit",
      raw_body: "Corps traduit",
    };
    mocks.refreshSteamActivityForApp.mockResolvedValue(translated);

    await steamActivityPayloadForApp(appId);
    await vi.waitFor(() => {
      const activity = deckyNativeActivityCache().get(appId) as RepaintActivity | undefined;
      expect(activity?.appActivityByDay?.[0]?.events?.[0]?.preview?.strSummary).toBe("Corps traduit");
    });
  });

  it("rebuilds native Activity when only the Steam group arrived", async () => {
    const appId = 9835;
    const gid = "12345678901234569";
    installShortcut(appId);
    metadataCache[String(appId)] = makeNewsMetadata("Same post", gid);
    metadataCache[String(appId)].steam_news![0].announcement_gid = gid;
    const refreshed = makeNewsMetadata("Same post", gid);
    Object.assign(refreshed.steam_news![0], { announcement_gid: gid, clan_account_id: 37678930 });
    mocks.refreshSteamActivityForApp.mockResolvedValue(refreshed);

    await steamActivityPayloadForApp(appId);
    await vi.waitFor(() => {
      expect(deckyNativePartnerEventForGid(gid)?.clanSteamID.GetAccountID()).toBe(37678930);
    });
  });

  it("passes the current Steam language to the news refresh", async () => {
    const appId = 9610;
    installShortcut(appId);
    metadataCache[String(appId)] = makeMetadata(null, null);
    mocks.currentSteamLanguage.mockResolvedValue("french");
    mocks.refreshSteamActivityForApp.mockResolvedValue(makeMetadata(null, null));

    await steamActivityPayloadForApp(appId);

    await vi.waitFor(() => expect(mocks.refreshSteamActivityForApp).toHaveBeenCalledWith(appId, "french"));
  });

  it("uses the selected text language and the account country for Steam news", async () => {
    const appId = 9614;
    installShortcut(appId);
    metadataCache[String(appId)] = makeMetadata(null, null);
    mocks.getSteamTextLanguage.mockResolvedValueOnce("japanese");
    mocks.accountStoreCountry.mockReturnValueOnce("CA");
    mocks.refreshSteamActivityForApp.mockResolvedValue(makeMetadata(null, null));

    await steamActivityPayloadForApp(appId);

    await vi.waitFor(() => expect(mocks.refreshSteamActivityForApp).toHaveBeenCalledWith(appId, "japanese", "CA"));
  });

  it("keeps a late activity refresh inert after the plugin lifecycle ends", async () => {
    const appId = 9606;
    installShortcut(appId);
    const existing = makeMetadata(null, 1);
    const refreshed = makeMetadata(null, 2);
    metadataCache[String(appId)] = existing;
    const applyMetadata = vi.fn(() => true);
    configureActivityMetadataLoader(async () => undefined, applyMetadata);
    metadataState.compatibilityLifecycleGeneration = 1;
    let resolveRefresh!: (metadata: MetadataData | null) => void;
    mocks.refreshSteamActivityForApp.mockReturnValue(new Promise((resolve) => {
      resolveRefresh = resolve;
    }));

    await steamActivityPayloadForApp(appId);
    await vi.waitFor(() => expect(mocks.refreshSteamActivityForApp).toHaveBeenCalledWith(appId, "english"));
    metadataState.compatibilityLifecycleGeneration += 1;
    resolveRefresh(refreshed);
    await Promise.resolve();

    expect(metadataCache[String(appId)]).toBe(existing);
    expect(applyMetadata).not.toHaveBeenCalled();

    const nextAppId = 9607;
    installShortcut(nextAppId);
    metadataCache[String(nextAppId)] = existing;
    metadataState.compatibilityLifecycleGeneration += 1;
    mocks.refreshSteamActivityForApp.mockResolvedValue(refreshed);
    await steamActivityPayloadForApp(nextAppId);
    await vi.waitFor(() => expect(metadataCache[String(nextAppId)]).toBe(refreshed));
    expect(applyMetadata).toHaveBeenCalledWith(nextAppId);
  });

  it("does not restore metadata removed before a late refresh reply arrives", async () => {
    // Plugin replies can arrive out of commit order: the refresh saved first, Remove replied first.
    const appId = 9608;
    installShortcut(appId);
    metadataCache[String(appId)] = makeNewsMetadata("Old news", "12345678901234567");
    let resolveRefresh!: (metadata: MetadataData | null) => void;
    mocks.refreshSteamActivityForApp.mockReturnValue(new Promise((resolve) => {
      resolveRefresh = resolve;
    }));

    await steamActivityPayloadForApp(appId);
    await vi.waitFor(() => expect(mocks.refreshSteamActivityForApp).toHaveBeenCalledWith(appId, "english"));
    removeMetadataCacheEntry(appId);
    resolveRefresh(makeNewsMetadata("Fresh news", "22345678901234567"));
    for (let tick = 0; tick < 5; tick += 1) await Promise.resolve();

    expect(metadataCache[String(appId)]).toBeUndefined();
    expect(deckyNativeActivityCache().has(appId)).toBe(false);
  });
});

describe("synthetic native Activity contract", () => {
  // The refresh returns a Steam-shaped object; only these render fields are asserted.
  type RenderableEvent = { BCanRender: () => boolean; preview: { strTitle: string; strSummary: string } };
  const renderableEvents = (activity: unknown): RenderableEvent[] =>
    ((activity as { appActivityByDay?: Array<{ events?: RenderableEvent[] }> } | null)
      ?.appActivityByDay ?? []).flatMap((day) => day.events ?? []);

  it("keeps every injected announcement renderable for the Steam feed card", async () => {
    const appId = 9606;
    installShortcut(appId);
    metadataCache[String(appId)] = makeNewsMetadata("Renderable news", "12345678901234567");

    const events = renderableEvents(await refreshDeckyNativeActivityForApp(appId));

    expect(events.length).toBeGreaterThan(0);
    // Steam's feed filters and gates cards through event.BCanRender(), then draws
    // the body from event.preview.
    expect(events.every((event) => event.BCanRender() === true)).toBe(true);
    expect(events[0].preview.strTitle).toBe("Renderable news");
    expect(events[0].preview.strSummary).toBe("Renderable news summary");
  });
});

describe("synthetic native Activity event discussion URL", () => {
  // The refresh returns the Steam-shaped Activity tree; only the event model is drilled below.
  type RenderableActivity = { appActivityByDay?: Array<{ events?: Array<{ eventModel?: Record<string, unknown> }> }> };
  const partnerEvent = async (appId: number, metadata: MetadataData) => {
    installShortcut(appId);
    metadataCache[String(appId)] = metadata;
    const activity = await refreshDeckyNativeActivityForApp(appId) as unknown as RenderableActivity | null;
    return activity?.appActivityByDay?.[0]?.events?.[0]?.eventModel;
  };

  // Steam's event overlay (sp.js) reads these from eventModel while rendering the detail
  // modal. A missing method throws "TypeError: X is not a function" and the whole event
  // view fails; GetDiscussionURL was missing and crashed the matched-shortcut card.
  const overlayMethods = [
    "BEventCanShowBroadcastWidget",
    "BHasSubTitle",
    "BHasTag",
    "BImageNeedScreenshotFallback",
    "BIsEventActionEnabled",
    "BIsUnlistedEvent",
    "GetCategoryAsString",
    "GetDescriptionWithFallback",
    "GetDiscussionURL",
    "GetEndTimeAndDateUnixSeconds",
    "GetNameWithFallback",
    "GetPostTimeAndDateUnixSeconds",
    "GetStartTimeAndDateUnixSeconds",
    "GetSteamAwardCategory",
    "GetSteamAwardNomineeCategories",
    "GetSubTitle",
  ];

  it("exposes every partner-event method the native overlay calls", async () => {
    const event = await partnerEvent(9610, makeNewsMetadata("Overlay news", "12345678901234567"));

    const missing = overlayMethods.filter((name) => typeof event?.[name] !== "function");

    expect(missing).toEqual([]);
  });

  it("answers GetDiscussionURL with the community announcement page", async () => {
    const event = await partnerEvent(9611, makeNewsMetadata("Discussion news", "12345678901234567"));

    expect(typeof event?.GetDiscussionURL).toBe("function");
    expect((event?.GetDiscussionURL as () => unknown)()).toBe(
      "https://steamcommunity.com/games/55150/announcements/detail/12345678901234567",
    );
  });
});

describe("deckyNativePartnerEventDiscussionUrl", () => {
  const newsUrl = "https://store.steampowered.com/news/app/1942280/view/677389136248701284";

  it("prefers the community announcement page when the Steam appid and gid are known", () => {
    expect(deckyNativePartnerEventDiscussionUrl(1942280, "677389136248701284", newsUrl)).toBe(
      "https://steamcommunity.com/games/1942280/announcements/detail/677389136248701284",
    );
  });

  it("falls back to the news url when the appid or gid is unknown", () => {
    expect(deckyNativePartnerEventDiscussionUrl(1942280, "", newsUrl)).toBe(newsUrl);
    expect(deckyNativePartnerEventDiscussionUrl(0, "677389136248701284", newsUrl)).toBe(newsUrl);
  });

  it("returns an empty string like native when nothing is known", () => {
    expect(deckyNativePartnerEventDiscussionUrl(0, "", "")).toBe("");
  });
});

describe("mounted Activity repaint", () => {
  it("reads the observable Activity map for the requested shortcut only", async () => {
    const appId = 9612;
    const nativeAppId = 9613;
    (globalThis as Record<string, unknown>).appStore = {
      GetAppOverviewByAppID: (candidate: number) =>
        candidate === appId
          ? { appid: appId, app_type: 1073741824, BIsShortcut: () => true, BIsModOrShortcut: () => true }
          : candidate === nativeAppId
            ? { appid: nativeAppId, app_type: 0, BIsShortcut: () => false, BIsModOrShortcut: () => false }
            : null,
    };
    const reads: number[] = [];
    const store = {
      m_mapAppActivity: {
        get: (candidate: number) => {
          reads.push(candidate);
          return undefined;
        },
        set: () => undefined,
        has: () => false,
        delete: () => undefined,
      },
      GetAppActivity: vi.fn((_appId: number) => ({ nativeSteamActivity: true })),
    };
    (globalThis as Record<string, unknown>).appActivityStore = store;
    metadataCache[String(appId)] = makeNewsMetadata("Repaint card", "12345678901234567");
    await refreshDeckyNativeActivityForApp(appId, store);

    const unpatchers: Array<() => void> = [];
    installNativeActivityStorePatch(unpatchers);

    expect(store.GetAppActivity(appId)).toMatchObject({ __deckyNativeActivity: true });
    expect(reads).toEqual([appId]);

    expect(store.GetAppActivity(nativeAppId)).toEqual({ nativeSteamActivity: true });
    expect(reads).toEqual([appId]);

    unpatchers.splice(0).reverse().forEach((unpatch) => unpatch());
  });
});

describe("native Activity metadata removal", () => {
  it("removes stale injected cards for absent or empty metadata without disturbing other Activity", async () => {
    const appId = 9603;
    const otherNewsAppId = 9604;
    const nativeSteamAppId = 9605;
    const shortcuts = new Map<number, any>([
      [appId, {
        appid: appId,
        app_type: 1073741824,
        BIsShortcut: () => true,
        BIsModOrShortcut: () => true,
      }],
      [otherNewsAppId, {
        appid: otherNewsAppId,
        app_type: 1073741824,
        BIsShortcut: () => true,
        BIsModOrShortcut: () => true,
      }],
      [nativeSteamAppId, {
        appid: nativeSteamAppId,
        app_type: 0,
        BIsShortcut: () => false,
        BIsModOrShortcut: () => false,
      }],
    ]);
    (globalThis as Record<string, unknown>).appStore = {
      GetAppOverviewByAppID: (candidate: number) => shortcuts.get(candidate) || null,
    };
    const nativeSteamActivity = { nativeSteamActivity: true };
    const store = {
      m_mapAppActivity: new Map<number, any>([[nativeSteamAppId, nativeSteamActivity]]),
      GetAppActivity(appId: number) {
        return this.m_mapAppActivity.get(appId);
      },
    };
    const originalGetAppActivity = store.GetAppActivity;
    (globalThis as Record<string, unknown>).appActivityStore = store;
    const unpatchers: Array<() => void> = [];
    installNativeActivityStorePatch(unpatchers);

    metadataCache[String(appId)] = makeNewsMetadata("Old plugin card", "12345678901234567");
    metadataCache[String(otherNewsAppId)] = makeNewsMetadata("Other plugin card", "22345678901234567");
    await refreshDeckyNativeActivityForApp(appId, store);
    await refreshDeckyNativeActivityForApp(otherNewsAppId, store);

    expect(activityNewsTitle(store.GetAppActivity(appId))).toBe("Old plugin card");
    expect(activityNewsTitle(store.GetAppActivity(otherNewsAppId))).toBe("Other plugin card");
    expect(store.GetAppActivity(nativeSteamAppId)).toBe(nativeSteamActivity);

    delete metadataCache[String(appId)];
    await refreshDeckyNativeActivityForApp(appId, store);

    expect(originalGetAppActivity.call(store, appId)).toBeUndefined();
    expect(activityNewsTitle(store.GetAppActivity(otherNewsAppId))).toBe("Other plugin card");
    expect(store.GetAppActivity(nativeSteamAppId)).toBe(nativeSteamActivity);

    metadataCache[String(appId)] = makeNewsMetadata("Old plugin card", "12345678901234567");
    await refreshDeckyNativeActivityForApp(appId, store);
    metadataCache[String(appId)] = makeMetadata(null, null);
    await refreshDeckyNativeActivityForApp(appId, store);

    expect(originalGetAppActivity.call(store, appId)).toBeUndefined();
    metadataCache[String(appId)] = makeNewsMetadata("Old plugin card", "12345678901234567");
    await refreshDeckyNativeActivityForApp(appId, store);
    const nativeTargetActivity = { nativeTargetActivity: true };
    store.m_mapAppActivity.set(appId, nativeTargetActivity);
    delete metadataCache[String(appId)];
    await refreshDeckyNativeActivityForApp(appId, store);

    expect(originalGetAppActivity.call(store, appId)).toBe(nativeTargetActivity);
    metadataCache[String(appId)] = makeNewsMetadata("Restored plugin card", "32345678901234567");
    await refreshDeckyNativeActivityForApp(appId, store);
    expect(activityNewsTitle(store.GetAppActivity(appId))).toBe("Restored plugin card");
    expect(activityNewsTitle(store.GetAppActivity(otherNewsAppId))).toBe("Other plugin card");
    expect(store.GetAppActivity(nativeSteamAppId)).toBe(nativeSteamActivity);

    unpatchers.splice(0).reverse().forEach((unpatch) => unpatch());
  });

  it("patches the same Steam store again after a plugin reload", () => {
    const store = { GetAppActivity: (_appId: number) => undefined };
    const originalGetAppActivity = store.GetAppActivity;
    (globalThis as Record<string, unknown>).appActivityStore = store;
    for (let load = 0; load < 2; load += 1) {
      const unpatchers: Array<() => void> = [];
      installNativeActivityStorePatch(unpatchers);
      expect(store.GetAppActivity).not.toBe(originalGetAppActivity);
      unpatchers.splice(0).reverse().forEach((unpatch) => unpatch());
      expect(store.GetAppActivity).toBe(originalGetAppActivity);
    }
  });
});

describe("native news history navigation", () => {
  it("uses the replacement close for its tracked news entry after fifteen seconds", async () => {
    const appId = 9710;
    installShortcut(appId);
    metadataCache[String(appId)] = makeNewsMetadata("Tracked news", "42345678901234567");
    const activity = await refreshDeckyNativeActivityForApp(appId) as {
      appActivityByDay?: Array<{ events?: Array<{ eventModel?: { GID?: string } }> }>;
    } | null;
    const eventId = activity?.appActivityByDay?.[0]?.events?.[0]?.eventModel?.GID;
    expect(eventId).toBeTruthy();

    const host = globalThis as Record<string, unknown>;
    const originalRouter = host.Router;
    const originalWindow = host.window;
    const path = `/library/app/${appId}`;
    const browserWindow = {
      history: null,
      location: { pathname: path },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    const history: {
      location: { pathname: string; state: unknown };
      push: (target: string, state: unknown) => unknown;
      back: () => unknown;
      replace: (target: string, state: unknown) => unknown;
    } = {
      location: { pathname: path, state: null },
      push: vi.fn((_target: string, _state: unknown) => undefined),
      back: vi.fn(() => undefined),
      replace: vi.fn((_target: string, _state: unknown) => undefined),
    };
    history.replace = vi.fn((target: string, state: unknown) => {
      history.location = { pathname: target, state };
      browserWindow.location.pathname = target;
      return "replaced";
    });
    const originalReplace = history.replace;
    host.Router = { WindowStore: { GamepadUIMainWindowInstance: { m_history: history } } };
    host.window = browserWindow as unknown as Window;
    const state = { event_to_show: { appid: appId, eventid: eventId } };
    const unpatchers: Array<() => void> = [];
    vi.useFakeTimers();
    try {
      installNativeNewsHistoryRedirects(unpatchers);
      history.push(path, state);
      vi.advanceTimersByTime(16_000);
      history.replace(path, {});

      expect(history.back).not.toHaveBeenCalled();
      expect(originalReplace).toHaveBeenCalledTimes(2);

      history.push(path, state);
      history.replace("/library/app/9711", {});
      history.location = { pathname: path, state };
      history.replace(path, {});

      expect(history.back).toHaveBeenCalledTimes(1);
    } finally {
      unpatchers.splice(0).reverse().forEach((unpatch) => unpatch());
      vi.useRealTimers();
      if (originalRouter === undefined) delete host.Router;
      else host.Router = originalRouter;
      if (originalWindow === undefined) delete host.window;
      else host.window = originalWindow;
    }
  });

  it("uses the current browser route when replaceState omits its URL", async () => {
    const appId = 9712;
    installShortcut(appId);
    metadataCache[String(appId)] = makeNewsMetadata("Tracked browser news", "42345678901234568");
    const activity = await refreshDeckyNativeActivityForApp(appId) as {
      appActivityByDay?: Array<{ events?: Array<{ eventModel?: { GID?: string } }> }>;
    } | null;
    const eventId = activity?.appActivityByDay?.[0]?.events?.[0]?.eventModel?.GID;
    expect(eventId).toBeTruthy();

    const host = globalThis as Record<string, unknown>;
    const originalRouter = host.Router;
    const originalWindow = host.window;
    const path = `/library/app/${appId}`;
    const browserWindow = {
      history: null as unknown,
      location: { pathname: path },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    let state: unknown = null;
    const browserHistory = {
      get state() { return state; },
      back: vi.fn(),
      pushState: (_state: unknown, _title: string, _url?: string | URL | null) => undefined,
      replaceState: (nextState: unknown, _title: string, url?: string | URL | null) => {
        state = nextState;
        if (url) browserWindow.location.pathname = String(url);
      },
    };
    browserWindow.history = browserHistory;
    host.Router = undefined;
    host.window = browserWindow as unknown as Window;
    const unpatchers: Array<() => void> = [];
    try {
      installNativeNewsHistoryRedirects(unpatchers);
      browserHistory.pushState({ event_to_show: { eventid: eventId } }, "", path);
      browserHistory.replaceState({}, "");

      expect(browserHistory.back).not.toHaveBeenCalled();
    } finally {
      unpatchers.splice(0).reverse().forEach((unpatch) => unpatch());
      if (originalRouter === undefined) delete host.Router;
      else host.Router = originalRouter;
      if (originalWindow === undefined) delete host.window;
      else host.window = originalWindow;
    }
  });

  it("keeps a later window.history wrapper installed on unpatch", () => {
    const host = globalThis as Record<string, unknown>;
    const originalRouter = host.Router;
    const originalWindow = host.window;
    const originalPushState = vi.fn((_state: unknown, _title: string, _url?: string | URL | null) => "original");
    const browserHistory = {
      state: null as unknown,
      back: vi.fn(),
      pushState: originalPushState,
      replaceState: vi.fn(),
    };
    host.Router = undefined;
    host.window = {
      history: browserHistory,
      location: { pathname: "/library/home" },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as Window;
    const unpatchers: Array<() => void> = [];
    try {
      installNativeNewsHistoryRedirects(unpatchers);
      const pluginWrapper = browserHistory.pushState;
      const laterWrapper = vi.fn((state: unknown, title: string, url?: string | URL | null) =>
        pluginWrapper.call(browserHistory, state, title, url),
      );
      browserHistory.pushState = laterWrapper;

      unpatchers.splice(0).reverse().forEach((unpatch) => unpatch());
      (browserHistory as any).pushState(null, "", "/library/home");

      expect(laterWrapper).toHaveBeenCalledTimes(1);
      expect(originalPushState).toHaveBeenCalledTimes(1);
    } finally {
      unpatchers.splice(0).reverse().forEach((unpatch) => unpatch());
      if (originalRouter === undefined) delete host.Router;
      else host.Router = originalRouter;
      if (originalWindow === undefined) delete host.window;
      else host.window = originalWindow;
    }
  });
});

describe("synthetic PartnerEvent lifecycle", () => {
  it("is stored by reference in Steam's MobX event map, not deep-copied per key", async () => {
    const appId = 9711;
    const gid = "42345678901234567";
    const events = observable.map<string, unknown>();
    const host = globalThis as Record<string, unknown>;
    host.appStore = { GetAppOverviewByAppID: () => ({ appid: appId, app_type: 1073741824, BIsShortcut: () => true }) };
    host.partnerEventStore = { m_mapExistingEvents: events };
    metadataCache[String(appId)] = makeNewsMetadata("One post", gid);

    const activity = await refreshDeckyNativeActivityForApp(appId) as {
      appActivityByDay?: Array<{ events?: Array<{ eventModel?: unknown }> }>;
    } | null;
    const event = activity?.appActivityByDay?.[0]?.events?.[0]?.eventModel;
    expect(event).toBeDefined();
    expect(deckyNativePartnerEventCache().get(`old_announce_${gid}`)).toBe(event);
    await Promise.resolve();
    expect(events.size).toBeGreaterThan(1);
    for (const stored of events.values()) expect(stored).toBe(event);
    clearDeckyNativeActivityForApp(appId);
  });
  it("drops superseded and cleared app events from Steam indexes and unload", async () => {
    const appId = 9701;
    const otherAppId = 9702;
    const oldGid = "12345678901234567";
    const replacementGid = "22345678901234567";
    const otherGid = "32345678901234567";
    const shortcuts = new Map([
      [appId, { appid: appId, app_type: 1073741824, BIsShortcut: () => true }],
      [otherAppId, { appid: otherAppId, app_type: 1073741824, BIsShortcut: () => true }],
    ]);
    const partnerStore = {
      m_mapExistingEvents: new Map<string, unknown>(),
      m_mapAnnouncementBodyToEvent: new Map<string, string>(),
      m_mapAppIDToGIDs: new Map<number, string[]>(),
      m_mapClanToGIDs: new Map<number, string[]>(),
    };
    const host = globalThis as Record<string, unknown>;
    host.appStore = { GetAppOverviewByAppID: (candidate: number) => shortcuts.get(candidate) };
    host.partnerEventStore = partnerStore;
    metadataCache[String(appId)] = makeNewsMetadata("First old", oldGid);
    metadataCache[String(otherAppId)] = makeNewsMetadata("Other", otherGid);

    const firstActivity = await refreshDeckyNativeActivityForApp(appId) as {
      appActivityByDay?: Array<{ events?: Array<{ eventModel?: unknown }> }>;
    } | null;
    const otherActivity = await refreshDeckyNativeActivityForApp(otherAppId) as {
      appActivityByDay?: Array<{ events?: Array<{ eventModel?: unknown }> }>;
    } | null;
    expect(firstActivity?.appActivityByDay?.[0]?.events?.[0]?.eventModel).toBeDefined();
    expect(otherActivity?.appActivityByDay?.[0]?.events?.[0]?.eventModel).toBeDefined();
    await Promise.resolve();
    expect(partnerStore.m_mapExistingEvents.has(`old_announce_${oldGid}`)).toBe(true);
    expect(partnerStore.m_mapAppIDToGIDs.get(55150)).toEqual(
      expect.arrayContaining([`old_announce_${oldGid}`, `old_announce_${otherGid}`]),
    );

    metadataCache[String(appId)] = makeNewsMetadata("First replacement", replacementGid);
    const replacementActivity = await refreshDeckyNativeActivityForApp(appId) as {
      appActivityByDay?: Array<{ events?: Array<{ eventModel?: unknown }> }>;
    } | null;
    expect(replacementActivity?.appActivityByDay?.[0]?.events?.[0]?.eventModel).toBeDefined();
    await Promise.resolve();
    expect(deckyNativePartnerEventCache().has(`old_announce_${oldGid}`)).toBe(false);
    expect(partnerStore.m_mapExistingEvents.has(`old_announce_${oldGid}`)).toBe(false);
    expect(partnerStore.m_mapAnnouncementBodyToEvent.has(`old_announce_${oldGid}`)).toBe(false);
    expect(partnerStore.m_mapAppIDToGIDs.get(55150)).toEqual(
      expect.arrayContaining([`old_announce_${replacementGid}`, `old_announce_${otherGid}`]),
    );
    expect(partnerStore.m_mapAppIDToGIDs.get(55150)).not.toContain(`old_announce_${oldGid}`);

    clearDeckyNativeActivityForApp(appId);
    expect(deckyNativePartnerEventCache().has(`old_announce_${replacementGid}`)).toBe(false);
    expect(partnerStore.m_mapAppIDToGIDs.get(55150)).toEqual([`old_announce_${otherGid}`]);

    host.SteamClient = {};
    host.appDetailsStore = {};
    const unpatchers: Array<() => void> = [];
    try {
      installNativePartnerEventStorePatch(unpatchers);
    } finally {
      unpatchers.splice(0).reverse().forEach((unpatch) => unpatch());
    }
    expect(deckyNativePartnerEventCache().size).toBe(0);
    expect(partnerStore.m_mapExistingEvents.size).toBe(0);
    expect(partnerStore.m_mapAnnouncementBodyToEvent.size).toBe(0);
    expect(partnerStore.m_mapAppIDToGIDs.size).toBe(0);
    expect(partnerStore.m_mapClanToGIDs.size).toBe(0);
  });
});

describe("lazy native PartnerEvent posts", () => {
  const makeMultiNewsMetadata = (gids: string[]): MetadataData => ({
    ...makeMetadata(null, null),
    steam_appid: 55150,
    steam_news: gids.map((gid, index) => ({
      id: gid,
      gid,
      title: `Post ${gid}`,
      summary: `Summary ${gid}`,
      date: 1700000000 - index * 86400,
      url: `https://store.steampowered.com/news/app/55150/view/${gid}`,
    })),
  });
  const activityEvents = (activity: unknown) => ((activity as {
    appActivityByDay?: Array<{ events?: any[] }>;
  } | null)?.appActivityByDay ?? []).flatMap((day) => day.events ?? []);

  it("builds one post on first read and memoizes eventModel and preview", async () => {
    const appId = 9820;
    const gids = ["11111111111111111", "22222222222222222", "33333333333333333"];
    const events = new Map<string, unknown>();
    const host = globalThis as Record<string, unknown>;
    installShortcut(appId);
    host.partnerEventStore = { m_mapExistingEvents: events };
    metadataCache[String(appId)] = makeMultiNewsMetadata(gids);

    const activity = await refreshDeckyNativeActivityForApp(appId);
    const cards = activityEvents(activity);
    expect(cards).toHaveLength(3);
    expect(deckyNativePartnerEventCache().size).toBe(0);
    expect(events.size).toBe(0);

    const preview = cards[0].preview;
    const model = cards[0].eventModel;
    expect(model.GID).toBe(`old_announce_${gids[0]}`);
    expect(deckyNativePartnerEventCache().has(`old_announce_${gids[0]}`)).toBe(true);
    expect(deckyNativePartnerEventCache().has(`old_announce_${gids[1]}`)).toBe(false);
    expect(new Set(deckyNativePartnerEventCache().values()).size).toBe(1);
    expect(cards[0].eventModel).toBe(model);
    expect(cards[0].preview).toBe(preview);
    expect(events.size).toBe(0);
  });

  it("registers a built post in Steam's store only after a microtask", async () => {
    const appId = 9821;
    const gid = "12345678901234570";
    const events = new Map<string, unknown>();
    const host = globalThis as Record<string, unknown>;
    installShortcut(appId);
    host.partnerEventStore = { m_mapExistingEvents: events };
    metadataCache[String(appId)] = makeNewsMetadata("Deferred post", gid);

    const activity = await refreshDeckyNativeActivityForApp(appId);
    const event = activityEvents(activity)[0].eventModel;
    expect(event).toBeDefined();
    expect(events.size).toBe(0);
    await Promise.resolve();
    expect(events.get(`old_announce_${gid}`)).toBe(event);
  });

  it("returns unbuilt posts by numeric and old-announce gids", async () => {
    const appId = 9822;
    const gids = ["21111111111111111", "22222222222222223"];
    installShortcut(appId);
    metadataCache[String(appId)] = makeMultiNewsMetadata(gids);
    const cards = activityEvents(await refreshDeckyNativeActivityForApp(appId));
    expect(deckyNativePartnerEventCache().size).toBe(0);

    const byNumeric = deckyNativePartnerEventForGid(gids[0]);
    expect(cards[0].eventModel).toBe(byNumeric);
    expect(byNumeric?.appid).toBe(appId);
    expect(byNumeric?.GID).toBe(`old_announce_${gids[0]}`);
    const byOldAnnounce = deckyNativePartnerEventForGid(`old_announce_${gids[1]}`);
    expect(byOldAnnounce?.appid).toBe(appId);
    expect(byOldAnnounce?.GID).toBe(`old_announce_${gids[1]}`);
  });

  it("lists unbuilt posts from GetClanEventGIDsForApp", async () => {
    const appId = 9823;
    const gids = ["31111111111111111", "32222222222222222", "33333333333333333"];
    const host = globalThis as Record<string, unknown>;
    const partnerStore = {
      GetClanEventGIDsForApp: (_appId: number) => ["native-gid"],
      m_mapExistingEvents: new Map<string, unknown>(),
    };
    installShortcut(appId);
    host.partnerEventStore = partnerStore;
    host.SteamClient = {};
    host.appDetailsStore = {};
    metadataCache[String(appId)] = makeMultiNewsMetadata(gids);
    await refreshDeckyNativeActivityForApp(appId);
    expect(deckyNativePartnerEventCache().size).toBe(0);

    const unpatchers: Array<() => void> = [];
    try {
      installNativePartnerEventStorePatch(unpatchers);
      const listed = partnerStore.GetClanEventGIDsForApp(appId);
      expect(listed).toEqual(expect.arrayContaining(["native-gid", ...gids.map((gid) => `old_announce_${gid}`)]));
    } finally {
      unpatchers.splice(0).reverse().forEach((unpatch) => unpatch());
    }
  });

  it("keeps the latest shortcut's pending posts when the other shortcut clears", async () => {
    const firstAppId = 9824;
    const secondAppId = 9825;
    const sharedGid = "44444444444444444";
    const secondGid = "55555555555555555";
    const host = globalThis as Record<string, unknown>;
    host.appStore = {
      GetAppOverviewByAppID: (candidate: number) =>
        candidate === firstAppId || candidate === secondAppId
          ? { appid: candidate, app_type: 1073741824, BIsShortcut: () => true }
          : null,
    };
    metadataCache[String(firstAppId)] = makeMultiNewsMetadata([sharedGid]);
    metadataCache[String(secondAppId)] = makeMultiNewsMetadata([sharedGid, secondGid]);

    await refreshDeckyNativeActivityForApp(firstAppId);
    await refreshDeckyNativeActivityForApp(secondAppId);
    clearDeckyNativeActivityForApp(firstAppId);
    const shared = deckyNativePartnerEventForGid(sharedGid);
    expect(shared?.appid).toBe(secondAppId);
    const second = deckyNativePartnerEventForGid(secondGid);
    expect(second?.appid).toBe(secondAppId);
  });

  it("returns an old post after its activity cleared without caching it", async () => {
    const appId = 9826;
    const gid = "66666666666666666";
    const partnerStore = { m_mapExistingEvents: new Map<string, unknown>() };
    const host = globalThis as Record<string, unknown>;
    installShortcut(appId);
    host.partnerEventStore = partnerStore;
    metadataCache[String(appId)] = makeNewsMetadata("Cleared post", gid);

    const activity = await refreshDeckyNativeActivityForApp(appId);
    const event = activityEvents(activity)[0];
    clearDeckyNativeActivityForApp(appId);
    const model = event.eventModel;
    expect(model.GID).toBe(`old_announce_${gid}`);
    await Promise.resolve();
    expect(deckyNativePartnerEventCache().size).toBe(0);
    const idsByApp = host.__deckyNativePartnerEventIdsByApp as Map<number, Set<string>> | undefined;
    expect(idsByApp?.get(appId)).toBeUndefined();
    expect(idsByApp?.size ?? 0).toBe(0);
    expect(partnerStore.m_mapExistingEvents.size).toBe(0);
  });

  it("does not register a post that was cleared before the microtask ran", async () => {
    const appId = 9828;
    const partnerStore = { m_mapExistingEvents: new Map<string, unknown>() };
    installShortcut(appId);
    (globalThis as Record<string, unknown>).partnerEventStore = partnerStore;
    metadataCache[String(appId)] = makeNewsMetadata("Cleared at once", "88888888888888888");

    const card = activityEvents(await refreshDeckyNativeActivityForApp(appId))[0];
    expect(card.eventModel).toBeDefined();
    clearDeckyNativeActivityForApp(appId);
    await Promise.resolve();
    expect(partnerStore.m_mapExistingEvents.size).toBe(0);
  });

  it("unload removes an activity whose posts were never built from Steam's activity store", async () => {
    const appId = 9827;
    const steamAppId = 55150;
    const nativeActivity = { nativeSteamActivity: true };
    const store = { m_mapAppActivity: new Map<number, unknown>([[steamAppId, nativeActivity]]) };
    const host = globalThis as Record<string, unknown>;
    installShortcut(appId);
    host.appActivityStore = store;
    host.partnerEventStore = { m_mapExistingEvents: new Map<string, unknown>() };
    host.SteamClient = {};
    host.appDetailsStore = {};
    metadataCache[String(appId)] = makeNewsMetadata("Unread post", "77777777777777777");
    await refreshDeckyNativeActivityForApp(appId, store);
    expect(store.m_mapAppActivity.has(appId)).toBe(true);

    const unpatchers: Array<() => void> = [];
    try {
      installNativePartnerEventStorePatch(unpatchers);
    } finally {
      unpatchers.splice(0).reverse().forEach((unpatch) => unpatch());
    }
    expect(store.m_mapAppActivity.has(appId)).toBe(false);
    expect(store.m_mapAppActivity.get(steamAppId)).toBe(nativeActivity);
  });
});

describe("native PartnerEvent store discovery cache", () => {
  it("reuses the discovered store and retries after a miss", async () => {
    // Static imports would share the module-level cache; reset modules to isolate this test.
    vi.resetModules();
    const { clearDeckyNativeActivityForApp, installNativePartnerEventStorePatch } = await import("./activity");
    const { deckyNativePartnerEventCache } = await import("./core");
    const { findModuleChild } = await import("@decky/ui");
    const find = vi.mocked(findModuleChild);
    find.mockReset();
    const host = globalThis as Record<string, unknown>;
    const store = {
      GetClanEventModel: vi.fn(),
      m_mapExistingEvents: new Map<string, unknown>(),
    };
    host.SteamClient = {};
    host.appStore = {};
    host.appDetailsStore = {};
    find.mockReturnValueOnce(undefined).mockReturnValue(store);
    const unpatchers: Array<() => void> = [];
    try {
      const event = { __deckyNativePartnerEvent: true, appid: 1, GID: "old_announce_123" };
      // A game without injected events needs no store, so a full library does no scans.
      clearDeckyNativeActivityForApp(1);
      expect(find).not.toHaveBeenCalled();
      deckyNativePartnerEventCache().set("old_announce_123", event as unknown as NativePartnerEvent);
      clearDeckyNativeActivityForApp(1);
      expect(find).toHaveBeenCalledTimes(1);

      installNativePartnerEventStorePatch(unpatchers);
      expect(find).toHaveBeenCalledTimes(2);
      expect(Reflect.get(store, "__deckyNativePartnerEventsPatched")).toBe(true);

      deckyNativePartnerEventCache().set("old_announce_123", event as unknown as NativePartnerEvent);
      store.m_mapExistingEvents.set("old_announce_123", event);
      clearDeckyNativeActivityForApp(1);
      expect(store.m_mapExistingEvents.has("old_announce_123")).toBe(false);
      expect(find).toHaveBeenCalledTimes(2);
    } finally {
      unpatchers.splice(0).reverse().forEach((unpatch) => unpatch());
      find.mockReset();
      delete host.SteamClient;
      delete host.appStore;
      delete host.appDetailsStore;
      delete host.__deckyNativePartnerEventStore;
      delete host.__deckyNativePartnerEventIdsByApp;
    }
  });
});

describe("steamHttpHelperFromModule", () => {
  class HttpHelper {
    AxiosWrapper() { return undefined; }
    get() { return undefined; }
    post() { return undefined; }
  }

  it("finds the helper under any export name, as stable (g) and beta (Ij) name it", () => {
    const stable = new HttpHelper();
    const beta = new HttpHelper();
    expect(steamHttpHelperFromModule({ g: stable })).toBe(stable);
    expect(steamHttpHelperFromModule({ a: 1, Ij: beta })).toBe(beta);
  });

  it("still finds a helper whose get/post the plugin already replaced", () => {
    const helper = new HttpHelper() as any;
    helper.get = () => "patched";
    expect(steamHttpHelperFromModule({ g: helper })).toBe(helper);
  });

  it("ignores plain get/post objects and axios-style clients without AxiosWrapper", () => {
    const plain = { get: () => undefined, post: () => undefined };
    const axiosLike = { get: () => undefined, post: () => undefined, request: () => undefined };
    expect(steamHttpHelperFromModule({ g: plain, v: axiosLike })).toBeUndefined();
    expect(steamHttpHelperFromModule(null)).toBeUndefined();
  });
});

describe("post types", () => {
  const host = globalThis as Record<string, unknown>;
  const postOfType = async (type: number) => {
    const appId = 9830;
    const gid = `101010101010101${String(type).padStart(2, "0")}`;
    installShortcut(appId);
    metadataCache[String(appId)] = makeNewsMetadata(`Post ${type}`, gid);
    metadataCache[String(appId)].steam_news![0].event_type = type;
    await refreshDeckyNativeActivityForApp(appId);
    return deckyNativePartnerEventForGid(gid);
  };
  afterEach(() => {
    delete host.LocalizationManager;
  });

  it.each([10, 11, 16, 21, 22, 26, 27, 29, 30, 31, 32, 33])("type %i keeps its type and gets Steam's name", async (type) => {
    host.LocalizationManager = { LocalizeString: (token: string) => `Steam ${token}` };
    const post = await postOfType(type);
    expect(post.GetEventType()).toBe(type);
    expect(post.GetCategoryAsString()).toBe(`Steam #PartnerEvent_${type}`);
  });

  it.each([12, 13, 14, 15, 23, 24, 25, 35])("type %i keeps the plugin's own name", async (type) => {
    host.LocalizationManager = { LocalizeString: (token: string) => `Steam ${token}` };
    const post = await postOfType(type);
    expect(post.GetEventType()).toBe(type);
    expect(post.GetCategoryAsString()).toMatch(/^activity\.(?!news)/);
  });

  it.each([20, 34, 99])("type %i becomes news", async (type) => {
    expect((await postOfType(type)).GetEventType()).toBe(28);
  });

  it.each([
    ["is missing", undefined],
    ["fails", { LocalizeString: () => { throw new Error("not ready"); } }],
    ["returns the token", { LocalizeString: (token: string) => token }],
  ])("falls back to News when Steam's text %s", async (_case, manager) => {
    host.LocalizationManager = manager;
    const post = await postOfType(29);
    expect(post.GetEventType()).toBe(29);
    expect(post.GetCategoryAsString()).toBe("activity.news");
  });
});

describe("votes on plugin news posts", () => {
  it("go to the group that posted them and change the shown count", async () => {
    const appId = 9831;
    const gid = "99999999999999998";
    installShortcut(appId);
    const metadata = makeNewsMetadata("Post with a group", gid);
    Object.assign(metadata.steam_news![0], {
      announcement_gid: gid, clan_account_id: 37678930, upvotes: 880, downvotes: 0,
    });
    metadataCache[String(appId)] = metadata;
    await refreshDeckyNativeActivityForApp(appId);
    const post = deckyNativePartnerEventForGid(gid);
    expect(post.clanSteamID.ConvertTo64BitString()).toBe("103582791467200338");
    const send = vi.fn(async () => ({ GetEResult: () => 1 }));
    const service = { RateClanAnnouncement: send };
    const unpatchers: Array<() => void> = [];
    installNewsVoteBlock(unpatchers, service);
    try {
      post.UpdateVoteCount("up", 1);
      const request = { announcementid: post.AnnouncementGID, vote_up: true, clan_accountid: post.clanSteamID.GetAccountID() };
      expect((await (service.RateClanAnnouncement as any)({}, request)).GetEResult()).toBe(1);
      expect(send).toHaveBeenCalledExactlyOnceWith({}, { announcementid: gid, vote_up: true, clan_accountid: 37678930 });
      expect([post.nVotesUp, post.nVotesDown]).toEqual([881, 0]);
      // Steam switches a vote by taking back the old one first.
      post.UpdateVoteCount("up", -1);
      post.UpdateVoteCount("down", 1);
      expect([post.nVotesUp, post.nVotesDown]).toEqual([880, 1]);
      // The opened post is a copy; its vote must name the same announcement and change the same count.
      const opened = deckyNativePartnerEventForGid(`old_announce_${gid}`, true);
      expect(opened).not.toBe(post);
      expect([opened.AnnouncementGID, opened.announcement_gid, opened.GetAnnouncementGID()]).toEqual([gid, gid, gid]);
      opened.UpdateVoteCount("up", 1);
      expect([opened.nVotesUp, post.nVotesUp]).toEqual([881, 881]);
    } finally {
      unpatchers.splice(0).reverse().forEach((unpatch) => unpatch());
    }
  });

  it("tell Steam's page when the count changes", async () => {
    const appId = 9833;
    const gid = "99999999999999995";
    installShortcut(appId);
    (globalThis as Record<string, unknown>).__deckyNativePartnerEventStore = { m_mapExistingEvents: observable.map() };
    const metadata = makeNewsMetadata("Post with a group", gid);
    Object.assign(metadata.steam_news![0], { announcement_gid: gid, clan_account_id: 37678930, upvotes: 5 });
    metadataCache[String(appId)] = metadata;
    await refreshDeckyNativeActivityForApp(appId);
    const post = deckyNativePartnerEventForGid(gid);
    const shown: number[] = [];
    const stop = autorun(() => shown.push(post.nVotesUp));
    post.UpdateVoteCount("up", 1);
    stop();
    expect(shown).toEqual([5, 6]);
  });

  it.each([
    ["a plain object", { set: () => undefined }],
    ["not constructible", { set: () => undefined, constructor: () => undefined }],
  ])("still count when Steam's event list is %s", async (_case, events) => {
    const appId = 9836;
    const gid = "99999999999999992";
    installShortcut(appId);
    (globalThis as Record<string, unknown>).__deckyNativePartnerEventStore = { m_mapExistingEvents: events };
    const metadata = makeNewsMetadata("Post with a group", gid);
    Object.assign(metadata.steam_news![0], { announcement_gid: gid, clan_account_id: 37678930, upvotes: 5 });
    metadataCache[String(appId)] = metadata;
    await refreshDeckyNativeActivityForApp(appId);
    const post = deckyNativePartnerEventForGid(gid);
    post.UpdateVoteCount("up", 1);
    expect(post.nVotesUp).toBe(6);
  });

  it.each([undefined, "0", "99999999999999993"])("have no group when the announcement ID is %s", async (announcementGid) => {
    const appId = 9834;
    const gid = "99999999999999994";
    installShortcut(appId);
    const metadata = makeNewsMetadata("Post without an announcement", gid);
    Object.assign(metadata.steam_news![0], { announcement_gid: announcementGid, clan_account_id: 37678930 });
    metadataCache[String(appId)] = metadata;
    await refreshDeckyNativeActivityForApp(appId);
    expect(deckyNativePartnerEventForGid(gid).clanSteamID.GetAccountID()).toBe(0);
  });

  it("do not add our posts to the group's own lists", async () => {
    const appId = 9832;
    const gid = "99999999999999997";
    const host = globalThis as Record<string, unknown>;
    const group = { GetAccountID: () => 37678930 };
    const partnerStore = {
      GetClanEventGIDs: (_clan: unknown) => ["native-gid"],
      GetRankedClanEvents: (_clan: unknown, _appId?: number) => [{ GID: "native-gid" }],
      m_mapExistingEvents: new Map<string, unknown>(),
      m_mapClanToGIDs: new Map<number, string[]>(),
    };
    installShortcut(appId);
    host.partnerEventStore = partnerStore;
    host.SteamClient = {};
    host.appDetailsStore = {};
    const metadata = makeNewsMetadata("Post with a group", gid);
    Object.assign(metadata.steam_news![0], { announcement_gid: gid, clan_account_id: 37678930 });
    metadataCache[String(appId)] = metadata;
    await refreshDeckyNativeActivityForApp(appId);
    expect(deckyNativePartnerEventForGid(gid).clanSteamID.GetAccountID()).toBe(37678930);
    await Promise.resolve();
    const unpatchers: Array<() => void> = [];
    try {
      installNativePartnerEventStorePatch(unpatchers);
      expect(partnerStore.m_mapExistingEvents.has(`old_announce_${gid}`)).toBe(true);
      expect(partnerStore.m_mapClanToGIDs.size).toBe(0);
      expect(partnerStore.GetClanEventGIDs(group)).toEqual(["native-gid"]);
      expect(partnerStore.GetRankedClanEvents(group, 55150)).toEqual([{ GID: "native-gid" }]);
    } finally {
      unpatchers.splice(0).reverse().forEach((unpatch) => unpatch());
    }
  });

  it("are never sent without a group, and Steam's own votes still are", async () => {
    const appId = 9829;
    const gid = "99999999999999999";
    installShortcut(appId);
    metadataCache[String(appId)] = makeNewsMetadata("Rated post", gid);
    await refreshDeckyNativeActivityForApp(appId);
    const post = deckyNativePartnerEventForGid(gid);
    const send = vi.fn(async (_transport: unknown, _request: unknown) => ({ GetEResult: () => 1 }));
    const service = { RateClanAnnouncement: send };
    // Steam updates the count first and then sends the vote.
    const vote = async () => {
      post.UpdateVoteCount("up", 1);
      return (await service.RateClanAnnouncement({}, {
        announcementid: post.AnnouncementGID,
        vote_up: true,
        clan_accountid: post.clanSteamID.GetAccountID(),
      })).GetEResult();
    };
    const unpatchers: Array<() => void> = [];
    await expect(vote()).rejects.toThrow();
    installNewsVoteBlock(unpatchers, service);
    try {
      expect(await vote()).not.toBe(1);
      expect(post.nVotesUp).toBe(0);
      expect(send).not.toHaveBeenCalled();
      const real = { announcementid: gid, vote_up: true, clan_accountid: 37678930 };
      expect((await service.RateClanAnnouncement({}, real)).GetEResult()).toBe(1);
      expect(send).toHaveBeenCalledExactlyOnceWith({}, real);
    } finally {
      unpatchers.splice(0).reverse().forEach((unpatch) => unpatch());
    }
    await expect(vote()).rejects.toThrow();
    expect(send).toHaveBeenCalledOnce();
  });
});

describe("PublishedFile.GetUserVoteSummary Rolldown fallback", () => {
  it("short-circuits synthetic Decky community vote lookups and forwards real IDs", async () => {
    const realCall = vi.fn(async (_transport: unknown, _msg: unknown) => ({
      BSuccess: () => true,
      Body: () => ({ summaries: () => [] as Array<{ toObject: () => Record<string, unknown> }> }),
    }));
    const publishedFileService = {
      Vote: vi.fn(),
      GetUserVoteSummary: realCall,
    };
    expect(isPublishedFileVoteService(publishedFileService)).toBe(true);
    expect(isPublishedFileVoteService({ GetUserVoteSummary: realCall })).toBe(false);

    vi.stubGlobal("DFL", {
      findVar: (predicate: (candidate: unknown) => boolean) =>
        predicate(publishedFileService) ? publishedFileService : undefined,
    });
    const unpatchers: Array<() => void> = [];
    try {
      installCommunityFeedPatch(unpatchers);
      const syntheticId = "90909000123456789";
      const syntheticMsg = { Body: () => ({ publishedfileids: () => [syntheticId] }) };
      const syntheticRes = await publishedFileService.GetUserVoteSummary({}, syntheticMsg);
      expect(realCall).not.toHaveBeenCalled();
      expect(syntheticRes.Body().summaries().map((s: any) => s.toObject())).toEqual([
        { publishedfileid: syntheticId, vote_for: false, vote_against: false, reported: false },
      ]);

      const realMsg = { Body: () => ({ publishedfileids: () => ["12345678"] }) };
      await publishedFileService.GetUserVoteSummary({}, realMsg);
      expect(realCall).toHaveBeenCalledTimes(1);
    } finally {
      unpatchers.splice(0).reverse().forEach((unpatch) => unpatch());
      vi.unstubAllGlobals();
    }
  });
});
