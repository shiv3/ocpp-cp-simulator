// Runs under `bun test` (bun:sqlite), not vitest.
import { describe, expect, it } from "bun:test";
import { stationStoreWith } from "../../../domain/persistence/noDatabaseRepositories";
import { BunSqliteDatabase } from "../BunSqliteDatabase";
import { SqliteAuthorizationCacheRepository } from "../SqliteAuthorizationCacheRepository";
import { AuthorizationCache } from "../../../domain/auth/AuthorizationCache";

const T0 = Date.parse("2026-12-24T12:00:00Z");
const ids = (cache: AuthorizationCache): string[] =>
  cache.all().map((e) => e.idToken);

function cacheOn(db: BunSqliteDatabase, maxEntries = 3): AuthorizationCache {
  const store = stationStoreWith({
    authorizationCache: new SqliteAuthorizationCacheRepository("CP1", db),
  });
  const cache = new AuthorizationCache(store, { now: () => T0, maxEntries });
  cache.restore(store.load().authorizationCache);
  return cache;
}

/** All-digit identifiers are common, and a plain record would list them first
 *  and ascending whatever order they came in. */
describe("authorization cache with all-digit identifiers", () => {
  it("lists in insertion order, not numeric order", () => {
    const db = BunSqliteDatabase.open(":memory:");
    try {
      const cache = cacheOn(db, 10);
      for (const idToken of ["TAG", "200", "100", "0042"]) {
        cache.upsert({ idToken, status: "Accepted" });
      }
      expect(ids(cache)).toEqual(["TAG", "200", "100", "0042"]);
    } finally {
      db.close();
    }
  });

  it("evicts the first of a tie, which is the first inserted", () => {
    const db = BunSqliteDatabase.open(":memory:");
    try {
      const cache = cacheOn(db);
      for (const idToken of ["TAG", "200", "100"]) {
        cache.upsert({ idToken, status: "Accepted" });
      }
      cache.upsert({ idToken: "NEW", status: "Accepted" });
      expect(ids(cache)).toEqual(["200", "100", "NEW"]);
    } finally {
      db.close();
    }
  });

  it("keeps the order when an entry is updated, and the entries after a restart", () => {
    const db = BunSqliteDatabase.open(":memory:");
    try {
      const cache = cacheOn(db, 10);
      for (const idToken of ["TAG", "200", "100"]) {
        cache.upsert({ idToken, status: "Accepted" });
      }
      cache.upsert({ idToken: "200", status: "Blocked" });
      expect(ids(cache)).toEqual(["TAG", "200", "100"]);
      // The table has no order of its own (rows come back by key), so a
      // restart keeps the entries and each one's times, as before.
      const restarted = cacheOn(db, 10);
      expect(ids(restarted).sort()).toEqual(["100", "200", "TAG"]);
      expect(restarted.get("200")?.status).toBe("Blocked");
    } finally {
      db.close();
    }
  });
});
