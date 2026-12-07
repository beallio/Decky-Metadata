/** PlayTime values the Steam overview bridge writes into Steam's own Play Time / Last Played fields. */
export interface PlaytimeOverviewEntry {
  secondsForever: number;
  secondsLastTwoWeeks: number;
  /** Unix seconds; 0 when unknown. */
  lastPlayedUnix: number;
  /** True when this time includes associated games. */
  isMerged: boolean;
}

export interface PlaytimeOverviewProvider {
  get(appId: number): PlaytimeOverviewEntry | undefined;
  appIds(): Iterable<number>;
  isMergedPlaytimeEnabled(): boolean;
}

type Listener = () => void;

let provider: PlaytimeOverviewProvider | null = null;
const listeners = new Set<Listener>();

/** The tracker registers its data here; `null` (feature off, conflict, logout) restores Steam's values. */
export function setPlaytimeOverviewProvider(next: PlaytimeOverviewProvider | null): void {
  provider = next;
  notifyPlaytimeOverviewChanged();
}

export function getPlaytimeOverviewProvider(): PlaytimeOverviewProvider | null {
  return provider;
}

/** Call after the provider's data changed so the bridge re-applies overview fields. */
export function notifyPlaytimeOverviewChanged(): void {
  for (const listener of [...listeners]) listener();
}

export function subscribePlaytimeOverview(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
