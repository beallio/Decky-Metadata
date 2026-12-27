import { callOriginal, findModuleChild, replacePatch } from "@decky/ui";
import { findSteamVar } from "./steamUiModules";
import { frontendLog, getCommunityFallbackPage, getMetadata, refreshSteamActivityForApp } from "../backend";
import { requestedCommunityPage, resolveCommunityRequest } from "../communityFeed";
import { rewriteCommunityFeedUrlForSteamApp } from "../communityFeedUrl";
import { MetadataData, NativePartnerEvent, NativePartnerEventStore } from "../types";
import * as log from "../log";
import { t } from "../i18n";
import { effectiveSteamTextLanguage, steamTextArgs } from "../settings/steamTextLanguage";
import { createActivityRefreshGate } from "./activityRefreshGate";
import { steamText } from "./steamText";
import {
  DECKY_NATIVE_PARTNER_STORE_WINDOW_KEY,
  DECKY_NATIVE_ACTIVITY_WINDOW_KEY,
  Unpatch,
  activityAppIdFromUrl,
  compatibilityLifecycleSnapshot,
  currentGameDetailAppId,
  currentRoutePath,
  deckyNativeActivityCache,
  deckyNativePartnerEventCache,
  deckyNativePartnerEventStore,
  gameDetailAppIdFromPath,
  getOverview,
  hasActivityStore,
  hasSteamInternals,
  historyPathFromArgs,
  historyStateFromArgs,
  isNonSteamApp,
  isCompatibilityLifecycleCurrent,
  metadataCache,
  notifyCompatibilityRevision,
  setMetadataCacheEntry,
  patchInstallStatus,
  patchMethod,
  rewriteSteamLinkToMatchedApp,
  rewriteSteamwebNavState,
  steamInternals,
  metadataRemovalSnapshot,
} from "./core";

let ensureMetadataCacheFn: () => Promise<void> = async () => undefined;
let applyMetadataFn: (appId: number) => boolean = () => false;
export const configureActivityMetadataLoader = (
  ensureMetadataCache: () => Promise<void>,
  applyMetadata: (appId: number) => boolean,
) => {
  ensureMetadataCacheFn = ensureMetadataCache;
  applyMetadataFn = applyMetadata;
};

const activityRefreshGate = createActivityRefreshGate();

/** One full-record read per summary object; Steam's activity getters can ask many times. */
const fullMetadataLoads = new WeakMap<MetadataData, Promise<MetadataData | undefined>>();

/**
 * The all-records load leaves out non-empty news (no `steam_news` key). Load the full record
 * once it is needed; a newer cache entry written meanwhile wins. A failed read resolves to the
 * summary, so callers must treat a missing `steam_news` key as "not loaded".
 */
export const fullMetadataForApp = (appId: number): Promise<MetadataData | undefined> => {
  const key = String(appId);
  const summary = metadataCache[key];
  if (!summary || "steam_news" in summary) return Promise.resolve(summary);
  let load = fullMetadataLoads.get(summary);
  if (!load) {
    load = getMetadata(appId)
      .then((full) => {
        if (full && metadataCache[key] === summary) setMetadataCacheEntry(appId, full);
      })
      .catch((error) => log.info("activity", "full metadata load failed", error))
      .then(() => metadataCache[key])
      .finally(() => fullMetadataLoads.delete(summary));
    fullMetadataLoads.set(summary, load);
  }
  return load;
};

const maybeRefreshSteamNewsForApp = (appId: number) => {
  const lifecycleGeneration = compatibilityLifecycleSnapshot();
  if (!isCompatibilityLifecycleCurrent(lifecycleGeneration)) return;
  if (!appId || !isNonSteamApp(getOverview(appId))) return;
  const enrichedAt = Number(metadataCache[String(appId)]?.steam_news_enriched_at || 0);
  const nowMs = Date.now();
  if (!activityRefreshGate.shouldAttempt(appId, nowMs, enrichedAt)) return;
  activityRefreshGate.markAttempt(appId, nowMs);
  void (async () => {
    try {
      const previous = metadataCache[String(appId)];
      const removals = metadataRemovalSnapshot(appId);
      const refreshed = await refreshSteamActivityForApp(appId, ...steamTextArgs(await effectiveSteamTextLanguage()));
      if (!isCompatibilityLifecycleCurrent(lifecycleGeneration)) return;
      if (!refreshed || metadataRemovalSnapshot(appId) !== removals) return;
      // Steam often translates only the body while the headline stays English.
      const newsKey = (metadata?: MetadataData | null) =>
        JSON.stringify((metadata?.steam_news || []).map((item) => [
          item.id,
          item.gid,
          item.title,
          item.date,
          item.event_type,
          item.clan_account_id,
          item.summary,
          item.body,
          item.raw_body,
        ]));
      const changed = newsKey(previous) !== newsKey(refreshed);
      const compatibilityChanged =
        previous?.deck_compat_override !== refreshed.deck_compat_override ||
        previous?.deck_compat_category !== refreshed.deck_compat_category ||
        previous?.steamos_compat_category !== refreshed.steamos_compat_category ||
        previous?.steam_machine_compat_category !== refreshed.steam_machine_compat_category ||
        previous?.steam_frame_compat_category !== refreshed.steam_frame_compat_category;
      setMetadataCacheEntry(appId, refreshed);
      if (compatibilityChanged) {
        applyMetadataFn(appId);
        notifyCompatibilityRevision();
      }
      if (changed) await refreshDeckyNativeActivityForApp(appId);
    } catch (error) {
      log.info("activity", "per-app news refresh failed", error);
    } finally {
      activityRefreshGate.markSettled(appId);
    }
  })();
};

const isDeckyCommunityId = (value: unknown) =>
  typeof value === "string" && value.startsWith("90909");

const deckyActivityId = (appId: number, index: number, date: number) =>
  `decky-activity-${appId}-${date || 0}-${index}`;

const numericSteamNewsGid = (value: unknown) => {
  const text = String(value || "");
  const direct = text.match(/^\d{8,}$/);
  if (direct) return direct[0];
  const fromUrl = text.match(/(?:announcements\/detail|news\/app\/\d+\/view)\/(\d{8,})/i);
  if (fromUrl?.[1]) return fromUrl[1];
  const fromOldAnnouncement = text.match(/old_announce_(\d{8,})/i);
  if (fromOldAnnouncement?.[1]) return fromOldAnnouncement[1];
  const anyNumericGid = text.match(/\b(\d{8,})\b/);
  return anyNumericGid?.[1] || "";
};

const cleanSteamNewsDisplayText = (value: unknown) =>
  String(value || "")
    .replace(/\[previewyoutube=[A-Za-z0-9_-]{11}(?:;[^\]]*)?\]\s*\[\/previewyoutube\]/gi, " ")
    .replace(/\[previewyoutube=[^\]]+\]/gi, " ")
    .replace(/\{STEAM_CLAN(?:_[A-Z]+)*_?IMAGE\}\/\d+\/[^\s<>\)\]\[]+/gi, " ")
    .replace(/\[img\][\s\S]*?\[\/img\]/gi, " ")
    .replace(/\[url=[^\]]+\]([\s\S]*?)\[\/url\]/gi, "$1")
    .replace(/\[\/?(?:p|br|hr|quote|spoiler|table|tr|td|th|img|url|h1|h2|h3|h4|b|i|u|s|strike|list|\*|code|noparse|previewyoutube|video|youtube|size|color|font|center|left|right)[^\]]*\]/gi, " ")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&[a-z0-9#]+;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

const steamNewsRawBodyForModal = (value: unknown) =>
  String(value || "")
    .replace(/\\\//g, "/")
    .trim();

const steamAppHeaderImage = (steamAppId?: number | string | null) =>
  steamAppId ? `https://cdn.akamai.steamstatic.com/steam/apps/${steamAppId}/header.jpg` : "";

const steamNewsImageCandidatesForMetadata = (_metadata: MetadataData, news: NonNullable<MetadataData["steam_news"]>[number]) => {
  const rawSources = Array.isArray(news.image_sources) ? news.image_sources : [];
  return Array.from(new Set([
    news.image,
    news.image_url,
    news.preview_image_url,
    ...rawSources,
  ].map(cleanSteamImageUrl).filter(Boolean)));
};

const steamNewsImageForMetadata = (metadata: MetadataData, news: NonNullable<MetadataData["steam_news"]>[number]) =>
  steamNewsImageCandidatesForMetadata(metadata, news)[0] || "";

const normaliseActivityNewsKeyText = (value: unknown) =>
  String(value || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&[a-z0-9#]+;/gi, " ")
    .replace(/[\u2018\u2019\u201c\u201d]/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .toLocaleLowerCase("en-US");

const uniqueSteamNewsForActivity = (metadata: MetadataData) => {
  const seen = new Set<string>();
  return (metadata.steam_news || [])
    .filter((item) => item?.url && item?.title)
    .filter((item) => {
      const title = normaliseActivityNewsKeyText(item.title);
      const summary = normaliseActivityNewsKeyText(item.summary || "").slice(0, 160);
      const canonicalUrl = String(item.url || "").replace(/[?#].*$/, "").toLocaleLowerCase("en-US");
      const day = Math.floor((Number(item.date || 0) || 0) / 86400);
      const key = `${title}|${canonicalUrl || day}|${summary}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 12);
};

const steamActivityNewsItemFromMetadata = (
  appId: number,
  metadata: MetadataData,
  news: NonNullable<MetadataData["steam_news"]>[number],
  index: number,
  date = Number(news.date || 0) || Math.floor(Date.now() / 1000) - index * 60,
) => {
  const imageCandidates = steamNewsImageCandidatesForMetadata(metadata, news);
  const imageUrl = imageCandidates[0] || "";
  const fallbackImageUrl = steamAppHeaderImage(metadata.steam_appid);
  const displayImageUrl = imageUrl || fallbackImageUrl;
  const eventType = normalizeDeckySteamActivityType(news.event_type || news.type);
  const eventTags = deckySteamActivityTypeTags(eventType);
  const eventLabel = deckySteamActivityTypeLabel(eventType);
  const rawBody = steamNewsRawBodyForModal(news.raw_body || news.body || news.summary || "");
  const summary = eventType === 12 ? "" : cleanSteamNewsDisplayText(news.summary || news.title || "");
  const title = cleanSteamNewsDisplayText(news.title || metadata.title || "Steam news");
  const url = news.url || metadata.steam_store_url || "";
  const id = deckyActivityId(appId, index, date);
  const steamGid = numericSteamNewsGid(news.gid || news.news_id || news.announcement_gid || news.event_gid || news.id || news.url);
  const eventGid = numericSteamNewsGid(news.event_gid || news.gid || news.news_id || news.announcement_gid || news.id || news.url);
  // Only a post whose ID is a real announcement ID can get votes.
  const canVote = !!steamGid && steamGid === news.announcement_gid;
  const jsondata = JSON.stringify({
    localized_title_image: displayImageUrl,
    localized_capsule_image: displayImageUrl,
    localized_spotlight_image: displayImageUrl,
    localized_summary: summary,
    localized_body: rawBody,
    store_url: url,
  });
  return {
    appid: appId,
    gid: steamGid || id,
    id,
    news_id: steamGid || id,
    announcement_gid: steamGid || id,
    clan_account_id: canVote ? news.clan_account_id : 0,
    event_name: title,
    event_type: eventType,
    type: eventType,
    title,
    headline: title,
    description: summary,
    summary,
    body: cleanSteamNewsDisplayText(news.body || summary),
    raw_body: rawBody,
    contents: summary,
    url,
    external_url: url,
    link: url,
    image: displayImageUrl,
    image_url: displayImageUrl,
    event_image_url: imageUrl,
    image_sources: imageCandidates,
    fallback_image_url: fallbackImageUrl,
    header_image_url: fallbackImageUrl,
    capsule: displayImageUrl,
    capsule_image: displayImageUrl,
    preview_image_url: displayImageUrl,
    full_image_url: displayImageUrl || url,
    rtime32_start_time: date,
    rtime32_end_time: date,
    rtime32_last_modified: date,
    posttime: date,
    published: date,
    time_created: date,
    date,
    feedlabel: news.feedLabel || news.author || eventLabel,
    author: news.author || news.feedLabel || eventLabel,
    comment_count: 0,
    upvotes: news.upvotes || 0,
    downvotes: news.downvotes || 0,
    jsondata,
    announcement_body: {
      gid: steamGid || id,
      clanid: "0",
      posterid: "0",
      headline: title,
      posttime: date,
      updatetime: date,
      body: rawBody || summary,
      commentcount: 0,
      tags: eventTags,
      language: 0,
      hidden: 0,
      forum_topic_id: "0",
      event_gid: eventGid || steamGid || id,
      voteupcount: 0,
      votedowncount: 0,
    },
  };
};

const steamActivityNewsItemsFromMetadata = (appId: number, metadata: MetadataData) =>
  uniqueSteamNewsForActivity(metadata).map((news, index) => steamActivityNewsItemFromMetadata(appId, metadata, news, index));

export const steamActivityPayloadForApp = async (appId: number) => {
  const lifecycleGeneration = compatibilityLifecycleSnapshot();
  if (!isCompatibilityLifecycleCurrent(lifecycleGeneration)) return null;
  const overview = getOverview(appId);
  if (!appId || !isNonSteamApp(overview)) return null;
  void maybeRefreshSteamNewsForApp(appId);
  await ensureMetadataCacheFn();
  if (!isCompatibilityLifecycleCurrent(lifecycleGeneration)) return null;
  let metadata = metadataCache[String(appId)];
  if (!metadata) return null;
  const items = metadata ? steamActivityNewsItemsFromMetadata(appId, metadata) : [];
  if (!items.length) return null;
  // Steam client internals changed names across versions. Return a deliberately
  // redundant shape so the native Activity store can read the same cards through
  // the field name it expects, while keeping the items Steam-like.
  return {
    events: items,
    rgEvents: items,
    rgNews: items,
    rgActivity: items,
    rgFeedItems: items,
    activity: items,
    activities: items,
    news: items,
    items,
    results: items,
    count: items.length,
    bHasMore: false,
    success: 1,
  };
};


const STEAM_POSTED_ANNOUNCEMENT_EVENT_TYPE = 1002;
const STEAM_PARTNER_EVENT_TYPE_NEWS = 28;
/** Resolved per call so the feed follows the current language. */
const deckySteamActivityTypeLabel = (type: number): string => {
  switch (type) {
    case 12: return t("activity.minorUpdatePatchNotes");
    case 13: return t("activity.update");
    case 14: return t("activity.majorUpdate");
    case 15: return t("activity.dlc");
    case 23: return t("activity.eventLoot");
    case 24: return t("activity.eventPerks");
    case 25: return t("activity.eventChallenge");
    case 28: return t("activity.news");
    case 35: return t("activity.inGameEvent");
    // Steam already has a translated name for every other type.
    default: return steamText(`#PartnerEvent_${type}`) ?? t("activity.news");
  }
};
/** Its keys are the supported types; keep them the same as STEAM_ACTIVITY_EVENT_TYPES in the backend. */
const DECKY_STEAM_ACTIVITY_TYPE_TAGS: Record<number, string[]> = {
  10: ["release", "decky_metadata"],
  11: ["broadcast", "decky_metadata"],
  12: ["patchnotes", "update", "decky_metadata"],
  13: ["update", "decky_metadata"],
  14: ["majorupdate", "update", "decky_metadata"],
  15: ["dlc", "release", "decky_metadata"],
  16: ["release", "decky_metadata"],
  21: ["discount", "decky_metadata"],
  22: ["xp", "event", "decky_metadata"],
  23: ["loot", "event", "decky_metadata"],
  24: ["perks", "event", "decky_metadata"],
  25: ["challenge", "event", "decky_metadata"],
  26: ["contest", "event", "decky_metadata"],
  27: ["event", "decky_metadata"],
  28: ["news", "decky_metadata"],
  29: ["beta", "release", "decky_metadata"],
  30: ["update", "decky_metadata"],
  31: ["freetrial", "decky_metadata"],
  32: ["season", "release", "decky_metadata"],
  33: ["season", "update", "decky_metadata"],
  35: ["ingame", "event", "decky_metadata"],
};
const normalizeDeckySteamActivityType = (value: unknown) => {
  const type = Number(value || 0) || STEAM_PARTNER_EVENT_TYPE_NEWS;
  return DECKY_STEAM_ACTIVITY_TYPE_TAGS[type] ? type : STEAM_PARTNER_EVENT_TYPE_NEWS;
};
const deckySteamActivityTypeTags = (type: number) => DECKY_STEAM_ACTIVITY_TYPE_TAGS[type] || DECKY_STEAM_ACTIVITY_TYPE_TAGS[28];
type DeckyNativeActivityDay = {
  isValid: boolean;
  events: any[];
  GetLatestEventTime: () => number;
  GetEarliestEventTime: () => number;
  BHasEvents?: () => boolean;
};

const fakeSteamId = (accountId = 0, steamId64 = "76561197960287930") => ({
  GetAccountID: () => accountId,
  ConvertTo64BitString: () => steamId64,
  toString: () => steamId64,
});

const toSteamClanImageUrl = (value: unknown) => {
  const text = String(value || "").trim().replace(/\\\//g, "/");
  const match = text.match(/\{STEAM_CLAN(?:_[A-Z]+)*_?IMAGE\}\/(\d+)\/([^\s<>\)\]\[]+)/i);
  if (!match) return text;
  return `https://clan.cloudflare.steamstatic.com/images/${match[1]}/${match[2].replace(/[\"'.,;:]+$/g, "")}`;
};

const cleanSteamImageUrl = (value: unknown) => {
  let text = String(value || "").trim();
  if (!text) return "";
  try {
    text = decodeURIComponent(text);
  } catch (_error) {
    // Keep the original URL if it is not URI encoded.
  }
  text = text.replace(/\\\//g, "/").replace(/&amp;/gi, "&").trim();
  text = text.replace(/\[\/?img\].*$/i, "").replace(/[\]\)>.,;:'"]+$/g, "").trim();
  text = toSteamClanImageUrl(text);
  if (text.startsWith("//")) text = `https:${text}`;
  if (text.startsWith("http://")) text = text.replace(/^http:\/\//i, "https://");
  return /^https:\/\//i.test(text) ? text : "";
};



const collectSteamNewsImages = (steamAppId: number, item: any) => {
  const values = [
    item.image,
    item.image_url,
    item.preview_image_url,
    item.full_image_url,
    item.capsule_image,
    item.capsule,
    item.localized_title_image,
    item.localized_capsule_image,
    item.localized_spotlight_image,
    item.header_image_url,
    item.fallback_image_url,
  ];
  if (Array.isArray(item.image_sources)) values.push(...item.image_sources);
  // Keep the explicit fallback at the end: cards with no embedded artwork should
  // still show the game header, but embedded/event-specific images stay first.
  return Array.from(new Set(values.map(cleanSteamImageUrl).filter(Boolean)));
};

const uniqueNonEmptyStrings = (values: unknown[]) =>
  Array.from(new Set(values.map((value) => String(value || "").trim()).filter(Boolean)));

const DECKY_NATIVE_PARTNER_EVENT_IDS_WINDOW_KEY = "__deckyNativePartnerEventIdsByApp";
const deckyNativePartnerEventIdsByApp = () => {
  const host = globalThis as Record<string, unknown>;
  let idsByApp = host[DECKY_NATIVE_PARTNER_EVENT_IDS_WINDOW_KEY] as Map<number, Set<string>> | undefined;
  if (!(idsByApp instanceof Map)) {
    idsByApp = new Map<number, Set<string>>();
    host[DECKY_NATIVE_PARTNER_EVENT_IDS_WINDOW_KEY] = idsByApp;
  }
  return idsByApp;
};

/** A post that nothing has read yet; `event` keeps the one built copy for its card and for lookups. */
type PendingDeckyNativePartnerEvent = { appId: number; steamAppId: number; build: () => any; event?: any };
const PENDING_DECKY_NATIVE_PARTNER_EVENTS_WINDOW_KEY = "__deckyNativePendingPartnerEvents";
/** On the window like the built posts, so a page left open from before a plugin reload clears both. */
const pendingDeckyNativePartnerEvents = () => {
  const host = globalThis as Record<string, unknown>;
  return (host[PENDING_DECKY_NATIVE_PARTNER_EVENTS_WINDOW_KEY] ??= new Map()) as Map<string, PendingDeckyNativePartnerEvent>;
};

const deckyNativePartnerEventKeys = (event: any) => {
  const gid = numericSteamNewsGid(event?.AnnouncementGID || event?.announcement_gid || event?.announcementGID || event?.gid || event?.GID || event?.url);
  const oldAnnouncementGid = gid ? `old_announce_${gid}` : "";
  return uniqueNonEmptyStrings([
    event?.GID,
    event?.gid,
    event?.event_gid,
    event?.AnnouncementGID,
    event?.announcement_gid,
    event?.announcementGID,
    gid,
    oldAnnouncementGid,
  ]);
};

let cachedNativePartnerEventStore: NativePartnerEventStore | undefined;

const collectNativePartnerEventStores = (): NativePartnerEventStore[] => {
  const host = steamInternals();
  const stores: NativePartnerEventStore[] = [];
  const add = (candidate: unknown) => {
    if (!candidate || typeof candidate !== "object") return;
    const c = candidate as NativePartnerEventStore;
    const looksLikeStore =
      typeof c.GetClanEventModel === "function" ||
      typeof c.GetClanEventFromAnnouncementGID === "function" ||
      typeof c.LoadPartnerEventFromAnnoucementGIDAndClanSteamID === "function" ||
      c.m_mapExistingEvents?.set;
    if (looksLikeStore && !stores.includes(c)) stores.push(c);
  };

  add(host.partnerEventStore);
  add(host.g_PartnerEventStore);
  add(host.g_PartnerEventSummaryStore);
  add(host[DECKY_NATIVE_PARTNER_STORE_WINDOW_KEY]);

  try {
    // The webpack module scan costs ~0.7 ms per call; cache the first hit but retry misses.
    if (!cachedNativePartnerEventStore) {
      const discovered = findModuleChild((module: any) => {
        if (!module || typeof module !== "object") return undefined;
        for (const prop in module) {
          const candidate = module[prop];
          if (
            candidate &&
            typeof candidate === "object" &&
            (typeof candidate.GetClanEventFromAnnouncementGID === "function" ||
              typeof candidate.LoadPartnerEventFromAnnoucementGIDAndClanSteamID === "function" ||
              typeof candidate.GetClanEventModel === "function")
          ) {
            return candidate;
          }
        }
        return undefined;
      });
      if (discovered) cachedNativePartnerEventStore = discovered as NativePartnerEventStore;
    }
    add(cachedNativePartnerEventStore);
  } catch {
    // Decky may not expose the module yet. The interval installer retries.
  }

  if (stores[0]) host[DECKY_NATIVE_PARTNER_STORE_WINDOW_KEY] = stores[0];
  return stores;
};

const registerDeckyNativePartnerEventInSteamStore = (event: any, partnerStore?: any) => {
  const store = partnerStore || deckyNativePartnerEventStore();
  if (!store || !event) return;
  const keys = deckyNativePartnerEventKeys(event);
  const numericGid = numericSteamNewsGid(event?.AnnouncementGID || event?.announcement_gid || event?.GID || event?.gid);
  const canonicalEventGid = String(event?.GID || (numericGid ? `old_announce_${numericGid}` : "")).trim();
  try {
    if (store.m_mapExistingEvents?.set) {
      keys.forEach((key) => store.m_mapExistingEvents.set(key, event));
    }
    if (numericGid && store.m_mapAnnouncementBodyToEvent?.set) {
      store.m_mapAnnouncementBodyToEvent.set(numericGid, canonicalEventGid || numericGid);
      store.m_mapAnnouncementBodyToEvent.set(String(numericGid), canonicalEventGid || numericGid);
      store.m_mapAnnouncementBodyToEvent.set(`old_announce_${numericGid}`, canonicalEventGid || `old_announce_${numericGid}`);
    }
    const appendToMapList = (map: any, key: unknown, value: string) => {
      if (!map?.get || !map?.set || !key || !value) return;
      const mapKey = typeof key === "number" ? key : Number(key);
      const actualKey = Number.isFinite(mapKey) && mapKey > 0 ? mapKey : key;
      const current = map.get(actualKey) || [];
      if (Array.isArray(current) && !current.includes(value)) {
        map.set(actualKey, [...current, value]);
      }
    };
    appendToMapList(store.m_mapAppIDToGIDs, event.appid, canonicalEventGid);
    appendToMapList(store.m_mapAppIDToGIDs, event.reference_appid || event.steam_appid, canonicalEventGid);
    if (canonicalEventGid && typeof store.GetPartnerEventChangeCallback === "function") {
      store.GetPartnerEventChangeCallback(canonicalEventGid)?.Dispatch?.(event);
    }
  } catch (error) {
    log.warn("patch", "unable to register native PartnerEvent", error);
  }
};

const clearDeckyNativePartnerEventsForApp = (appId: number) => {
  const pendingEvents = pendingDeckyNativePartnerEvents();
  for (const [gid, pending] of pendingEvents) {
    if (pending.appId === appId) pendingEvents.delete(gid);
  }
  const idsByApp = deckyNativePartnerEventIdsByApp();
  const ids = new Set(idsByApp.get(appId) || []);
  const eventGids = new Set<string>();
  const cache = deckyNativePartnerEventCache();
  for (const [key, event] of cache) {
    if (!event?.__deckyNativePartnerEvent || Number(event.appid) !== appId) continue;
    ids.add(String(key));
    deckyNativePartnerEventKeys(event).forEach((id) => ids.add(id));
    eventGids.add(String(event.GID));
  }
  // Most games have no injected events; do not walk Steam's event maps for them.
  if (!ids.size) {
    idsByApp.delete(appId);
    return;
  }

  for (const id of ids) {
    const event = cache.get(id);
    if (event?.__deckyNativePartnerEvent && Number(event.appid) === appId) cache.delete(id);
  }
  const removeFromListMap = (index: Map<number, string[]> | undefined) => {
    if (!index) return;
    index.forEach((values, key) => {
      if (!Array.isArray(values)) return;
      const remaining = values.filter((value) => !eventGids.has(value));
      if (remaining.length === values.length) return;
      if (remaining.length) index.set(key, remaining);
      else index.delete(key);
    });
  };
  collectNativePartnerEventStores().forEach((store) => {
    try {
      const existingEvents = store.m_mapExistingEvents;
      ids.forEach((id) => {
        const event = existingEvents?.get(id);
        if (
          event &&
          typeof event === "object" &&
          "__deckyNativePartnerEvent" in event &&
          event.__deckyNativePartnerEvent === true &&
          "appid" in event &&
          Number(event.appid) === appId
        ) {
          if ("GID" in event) eventGids.add(String(event.GID));
          existingEvents?.delete(id);
        }
      });
      store.m_mapAnnouncementBodyToEvent?.forEach((eventId, key) => {
        if (ids.has(key) || ids.has(eventId)) store.m_mapAnnouncementBodyToEvent?.delete(key);
      });
      removeFromListMap(store.m_mapAppIDToGIDs);
    } catch (error) {
      log.warn("patch", "unable to clear native PartnerEvent", error);
    }
  });
  idsByApp.delete(appId);
};

const rememberDeckyNativePartnerEvent = (event: any) => {
  const keys = deckyNativePartnerEventKeys(event);
  const appId = Number(event?.appid);
  if (appId > 0) {
    const idsByApp = deckyNativePartnerEventIdsByApp();
    let ids = idsByApp.get(appId);
    if (!ids) idsByApp.set(appId, (ids = new Set<string>()));
    keys.forEach((key) => ids!.add(key));
  }
  const cache = deckyNativePartnerEventCache();
  keys.forEach((key) => cache.set(String(key), event));
};

const buildDeckyNativePartnerEvent = (gid: string, pending: PendingDeckyNativePartnerEvent) => {
  const event = (pending.event ??= pending.build());
  // The activity may have been cleared or replaced while this lazy post was still unread.
  const pendingEvents = pendingDeckyNativePartnerEvents();
  if (pendingEvents.get(gid) !== pending) return event;
  pendingEvents.delete(gid);
  rememberDeckyNativePartnerEvent(event);
  const cache = deckyNativePartnerEventCache();
  queueMicrotask(() => {
    if (cache.get(String(event.GID)) !== event) return;
    const stores = collectNativePartnerEventStores();
    if (stores.length) stores.forEach((store) => registerDeckyNativePartnerEventInSteamStore(event, store));
    else registerDeckyNativePartnerEventInSteamStore(event);
  });
  return event;
};

/** Every post, or the posts of one app; builds the ones that nothing has read yet. */
const deckyNativePartnerEventsForApp = (appId = 0) => {
  for (const [gid, pending] of pendingDeckyNativePartnerEvents()) {
    if (!appId || pending.appId === appId || pending.steamAppId === appId) buildDeckyNativePartnerEvent(gid, pending);
  }
  return Array.from(deckyNativePartnerEventCache().values());
};

const cloneDeckyNativePartnerEventForRoute = (event: any, requestedKey?: unknown) => {
  if (!event) return null;
  const raw = String(requestedKey || "").trim();
  const numericGid = numericSteamNewsGid(raw || event?.AnnouncementGID || event?.announcement_gid || event?.GID || event?.gid);
  // Steam's event overlay validates with a strict `event.GID == initialEventID` check.
  // Activity cards, old announcements and Store News routes may pass either the numeric
  // announcement id or the `old_announce_<gid>` event id, so return a route-local
  // clone whose GID matches the key Steam asked for. The clone keeps the real
  // AnnouncementGID, because Steam sends votes to it, and shares the vote counts.
  const routeGid = raw || String(event?.GID || (numericGid ? `old_announce_${numericGid}` : "0"));
  const clone = Object.create(Object.getPrototypeOf(event), Object.getOwnPropertyDescriptors(event));
  return Object.assign(clone, { GID: routeGid, gid: routeGid, event_gid: routeGid });
};

export const deckyNativePartnerEventForGid = (value: unknown, cloneForRoute = false) => {
  const raw = String(value || "").trim();
  const gid = numericSteamNewsGid(raw);
  const pending = gid ? pendingDeckyNativePartnerEvents().get(gid) : undefined;
  if (pending) buildDeckyNativePartnerEvent(gid, pending);
  const cache = deckyNativePartnerEventCache();
  const event = (raw && cache.get(raw)) || (gid && (cache.get(String(gid)) || cache.get(`old_announce_${gid}`))) || null;
  return cloneForRoute ? cloneDeckyNativePartnerEventForRoute(event, raw || gid) : event;
};

// Steam's event overlay (sp.js) calls eventModel.GetDiscussionURL(vanityUrl) and the whole
// modal render throws when it is missing. Native returns "" or a community URL: the forum
// topic URL when the event has a forum topic, else the legacy announcement comments URL.
// Our events have no forum topic, so link the community announcement page that hosts the
// comments; fall back to the news URL, then to "" like native.
export const deckyNativePartnerEventDiscussionUrl = (steamAppId: number, gid: string, fallbackUrl: string) =>
  steamAppId && gid
    ? `https://steamcommunity.com/games/${steamAppId}/announcements/detail/${gid}`
    : fallbackUrl || "";

type NewsVoteService = { RateClanAnnouncement: (...args: any[]) => any };

const findNewsVoteService = (): NewsVoteService | undefined =>
  findModuleChild((module: any) => {
    if (!module || typeof module !== "object") return undefined;
    for (const prop in module) {
      const candidate = module[prop];
      if (
        candidate &&
        typeof candidate === "object" &&
        typeof candidate.RateClanAnnouncement === "function" &&
        typeof candidate.GetClanAnnouncementVoteForUser === "function"
      ) return candidate;
    }
    return undefined;
  });

let newsVotesBlocked = false;
const STEAM_RESULT_FAIL = 2;

/** A post without its Steam group cannot get a vote, so a vote on it must not be sent. */
export const installNewsVoteBlock = (unpatchers: Unpatch[], service = findNewsVoteService()) => {
  if (!service) {
    log.warn("patch", "news vote service not found");
    return;
  }
  const unpatch = patchMethod(service, "RateClanAnnouncement", (_thisValue, original, args) => {
    const request = args[1];
    const clanAccountId = request?.clan_accountid ?? request?.Body?.()?.clan_accountid?.();
    // Only our posts without a group have group 0; a real group never does.
    return clanAccountId === 0 ? Promise.resolve({ GetEResult: () => STEAM_RESULT_FAIL }) : original(...args);
  });
  newsVotesBlocked = true;
  unpatchers.push(() => {
    newsVotesBlocked = false;
    unpatch();
  });
};

/** Steam's own map type is observable, so the shown count changes when the user votes. */
const newVoteCounts = (up: number, down: number): Map<"up" | "down", number> => {
  const counts: Array<["up" | "down", number]> = [["up", up], ["down", down]];
  try {
    const store = (deckyNativePartnerEventStore() || collectNativePartnerEventStores()[0]) as NativePartnerEventStore | undefined;
    const votes = new (store?.m_mapExistingEvents?.constructor as MapConstructor)(counts);
    if (votes.get("up") === up) return votes;
  } catch {
    // Without Steam's map type, the shown count changes only when the post is opened again.
  }
  return new Map(counts);
};

/** The 64-bit Steam ID of a group is this number plus the group's account ID. */
const STEAM_GROUP_ID_BASE = 103582791429521408n;

// Steam's event maps are MobX maps: they deep-copy a plain object on every set, once per event key.
// Any other prototype makes them keep the reference.
const PARTNER_EVENT_PROTOTYPE = {};

const makeDeckyNativePartnerEvent = (appId: number, steamAppId: number, item: any, index: number) => {
  const date = Number(item.date || item.posttime || item.published || 0) || Math.floor(Date.now() / 1000) - index * 60;
  const announcementGid = numericSteamNewsGid(item.announcement_gid || item.news_id || item.gid || item.id || item.url);
  const eventGid = numericSteamNewsGid(item.event_gid || "");
  const gid = announcementGid || eventGid;
  const nativeEventGid = eventGid && eventGid !== announcementGid ? eventGid : gid ? `old_announce_${gid}` : "0";
  const isOldAnnouncement = nativeEventGid.startsWith("old_announce_");
  const title = cleanSteamNewsDisplayText(item.title || item.event_name || item.headline || "Steam News");
  const summary = cleanSteamNewsDisplayText(item.summary || item.description || item.body || title);
  const body = cleanSteamNewsDisplayText(item.body || item.content || item.description || item.summary || title);
  const images = collectSteamNewsImages(steamAppId, item);
  const primaryImage = images[0] || "";
  const clanAccountId = Number(item.clan_account_id) || 0;
  const clanSteamID = fakeSteamId(clanAccountId, String(STEAM_GROUP_ID_BASE + BigInt(clanAccountId || 4)));
  const votes = newVoteCounts(Number(item.upvotes) || 0, Number(item.downvotes) || 0);
  const type = normalizeDeckySteamActivityType(item.event_type || item.type);
  const isPatchNote = type === 12;
  const eventLabel = deckySteamActivityTypeLabel(type);
  const eventTags = deckySteamActivityTypeTags(type);
  const modalBody = steamNewsRawBodyForModal(item.raw_body || item.rawBody || item.body_html || item.body_raw || item.body || body || summary);
  const activitySummary = isPatchNote ? "" : summary;
  const announcementUrl = item.url || item.external_url || item.link || (steamAppId && announcementGid ? `https://steamcommunity.com/games/${steamAppId}/announcements/detail/${announcementGid}` : steamAppId && eventGid ? `https://store.steampowered.com/news/app/${steamAppId}/view/${eventGid}` : "");
  const jsondata = {
    // Keep the detail viewer from rendering a duplicated non-clickable preview
    // paragraph above Steam's real BBCode/HTML body.
    localized_summary: [""],
    localized_subtitle: [""],
    localized_body: [modalBody],
    localized_title_image: [primaryImage],
    localized_capsule_image: [primaryImage],
    localized_spotlight_image: [primaryImage],
    library_spotlight: true,
    library_spotlight_text: true,
    referenced_appids: steamAppId ? [steamAppId] : [],
  };
  const partnerEvent: NativePartnerEvent = {
    __deckyNativePartnerEvent: true,
    GID: nativeEventGid,
    gid: nativeEventGid,
    event_gid: nativeEventGid,
    AnnouncementGID: announcementGid || gid || "0",
    announcement_gid: announcementGid || gid || "0",
    announcementGID: announcementGid || gid || "0",
    appid: appId,
    reference_appid: steamAppId || appId,
    steam_appid: steamAppId || appId,
    type,
    event_type: type,
    bOldAnnouncement: isOldAnnouncement,
    bLoaded: true,
    loadedAllLanguages: true,
    visibility_state: 2,
    postTime: date,
    createTime: date,
    startTime: date,
    endTime: date,
    visibilityStartTime: date,
    visibilityEndTime: date + 86400 * 365,
    rtime32_moderator_reviewed: date,
    rtime32_start_time: date,
    rtime32_end_time: date,
    rtime32_last_modified: date,
    get nVotesUp() {
      return votes.get("up") ?? 0;
    },
    get nVotesDown() {
      return votes.get("down") ?? 0;
    },
    nCommentCount: Number(item.comment_count || 0) || 0,
    forumTopicGID: item.forumTopicGID || item.forum_topic_id || "0",
    clanSteamID,
    announcementClanSteamID: clanSteamID,
    jsondata,
    name: new Map([[0, title]]),
    description: new Map([[0, modalBody || body || summary]]),
    timestamp_loc_updated: new Map([[0, date]]),
    vecTags: eventTags,
    tags: eventTags,
    BHasTag: (tag: string) => eventTags.includes(String(tag || "")),
    BHasTagStartingWith: (prefix: string) => eventTags.some((tag) => tag.startsWith(String(prefix || ""))),
    GetAllTags: () => eventTags,
    BMatchesAllTags: (tags?: string[]) => !Array.isArray(tags) || tags.every((tag) => eventTags.includes(String(tag || ""))),
    BInRealmGlobal: () => true,
    BInRealmChina: () => false,
    BIsLanguageValidForRealms: () => true,
    GetNameWithFallback: () => title,
    GetGameTitle: () => title,
    GetDescriptionWithFallback: () => modalBody || body || summary,
    GetSummaryWithFallback: () => activitySummary,
    GetSummary: () => activitySummary,
    BHasSummary: () => !!activitySummary,
    GetSubTitle: () => "",
    BHasSubTitle: () => false,
    GetSubTitleWithLanguageFallback: () => "",
    GetSubTitleWithSummaryFallback: () => "",
    GetCategoryAsString: () => eventLabel,
    GetEventTypeAsString: () => eventLabel,
    GetImgArray: () => images,
    GetImageHash: () => null,
    GetImageHashAndExt: () => null,
    GetImageFromBeginningOfDescription: () => primaryImage || "",
    GetImageURL: () => primaryImage,
    GetImageURLWithFallback: () => primaryImage || images[0] || "",
    GetImageForSizeAsArrayWithFallback: (_size?: string, _language?: string, _format?: string, skipFallback?: boolean) => {
      const out = images.slice();
      if (!skipFallback && steamAppId) {
        out.push(`https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${steamAppId}/header.jpg`);
        out.push(`https://cdn.akamai.steamstatic.com/steam/apps/${steamAppId}/header.jpg`);
      }
      return Array.from(new Set(out.map(cleanSteamImageUrl).filter(Boolean)));
    },
    BImageNeedScreenshotFallback: () => images.length === 0,
    BHasSomeImage: () => images.length > 0,
    BHasImage: () => images.length > 0,
    GetFallbackArtworkScreenshot: () => images[0] || (steamAppId ? `https://cdn.akamai.steamstatic.com/steam/apps/${steamAppId}/header.jpg` : ""),
    GetStartTimeAndDateUnixSeconds: () => date,
    GetEndTimeAndDateUnixSeconds: () => date,
    GetPostTimeAndDateUnixSeconds: () => date,
    GetAnnouncementGID: () => announcementGid || gid || "0",
    // Steam calls this before it sends a vote. Without a group, the error stops the vote when nothing blocks it.
    UpdateVoteCount: (vote, change) => {
      if (clanAccountId) votes.set(vote, Math.max(0, (votes.get(vote) ?? 0) + change));
      else if (!newsVotesBlocked) throw new Error("Voting is not available for this post");
    },
    BHasAnnouncementGID: () => !!(announcementGid || gid),
    GetAppID: () => appId,
    GetReferenceAppID: () => steamAppId || appId,
    GetStoreAppID: () => steamAppId || appId,
    BIsPartnerEvent: () => false,
    BIsOGGEvent: () => !!steamAppId,
    BIsEventInFuture: () => false,
    BHasEventEnded: () => false,
    BIsEventActionEnabled: () => false,
    BShowLibrarySpotlight: () => false,
    BShowLibrarySpotlightText: () => false,
    BIsImageSafeForAllAges: () => true,
    BHasBroadcastEnabled: () => false,
    BEventCanShowBroadcastWidget: () => false,
    BHasBroadcastForceBanner: () => false,
    BSaleShowBroadcastAtTopOfPage: () => false,
    GetVisibilityStartTimeAndDateUnixSeconds: () => date,
    BHasForumTopicGID: () => false,
    GetForumTopicURL: () => "",
    GetAppIDOrReferenceAppID: () => steamAppId || appId,
    GetEventType: () => type,
    BIsVisibleEvent: () => true,
    BIsStagedEvent: () => false,
    BIsUnlistedEvent: () => false,
    BHasEmailEnabled: () => false,
    BHasSaleEnabled: () => false,
    BHasSaleVanity: () => false,
    GetSaleVanity: () => "",
    BHasSaleUpdateLandingPageVanity: () => false,
    GetSaleUpdateLandingPageVanity: () => "",
    GetSaleURL: () => null,
    GetSaleSections: () => [],
    GenerateDynamicSaleSections: () => [],
    GetSaleSectionIncludingFooterSections: () => null,
    GetSaleSectionByID: () => null,
    GetSaleSectionCount: () => 0,
    GetSaleSectionsByType: () => [],
    GetSaleSectionFirstMatchByType: () => null,
    GetSaleItemOfType: () => null,
    GetSaleItemCountOfType: () => 0,
    GetSaleFeaturedAppsCount: () => 0,
    GetSaleFeaturedAppsAndDemosCount: () => 0,
    GetSaleFeaturedBundlesCount: () => 0,
    GetSaleFeaturedPackagesCount: () => 0,
    GetSaleFeaturedApps: () => [],
    GetSaleFeaturedAppsAndDemos: () => [],
    GetSaleFeaturedBundles: () => [],
    GetSaleFeaturedPackages: () => [],
    GetTaggedItems: () => [],
    BHasScheduleEnabled: () => false,
    BAllowedSteamStoreSpotlight: () => false,
    BHasLibaryHomeSpotlight: () => false,
    BHasLibraryHomeSpotlight: () => false,
    BHasSaleProductBanners: () => false,
    GetSteamAwardCategory: () => 0,
    GetSteamAwardNomineeCategories: () => [],
    BIsLockedToGameOwners: () => false,
    GetRequiredAppIDs: () => [],
    GetRequiredPackageIDs: () => [],
    BUseSubscriptionLayout: () => false,
    BIsLockedToPartnerAppRights: () => false,
    GetRequiredPartnerAppRights: () => undefined,
    GetValveAccessLog: () => [],
    BUsesContentHubForItemSource: () => false,
    GetContentHubType: () => undefined,
    GetContentHubCategory: () => undefined,
    GetContentHubTag: () => undefined,
    GetContentHub: () => undefined,
    BContentHubDiscountedOnly: () => false,
    BIsBackgroundImageGroupingEnabled: () => false,
    GetSalePageGroupDefinition: () => undefined,
    GetSalePageBackgroundImageGroupCount: () => 0,
    GetAllSalePageGroups: () => [],
    GetSalePageBackgroundGroup: () => undefined,
    GetIncludedRealmList: () => [0],
    BIsValidForRealm: () => true,
    BIsNextFest: () => false,
    GetLastUpdateTime: () => date,
    GetLastUpdaterSteamIDStr: () => "",
    GetStoreOrCommunityURL: () => announcementUrl,
    GetCommunityDiscussionURL: () => announcementUrl,
    // Native takes an optional clan vanity URL; only its forum-topic branch uses it and our
    // events have no forum topic, so the community announcement page is always the answer.
    GetDiscussionURL: () => deckyNativePartnerEventDiscussionUrl(steamAppId, announcementGid, announcementUrl),
    GetStoreNewsURL: () => steamAppId && (announcementGid || eventGid || gid) ? `https://store.steampowered.com/news/app/${steamAppId}/view/${announcementGid || eventGid || gid}` : announcementUrl,
    url: announcementUrl,
  };
  Object.setPrototypeOf(partnerEvent, PARTNER_EVENT_PROTOTYPE);
  return partnerEvent;
};

type DeckyNativeActivityNewsEntry = {
  news: any;
  sourceIndex: number;
  date: number;
  gid: string;
  steamAppId: number;
};

const makeDeckyNativeActivityEvent = (appId: number, metadata: MetadataData, entry: DeckyNativeActivityNewsEntry, index: number) => {
  const { news, sourceIndex, date, gid, steamAppId } = entry;
  const actor = fakeSteamId(0, "103582791429521412");
  const pending: PendingDeckyNativePartnerEvent = {
    appId,
    steamAppId,
    build: () => makeDeckyNativePartnerEvent(appId, steamAppId, steamActivityNewsItemFromMetadata(appId, metadata, news, sourceIndex, date), index),
  };
  pendingDeckyNativePartnerEvents().set(gid, pending);
  let preview: any;
  const getPartnerEvent = () => pending.event ?? buildDeckyNativePartnerEvent(gid, pending);
  // Steam's Nov 11 posted-announcement card reads `event.preview` for its body and
  // gates on `BCanRender()`; both derive from the partner event.
  const getPreview = () => (preview ||= (() => {
    const event = getPartnerEvent();
    return {
      gid: event.GID,
      gidAnnouncement: event.AnnouncementGID,
      unTimeLastMod: date,
      appid: event.appid,
      clanAccountID: event.clanSteamID.GetAccountID(),
      eType: event.type,
      strCategory: event.GetCategoryAsString(),
      strTitle: event.GetNameWithFallback(),
      strSummary: event.GetSummaryWithFallback(),
      strSubTitle: event.GetSubTitleWithLanguageFallback() ?? "",
      rtPostTime: event.postTime ?? 0,
      rgCapsuleImages: event.GetImgArray(),
    };
  })());
  return {
    __deckyNativeActivityEvent: true,
    gameid: String(appId),
    unUniqueID: Number(`${String(gid).slice(-8)}${index}`.slice(-9)) || date + index,
    rtEventTime: date,
    steamIDActor: actor,
    steamIDTarget: fakeSteamId(),
    eEventType: STEAM_POSTED_ANNOUNCEMENT_EVENT_TYPE,
    eEventSubType: 0,
    eGameActivityType: 0,
    bIsGameActivity: false,
    commentThreads: [],
    activeThread: 0,
    get appid() {
      return appId;
    },
    get referenceAppID() {
      return steamAppId || appId;
    },
    get announcementGID() {
      return gid;
    },
    get clan_announcementid() {
      return gid;
    },
    get eventModel() {
      return getPartnerEvent();
    },
    get preview() {
      return getPreview();
    },
    get forumTopicGID() {
      return getPartnerEvent().forumTopicGID;
    },
    get upvotes() {
      return getPartnerEvent().nVotesUp;
    },
    get downvotes() {
      return getPartnerEvent().nVotesDown;
    },
    get comment_count() {
      return getPartnerEvent().nCommentCount;
    },
    // Native PostedAnnouncement BCanRender() is `preview !== undefined`; ours is built on read.
    BCanRender: () => true,
    BIsValid: () => true,
    IsEventLoaded: () => true,
    GetEvent: async () => getPartnerEvent(),
    ReloadEvent: async () => getPartnerEvent(),
    GetParentalFeature: () => 0,
    BUserCanDelete: () => false,
    BSupportsCommentThreads: () => false,
    GetActiveCommentThread: () => null,
    SetActiveCommentThread: () => undefined,
  };
};

const makeDeckyNativeActivity = (appId: number, metadata: MetadataData) => {
  const entries = uniqueSteamNewsForActivity(metadata)
    .map((news, index): DeckyNativeActivityNewsEntry => {
      const date = Number(news.date || 0) || Math.floor(Date.now() / 1000) - index * 60;
      const id = deckyActivityId(appId, index, date);
      const steamGid = numericSteamNewsGid(news.gid || news.news_id || news.announcement_gid || news.event_gid || news.id || news.url);
      return {
        news,
        sourceIndex: index,
        date,
        gid: steamGid || numericSteamNewsGid(id),
        steamAppId: Number(metadata.steam_appid || appId) || appId,
      };
    })
    .filter((entry) => entry.gid);
  clearDeckyNativePartnerEventsForApp(appId);
  if (!entries.length) return null;
  const events = entries
    .map((entry, index) => makeDeckyNativeActivityEvent(appId, metadata, entry, index))
    .sort((a, b) => Number(b.rtEventTime || 0) - Number(a.rtEventTime || 0));
  const grouped = new Map<number, any[]>();
  for (const event of events) {
    const day = Math.floor(Number(event.rtEventTime || 0) / 86400) * 86400;
    if (!grouped.has(day)) grouped.set(day, []);
    grouped.get(day)!.push(event);
  }
  const days: DeckyNativeActivityDay[] = Array.from(grouped.entries())
    .sort((a, b) => b[0] - a[0])
    .map(([, dayEvents]) => ({
      isValid: dayEvents.length > 0,
      events: dayEvents,
      GetLatestEventTime: () => Math.max(...dayEvents.map((event) => Number(event.rtEventTime || 0))),
      GetEarliestEventTime: () => Math.min(...dayEvents.map((event) => Number(event.rtEventTime || 0))),
      BHasEvents: () => dayEvents.length > 0,
    }));
  const latest = events[0]?.rtEventTime || 0;
  const earliest = events[events.length - 1]?.rtEventTime || latest;
  return {
    __deckyNativeActivity: true,
    appid: appId,
    m_bNoMoreHistoryAvailable: true,
    lastAddedEventType: STEAM_POSTED_ANNOUNCEMENT_EVENT_TYPE,
    lastAddedPartnerEvent: null,
    get appActivityByDay() {
      return days;
    },
    get latest_user_news_time() {
      return latest;
    },
    get earliest_user_news_time() {
      return earliest;
    },
    get latest_game_activity_time() {
      return 0;
    },
    get earliest_game_activity_time() {
      return 0;
    },
    BHasEvents: () => events.length > 0,
    SortEvents: () => undefined,
    RequestStoreItems: async () => undefined,
    MergeUserNews: async () => undefined,
    MergeGameActivity: () => undefined,
    GetAchievementMapCache: () => "[]",
    GetUserNewsCache: () => [],
    GetGameActivityCache: () => [],
  };
};

export const clearDeckyNativeActivityForApp = (appId: number, store?: any) => {
  if (!appId) return;
  clearDeckyNativePartnerEventsForApp(appId);
  const cache = (globalThis as any)[DECKY_NATIVE_ACTIVITY_WINDOW_KEY] as Map<number, unknown> | undefined;
  if (cache?.has(appId)) cache.delete(appId);
  const appActivityStore = store || (globalThis as any).appActivityStore;
  try {
    const activities = appActivityStore?.m_mapAppActivity;
    const stored = activities?.get?.(appId);
    if (stored?.__deckyNativeActivity) activities.delete?.(appId);
  } catch (_error) {
    // A changed Steam store shape can still fall back to the cleared cache.
  }
};

const clearAllDeckyNativeActivity = () => {
  const appIds = new Set(deckyNativePartnerEventIdsByApp().keys());
  deckyNativeActivityCache().forEach((_activity, appId) => appIds.add(appId));
  deckyNativePartnerEventCache().forEach((event) => {
    if (event?.__deckyNativePartnerEvent && Number(event.appid) > 0) appIds.add(Number(event.appid));
  });
  appIds.forEach((appId) => clearDeckyNativeActivityForApp(appId));
};

const getDeckyNativeActivityForApp = (appId: number) => {
  const overview = getOverview(appId);
  if (!appId || !isNonSteamApp(overview)) return null;
  void maybeRefreshSteamNewsForApp(appId);
  const metadata = metadataCache[String(appId)];
  // News not loaded yet: keep any built Activity; refreshDeckyNativeActivityForApp loads it.
  if (metadata && !("steam_news" in metadata)) return deckyNativeActivityCache().get(appId) ?? null;
  if (!metadata || !metadata.steam_news?.length) {
    clearDeckyNativeActivityForApp(appId);
    return null;
  }
  const cached = deckyNativeActivityCache().get(appId);
  if (cached) return cached;
  const native = makeDeckyNativeActivity(appId, metadata);
  if (native) deckyNativeActivityCache().set(appId, native);
  return native;
};

export const refreshDeckyNativeActivityForApp = async (appId: number, store?: any) => {
  const lifecycleGeneration = compatibilityLifecycleSnapshot();
  if (!isCompatibilityLifecycleCurrent(lifecycleGeneration)) return null;
  const overview = getOverview(appId);
  if (!appId || !isNonSteamApp(overview)) return null;
  await ensureMetadataCacheFn();
  if (!isCompatibilityLifecycleCurrent(lifecycleGeneration)) return null;
  const metadata = await fullMetadataForApp(appId);
  if (!isCompatibilityLifecycleCurrent(lifecycleGeneration)) return null;
  // News could not load: keep whatever Activity is already shown.
  if (metadata && !("steam_news" in metadata)) return deckyNativeActivityCache().get(appId) ?? null;
  if (!metadata) {
    clearDeckyNativeActivityForApp(appId, store);
    return null;
  }
  const native = makeDeckyNativeActivity(appId, metadata);
  if (!native) {
    clearDeckyNativeActivityForApp(appId, store);
    return null;
  }
  deckyNativeActivityCache().set(appId, native);
  const appActivityStore = store || (globalThis as any).appActivityStore;
  try {
    if (appActivityStore?.m_mapAppActivity?.set) appActivityStore.m_mapAppActivity.set(appId, native);
  } catch (_error) {
    // If Steam changes the store shape, GetAppActivity still returns our cache.
  }
  return native;
};

export const installNativeActivityStorePatch = (unpatchers: Unpatch[]) => {
  let attempts = 0;
  const tryInstall = (): boolean => {
    if (!hasActivityStore()) {
      if (patchInstallStatus.activity === "pending") {
        patchInstallStatus.activity = "skipped-missing-internal";
        log.warn("patch", "activity UI patch skipped", { status: patchInstallStatus.activity });
      }
      return true;
    }
    const store = (globalThis as any).appActivityStore;
    if (!store || store.__deckyNativeActivityPatched) return !!store?.__deckyNativeActivityPatched;
    try {
      store.__deckyNativeActivityPatched = true;
      // Steam keeps the store across plugin reloads; the marker must not outlive its patches.
      unpatchers.push(() => {
        delete store.__deckyNativeActivityPatched;
      });
      unpatchers.push(
        patchMethod(store, "GetAppActivity", (_thisValue, original, args) => {
          const appId = Number(args[0]);
          const native = getDeckyNativeActivityForApp(appId);
          if (native) {
            // The Activity feed is a MobX observer. This read subscribes it to the shallow
            // observable entry that refreshDeckyNativeActivityForApp replaces, so a mounted
            // list repaints in place instead of keeping the object it received at mount.
            store.m_mapAppActivity?.get?.(appId);
            return native;
          }
          if (appId && isNonSteamApp(getOverview(appId))) {
            void refreshDeckyNativeActivityForApp(appId, store);
          }
          return original(...args);
        })
      );
      for (const methodName of ["RequestRestoreActivity", "RestoreActivity", "FetchLatestActivity", "FetchLatestActivityFromServer", "FetchActivityHistory"] as const) {
        if (typeof store[methodName] !== "function") continue;
        unpatchers.push(
          patchMethod(store, methodName, (_thisValue, original, args) => {
            const appId = Number(args[0]);
            const native = getDeckyNativeActivityForApp(appId);
            if (native) return methodName.includes("History") || methodName.includes("Server") || methodName.includes("Restore") ? Promise.resolve(native) : undefined;
            if (appId && isNonSteamApp(getOverview(appId))) {
              void refreshDeckyNativeActivityForApp(appId, store);
            }
            return original(...args);
          })
        );
      }
      patchInstallStatus.activity = "installed";
      log.info("patch", "activity store patch installed", { status: patchInstallStatus.activity });
      return true;
    } catch (error) {
      patchInstallStatus.activity = "failed";
      log.warn("patch", "activity store patch failed", { status: patchInstallStatus.activity }, error);
      return true;
    }
  };
  if (tryInstall()) return;
  const timer = window.setInterval(() => {
    attempts += 1;
    if (tryInstall() || attempts >= 40) window.clearInterval(timer);
  }, 500);
  unpatchers.push(() => window.clearInterval(timer));
};

export const installNativePartnerEventStorePatch = (unpatchers: Unpatch[]) => {
  unpatchers.push(clearAllDeckyNativeActivity);
  let attempts = 0;
  const patchedStores = new WeakSet<object>();

  const patchOneStore = (partnerStore: any): boolean => {
    if (!partnerStore || typeof partnerStore !== "object") return false;
    (globalThis as any)[DECKY_NATIVE_PARTNER_STORE_WINDOW_KEY] = partnerStore;
    for (const event of deckyNativePartnerEventCache().values()) registerDeckyNativePartnerEventInSteamStore(event, partnerStore);
    if (partnerStore.__deckyNativePartnerEventsPatched || patchedStores.has(partnerStore)) return true;
    partnerStore.__deckyNativePartnerEventsPatched = true;
    patchedStores.add(partnerStore);
    unpatchers.push(() => {
      delete partnerStore.__deckyNativePartnerEventsPatched;
    });

    const maybePatch = (methodName: string, handler: (original: (...args: any[]) => any, args: any[]) => any) => {
      if (typeof partnerStore[methodName] !== "function") return;
      unpatchers.push(
        patchMethod(partnerStore, methodName, (_thisValue, original, args) => handler(original, args))
      );
    };

    maybePatch("GetClanEventFromAnnouncementGID", (original, args) => {
      const event = deckyNativePartnerEventForGid(args[0], false);
      return event || original(...args);
    });
    maybePatch("BHasClanAnnouncementGID", (original, args) => {
      if (deckyNativePartnerEventForGid(args[0])) return true;
      return original(...args);
    });
    maybePatch("GetClanEventGIDFromAnnouncementGID", (original, args) => {
      const event = deckyNativePartnerEventForGid(args[0], false);
      return event?.GID || original(...args);
    });
    maybePatch("GetClanEventModel", (original, args) => {
      const event = deckyNativePartnerEventForGid(args[0], true);
      return event || original(...args);
    });
    maybePatch("BHasClanEventModel", (original, args) => {
      if (deckyNativePartnerEventForGid(args[0])) return true;
      return original(...args);
    });
    maybePatch("GetClanEventGIDs", (original, args) => {
      const originalResult = original(...args) || [];
      // The group is for votes only: our posts stay out of the group's own lists.
      if (args[0]?.GetAccountID?.()) return originalResult;
      const deckyGids = deckyNativePartnerEventsForApp()
        .map((event: any) => event?.GID)
        .filter(Boolean);
      return Array.from(new Set([...originalResult, ...deckyGids]));
    });
    maybePatch("GetClanEventGIDsForApp", (original, args) => {
      const appId = Number(args[0]);
      const originalResult = original(...args) || [];
      if (!appId) return originalResult;
      const deckyGids = deckyNativePartnerEventsForApp(appId)
        .filter((event: any) => Number(event?.appid) === appId || Number(event?.reference_appid || event?.steam_appid) === appId)
        .map((event: any) => event?.GID)
        .filter(Boolean);
      return Array.from(new Set([...originalResult, ...deckyGids]));
    });
    maybePatch("GetRankedClanEvents", (original, args) => {
      const originalResult = original(...args) || [];
      if (args[0]?.GetAccountID?.()) return originalResult;
      const appId = Number(args[1] || 0);
      const deckyEvents = deckyNativePartnerEventsForApp(appId).filter((event: any) =>
        !appId || Number(event?.appid) === appId || Number(event?.reference_appid || event?.steam_appid) === appId);
      return Array.from(new Map([...originalResult, ...deckyEvents].map((event: any) => [String(event?.GID || event?.AnnouncementGID), event])).values());
    });
    maybePatch("LoadPartnerEventFromAnnoucementGID", (original, args) => {
      const event = deckyNativePartnerEventForGid(args[0], false);
      if (event) return Promise.resolve(event);
      return original(...args);
    });
    maybePatch("LoadPartnerEventFromAnnoucementGIDAndClanSteamID", (original, args) => {
      const event = deckyNativePartnerEventForGid(args[1] || args[0], false);
      if (event) return Promise.resolve(event);
      return original(...args);
    });
    maybePatch("LoadPartnerEventFromClanEventGID", (original, args) => {
      const event = deckyNativePartnerEventForGid(args[0], true);
      if (event) return Promise.resolve(event);
      return original(...args);
    });
    maybePatch("LoadPartnerEventFromClanEventGIDAndClanSteamID", (original, args) => {
      const event = deckyNativePartnerEventForGid(args[1] || args[0], true);
      if (event) return Promise.resolve(event);
      return original(...args);
    });
    maybePatch("LoadPartnerEventGeneric", (original, args) => {
      // Real Steam signature is (clanSteamID, appid, eventGID, announcementGID, ...).
      const requestKey = args.find((arg) => deckyNativePartnerEventForGid(arg));
      const event = deckyNativePartnerEventForGid(requestKey, !!args[2]);
      if (event) return Promise.resolve(event);
      return original(...args);
    });
    maybePatch("LoadHiddenPartnerEvent", (original, args) => {
      const event = deckyNativePartnerEventForGid(args[0], true);
      if (event) return Promise.resolve(event);
      return original(...args);
    });
    maybePatch("LoadHiddenPartnerEventByAnnouncementGID", (original, args) => {
      const event = deckyNativePartnerEventForGid(args[0], false);
      if (event) return Promise.resolve(event);
      return original(...args);
    });
    maybePatch("LoadAdjacentPartnerEvents", (original, args) => {
      const requestedId = args[0];
      const appId = Number(args[2] || 0);
      const direct = deckyNativePartnerEventForGid(requestedId, true);
      if (direct) return Promise.resolve([direct]);
      if (!appId) return original(...args);
      const appEvents = deckyNativePartnerEventsForApp(appId).filter((event: any) => {
        return Number(event?.appid) === appId || Number(event?.reference_appid || event?.steam_appid) === appId;
      });
      if (appEvents.length) return Promise.resolve(appEvents);
      return original(...args);
    });
    maybePatch("LoadBatchPartnerEventsByEventGIDsOrAnnouncementGIDs", (original, args) => {
      const eventGids = Array.isArray(args[0]) ? args[0] : [];
      const announcementGids = Array.isArray(args[1]) ? args[1] : [];
      const hits: any[] = [];
      const missingEventGids: any[] = [];
      const missingAnnouncementGids: any[] = [];
      eventGids.forEach((gid: any) => {
        const event = deckyNativePartnerEventForGid(gid, true);
        if (event) hits.push(event);
        else missingEventGids.push(gid);
      });
      announcementGids.forEach((gid: any) => {
        const event = deckyNativePartnerEventForGid(gid, false);
        if (event) hits.push(event);
        else missingAnnouncementGids.push(gid);
      });
      if (!hits.length) return original(...args);
      if (!missingEventGids.length && !missingAnnouncementGids.length) return Promise.resolve(hits);
      return Promise.resolve(original(missingEventGids, missingAnnouncementGids, args[2])).then((rest: any) => [...hits, ...((Array.isArray(rest) && rest) || [])]);
    });
    maybePatch("FlushEventFromCache", (original, args) => {
      const event = deckyNativePartnerEventForGid(args[1] || args[0]);
      if (event) return undefined;
      return original(...args);
    });
    return true;
  };

  const tryInstall = (): boolean => {
    if (!hasSteamInternals()) {
      if (patchInstallStatus.partnerEvents === "pending") {
        patchInstallStatus.partnerEvents = "skipped-missing-internal";
        log.warn("patch", "partner events UI patch skipped", { status: patchInstallStatus.partnerEvents });
      }
      return true;
    }
    try {
      const stores = collectNativePartnerEventStores();
      let patchedAny = false;
      for (const store of stores) patchedAny = patchOneStore(store) || patchedAny;
      if (patchedAny) {
        patchInstallStatus.partnerEvents = "installed";
        log.info("patch", "partner event store patch installed", { status: patchInstallStatus.partnerEvents });
      }
      return patchedAny;
    } catch (error) {
      patchInstallStatus.partnerEvents = "failed";
      log.warn("patch", "partner event store patch failed", { status: patchInstallStatus.partnerEvents }, error);
      return true;
    }
  };

  if (tryInstall()) return;
  const timer = window.setInterval(() => {
    attempts += 1;
    if (tryInstall() || attempts >= 80) window.clearInterval(timer);
  }, 500);
  unpatchers.push(() => window.clearInterval(timer));
};

const isDeckyNativeNewsRouteState = (state: any) => {
  const eventToShow = state?.event_to_show;
  if (!eventToShow) return false;
  const eventId = eventToShow.eventid || eventToShow.gidPartnerEvent || eventToShow.gid || eventToShow.GID;
  return !!eventId && !!deckyNativePartnerEventForGid(eventId);
};

const deckyNativeNewsRouteAppId = (state: any, fallbackPath = "") => {
  const eventToShow = state?.event_to_show || {};
  const appId = Number(eventToShow.appid || gameDetailAppIdFromPath(fallbackPath));
  return Number.isFinite(appId) && appId > 0 ? appId : 0;
};

const shouldReplaceDeckyNativeNewsPush = (targetPath: string, state: any) => {
  if (!isDeckyNativeNewsRouteState(state)) return false;
  const targetAppId = deckyNativeNewsRouteAppId(state, targetPath);
  const currentAppId = gameDetailAppIdFromPath(currentRoutePath());
  // Steam's native Activity click normally pushes the same game-detail route with
  // only `event_to_show` added. Its close handler then replaces the current route
  // to remove `event_to_show`, leaving a duplicate game-detail entry behind. That
  // is why Andrea had to press B/Esc once for every news he had opened. For
  // Decky native news, make that event navigation replace the current game route
  // instead of pushing a new history entry. The modal still opens natively, but
  // closing it returns to the original route without polluting the back stack.
  return !!targetAppId && (!currentAppId || currentAppId === targetAppId);
};

const currentSteamHistoryState = (steamHistory?: any) => {
  const location = steamHistory?.location || (globalThis as any).Router?.WindowStore?.GamepadUIMainWindowInstance?.m_history?.location;
  return location?.state || null;
};

const shouldBackOutOfDeckyNativeNewsClose = (steamHistory: any, targetPath: string, nextState: any) => {
  const currentState = currentSteamHistoryState(steamHistory);
  if (!isDeckyNativeNewsRouteState(currentState)) return false;
  if (isDeckyNativeNewsRouteState(nextState)) return false;
  const currentAppId = deckyNativeNewsRouteAppId(currentState, currentRoutePath());
  const targetAppId = Number(gameDetailAppIdFromPath(targetPath) || currentAppId);
  return !!currentAppId && (!targetAppId || currentAppId === targetAppId);
};

type DeckyNativeNewsNavigation = { appId: number; eventGid: string };
let deckyNativeNewsNavigation: DeckyNativeNewsNavigation | null = null;

const deckyNativeNewsNavigationFromState = (state: any, targetPath: string): DeckyNativeNewsNavigation | null => {
  if (!isDeckyNativeNewsRouteState(state)) return null;
  const eventToShow = state?.event_to_show || {};
  const eventId = eventToShow.eventid || eventToShow.gidPartnerEvent || eventToShow.gid || eventToShow.GID;
  const event = deckyNativePartnerEventForGid(eventId);
  const appId = deckyNativeNewsRouteAppId(state, targetPath);
  return event && appId ? { appId, eventGid: String(event.GID) } : null;
};

const isTrackedDeckyNativeNewsNavigation = (state: any, targetPath: string) => {
  const navigation = deckyNativeNewsNavigationFromState(state, targetPath);
  return !!navigation &&
    navigation.appId === deckyNativeNewsNavigation?.appId &&
    navigation.eventGid === deckyNativeNewsNavigation?.eventGid;
};

const deckyNativeNewsNavigationChanges = (targetPath: string, state: any) => {
  if (!deckyNativeNewsNavigation || !targetPath) return false;
  const targetAppId = gameDetailAppIdFromPath(targetPath) || deckyNativeNewsRouteAppId(state, targetPath);
  return targetAppId !== deckyNativeNewsNavigation.appId ||
    !isTrackedDeckyNativeNewsNavigation(state, targetPath);
};

const backSteamHistory = (steamHistory: any) => {
  if (typeof steamHistory?.goBack === "function") {
    steamHistory.goBack();
    return true;
  }
  if (typeof steamHistory?.back === "function") {
    steamHistory.back();
    return true;
  }
  if (typeof steamHistory?.go === "function") {
    steamHistory.go(-1);
    return true;
  }
  return false;
};

export const installNativeNewsHistoryRedirects = (unpatchers: Unpatch[]) => {
  unpatchers.push(() => {
    deckyNativeNewsNavigation = null;
  });
  const historyWindow = window;
  const onPopState = (event: PopStateEvent) => {
    const navigation = deckyNativeNewsNavigation;
    const path = historyWindow.location?.pathname || "";
    if (
      navigation &&
      (gameDetailAppIdFromPath(path) !== navigation.appId ||
        !isTrackedDeckyNativeNewsNavigation(event.state, path))
    ) {
      deckyNativeNewsNavigation = null;
    }
  };
  if (typeof historyWindow.addEventListener === "function") {
    historyWindow.addEventListener("popstate", onPopState);
    unpatchers.push(() => historyWindow.removeEventListener("popstate", onPopState));
  }

  try {
    const steamHistory = (globalThis as any).Router?.WindowStore?.GamepadUIMainWindowInstance?.m_history;
    for (const methodName of ["push", "replace"]) {
      if (steamHistory?.[methodName]) {
        unpatchers.push(
          patchMethod(steamHistory, methodName, (_thisValue, original, args) => {
            const target = historyPathFromArgs(args);
            const state = historyStateFromArgs(args);
            if (methodName === "push" && shouldReplaceDeckyNativeNewsPush(target, state) && typeof steamHistory.replace === "function") {
              const navigation = deckyNativeNewsNavigationFromState(state, target);
              const result = steamHistory.replace(...args);
              if (navigation) deckyNativeNewsNavigation = navigation;
              return result;
            }

            const currentState = currentSteamHistoryState(steamHistory);
            let clearNavigationAfterReplace = false;
            if (methodName === "replace" && shouldBackOutOfDeckyNativeNewsClose(steamHistory, target || currentRoutePath(), state)) {
              if (isTrackedDeckyNativeNewsNavigation(currentState, currentRoutePath())) {
                clearNavigationAfterReplace = true;
              } else {
                deckyNativeNewsNavigation = null;
                if (backSteamHistory(steamHistory)) return undefined;
              }
            }

            const navigation = deckyNativeNewsNavigation;
            const navigationChanged = deckyNativeNewsNavigationChanges(target, state);
            try {
              try {
                const path = String(target || "").toLowerCase();
                if (path.includes("steamweb") && state && typeof state === "object" && typeof state.url === "string") {
                  const rewritten = rewriteSteamLinkToMatchedApp(state.url);
                  if (rewritten.rewrote) {
                    state.url = rewritten.url;
                    void frontendLog("nav", "steamweb router rewrite", {
                      from: rewritten.fromAppId,
                      to: rewritten.toAppId,
                    }).catch(() => undefined);
                  }
                }
              } catch {
                // Steam navigation must continue even if the redirect probe fails.
              }
              return original(...args);
            } finally {
              if (
                deckyNativeNewsNavigation === navigation &&
                (clearNavigationAfterReplace || navigationChanged)
              ) {
                deckyNativeNewsNavigation = null;
              }
            }
          })
        );
      }
    }
  } catch (error) {
    log.warn("patch", "history patch skipped", error);
  }

  try {
    const browserHistory = historyWindow.history;
    for (const methodName of ["pushState", "replaceState"] as const) {
      if (typeof browserHistory?.[methodName] !== "function") continue;
      let active = true;
      // Decky's patch calls the browser from its own script. The same call from this bundle took
      // about 10 ms once per game page on SteamOS, right before Play gets focus.
      const patch = replacePatch(browserHistory, methodName, (args) => {
        if (!active) return callOriginal;
        const target = String(args[2] || "");
        const state = historyStateFromArgs(args);
        if (methodName === "pushState" && shouldReplaceDeckyNativeNewsPush(target, state)) {
          const navigation = deckyNativeNewsNavigationFromState(state, target);
          const result = browserHistory.replaceState(args[0], args[1], args[2]);
          if (navigation) deckyNativeNewsNavigation = navigation;
          return result;
        }

        let clearNavigationAfterReplace = false;
        if (methodName === "replaceState") {
          const currentState = (browserHistory as any)?.state;
          if (isDeckyNativeNewsRouteState(currentState) && !isDeckyNativeNewsRouteState(state)) {
            if (isTrackedDeckyNativeNewsNavigation(currentState, target || currentRoutePath())) {
              clearNavigationAfterReplace = true;
            } else {
              deckyNativeNewsNavigation = null;
              browserHistory.back();
              return undefined;
            }
          }
        }

        if (clearNavigationAfterReplace || deckyNativeNewsNavigationChanges(target, state)) {
          deckyNativeNewsNavigation = null;
        }
        try {
          if (target.toLowerCase().includes("steamweb")) {
            const { state: newState, rewrote } = rewriteSteamwebNavState(args[0]);
            if (rewrote) args[0] = newState;
          }
        } catch {
          // Steam navigation must continue even if the redirect probe fails.
        }
        return callOriginal;
      });
      unpatchers.push(() => {
        active = false;
        try {
          patch.unpatch();
        } catch {
          // Another plugin's wrapper hides Decky's patch chain; the handler is already off.
        }
      });
    }
  } catch (error) {
    log.warn("patch", "window history redirect patch skipped", error);
  }
};

/**
 * Steam's HTTP helper: an instance whose class has AxiosWrapper, get and post.
 * Stable exports it as `g`, Vite (beta) builds keep it as an unexported module variable, so match the shape, not the name.
 */
const isSteamHttpHelper = (candidate: any): boolean => {
  const proto = candidate && typeof candidate === "object" ? Object.getPrototypeOf(candidate) : null;
  return Boolean(proto && typeof proto.AxiosWrapper === "function" &&
    typeof proto.get === "function" && typeof proto.post === "function");
};

export const steamHttpHelperFromModule = (module: any): any => {
  if (!module || typeof module !== "object") return undefined;
  for (const key of Object.keys(module)) {
    try {
      if (isSteamHttpHelper(module[key])) return module[key];
    } catch {
      // A getter on an unrelated export can throw; keep scanning.
    }
  }
  return undefined;
};

export const installCommunityFeedPatch = (unpatchers: Unpatch[]) => {
  try {
    const httpClient = findModuleChild(steamHttpHelperFromModule) ?? findSteamVar(isSteamHttpHelper);
    void frontendLog("community", "feed patch install", {
      httpClientFound: Boolean(httpClient),
      hasGet: typeof httpClient?.get === "function",
      hasPost: typeof httpClient?.post === "function",
    }).catch(() => undefined);
    const patchFeedMethod = (methodName: "get" | "post") => {
      if (!httpClient?.[methodName]) return;
      unpatchers.push(
        patchMethod(
          httpClient,
          methodName,
          (_thisValue, original, args) => {
            const url = String(args[0] || "");
            const activityAppId = activityAppIdFromUrl(url);
            if (activityAppId) {
              return steamActivityPayloadForApp(activityAppId).then((payload) => {
                if (payload) return payload;
                return original(...args);
              });
            }
            const match = url.match(/library\/appcommunityfeed\/(\d+)/);
            if (match) {
              const appId = Number(match[1]);
              const overview = getOverview(appId);
              // Only touch non-Steam shortcuts; real Steam games keep their native feed.
              if (isNonSteamApp(overview)) {
                return (async () => {
                  try {
                    await ensureMetadataCacheFn();
                  } catch (err) {
                    void frontendLog("community", "metadata cache unavailable", {
                      appId,
                      err: String(err),
                    }).catch(() => undefined);
                    return original(...args);
                  }
                  const steamAppId = Number(metadataCache[String(appId)]?.steam_appid) || 0;
                  const steamUrl = rewriteCommunityFeedUrlForSteamApp(url, steamAppId);
                  const steamArgs = steamUrl ? [steamUrl, ...args.slice(1)] : null;
                  const page = requestedCommunityPage(url, args.slice(1));
                  const response = await resolveCommunityRequest({
                    isNonSteam: true,
                    appId,
                    page,
                    originalArgs: args,
                    rewrittenArgs: steamArgs,
                    nativeRequest: (requestArgs) => Promise.resolve(original(...requestArgs)),
                    fallbackRequest: getCommunityFallbackPage,
                    onFallbackError: (err) => {
                      void frontendLog("community", "fallback RPC unavailable", {
                        appId,
                        steamAppId,
                        page,
                        err: String(err),
                      }).catch(() => undefined);
                    },
                  });
                  const hasSyntheticItems =
                    Array.isArray((response as any)?.hub) &&
                    (response as any).hub.some((item: any) =>
                      isDeckyCommunityId(item?.published_file_id)
                    );
                  void frontendLog("community", "feed selected", {
                    appId,
                    steamAppId,
                    page,
                    source:
                      hasSyntheticItems
                        ? (response as any)?.cached
                          ? "metadata"
                          : "steam-scrape"
                        : "native",
                    hubLen: Array.isArray((response as any)?.hub) ? (response as any).hub.length : null,
                  }).catch(() => undefined);
                  return response;
                })().catch((err) => {
                    void frontendLog("community", "feed fallback error", {
                      appId,
                      err: String(err),
                    }).catch(() => undefined);
                    throw err;
                  });
              }
            }
            return original(...args);
          }
        )
      );
    };
    patchFeedMethod("get");
    patchFeedMethod("post");
  } catch (error) {
    log.warn("patch", "community feed patch skipped", error);
  }

  try {
    const communityVoteModule = findModuleChild((module: any) => {
      if (!module || typeof module !== "object") return undefined;
      if (module.bJ && typeof module.dK === "function") return module;
      return undefined;
    });
    if (communityVoteModule?.dK) {
      unpatchers.push(
        patchMethod(
          communityVoteModule,
          "dK",
          (_thisValue, original, args) => {
            const ids = Array.isArray(args[0]) ? args[0] : [];
            if (ids.length && ids.every(isDeckyCommunityId)) {
              const voteNone = communityVoteModule.bJ?.None ?? 0;
              return Promise.resolve(
                new Map(
                  ids.map((id: string) => [
                    id,
                    { vote: voteNone, bReported: false },
                  ])
                )
              );
            }
            return original(...args);
          }
        )
      );
    } else {
      // On Rolldown/Vite SteamUI builds, the vote helper is a module-local function that calls
      // PublishedFile.GetUserVoteSummary(transport, msg). Intercept synthetic community IDs there.
      const publishedFileService = findSteamVar(isPublishedFileVoteService) as
        | { GetUserVoteSummary: (...args: any[]) => any }
        | undefined;
      if (publishedFileService && typeof publishedFileService.GetUserVoteSummary === "function") {
        unpatchers.push(
          patchMethod(
            publishedFileService,
            "GetUserVoteSummary",
            (_thisValue, original, args) => {
              const msg = args[1];
              let ids: unknown;
              try {
                ids = msg?.Body?.()?.publishedfileids?.();
              } catch {
                ids = undefined;
              }
              if (Array.isArray(ids) && ids.length > 0 && ids.every(isDeckyCommunityId)) {
                return Promise.resolve({
                  BSuccess: () => true,
                  Body: () => ({
                    summaries: () =>
                      ids.map((id: string) => ({
                        toObject: () => ({
                          publishedfileid: id,
                          vote_for: false,
                          vote_against: false,
                          reported: false,
                        }),
                      })),
                  }),
                });
              }
              return original(...args);
            }
          )
        );
      }
    }
  } catch (error) {
    log.warn("patch", "community vote patch skipped", error);
  }
};

export const isPublishedFileVoteService = (candidate: unknown): boolean =>
  Boolean(
    candidate &&
    typeof candidate === "object" &&
    typeof (candidate as { GetUserVoteSummary?: unknown }).GetUserVoteSummary === "function" &&
    typeof (candidate as { Vote?: unknown }).Vote === "function"
  );
