import { resolveCovers, type PlaytimeCoverRequest } from "./api";

const MAX_CACHED_COVERS = 600;

let activeUser = "";
const cache = new Map<string, string>();
const listeners = new Set<() => void>();
let snapshot: Readonly<Record<string, string>> = Object.freeze({});

const publish = (): void => {
  const next: Record<string, string> = {};
  for (const [id, url] of cache) next[id] = url;
  snapshot = Object.freeze(next);
  for (const listener of Array.from(listeners)) {
    try {
      listener();
    } catch {
      // One unmounting subscriber must not block sibling screens.
    }
  }
};

/** Clears cached covers when switching Steam accounts so one user's art never bleeds into another. */
export const syncPlayTimeCoverCacheUser = (steamUserId: string | null | undefined): void => {
  const normalized = steamUserId ?? "";
  if (normalized === activeUser) return;
  activeUser = normalized;
  if (cache.size > 0) {
    cache.clear();
    publish();
  }
};

export const getCachedPlayTimeCover = (gameId: string): string | undefined => cache.get(gameId);

export const getPlayTimeCoverCacheSnapshot = (): Readonly<Record<string, string>> => snapshot;

export const subscribePlayTimeCoverCache = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const putPlayTimeCovers = (entries: Record<string, string> | null | undefined): boolean => {
  if (!entries) return false;
  let changed = false;
  for (const [id, url] of Object.entries(entries)) {
    if (!id || typeof url !== "string" || url.length === 0) continue;
    if (cache.get(id) === url) continue;
    cache.delete(id);
    cache.set(id, url);
    changed = true;
  }
  while (cache.size > MAX_CACHED_COVERS) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  if (changed) publish();
  return changed;
};

/** Resolves covers via the backend and populates the shared cache even if the caller unmounts mid-flight. */
export const fetchAndCachePlayTimeCovers = async (
  requests: PlaytimeCoverRequest[],
): Promise<Record<string, string>> => {
  if (typeof resolveCovers !== "function" || requests.length === 0) return {};
  const result = await resolveCovers(requests);
  const covers = result?.covers ?? {};
  putPlayTimeCovers(covers);
  return covers;
};

/** Test-only reset. */
export const resetPlayTimeCoverCacheForTests = (): void => {
  activeUser = "";
  cache.clear();
  snapshot = Object.freeze({});
};
