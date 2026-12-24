/**
 * The authorization cache of a station as state (docs/analyses/station-core.md,
 * slice `authorizationCache`): the latest identifier information the CSMS
 * returned, valid and NOT-valid alike (1.6 §3.5.1, 2.0.1 C10). Plain JSON,
 * absent from the document while the cache is empty. Every change is a pure
 * function from the slice to the next one; the time is an argument.
 *
 * Whether an entry is consulted or written (`AuthorizationCacheEnabled`, the
 * local-list exclusion of §3.5.3) is decided by `StationAuthorization`, and the
 * rows are written by `AuthorizationCache`, the window onto this slice.
 *
 * Nothing in this directory may import anything outside it.
 */

import { foldIdToken, setByKey } from "./idToken";

/** What the CSMS said about an identifier, normalized across versions. */
export interface AuthorizationCacheRecord {
  readonly idToken: string;
  /** Authorization status as received ("Accepted", "Blocked", …). */
  readonly status: string;
  /** Epoch ms after which the entry counts as Expired. */
  readonly expiresAt?: number;
  /** 1.6 parentIdTag / 2.x groupIdToken. */
  readonly parentId?: string;
}

export interface AuthorizationCacheEntry extends AuthorizationCacheRecord {
  /** Epoch ms of the first insertion. */
  readonly insertedAt: number;
  /** Epoch ms of the last update. */
  readonly updatedAt: number;
}

export interface AuthorizationCacheState {
  /** By the folded identifier (`foldIdToken`); the entry keeps the spelling
   *  last received. */
  readonly entries: Readonly<Record<string, AuthorizationCacheEntry>>;
}

/** Stored status, or `Expired` once an Accepted entry's expiry has passed. */
export function effectiveStatus(
  entry: { readonly status: string; readonly expiresAt?: number },
  now: number,
): string {
  if (
    entry.status === "Accepted" &&
    entry.expiresAt !== undefined &&
    entry.expiresAt <= now
  ) {
    return "Expired";
  }
  return entry.status;
}

/** The slice for a cache that holds nothing: absent. */
export function normalizeCache(
  state: AuthorizationCacheState,
): AuthorizationCacheState | undefined {
  return Object.keys(state.entries).length === 0 ? undefined : state;
}

export function cacheSize(state: AuthorizationCacheState | undefined): number {
  return state ? Object.keys(state.entries).length : 0;
}

export function cacheEntry(
  state: AuthorizationCacheState | undefined,
  idToken: string,
): AuthorizationCacheEntry | undefined {
  const key = foldIdToken(idToken);
  return state && Object.hasOwn(state.entries, key)
    ? state.entries[key]
    : undefined;
}

export function cacheEntries(
  state: AuthorizationCacheState | undefined,
): AuthorizationCacheEntry[] {
  return state ? Object.values(state.entries) : [];
}

/** What a change did to the stored rows: the entry to write and the rows (by
 *  the spelling they are stored under) to delete first, in order. */
export interface CacheUpsert {
  readonly next: AuthorizationCacheState;
  readonly entry: AuthorizationCacheEntry;
  readonly deleted: readonly string[];
}

/**
 * Insert or update an entry (1.6 §3.5.1 "When an IdTagInfo is received for an
 * identifier in the Cache, it SHALL be updated", C12.FR.06). An update keeps
 * the insertion time. When a new identifier arrives and the cache is full,
 * NOT-valid entries go first, then the oldest valid ones (1.6 §3.5.1 SHALL,
 * C10.FR.07). An identifier that arrives under another spelling replaces the
 * row of the old one.
 */
export function upsertCacheEntry(
  state: AuthorizationCacheState | undefined,
  record: AuthorizationCacheRecord,
  now: number,
  maxEntries: number,
): CacheUpsert {
  const key = foldIdToken(record.idToken);
  const entries: Record<string, AuthorizationCacheEntry> = {
    ...state?.entries,
  };
  const deleted: string[] = [];
  const previous = Object.hasOwn(entries, key) ? entries[key] : undefined;
  if (!previous) {
    while (Object.keys(entries).length >= maxEntries) {
      const victim = evictionCandidate(entries, now);
      if (victim === undefined) break;
      deleted.push(entries[victim].idToken);
      delete entries[victim];
    }
  }
  if (previous && previous.idToken !== record.idToken) {
    deleted.push(previous.idToken);
  }
  const entry: AuthorizationCacheEntry = {
    idToken: record.idToken,
    status: record.status,
    ...(record.expiresAt !== undefined ? { expiresAt: record.expiresAt } : {}),
    ...(record.parentId !== undefined ? { parentId: record.parentId } : {}),
    insertedAt: previous?.insertedAt ?? now,
    updatedAt: now,
  };
  setByKey(entries, key, entry);
  return { next: { entries }, entry, deleted };
}

/** The cache without `idToken` (the removed entry, if there was one). */
export function removeCacheEntry(
  state: AuthorizationCacheState | undefined,
  idToken: string,
): {
  readonly next: AuthorizationCacheState | undefined;
  readonly removed: AuthorizationCacheEntry | undefined;
} {
  const removed = cacheEntry(state, idToken);
  if (!state || !removed) return { next: state, removed: undefined };
  const entries = { ...state.entries };
  delete entries[foldIdToken(idToken)];
  return { next: normalizeCache({ entries }), removed };
}

/**
 * The cache as it is read back from storage, rows in any order. Rows spelt
 * differently are one identifier: the newest wins and the others are returned
 * in `shadowed`, so the table can hold one row per key.
 */
export function restoreCache(rows: readonly AuthorizationCacheEntry[]): {
  readonly next: AuthorizationCacheState | undefined;
  readonly shadowed: readonly string[];
} {
  const entries: Record<string, AuthorizationCacheEntry> = {};
  const shadowed: string[] = [];
  for (const row of rows) {
    const key = foldIdToken(row.idToken);
    const other = Object.hasOwn(entries, key) ? entries[key] : undefined;
    if (other && other.updatedAt >= row.updatedAt) {
      shadowed.push(row.idToken);
      continue;
    }
    if (other) shadowed.push(other.idToken);
    setByKey(entries, key, row);
  }
  return { next: normalizeCache({ entries }), shadowed };
}

/** Oldest NOT-valid entry, else the oldest valid one (by its key). */
function evictionCandidate(
  entries: Readonly<Record<string, AuthorizationCacheEntry>>,
  now: number,
): string | undefined {
  let invalid: string | undefined;
  let valid: string | undefined;
  for (const [key, entry] of Object.entries(entries)) {
    if (effectiveStatus(entry, now) === "Accepted") {
      if (valid === undefined || older(entry, entries[valid])) valid = key;
    } else if (invalid === undefined || older(entry, entries[invalid])) {
      invalid = key;
    }
  }
  return invalid ?? valid;
}

/** Updated before, or at the same time and inserted before. */
function older(
  a: AuthorizationCacheEntry,
  b: AuthorizationCacheEntry,
): boolean {
  return (
    a.updatedAt < b.updatedAt ||
    (a.updatedAt === b.updatedAt && a.insertedAt < b.insertedAt)
  );
}
