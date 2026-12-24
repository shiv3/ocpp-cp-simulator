import { describe, expect, it, vi } from "vitest";

import type { AuthorizationCacheRepository } from "../../persistence/AuthorizationCacheRepository";
import { stationStoreWith } from "../../persistence/noDatabaseRepositories";
import {
  AuthorizationCache,
  type AuthorizationCacheEntry,
} from "../AuthorizationCache";

class MemoryRepository implements AuthorizationCacheRepository {
  rows = new Map<string, AuthorizationCacheEntry>();
  deleted: string[] = [];
  loadAll() {
    return [...this.rows.values()];
  }
  upsert(entry: AuthorizationCacheEntry) {
    this.rows.set(entry.idToken, { ...entry });
  }
  delete(idToken: string) {
    this.deleted.push(idToken);
    this.rows.delete(idToken);
  }
  clear() {
    this.rows.clear();
  }
}

/** A cache over `repo`, restored from the rows it holds as at start. */
function cacheOver(
  repo: AuthorizationCacheRepository,
  options?: ConstructorParameters<typeof AuthorizationCache>[1],
): AuthorizationCache {
  const store = stationStoreWith({ authorizationCache: repo });
  const cache = new AuthorizationCache(store, options);
  cache.restore(store.load().authorizationCache);
  return cache;
}

const entry = (
  idToken: string,
  updatedAt: number,
  status = "Accepted",
): AuthorizationCacheEntry => ({
  idToken,
  status,
  insertedAt: updatedAt,
  updatedAt,
});

// 1.6 §3.5.1 with errata 3.4 / 2.0.1 C10.FR.02: "Cache values SHOULD be
// persisted across reboots, resets and power outages".
describe("AuthorizationCache persistence", () => {
  it("writes every insert and update through to the repository", () => {
    const repo = new MemoryRepository();
    const cache = cacheOver(repo, { now: () => 1000 });
    cache.upsert({ idToken: "TAG", status: "Accepted", parentId: "P" });
    expect(repo.rows.get("TAG")).toMatchObject({
      status: "Accepted",
      parentId: "P",
      insertedAt: 1000,
    });
    cache.upsert({ idToken: "TAG", status: "Blocked" });
    expect(repo.rows.get("TAG")?.status).toBe("Blocked");
    expect(repo.rows.size).toBe(1);
  });

  it("restores the entries of an earlier run", () => {
    const repo = new MemoryRepository();
    repo.upsert(entry("TAG", 5));
    const cache = cacheOver(repo);
    expect(cache.get("TAG")?.status).toBe("Accepted");
    expect(cache.size()).toBe(1);
  });

  it("keeps the newest of rows that are one identifier spelt differently, and deletes the others", () => {
    const repo = new MemoryRepository();
    repo.upsert(entry("tag", 1, "Blocked"));
    repo.upsert(entry("TAG", 9, "Accepted"));
    repo.upsert(entry("Tag", 4, "Expired"));
    const cache = cacheOver(repo);
    expect(cache.size()).toBe(1);
    expect(cache.get("tag")?.idToken).toBe("TAG");
    expect(cache.get("tag")?.status).toBe("Accepted");
    expect(repo.deleted.sort()).toEqual(["Tag", "tag"]);
    expect([...repo.rows.keys()]).toEqual(["TAG"]);
  });

  it("replaces the row of an identifier that arrives in another spelling", () => {
    const repo = new MemoryRepository();
    const cache = cacheOver(repo, { now: () => 1 });
    cache.upsert({ idToken: "abc", status: "Accepted" });
    cache.upsert({ idToken: "ABC", status: "Accepted" });
    expect([...repo.rows.keys()]).toEqual(["ABC"]);
    expect(cache.size()).toBe(1);
  });

  it("deletes the stored row of a removed entry", () => {
    const repo = new MemoryRepository();
    const cache = cacheOver(repo, { now: () => 1 });
    cache.upsert({ idToken: "TAG", status: "Accepted" });
    expect(cache.remove("tag")).toBe(true);
    expect(repo.rows.size).toBe(0);
    expect(cache.remove("TAG")).toBe(false);
  });

  it("empties the stored copy too, and says so", () => {
    const repo = new MemoryRepository();
    const cache = cacheOver(repo, { now: () => 1 });
    cache.upsert({ idToken: "TAG", status: "Accepted" });
    expect(cache.clear()).toBe(true);
    expect(repo.rows.size).toBe(0);
    expect(cache.size()).toBe(0);
  });
});

// A repository failure is logged and the cache carries on in memory; ClearCache
// reports Rejected when the stored copy could not be cleared (1.6 §5.4).
describe("AuthorizationCache when the repository fails", () => {
  const failing = (): AuthorizationCacheRepository => ({
    loadAll: () => {
      throw new Error("db down");
    },
    upsert: () => {
      throw new Error("db down");
    },
    delete: () => {
      throw new Error("db down");
    },
    clear: () => {
      throw new Error("db down");
    },
  });

  it("starts empty when the rows cannot be loaded, and keeps working in memory", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const cache = cacheOver(failing(), { now: () => 1 });
    expect(cache.size()).toBe(0);
    cache.upsert({ idToken: "TAG", status: "Accepted" });
    expect(cache.get("TAG")?.status).toBe("Accepted");
    expect(cache.remove("TAG")).toBe(true);
  });

  it("clears the in-memory copy but reports false when the stored copy stays", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const cache = cacheOver(failing(), { now: () => 1 });
    cache.upsert({ idToken: "TAG", status: "Accepted" });
    expect(cache.clear()).toBe(false);
    expect(cache.size()).toBe(0);
  });
});
