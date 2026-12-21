import {
  getAllMetadata,
  getAllSteamOverrides,
  getFinishedBadgeSettings,
  getPlayTimeFinishedGames,
  setFinishedBadgeSettings,
  setGameFinished,
} from "../backend";
import {
  replaceSteamOverrides,
  setSteamOverrideCached,
  subscribeSteamOverrides,
} from "../hltb/steamOverrides";
import { t, translateBackendError } from "../i18n";
import {
  replaceMetadataCacheEntries,
  setMetadataCacheEntry,
  subscribeMetadataFinishedChanges,
} from "../steam/core";
import type { FinishedBadgeSettings, MetadataData, SetGameFinishedResult } from "../types";
import { normalizeHexColor } from "./colors";
import {
  isGameFinished as readGameFinished,
  replacePlayTimeFinishedStates,
  setPlayTimeFinishedState,
} from "./state";

export type FinishedBadgeSnapshot = Readonly<{
  settings: FinishedBadgeSettings;
  settingsLoaded: boolean;
  busy: boolean;
  settingsError: string;
}>;

export type FinishedBadgeSettingsStore = {
  get: () => Promise<FinishedBadgeSettings>;
  set: (settings: FinishedBadgeSettings) => Promise<FinishedBadgeSettings>;
  getAllSteamOverrides: () => Promise<Record<string, { hltb_game_id?: number | null; finished?: boolean }>>;
  getAllMetadata?: () => Promise<Record<string, MetadataData>>;
  getPlayTimeFinishedGames?: () => Promise<Record<string, boolean>>;
  setGameFinished: (appId: number | string, finished: boolean, titleHint?: string) => Promise<SetGameFinishedResult>;
};

export const DEFAULT_FINISHED_BADGE_SETTINGS: FinishedBadgeSettings = Object.freeze({
  enabled: true,
  contextMenu: true,
  home: true,
  library: true,
  focusOnly: false,
  style: "medallion",
  coverPosition: "top-left",
  accent: "green",
  icon: "check",
  opacity: 100,
  customAccentColor: null,
  playtimeCoverStyle: "banner",
  playtimeRowTag: "when_no_badge",
});

const backendStore: FinishedBadgeSettingsStore = {
  get: getFinishedBadgeSettings,
  set: setFinishedBadgeSettings,
  getAllSteamOverrides,
  getAllMetadata,
  getPlayTimeFinishedGames,
  setGameFinished,
};

const clampOpacity = (value: unknown): number => {
  const n = Number(value);
  if (!Number.isFinite(n)) return 100;
  return Math.max(20, Math.min(100, Math.round(n)));
};

const copySettings = (settings: FinishedBadgeSettings): FinishedBadgeSettings =>
  Object.freeze({
    enabled: settings.enabled,
    contextMenu: settings.contextMenu !== false,
    home: settings.home,
    library: settings.library,
    focusOnly: settings.focusOnly,
    style: settings.style,
    coverPosition: settings.coverPosition,
    accent: settings.accent,
    icon: settings.icon,
    opacity: clampOpacity(settings.opacity),
    customAccentColor: normalizeHexColor(settings.customAccentColor),
    playtimeCoverStyle:
      settings.playtimeCoverStyle === "off" || settings.playtimeCoverStyle === "sash"
        ? settings.playtimeCoverStyle
        : "banner",
    playtimeRowTag:
      settings.playtimeRowTag === "always" || settings.playtimeRowTag === "off"
        ? settings.playtimeRowTag
        : "when_no_badge",
  });

const errorText = (error: unknown, fallback: string): string =>
  error instanceof Error && error.message ? translateBackendError(error) : fallback;

const FINISHED_POLL_INTERVAL_MS = 60_000;

const finishedIdSet = (entries: Record<string, boolean> | null | undefined): Set<string> => {
  const ids = new Set<string>();
  for (const [gameId, finished] of Object.entries(entries ?? {})) {
    if (gameId && finished === true) ids.add(gameId);
  }
  return ids;
};

const sameIdSet = (left: Set<string>, right: Set<string>): boolean =>
  left.size === right.size && [...left].every((id) => right.has(id));

export class FinishedBadgeController {
  private readonly listeners = new Set<() => void>();
  private readonly finishedListeners = new Set<() => void>();
  private finishedRevision = 0;
  private lifecycle = 0;
  private mounted = false;
  private unsubscribeMetadata: (() => void) | undefined;
  private unsubscribeSteamOverrides: (() => void) | undefined;
  private snapshot: FinishedBadgeSnapshot;
  private confirmed: FinishedBadgeSettings | undefined;
  private queued: { settings: FinishedBadgeSettings; settles: Array<(saved: boolean) => void> } | undefined;
  private saving = false;
  private finishedPollTimer: ReturnType<typeof setTimeout> | undefined;
  private lastFinishedIds: Set<string> | undefined;

  constructor(private readonly store: FinishedBadgeSettingsStore = backendStore) {
    this.snapshot = Object.freeze({
      settings: copySettings(DEFAULT_FINISHED_BADGE_SETTINGS),
      settingsLoaded: false,
      busy: false,
      settingsError: "",
    });
  }

  getSnapshot(): FinishedBadgeSnapshot {
    return this.snapshot;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  subscribeFinishedState(listener: () => void): () => void {
    this.finishedListeners.add(listener);
    return () => this.finishedListeners.delete(listener);
  }

  getFinishedRevision(): number {
    return this.finishedRevision;
  }

  isGameFinished(appIdOrGameId: number | string): boolean {
    return readGameFinished(appIdOrGameId);
  }

  mount(): void {
    if (this.mounted) return;
    this.mounted = true;
    const lifecycle = ++this.lifecycle;
    this.unsubscribeMetadata = subscribeMetadataFinishedChanges(() => this.notifyFinished());
    this.unsubscribeSteamOverrides = subscribeSteamOverrides(() => this.notifyFinished());
    this.publish({ busy: true, settingsLoaded: false, settingsError: "" });

    void this.store.get().then(
      (settings) => {
        if (!this.isCurrent(lifecycle)) return;
        const saved = copySettings(settings);
        this.confirmed = saved;
        this.publish({ settings: saved, settingsLoaded: true, busy: false, settingsError: "" });
      },
      (error: unknown) => {
        if (!this.isCurrent(lifecycle)) return;
        this.publish({
          settingsLoaded: false,
          busy: false,
          settingsError: errorText(error, t("finished.settingsLoadError")),
        });
      },
    );

    // Ensure Steam game finished overrides load even when HLTB is disabled.
    if (typeof this.store.getAllSteamOverrides === "function") {
      void this.store.getAllSteamOverrides().then(
        (entries) => {
          if (!this.isCurrent(lifecycle)) return;
          replaceSteamOverrides(entries);
        },
        () => undefined,
      );
    }
    if (typeof this.store.getPlayTimeFinishedGames === "function") {
      void this.store.getPlayTimeFinishedGames().then(
        (entries) => {
          if (!this.isCurrent(lifecycle)) return;
          replacePlayTimeFinishedStates(entries);
          this.lastFinishedIds = finishedIdSet(entries);
          this.notifyFinished();
        },
        () => undefined,
      );
      this.scheduleFinishedPoll(lifecycle);
    }
  }

  stop(): void {
    this.mounted = false;
    this.lifecycle += 1;
    this.queued?.settles.forEach((settle) => settle(false));
    this.queued = undefined;
    this.saving = false;
    if (this.finishedPollTimer !== undefined) {
      clearTimeout(this.finishedPollTimer);
      this.finishedPollTimer = undefined;
    }
    this.lastFinishedIds = undefined;
    this.unsubscribeMetadata?.();
    this.unsubscribeMetadata = undefined;
    this.unsubscribeSteamOverrides?.();
    this.unsubscribeSteamOverrides = undefined;
    this.publish({ settingsLoaded: false, busy: false, settingsError: "" });
    this.listeners.clear();
    this.finishedListeners.clear();
  }

  async setSettings(settings: FinishedBadgeSettings): Promise<boolean> {
    if (!this.mounted || !this.snapshot.settingsLoaded) return false;
    const requested = copySettings(settings);
    this.publish({ settings: requested, busy: true, settingsError: "" });
    return new Promise<boolean>((resolve) => {
      if (this.queued) {
        this.queued.settings = requested;
        this.queued.settles.push(resolve);
      } else {
        this.queued = { settings: requested, settles: [resolve] };
      }
      if (!this.saving) void this.flushSaves();
    });
  }

  async setGameFinished(appIdOrGameId: number | string, finished: boolean, titleHint?: string): Promise<boolean> {
    const result = await this.store.setGameFinished(appIdOrGameId, finished, titleHint);
    const numericId =
      typeof appIdOrGameId === "number"
        ? appIdOrGameId
        : /^\d+$/.test(appIdOrGameId.trim())
          ? Number(appIdOrGameId.trim())
          : NaN;
    if (result.kind === "steam_override" && Number.isSafeInteger(numericId)) {
      setSteamOverrideCached(numericId, result.steam_override);
    } else if (result.kind === "metadata" && result.metadata && Number.isSafeInteger(numericId)) {
      setMetadataCacheEntry(numericId, result.metadata);
    }
    setPlayTimeFinishedState(appIdOrGameId, result.finished);
    this.notifyFinished();
    return result.finished;
  }

  async toggleGameFinished(appIdOrGameId: number | string, titleHint?: string): Promise<boolean> {
    return this.setGameFinished(appIdOrGameId, !this.isGameFinished(appIdOrGameId), titleHint);
  }

  /** Reloads Steam overrides, shortcut metadata, and PlayTime finished flags after sync or account switch. */
  async refreshFromBackend(): Promise<void> {
    const lifecycle = this.lifecycle;
    const tasks: Array<Promise<void>> = [];
    if (typeof this.store.getAllSteamOverrides === "function") {
      tasks.push(
        this.store.getAllSteamOverrides().then(
          (entries) => {
            if (this.isCurrent(lifecycle)) replaceSteamOverrides(entries);
          },
          () => undefined,
        ),
      );
    }
    if (typeof this.store.getAllMetadata === "function") {
      tasks.push(
        this.store.getAllMetadata().then(
          (records) => {
            if (this.isCurrent(lifecycle)) replaceMetadataCacheEntries(records || {});
          },
          () => undefined,
        ),
      );
    }
    if (typeof this.store.getPlayTimeFinishedGames === "function") {
      tasks.push(
        this.store.getPlayTimeFinishedGames().then(
          (entries) => {
            if (this.isCurrent(lifecycle)) {
              replacePlayTimeFinishedStates(entries);
              this.lastFinishedIds = finishedIdSet(entries);
            }
          },
          () => undefined,
        ),
      );
    }
    await Promise.all(tasks);
    if (this.isCurrent(lifecycle)) this.notifyFinished();
  }

  private scheduleFinishedPoll(lifecycle: number): void {
    if (!this.isCurrent(lifecycle)) return;
    this.finishedPollTimer = setTimeout(() => {
      void this.pollFinishedState(lifecycle);
    }, FINISHED_POLL_INTERVAL_MS);
  }

  private async pollFinishedState(lifecycle: number): Promise<void> {
    if (!this.isCurrent(lifecycle) || typeof this.store.getPlayTimeFinishedGames !== "function") return;
    try {
      const entries = await this.store.getPlayTimeFinishedGames();
      if (!this.isCurrent(lifecycle)) return;
      const ids = finishedIdSet(entries);
      const changed = this.lastFinishedIds !== undefined && !sameIdSet(ids, this.lastFinishedIds);
      this.lastFinishedIds = ids;
      if (changed) await this.refreshFromBackend();
    } catch {
      // Keep the last known set; the next poll retries.
    } finally {
      if (this.isCurrent(lifecycle)) this.scheduleFinishedPoll(lifecycle);
    }
  }

  private async flushSaves(): Promise<void> {
    const lifecycle = this.lifecycle;
    this.saving = true;
    try {
      while (this.queued && this.isCurrent(lifecycle)) {
        const batch = this.queued;
        this.queued = undefined;
        let savedOk = false;
        try {
          const saved = copySettings(await this.store.set(batch.settings));
          if (!this.isCurrent(lifecycle)) {
            batch.settles.forEach((settle) => settle(false));
            return;
          }
          this.confirmed = saved;
          savedOk = true;
          this.publish({
            settings: this.queued ? this.snapshot.settings : saved,
            busy: Boolean(this.queued),
            settingsError: "",
          });
        } catch (error: unknown) {
          if (!this.isCurrent(lifecycle)) {
            batch.settles.forEach((settle) => settle(false));
            return;
          }
          this.publish({
            settings: this.queued ? this.snapshot.settings : (this.confirmed ?? this.snapshot.settings),
            busy: Boolean(this.queued),
            settingsError: errorText(error, t("finished.settingsSaveError")),
          });
        }
        batch.settles.forEach((settle) => settle(savedOk));
      }
    } finally {
      this.saving = false;
    }
  }

  private isCurrent(lifecycle: number): boolean {
    return this.mounted && this.lifecycle === lifecycle;
  }

  private publish(update: Partial<FinishedBadgeSnapshot>): void {
    this.snapshot = Object.freeze({ ...this.snapshot, ...update });
    for (const listener of Array.from(this.listeners)) {
      try {
        listener();
      } catch {
        // One unmounting subscriber cannot block other listeners.
      }
    }
  }

  private notifyFinished(): void {
    this.finishedRevision += 1;
    for (const listener of Array.from(this.finishedListeners)) {
      try {
        listener();
      } catch {
        // One subscriber error cannot block other cover updates.
      }
    }
  }
}

export const finishedBadgeController = new FinishedBadgeController();
