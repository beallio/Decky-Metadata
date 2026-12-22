import { getPlaytimeSettings, setPlaytimeSettings, type PlaytimeSettings } from "../backend";
export type { PlaytimeSettings } from "../backend";
import {
  fetchPlaytimeInformation,
  statisticsForLastTwoWeeks,
  syncNow,
  type PlaytimeInformation,
  type PlaytimePeriodStats,
  type PlaytimeScope,
} from "./api";
import { t, translateBackendError } from "../i18n";
import { pluginConflicts, type FeatureConflict, type PluginConflictSource } from "../pluginConflicts";
import {
  notifyPlaytimeOverviewChanged,
  setPlaytimeOverviewProvider,
  type PlaytimeOverviewEntry,
} from "./overviewProvider";
import { PlaytimeSessionTracker, type TrackerPort } from "./sessionTracker";

export const DEFAULT_PLAYTIME_SETTINGS: PlaytimeSettings = {
  enabled: false,
  contextMenu: true,
  reminderToTakeBreaksInterval: -1,
  displayTime: { showTimeInHours: true, showSeconds: false },
  coverScale: 1,
  selectedSortByOption: "mostPlayed",
  isMergedPlaytimeEnabled: false,
  libraryBackground: false,
  skipEmptyDays: false,
  weekStartsOn: 1,
  scope: "all",
  import_settings_done: false,
};
export type PlaytimeSnapshot = Readonly<{
  settings: PlaytimeSettings;
  settingsLoaded: boolean;
  busy: boolean;
  conflict: FeatureConflict;
  currentUser: string | null;
  scope: PlaytimeScope;
  lastError: string;
}>;
type SettingsStore = {
  get: () => Promise<PlaytimeSettings>;
  set: (settings: PlaytimeSettings) => Promise<PlaytimeSettings>;
};
type OverviewApi = {
  fetchPlaytimeInformation: (scope: PlaytimeScope) => Promise<PlaytimeInformation[]>;
  statisticsForLastTwoWeeks: (scope: PlaytimeScope) => Promise<PlaytimePeriodStats[]>;
};
type SettingsWaiter = { resolve: (saved: boolean) => void };
type QueuedSettings = { settings: PlaytimeSettings; waiters: SettingsWaiter[] };
export type PlaytimeControllerOptions = {
  settingsStore?: SettingsStore;
  conflicts?: PluginConflictSource;
  tracker?: TrackerPort;
  readLegacySettings?: () => Promise<unknown>;
  api?: OverviewApi;
  syncNow?: () => Promise<unknown>;
  deviceSyncDelayMs?: number;
};
export type PlaytimeStartOptions = {
  /** Runs after the start/wake sync so other screens can reload what it imported. */
  afterDeviceSync?: () => Promise<void>;
};

const settingsStore: SettingsStore = {
  get: getPlaytimeSettings,
  set: setPlaytimeSettings,
};
const overviewApi: OverviewApi = { fetchPlaytimeInformation, statisticsForLastTwoWeeks };
const LEGACY_SETTINGS_KEY = "decky-loader-SDH-Playtime";
const SORT_OPTIONS = ["name", "recentlyLaunched", "firstPlaytime", "mostPlayed", "leastPlayed", "mostLaunched", "leastLaunched", "mostAverageTimePlayed", "leastAverageTimePlayed"];
const BREAK_INTERVALS = [-1, 15, 30, 60, 120];
// Another device's changes matter only once this one starts or wakes; Wi-Fi and Syncthing need time first.
const DEVICE_SYNC_DELAY_MS = 45_000;

function initialSnapshot(conflict: FeatureConflict): PlaytimeSnapshot {
  return Object.freeze({
    settings: DEFAULT_PLAYTIME_SETTINGS,
    settingsLoaded: false,
    busy: false,
    conflict,
    currentUser: null,
    scope: DEFAULT_PLAYTIME_SETTINGS.scope,
    lastError: "",
  });
}

function defaultLegacySettings(): Promise<unknown> {
  const storage = (globalThis as unknown as { SteamClient?: { Storage?: { GetJSON?: (key: string) => Promise<unknown> } } }).SteamClient?.Storage;
  return typeof storage?.GetJSON === "function" ? storage.GetJSON(LEGACY_SETTINGS_KEY) : Promise.resolve(undefined);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function legacyBoolean(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (value === 1 || value === "1" || value === "true") return true;
  if (value === 0 || value === "0" || value === "false") return false;
  return undefined;
}

function legacyNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string" || value.trim() === "") return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function importLegacySettings(current: PlaytimeSettings, raw: unknown): PlaytimeSettings {
  if (!isObject(raw)) return current;
  const next = { ...current, displayTime: { ...current.displayTime } };
  const enabled = legacyBoolean(raw.enabled);
  if (enabled !== undefined) next.enabled = enabled;
  if (BREAK_INTERVALS.includes(raw.reminderToTakeBreaksInterval as number)) {
    next.reminderToTakeBreaksInterval = raw.reminderToTakeBreaksInterval as PlaytimeSettings["reminderToTakeBreaksInterval"];
  }
  if (isObject(raw.displayTime)) {
    const showTimeInHours = legacyBoolean(raw.displayTime.showTimeInHours);
    const showSeconds = legacyBoolean(raw.displayTime.showSeconds);
    if (showTimeInHours !== undefined) next.displayTime.showTimeInHours = showTimeInHours;
    if (showSeconds !== undefined) next.displayTime.showSeconds = showSeconds;
  }
  const coverScale = legacyNumber(raw.coverScale);
  if (coverScale !== undefined && coverScale >= 0.5 && coverScale <= 2) next.coverScale = coverScale;
  if (typeof raw.selectedSortByOption === "string" && SORT_OPTIONS.includes(raw.selectedSortByOption)) {
    next.selectedSortByOption = raw.selectedSortByOption;
  }
  const mergedEnabled = legacyBoolean(raw.isMergedPlaytimeEnabled);
  if (mergedEnabled !== undefined) next.isMergedPlaytimeEnabled = mergedEnabled;
  if (raw.weekStartsOn === 0 || raw.weekStartsOn === 1) next.weekStartsOn = raw.weekStartsOn;
  if (raw.scope === "device" || raw.scope === "all") next.scope = raw.scope;
  return next;
}

function normalizeSettings(settings: PlaytimeSettings): PlaytimeSettings {
  return {
    ...DEFAULT_PLAYTIME_SETTINGS,
    ...settings,
    displayTime: { ...DEFAULT_PLAYTIME_SETTINGS.displayTime, ...settings.displayTime },
  };
}

function nativeAppId(gameId: string): number | null {
  if (!/^\d+$/.test(gameId)) return null;
  const appId = Number(gameId);
  return Number.isSafeInteger(appId) && appId > 0 ? appId : null;
}

function unixSeconds(date: string | null): number {
  if (!date) return 0;
  const timestamp = new Date(date).getTime();
  return Number.isFinite(timestamp) ? Math.floor(timestamp / 1000) : 0;
}

/** Owns PlayTime settings, account state, conflicts, and Steam's overview provider. */
export class PlaytimeController {
  private mounted = false;
  private generation = 0;
  private overviewGeneration = 0;
  private runtimeGeneration = 0;
  private runtimeReady = false;
  private snapshot: PlaytimeSnapshot;
  private readonly listeners = new Set<() => void>();
  private readonly settingsBackend: SettingsStore;
  private readonly conflicts: PluginConflictSource;
  private readonly tracker: TrackerPort;
  private readonly readLegacySettings: () => Promise<unknown>;
  private readonly api: OverviewApi;
  private readonly syncNow: () => Promise<unknown>;
  private readonly deviceSyncDelayMs: number;
  private afterDeviceSync: () => Promise<void> = async () => undefined;
  private deviceSyncTimer: ReturnType<typeof setTimeout> | undefined;
  private unsubscribeConflicts: (() => void) | undefined;
  private unsubscribeUser: (() => void) | undefined;
  private confirmed: PlaytimeSettings | undefined;
  private queued: QueuedSettings | undefined;
  private saving = false;
  private settingsError = "";
  private providerRegistered = false;
  private overview = new Map<number, PlaytimeOverviewEntry>();
  private playedAppIds = new Set<number>();
  private overviewLoaded = false;
  private readonly provider = {
    get: (appId: number) => this.overview.get(appId),
    appIds: () => this.overview.keys(),
    isMergedPlaytimeEnabled: () => this.snapshot.settings.isMergedPlaytimeEnabled,
  };

  constructor(options: PlaytimeControllerOptions = {}) {
    this.conflicts = options.conflicts ?? pluginConflicts;
    this.snapshot = initialSnapshot(this.conflicts.getConflict("playtime"));
    this.settingsBackend = options.settingsStore ?? settingsStore;
    this.readLegacySettings = options.readLegacySettings ?? defaultLegacySettings;
    this.api = options.api ?? overviewApi;
    this.syncNow = options.syncNow ?? (() => syncNow());
    this.deviceSyncDelayMs = options.deviceSyncDelayMs ?? DEVICE_SYNC_DELAY_MS;
    this.tracker = options.tracker ?? new PlaytimeSessionTracker({
      getEnabled: () => this.snapshot.settingsLoaded && this.snapshot.settings.enabled,
      hasConflict: () => Boolean(this.snapshot.conflict.pluginName),
      getReminderInterval: () => this.snapshot.settings.reminderToTakeBreaksInterval,
      onCommitted: () => { void this.refreshOverview(); },
      onArrived: () => this.scheduleDeviceSync(),
      onLeaving: () => this.publishBeforeSleep(),
      onError: (error) => this.publish({ lastError: translateBackendError(error) }),
    });
  }

  getSnapshot = (): PlaytimeSnapshot => this.snapshot;

  hasRecordedPlaytime = (appId: number): boolean => {
    if (!this.overviewLoaded) return false;
    return this.playedAppIds.has(appId);
  };

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  start(options: PlaytimeStartOptions = {}): void {
    if (this.mounted) return;
    this.mounted = true;
    this.afterDeviceSync = options.afterDeviceSync ?? (async () => undefined);
    const generation = ++this.generation;
    this.unsubscribeConflicts = this.conflicts.subscribe(() => {
      const conflict = this.conflicts.getConflict("playtime");
      const clearingConflict = this.snapshot.settings.enabled
        && Boolean(this.snapshot.conflict.pluginName)
        && !conflict.pluginName;
      if (clearingConflict) this.runtimeReady = false;
      this.publish({ conflict, ...(clearingConflict ? { currentUser: null } : {}) });
      this.applyRuntime();
    });
    this.publish({ conflict: this.conflicts.getConflict("playtime") });
    this.unsubscribeUser = this.tracker.subscribeUser((currentUser) => {
      if (this.snapshot.settings.enabled && !this.snapshot.conflict.pluginName && !this.runtimeReady) return;
      this.publish({ currentUser });
      void this.refreshOverview();
    });
    void this.loadSettings(generation);
  }

  stop(): void {
    if (!this.mounted) return;
    this.mounted = false;
    this.generation += 1;
    this.runtimeGeneration += 1;
    this.runtimeReady = false;
    this.overviewGeneration += 1;
    this.queued?.waiters.forEach(({ resolve }) => resolve(false));
    this.queued = undefined;
    this.saving = false;
    this.unsubscribeConflicts?.();
    this.unsubscribeConflicts = undefined;
    this.unsubscribeUser?.();
    this.unsubscribeUser = undefined;
    this.cancelDeviceSync();
    this.tracker.stop();
    this.clearProvider();
    this.publish({ settingsLoaded: false, busy: false });
    this.listeners.clear();
  }

  async setSettings(next: PlaytimeSettings): Promise<boolean> {
    if (!this.mounted || !this.snapshot.settingsLoaded) return false;
    const settings = normalizeSettings(next);
    if (settings.enabled && !this.snapshot.settings.enabled && this.snapshot.conflict.pluginName) return false;
    const enabling = settings.enabled && !this.snapshot.settings.enabled;
    this.settingsError = "";
    if (enabling) this.runtimeReady = false;
    this.publish({
      settings,
      scope: settings.scope,
      busy: true,
      lastError: "",
      ...(enabling ? { currentUser: null } : {}),
    });
    return new Promise<boolean>((resolve) => {
      if (this.queued) {
        this.queued.settings = settings;
        this.queued.waiters.push({ resolve });
      } else {
        this.queued = { settings, waiters: [{ resolve }] };
      }
      if (!this.saving) {
        this.saving = true;
        void this.drainSaves();
      }
    });
  }

  setScope(scope: PlaytimeScope): Promise<boolean> {
    return this.setSettings({ ...this.snapshot.settings, scope });
  }


  async refreshOverview(): Promise<void> {
    if (!this.shouldProvideOverview()) {
      this.clearProvider();
      return;
    }
    const generation = ++this.overviewGeneration;
    const scope = this.snapshot.scope;
    try {
      const [allTime, lastTwoWeeks] = await Promise.all([
        this.api.fetchPlaytimeInformation(scope),
        this.api.statisticsForLastTwoWeeks(scope),
      ]);
      if (!this.mounted || generation !== this.overviewGeneration || !this.shouldProvideOverview()) return;
      const recent = new Map<number, number>();
      for (const game of lastTwoWeeks) {
        const appId = nativeAppId(game.game.id);
        if (appId !== null) recent.set(appId, game.totalTime);
      }
      const entries = new Map<number, PlaytimeOverviewEntry>();
      const played = new Set<number>();
      for (const game of allTime) {
        const appId = nativeAppId(game.game.id);
        const hasPlaytime = game.totalTime > 0 || Boolean(game.lastPlayedDate);
        if (appId !== null) {
          entries.set(appId, {
            secondsForever: game.totalTime,
            secondsLastTwoWeeks: recent.get(appId) ?? 0,
            lastPlayedUnix: unixSeconds(game.lastPlayedDate),
            isMerged: Boolean(game.aliasesId),
          });
          if (hasPlaytime) played.add(appId);
        }
        if (hasPlaytime && game.aliasesId) {
          for (const rawAlias of game.aliasesId.split(",")) {
            const aliasId = nativeAppId(rawAlias.trim());
            if (aliasId !== null) played.add(aliasId);
          }
        }
      }
      this.overview = entries;
      this.playedAppIds = played;
      this.overviewLoaded = true;
      if (this.providerRegistered) notifyPlaytimeOverviewChanged();
      else {
        setPlaytimeOverviewProvider(this.provider);
        this.providerRegistered = true;
      }
      // A recovered overview must not hide a save error it cannot fix.
      this.publish({ lastError: this.settingsError });
    } catch (error) {
      if (this.mounted && generation === this.overviewGeneration) {
        this.publish({ lastError: translateBackendError(error) });
      }
    }
  }

  private async loadSettings(generation: number): Promise<void> {
    let settings: PlaytimeSettings;
    try {
      settings = normalizeSettings(await this.settingsBackend.get());
      if (!settings.import_settings_done) {
        const legacy = await this.readLegacySettingsSafely();
        if (legacy.read) {
          settings = { ...importLegacySettings(settings, legacy.value), import_settings_done: true };
          settings = normalizeSettings(await this.settingsBackend.set(settings));
        }
      }
    } catch (error) {
      if (!this.isCurrent(generation)) return;
      this.publish({ busy: false, lastError: translateBackendError(error) });
      this.tracker.setEligibility(false, Boolean(this.snapshot.conflict.pluginName));
      try { await this.tracker.start(); } catch (trackerError) { this.publish({ lastError: translateBackendError(trackerError) }); }
      return;
    }
    if (!this.isCurrent(generation)) return;
    this.confirmed = settings;
    this.settingsError = "";
    this.publish({ settings, scope: settings.scope, settingsLoaded: true, busy: false, lastError: "" });
    this.applyRuntime();
    try {
      await this.tracker.start();
    } catch (error) {
      if (this.isCurrent(generation)) this.publish({ lastError: translateBackendError(error) });
      return;
    }
    if (this.isCurrent(generation)) await this.refreshOverview();
  }

  /** Imports other devices' changes shortly after start or wake, then reloads what they can change. */
  scheduleDeviceSync(): void {
    this.cancelDeviceSync();
    const generation = this.generation;
    this.deviceSyncTimer = setTimeout(() => {
      this.deviceSyncTimer = undefined;
      void this.syncDevices(generation);
    }, this.deviceSyncDelayMs);
  }

  /** Publishes this device's last sessions now; the automatic sync waits 60 s and would miss sleep. */
  publishBeforeSleep(): void {
    this.cancelDeviceSync();
    // Best effort: Steam does not wait for it. Failures are saved as the sync's last error.
    void this.syncNow().catch(() => undefined);
  }

  private async syncDevices(generation: number): Promise<void> {
    try {
      await this.syncNow();
    } catch {
      return; // The backend saves the error; the sync status shows it.
    }
    if (!this.isCurrent(generation)) return;
    await Promise.all([this.afterDeviceSync().catch(() => undefined), this.refreshOverview()]);
  }

  private cancelDeviceSync(): void {
    if (this.deviceSyncTimer === undefined) return;
    clearTimeout(this.deviceSyncTimer);
    this.deviceSyncTimer = undefined;
  }

  /** Steam rejects GetJSON with "Not found" when the old plugin never saved settings; that means nothing to import. */
  private async readLegacySettingsSafely(): Promise<{ read: boolean; value?: unknown }> {
    try {
      return { read: true, value: await this.readLegacySettings() };
    } catch (error) {
      // Steam rejects with a plain object like {result: 2, message: "Not found"}, not an Error.
      const message =
        error !== null && typeof error === "object" && "message" in error ? String(error.message) : String(error);
      if (/not found/i.test(message)) return { read: true };
      return { read: false };
    }
  }

  private async drainSaves(): Promise<void> {
    const generation = this.generation;
    while (this.queued && this.isCurrent(generation)) {
      const { settings, waiters } = this.queued;
      this.queued = undefined;
      let saved = false;
      try {
        const confirmed = normalizeSettings(await this.settingsBackend.set(settings));
        if (this.isCurrent(generation)) {
          this.confirmed = confirmed;
          saved = true;
          if (!this.queued) {
            this.settingsError = "";
            this.publish({ settings: confirmed, scope: confirmed.scope, busy: false, lastError: "" });
            this.applyRuntime();
          }
        }
      } catch (error) {
        if (this.isCurrent(generation)) {
          this.queued?.waiters.forEach(({ resolve }) => resolve(false));
          this.queued = undefined;
          this.settingsError = translateBackendError(error);
          this.publish({
            settings: this.confirmed ?? this.snapshot.settings,
            scope: (this.confirmed ?? this.snapshot.settings).scope,
            busy: false,
            lastError: this.settingsError,
          });
          this.applyRuntime();
        }
      }
      waiters.forEach(({ resolve }) => resolve(saved));
    }
    if (this.isCurrent(generation)) this.saving = false;
  }

  private applyRuntime(): void {
    if (!this.snapshot.settingsLoaded) return;
    const generation = ++this.runtimeGeneration;
    this.runtimeReady = false;
    const ready = this.tracker.setEligibility(this.snapshot.settings.enabled, Boolean(this.snapshot.conflict.pluginName));
    if (this.shouldProvideOverview()) {
      if (this.providerRegistered) notifyPlaytimeOverviewChanged();
    } else this.clearProvider();
    const overviewGeneration = this.overviewGeneration;
    void Promise.resolve(ready).then(() => {
      if (!this.mounted || generation !== this.runtimeGeneration) return;
      this.runtimeReady = true;
      // Off keeps the live account visible, so a failed enable restores it instead of hiding it.
      if (!this.snapshot.conflict.pluginName) this.publish({ currentUser: this.tracker.getCurrentUser() });
      if (this.overviewGeneration === overviewGeneration && this.shouldProvideOverview()) return this.refreshOverview();
    }).catch((error) => {
      if (this.mounted && generation === this.runtimeGeneration) this.publish({ lastError: translateBackendError(error) });
    });
  }

  private isOverviewEnabled(): boolean {
    return this.snapshot.settingsLoaded && this.snapshot.settings.enabled && !this.snapshot.conflict.pluginName;
  }

  private shouldProvideOverview(): boolean {
    return this.mounted && this.isOverviewEnabled() && this.snapshot.currentUser !== null;
  }

  private clearProvider(): void {
    this.overviewGeneration += 1;
    this.overview.clear();
    this.playedAppIds.clear();
    this.overviewLoaded = false;
    if (this.providerRegistered) {
      setPlaytimeOverviewProvider(null);
      this.providerRegistered = false;
    }
  }

  private isCurrent(generation: number): boolean {
    return this.mounted && generation === this.generation;
  }

  private publish(update: Partial<PlaytimeSnapshot>): void {
    this.snapshot = Object.freeze({ ...this.snapshot, ...update });
    for (const listener of this.listeners) {
      try { listener(); } catch { /* A closing settings view cannot block the controller. */ }
    }
  }
}

export type { TrackerPort };
export const playtimeController = new PlaytimeController();
 
