import { noDatabaseStationStore } from "../persistence/noDatabaseRepositories";
import type { StationStore } from "../persistence/StationStore";
import { AUTHORIZATION_CACHE_SEED_MAX } from "@ocpp-cp-simulator/contracts/authorization";
import {
  cacheEntries,
  cacheEntry,
  cacheSize,
  removeCacheEntry,
  restoreCache,
  upsertCacheEntry,
  type AuthorizationCacheEntry,
  type AuthorizationCacheRecord,
} from "../../../station-kernel/authorizationCache";
import { StationState } from "../services/StationState";
import { realClock } from "../../shared/clock";
import type { SimClock } from "../../shared/clock";

// The shapes live in the station kernel (`authorizationCache.ts`); re-exported
// for the existing import sites.
export type { AuthorizationCacheEntry, AuthorizationCacheRecord };

export interface AuthorizationCacheOptions {
  /** Capacity; reaching it evicts per {@link AuthorizationCache.upsert}. */
  maxEntries?: number;
  now?: () => number;
  /** Where `now` comes from when it is not given; the platform clock. */
  clock?: SimClock;
}

/** Neither 1.6 nor 2.x has a key for the cache capacity in entries. */
export const DEFAULT_AUTHORIZATION_CACHE_MAX_ENTRIES =
  AUTHORIZATION_CACHE_SEED_MAX;

/**
 * The window onto the charge point's Authorization Cache (issue #452; OCPP 1.6
 * Part 2 §3.5.1, 2.0.1 Part 2 C10): the latest identifier information received
 * from the CSMS, valid and NOT-valid alike. The entries are a slice of the
 * station's state document (`authorizationCache`,
 * `station-kernel/authorizationCache.ts`) that this class does not copy: it
 * reads the slice, changes it through {@link StationState.apply} with the
 * kernel's pure functions, and writes the rows that changed.
 *
 * It only stores. Whether an entry is consulted or written (the
 * `AuthorizationCacheEnabled` switch, the local-list exclusion of §3.5.3) is
 * decided by {@link StationAuthorization}.
 *
 * Persisted through an {@link AuthorizationCacheRepository} when one is
 * given — "Cache values SHOULD be persisted across reboots, resets and
 * power outages" (1.6 §3.5.1 with errata 3.4, C10.FR.02) — and in memory
 * otherwise, like {@link PendingMessageQueue}: loaded in the constructor,
 * written through on every change.
 *
 * Identifiers are case insensitive ({@link idTokenKey}): one entry, and
 * one row, per folded identifier, under the spelling last received.
 */
export class AuthorizationCache {
  private readonly maxEntries: number;
  private readonly now: () => number;
  private readonly store: StationStore;

  /**
   * `store` is bound to the charge point (#878); the default keeps the cache
   * in memory only. The stored rows come in through {@link restore}.
   */
  constructor(
    store: StationStore | null = null,
    options: AuthorizationCacheOptions = {},
    private readonly state: StationState = new StationState(),
  ) {
    this.store = store ?? noDatabaseStationStore();
    this.maxEntries = Math.max(
      1,
      options.maxEntries ?? DEFAULT_AUTHORIZATION_CACHE_MAX_ENTRIES,
    );
    const clock = options.clock ?? realClock;
    this.now = options.now ?? (() => clock.now());
  }

  get(idToken: string): AuthorizationCacheEntry | undefined {
    const entry = cacheEntry(this.state.get("authorizationCache"), idToken);
    return entry ? { ...entry } : undefined;
  }

  all(): AuthorizationCacheEntry[] {
    return cacheEntries(this.state.get("authorizationCache")).map((e) => ({
      ...e,
    }));
  }

  size(): number {
    return cacheSize(this.state.get("authorizationCache"));
  }

  /**
   * Insert or update an entry (1.6 §3.5.1 "When an IdTagInfo is received
   * for an identifier in the Cache, it SHALL be updated", C12.FR.06). An
   * update keeps the insertion time. When a new identifier arrives and the
   * cache is full, NOT-valid entries go first, then the oldest valid ones
   * (1.6 §3.5.1 SHALL, C10.FR.07).
   */
  upsert(record: AuthorizationCacheRecord): void {
    const change = this.state.apply("authorizationCache", (current) => {
      const upsert = upsertCacheEntry(
        current,
        record,
        this.now(),
        this.maxEntries,
      );
      return { next: upsert.next, result: upsert };
    });
    // A new spelling of a known identifier replaces its row: the table
    // key compares exactly.
    for (const idToken of change.deleted) this.deleteRow(idToken);
    this.writeRow(change.entry);
  }

  remove(idToken: string): boolean {
    const removed = this.state.apply("authorizationCache", (current) => {
      const change = removeCacheEntry(current, idToken);
      return { next: change.next, result: change.removed };
    });
    if (!removed) return false;
    this.deleteRow(removed.idToken);
    return true;
  }

  /** Empty the cache. Returns false when the stored copy could not be
   *  cleared (the in-memory copy is cleared either way). */
  clear(): boolean {
    this.state.put("authorizationCache", undefined);
    try {
      this.store.changed({ slice: "authorizationCache", clear: true });
      return true;
    } catch (err) {
      console.error("Failed to clear the authorization cache:", err);
      return false;
    }
  }

  // ── persistence helpers ────────────────────────────────────────────────

  /** Put the stored rows back. Rows spelt differently are one identifier:
   *  the newest wins and the others are dropped, so the table holds one row
   *  per key. */
  restore(rows: readonly AuthorizationCacheEntry[]): void {
    const restored = restoreCache(rows);
    this.state.put("authorizationCache", restored.next);
    for (const idToken of restored.shadowed) this.deleteRow(idToken);
  }

  private writeRow(entry: AuthorizationCacheEntry): void {
    try {
      this.store.changed({ slice: "authorizationCache", upsert: entry });
    } catch (err) {
      console.error("Failed to persist an authorization cache entry:", err);
    }
  }

  private deleteRow(idToken: string): void {
    try {
      this.store.changed({ slice: "authorizationCache", delete: idToken });
    } catch (err) {
      console.error("Failed to delete an authorization cache entry:", err);
    }
  }
}
