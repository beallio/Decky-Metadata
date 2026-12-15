import {
  getAllSteamOverrides,
  getFinishedBadgeSettings,
  setFinishedBadgeSettings,
  setGameFinished,
} from "../backend";
import {
  getSteamFinishedOverride,
  replaceSteamOverrides,
  setSteamOverrideCached,
  subscribeSteamOverrides,
} from "../hltb/steamOverrides";
import { t, translateBackendError } from "../i18n";
import {
  metadataCache,
  setMetadataCacheEntry,
  subscribeMetadataFinishedChanges,
} from "../steam/core";
import type { FinishedBadgeSettings, SetGameFinishedResult } from "../types";

const SHORTCUT_APP_ID_BOUNDARY = 0x80000000;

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
  setGameFinished: (appId: number, finished: boolean, titleHint?: string) => Promise<SetGameFinishedResult>;
};

export const DEFAULT_FINISHED_BADGE_SETTINGS: FinishedBadgeSettings = Object.freeze({
  enabled: true,
  home: true,
  library: true,
  focusOnly: false,
  style: "medallion",
  coverPosition: "top-left",
  accent: "green",
  icon: "check",
});

const backendStore: FinishedBadgeSettingsStore = {
  get: getFinishedBadgeSettings,
  set: setFinishedBadgeSettings,
  getAllSteamOverrides,
  setGameFinished,
};

const copySettings = (settings: FinishedBadgeSettings): FinishedBadgeSettings =>
  Object.freeze({
    enabled: settings.enabled,
    home: settings.home,
    library: settings.library,
    focusOnly: settings.focusOnly,
    style: settings.style,
    coverPosition: settings.coverPosition,
    accent: settings.accent,
    icon: settings.icon,
  });

const errorText = (error: unknown, fallback: string): string =>
  error instanceof Error && error.message ? translateBackendError(error) : fallback;

export class FinishedBadgeController {
  private readonly listeners = new Set<() => void>();
  private readonly finishedListeners = new Set<() => void>();
  private lifecycle = 0;
  private mounted = false;
  private unsubscribeMetadata: (() => void) | undefined;
  private unsubscribeSteamOverrides: (() => void) | undefined;
  private snapshot: FinishedBadgeSnapshot;
  private confirmed: FinishedBadgeSettings | undefined;
  private queued: { settings: FinishedBadgeSettings; settles: Array<(saved: boolean) => void> } | undefined;
  private saving = false;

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

  isGameFinished(appId: number): boolean {
    if (!Number.isSafeInteger(appId) || appId <= 0 || appId > 0xffffffff) return false;
    if (appId >= SHORTCUT_APP_ID_BOUNDARY) {
      return metadataCache[String(appId)]?.finished === true;
    }
    return getSteamFinishedOverride(appId);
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
  }

  stop(): void {
    this.mounted = false;
    this.lifecycle += 1;
    this.queued?.settles.forEach((settle) => settle(false));
    this.queued = undefined;
    this.saving = false;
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

  async setGameFinished(appId: number, finished: boolean, titleHint?: string): Promise<boolean> {
    const result = await this.store.setGameFinished(appId, finished, titleHint);
    if (result.kind === "steam_override") {
      setSteamOverrideCached(appId, result.steam_override);
    } else if (result.kind === "metadata" && result.metadata) {
      setMetadataCacheEntry(appId, result.metadata);
    }
    this.notifyFinished();
    return result.finished;
  }

  async toggleGameFinished(appId: number, titleHint?: string): Promise<boolean> {
    return this.setGameFinished(appId, !this.isGameFinished(appId), titleHint);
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
