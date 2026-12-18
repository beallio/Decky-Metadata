import { clearCurrentUser, getCurrentUser, setCurrentUser } from "./api";

export type UserStateEvent =
  | { type: "UserInitialized"; createdAt: number; steamId: string }
  | { type: "UserCleared"; createdAt: number };
export type UserStateApi = {
  setCurrentUser: (steamId: string) => Promise<unknown>;
  clearCurrentUser: () => Promise<unknown>;
  getCurrentUser: () => Promise<string | null>;
};
type Waiter = { resolve: () => void; reject: (error: unknown) => void };
type PendingUser = { steamId: string | null; waiters: Waiter[] };

const defaultApi: UserStateApi = { setCurrentUser, clearCurrentUser, getCurrentUser };

/** Keeps the active PlayTime account aligned with Steam while serializing account switches. */
export class UserStateManager {
  private currentUserId: string | null = null;
  private loaded = false;
  private loading: Promise<string | null> | undefined;
  private pending: PendingUser | undefined;
  private applying = false;
  private generation = 0;
  private readonly listeners = new Set<(event: UserStateEvent) => void>();

  constructor(private readonly api: UserStateApi = defaultApi) {}

  getAccountId(steamUserId: string): bigint {
    if (!/^\d+$/.test(steamUserId)) throw new Error("Invalid Steam user ID");
    return BigInt.asUintN(32, BigInt(steamUserId));
  }

  setCurrentUser(steamUserId: string): Promise<void> {
    if (this.getAccountId(steamUserId) === 0n) return Promise.reject(new Error("Invalid Steam user ID"));
    if (this.loaded && this.currentUserId === steamUserId && !this.applying && !this.pending) {
      return Promise.resolve();
    }
    return this.enqueue(steamUserId);
  }

  clear(): Promise<void> {
    return this.enqueue(null);
  }

  reset(): void {
    this.generation += 1;
    this.currentUserId = null;
    this.loaded = false;
    this.loading = undefined;
    this.pending?.waiters.forEach(({ resolve }) => resolve());
    this.pending = undefined;
  }

  async getCurrentUser(): Promise<string | null> {
    if (this.loaded) return this.currentUserId;
    if (!this.loading) {
      const generation = this.generation;
      this.loading = this.api.getCurrentUser().then((steamId) => {
        if (generation !== this.generation) return null;
        this.currentUserId = steamId;
        this.loaded = true;
        return steamId;
      }).finally(() => {
        if (generation === this.generation) this.loading = undefined;
      });
    }
    return this.loading;
  }

  subscribe(listener: (event: UserStateEvent) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private enqueue(steamId: string | null): Promise<void> {
    const promise = new Promise<void>((resolve, reject) => {
      if (this.pending) {
        this.pending.steamId = steamId;
        this.pending.waiters.push({ resolve, reject });
      } else {
        this.pending = { steamId, waiters: [{ resolve, reject }] };
      }
    });
    void this.drain();
    return promise;
  }

  private async drain(): Promise<void> {
    if (this.applying) return;
    this.applying = true;
    try {
      while (this.pending) {
        const pending = this.pending;
        this.pending = undefined;
        const generation = this.generation;
        try {
          if (pending.steamId === null) await this.api.clearCurrentUser();
          else await this.api.setCurrentUser(pending.steamId);
          if (generation !== this.generation) {
            pending.waiters.forEach(({ resolve }) => resolve());
            continue;
          }
          this.currentUserId = pending.steamId;
          this.loaded = true;
          const event: UserStateEvent = pending.steamId === null
            ? { type: "UserCleared", createdAt: Date.now() }
            : { type: "UserInitialized", createdAt: Date.now(), steamId: pending.steamId };
          for (const listener of this.listeners) {
            try { listener(event); } catch { /* State listeners cannot block account changes. */ }
          }
          pending.waiters.forEach(({ resolve }) => resolve());
        } catch (error) {
          pending.waiters.forEach((waiter) => {
            if (generation === this.generation) waiter.reject(error);
            else waiter.resolve();
          });
        }
      }
    } finally {
      this.applying = false;
      if (this.pending) void this.drain();
    }
  }
}
