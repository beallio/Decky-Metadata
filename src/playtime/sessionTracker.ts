import { addTime, clearCurrentUser, getCurrentUser, setCurrentUser, type AddTimeRequest } from "./api";
import { BreakReminder } from "./breakReminder";
import { UserStateManager, type UserStateApi } from "./userState";

export type PlaytimeGame = { id: string; name: string };
export interface SessionRuntime {
  getRunningApps(): PlaytimeGame[];
  getCurrentSteamUserId(): string | null;
  subscribeRunningApps(listener: (games: PlaytimeGame[]) => void): () => void;
  subscribeLoginState(listener: (steamId: string | null) => void): () => void;
  subscribeSuspendResume(listener: { onSuspend: () => void; onResume: () => void }): () => void;
}
export interface SessionTrackerApi extends UserStateApi {
  addTime: (request: AddTimeRequest) => Promise<unknown>;
}
export interface TrackerPort {
  start(): void | Promise<void>;
  stop(): void;
  setEligibility(enabled: boolean, conflicted: boolean): void | Promise<void>;
  getCurrentUser(): string | null;
  subscribeUser(listener: (steamId: string | null) => void): () => void;
}
export type SessionTrackerOptions = {
  runtime?: SessionRuntime;
  api?: SessionTrackerApi;
  getEnabled?: () => boolean;
  hasConflict?: () => boolean;
  getReminderInterval?: () => number;
  onCommitted?: () => void;
  /** This device started or woke with an active PlayTime user; other devices' changes may be waiting. */
  onArrived?: () => void;
  /** This device is about to sleep and its open sessions are saved. */
  onLeaving?: () => void;
  onError?: (error: unknown) => void;
  now?: () => number;
  notify?: (kind: "warning", heading: string, body: string) => void;
};
type ActiveInterval = { startedAt: number; game: PlaytimeGame; steamUserId: string };
type UserListener = (steamId: string | null) => void;
type Unregisterable = { unregister: () => void };
type RunningApp = { appid?: number; display_name?: string };
type MobxRunningApps = {
  observe_?: (listener: (change: { newValue?: unknown }) => void) => (() => void) | undefined;
};
type SteamGlobals = {
  SteamClient?: {
    User?: {
      RegisterForLoginStateChange?: (listener: (username: string, ...rest: unknown[]) => void) => Unregisterable;
      RegisterForPrepareForSystemSuspendProgress?: (listener: () => void) => Unregisterable;
      RegisterForResumeSuspendedGamesProgress?: (listener: () => void) => Unregisterable;
    };
    System?: {
      RegisterForOnSuspendRequest?: (listener: () => void) => Unregisterable;
      RegisterForOnResumeFromSuspend?: (listener: () => void) => Unregisterable;
    };
  };
  SteamUIStore?: { RunningApps?: RunningApp[] };
  App?: { m_CurrentUser?: { strSteamID?: string } };
};

const defaultApi: SessionTrackerApi = { addTime, setCurrentUser, clearCurrentUser, getCurrentUser };
const globals = (): SteamGlobals => globalThis as unknown as SteamGlobals;
const toGames = (apps: unknown): PlaytimeGame[] => Array.isArray(apps)
  ? apps.flatMap((app) => {
      if (!app || typeof app !== "object") return [];
      const { appid, display_name } = app as RunningApp;
      return typeof appid === "number" && appid > 0 && typeof display_name === "string"
        ? [{ id: String(appid), name: display_name }]
        : [];
    })
  : [];
function validSteamUserId(steamId: string | undefined): string | null {
  if (!steamId || !/^\d+$/.test(steamId)) return null;
  return BigInt.asUintN(32, BigInt(steamId)) === 0n ? null : steamId;
}

/** Steam throws "Unknown method" from Register* calls until its native services are ready after a CEF reload. */
function registerWhenReady(register: () => Unregisterable, onRetry?: () => void): () => void {
  let hook: Unregisterable | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let attempts = 0;
  let disposed = false;
  const attempt = () => {
    if (disposed) return;
    attempts += 1;
    try {
      hook = register();
    } catch {
      if (attempts < 30) timer = setTimeout(attempt, 1000);
      return;
    }
    if (attempts > 1) onRetry?.();
  };
  attempt();
  return () => {
    disposed = true;
    clearTimeout(timer);
    hook?.unregister();
  };
}

function registerPair(first: () => Unregisterable, second: () => Unregisterable): Unregisterable {
  const a = first();
  try {
    const b = second();
    return { unregister: () => { a.unregister(); b.unregister(); } };
  } catch (error) {
    a.unregister();
    throw error;
  }
}

function steamRuntime(): SessionRuntime {
  return {
    getRunningApps: () => toGames(globals().SteamUIStore?.RunningApps),
    getCurrentSteamUserId: () => validSteamUserId(globals().App?.m_CurrentUser?.strSteamID),
    subscribeRunningApps(listener) {
      const register = () => {
        const store = globals().SteamUIStore;
        if (!store) throw new Error("Steam running-apps store is not ready");
        const symbol = Object.getOwnPropertySymbols(store).find((item) =>
          item.description?.includes("mobx administration"),
        );
        if (!symbol) throw new Error("Steam running-apps store is not observable yet");
        const admin = (store as unknown as Record<symbol, { values_?: Map<string, unknown> }>)[symbol];
        const observable = admin.values_?.get("RunningApps") as MobxRunningApps | undefined;
        if (typeof observable?.observe_ !== "function") throw new Error("Steam running-apps observer is not ready");
        const unobserve = observable.observe_((change) => listener(toGames(change.newValue ?? store.RunningApps)));
        return { unregister: () => unobserve?.() };
      };
      return registerWhenReady(register, () => listener(toGames(globals().SteamUIStore?.RunningApps)));
    },
    subscribeLoginState(listener) {
      const register = () => {
        const user = globals().SteamClient?.User;
        const method = user?.RegisterForLoginStateChange;
        if (typeof method !== "function") throw new Error("Steam login hook is not ready");
        return method.call(user, (username) => listener(username ? validSteamUserId(globals().App?.m_CurrentUser?.strSteamID) : null));
      };
      return registerWhenReady(register, () => listener(validSteamUserId(globals().App?.m_CurrentUser?.strSteamID)));
    },
    subscribeSuspendResume(listener) {
      const register = () => {
        const client = globals().SteamClient;
        const system = client?.System;
        const user = client?.User;
        if (typeof system?.RegisterForOnSuspendRequest === "function" && typeof system.RegisterForOnResumeFromSuspend === "function") {
          try {
            return registerPair(
              () => system.RegisterForOnSuspendRequest!(listener.onSuspend),
              () => system.RegisterForOnResumeFromSuspend!(listener.onResume),
            );
          } catch (error) {
            if (typeof user?.RegisterForPrepareForSystemSuspendProgress !== "function" || typeof user.RegisterForResumeSuspendedGamesProgress !== "function") {
              throw error;
            }
          }
        }
        if (typeof user?.RegisterForPrepareForSystemSuspendProgress === "function" && typeof user.RegisterForResumeSuspendedGamesProgress === "function") {
          return registerPair(
            () => user.RegisterForPrepareForSystemSuspendProgress!(listener.onSuspend),
            () => user.RegisterForResumeSuspendedGamesProgress!(listener.onResume),
          );
        }
        throw new Error("Steam suspend hooks are not ready");
      };
      return registerWhenReady(register);
    },
  };
}

/** Records running-game intervals with the Steam account captured when each interval starts. */
export class PlaytimeSessionTracker implements TrackerPort {
  private readonly runtime: SessionRuntime;
  private readonly api: SessionTrackerApi;
  private readonly userState: UserStateManager;
  private readonly getEnabled: () => boolean;
  private readonly getConflict: () => boolean;
  private readonly getReminderInterval: () => number;
  private readonly onCommitted: () => void;
  private readonly onArrived: () => void;
  private readonly onLeaving: () => void;
  private readonly onError: (error: unknown) => void;
  private readonly now: () => number;
  private readonly breakReminder: BreakReminder;
  private readonly activeIntervals = new Map<string, ActiveInterval>();
  private readonly inFlightCommits = new Set<Promise<void>>();
  private readonly knownRunning = new Map<string, PlaytimeGame>();
  private readonly hooks: Array<() => void> = [];
  private readonly userListeners = new Set<UserListener>();
  private enabled = false;
  private conflicted = false;
  private started = false;
  private suspended = false;
  private switching = false;
  private failedSwitch = false;
  private activeUserId: string | null = null;
  private requestedUserId: string | null | undefined;
  private switchPromise: Promise<void> | undefined;
  private stoppedCommit: Promise<void> = Promise.resolve();
  private lifecycle = 0;

  constructor(options: SessionTrackerOptions = {}) {
    this.runtime = options.runtime ?? steamRuntime();
    this.api = options.api ?? defaultApi;
    this.userState = new UserStateManager(this.api);
    this.getEnabled = options.getEnabled ?? (() => false);
    this.getConflict = options.hasConflict ?? (() => false);
    this.getReminderInterval = options.getReminderInterval ?? (() => -1);
    this.onCommitted = options.onCommitted ?? (() => undefined);
    this.onArrived = options.onArrived ?? (() => undefined);
    this.onLeaving = options.onLeaving ?? (() => undefined);
    this.onError = options.onError ?? (() => undefined);
    this.now = options.now ?? Date.now;
    this.breakReminder = new BreakReminder(this.getReminderInterval, options.notify);
  }

  async start(): Promise<void> {
    if (this.started) return;
    await this.stoppedCommit;
    if (this.started) return;
    const lifecycle = ++this.lifecycle;
    this.started = true;
    this.enabled = this.getEnabled();
    this.conflicted = this.getConflict();
    this.hooks.push(this.runtime.subscribeRunningApps((games) => this.onRunningApps(games)));
    this.hooks.push(this.runtime.subscribeLoginState((steamId) => {
      void this.handleUserChange(steamId).then(() => this.onRunningApps(this.runtime.getRunningApps()));
    }));
    this.hooks.push(this.runtime.subscribeSuspendResume({
      onSuspend: () => { void this.suspend(); },
      onResume: () => this.resume(),
    }));
    this.onRunningApps(this.runtime.getRunningApps());
    await this.initializeUser();
    if (!this.started || this.lifecycle !== lifecycle) return;
    this.beginIntervalsForRunningGames();
    if (this.hasSyncUser()) this.onArrived();
  }

  stop(): void {
    if (!this.started) return;
    const canCommit = this.enabled && !this.conflicted;
    const endedAt = this.now();
    this.started = false;
    ++this.lifecycle;
    for (const unregister of this.hooks.splice(0)) {
      try { unregister(); } catch (error) { this.onError(error); }
    }
    this.breakReminder.stop();
    this.userState.reset();
    this.stoppedCommit = this.commitAll(endedAt, canCommit).catch(this.onError);
  }

  setEligibility(enabled: boolean, conflicted: boolean): void | Promise<void> {
    const becameConflicted = conflicted && !this.conflicted;
    const wasAllowed = this.enabled && !this.conflicted;
    this.enabled = enabled;
    this.conflicted = conflicted;
    const allowed = this.enabled && !this.conflicted;
    if (!allowed) {
      this.userState.reset();
      this.requestedUserId = undefined;
      this.activeIntervals.clear();
      this.breakReminder.setActive(false);
      if (becameConflicted) return this.userState.clear();
      return;
    }
    if (!wasAllowed && this.started) {
      return this.initializeUser().then(() => this.beginIntervalsForRunningGames());
    }
    this.beginIntervalsForRunningGames();
    this.syncBreakReminder();
  }

  getCurrentUser(): string | null {
    return this.activeUserId;
  }

  subscribeUser(listener: UserListener): () => void {
    this.userListeners.add(listener);
    return () => { this.userListeners.delete(listener); };
  }

  async handleUserChange(steamId: string | null): Promise<void> {
    if (!this.enabled || this.conflicted) {
      this.activeUserId = steamId;
      this.publishUser();
      return;
    }
    this.requestedUserId = steamId;
    this.failedSwitch = false;
    if (!this.switchPromise) {
      this.switchPromise = this.drainUserChanges().finally(() => { this.switchPromise = undefined; });
    }
    return this.switchPromise;
  }

  private async initializeUser(): Promise<void> {
    const lifecycle = this.lifecycle;
    if (!this.enabled || this.conflicted) {
      this.activeUserId = this.runtime.getCurrentSteamUserId();
      this.publishUser();
      return;
    }
    const canInitialize = () => this.started && this.lifecycle === lifecycle && this.enabled && !this.conflicted;
    const steamId = this.runtime.getCurrentSteamUserId();
    let storedUser: string | null = null;
    try { storedUser = await this.userState.getCurrentUser(); } catch (error) { this.onError(error); }
    if (!canInitialize()) return;
    const target = steamId ?? storedUser;
    if (target !== null && target !== storedUser) await this.userState.setCurrentUser(target);
    if (!canInitialize()) return;
    this.activeUserId = target;
    this.publishUser();
  }

  private async drainUserChanges(): Promise<void> {
    const lifecycle = this.lifecycle;
    const canSwitch = () => this.started && this.lifecycle === lifecycle && this.enabled && !this.conflicted;
    this.switching = true;
    this.syncBreakReminder();
    let failed = false;
    try {
      while (this.requestedUserId !== undefined) {
        if (!canSwitch()) {
          this.requestedUserId = undefined;
          break;
        }
        const nextUser = this.requestedUserId;
        this.requestedUserId = undefined;
        try {
          await this.commitAll(this.now(), this.enabled && !this.conflicted);
        } catch (error) {
          this.onError(error);
        }
        if (!canSwitch()) {
          this.requestedUserId = undefined;
          break;
        }
        try {
          if (nextUser === null) await this.userState.clear();
          else if (nextUser !== this.activeUserId) await this.userState.setCurrentUser(nextUser);
          if (!canSwitch()) {
            this.requestedUserId = undefined;
            break;
          }
          this.activeUserId = nextUser;
          failed = false;
        } catch (error) {
          if (!canSwitch()) {
            this.requestedUserId = undefined;
            break;
          }
          this.onError(error);
          failed = true;
          if (this.requestedUserId !== undefined) continue;
          if (nextUser === null) this.activeUserId = null;
          else {
            try {
              const storedUser = await this.userState.getCurrentUser();
              if (!canSwitch()) {
                this.requestedUserId = undefined;
                break;
              }
              this.activeUserId = storedUser;
            } catch { /* Preserve the last known user. */ }
          }
        }
      }
    } finally {
      if (lifecycle !== this.lifecycle) return;
      this.switching = false;
      this.failedSwitch = failed;
      this.publishUser();
      if (!failed) this.beginIntervalsForRunningGames();
      this.syncBreakReminder();
    }
  }

  private onRunningApps(games: PlaytimeGame[]): void {
    const next = new Map(games.map((game) => [game.id, game]));
    const endedAt = this.now();
    for (const [id] of this.knownRunning) {
      if (!next.has(id)) {
        const commit = this.commitInterval(id, endedAt, this.enabled && !this.conflicted);
        this.inFlightCommits.add(commit);
        void commit.catch(this.onError).finally(() => this.inFlightCommits.delete(commit));
      }
    }
    this.knownRunning.clear();
    for (const [id, game] of next) this.knownRunning.set(id, game);
    this.beginIntervalsForRunningGames();
    this.syncBreakReminder();
  }

  private beginIntervalsForRunningGames(): void {
    if (!this.canRecord()) return;
    const startedAt = this.now();
    for (const [id, game] of this.knownRunning) {
      if (!this.activeIntervals.has(id)) {
        this.activeIntervals.set(id, { startedAt, game, steamUserId: this.activeUserId! });
      }
    }
  }

  private canRecord(): boolean {
    return this.started && this.enabled && !this.conflicted && !this.suspended && !this.switching && !this.failedSwitch && this.activeUserId !== null;
  }

  private async commitInterval(
    gameId: string,
    endedAt: number,
    allowed: boolean,
    interval = this.activeIntervals.get(gameId),
  ): Promise<void> {
    if (!interval) return;
    if (this.activeIntervals.get(gameId) === interval) this.activeIntervals.delete(gameId);
    if (!allowed || endedAt - interval.startedAt < 5_000) return;
    await this.api.addTime({
      steam_user_id: interval.steamUserId,
      started_at: Math.floor(interval.startedAt / 1000),
      ended_at: Math.floor(endedAt / 1000),
      game_id: interval.game.id,
      game_name: interval.game.name,
      tz_offset_min: -new Date().getTimezoneOffset(),
    });
    this.onCommitted();
  }

  private async commitAll(endedAt: number, allowed: boolean): Promise<void> {
    const intervals = [...this.activeIntervals];
    this.activeIntervals.clear();
    const pending = [...this.inFlightCommits];
    const commits = intervals.map(([id, interval]) => this.commitInterval(id, endedAt, allowed, interval));
    for (const commit of commits) {
      this.inFlightCommits.add(commit);
      void commit.then(
        () => this.inFlightCommits.delete(commit),
        () => this.inFlightCommits.delete(commit),
      );
    }
    const results = await Promise.allSettled([...pending, ...commits]);
    const failed = results.slice(pending.length).find((result) => result.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;
  }

  private async suspend(): Promise<void> {
    if (this.suspended) return;
    this.suspended = true;
    this.breakReminder.setActive(false);
    try { await this.commitAll(this.now(), this.enabled && !this.conflicted); } catch (error) { this.onError(error); }
    if (this.hasSyncUser()) this.onLeaving();
  }

  private resume(): void {
    this.suspended = false;
    this.beginIntervalsForRunningGames();
    this.syncBreakReminder();
    if (this.hasSyncUser()) this.onArrived();
  }

  private hasSyncUser(): boolean {
    return this.started && this.enabled && !this.conflicted && this.activeUserId !== null;
  }

  private syncBreakReminder(): void {
    this.breakReminder.setActive(this.canRecord() && this.knownRunning.size > 0 && this.getReminderInterval() > 0);
  }

  private publishUser(): void {
    for (const listener of this.userListeners) {
      try { listener(this.activeUserId); } catch { /* Store subscribers cannot block tracking. */ }
    }
  }
}
