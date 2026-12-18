import { currentRouteHistoryKey } from "../../settingsRoute";

const MAX_RETURN_ENTRIES = 8;

type Entry<State> = { state: State; historyKey: string | null };

/**
 * Remembers one page state per route history entry, plus the entry for the navigation in flight.
 * `remember` runs before navigating away; `consume` on mount returns the in-flight entry or the one
 * stored under the current history entry.
 */
export function createReturnStateStore<State>() {
  const states = new Map<string, Entry<State>>();
  let pending: Entry<State> | null = null;
  return {
    remember(route: string, state: State) {
      const historyKey = currentRouteHistoryKey(route);
      const entry: Entry<State> = { state, historyKey };
      pending = entry;
      if (!historyKey) return;
      states.delete(historyKey);
      states.set(historyKey, entry);
      while (states.size > MAX_RETURN_ENTRIES) {
        const oldest = states.keys().next().value;
        if (oldest !== undefined) states.delete(oldest);
      }
    },
    consume(route: string): State | null {
      const historyKey = currentRouteHistoryKey(route);
      const pendingEntry = pending;
      pending = null;
      if (!historyKey) return pendingEntry?.state ?? null;
      const fromHistory = states.get(historyKey)?.state ?? null;
      states.delete(historyKey);
      const matchingPending = pendingEntry
        && (pendingEntry.historyKey === null || pendingEntry.historyKey === historyKey)
        ? pendingEntry.state
        : null;
      return matchingPending ?? fromHistory;
    },
    clear(route: string) {
      const historyKey = currentRouteHistoryKey(route);
      if (historyKey) states.delete(historyKey);
      pending = null;
    },
  };
}

/** Scroll offset of the page's scroll panel; 0 when the shell DOM handle is not available. */
export function playtimeScrollTop(root: HTMLElement | null): number {
  const scrollEl = root && typeof root.querySelector === "function"
    ? root.querySelector<HTMLElement>(".decky-metadata-playtime-scroll")
    : null;
  return scrollEl?.scrollTop ?? 0;
}
