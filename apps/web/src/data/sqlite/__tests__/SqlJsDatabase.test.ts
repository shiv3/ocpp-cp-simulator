// @vitest-environment jsdom
import { createRequire } from "node:module";
import initSqlJs from "sql.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A fake IndexedDB behind `idb-keyval`: an in-memory key/value map whose
 * `get` and `set` can be made to fail, standing in for a blocked upgrade,
 * an `UnknownError`/`AbortError` under storage pressure, or a quota error.
 */
const idb = vi.hoisted(() => ({
  data: new Map<string, Uint8Array>(),
  getError: null as Error | null,
  setError: null as Error | null,
  sets: [] as Uint8Array[],
}));

vi.mock("idb-keyval", () => ({
  createStore: () => "fake-store",
  get: async (key: string) => {
    if (idb.getError) throw idb.getError;
    return idb.data.get(key);
  },
  set: async (key: string, value: Uint8Array) => {
    if (idb.setError) throw idb.setError;
    idb.sets.push(value);
    idb.data.set(key, value);
  },
}));

// Vite's `?url` asset import has no meaning under node: point sql.js at the
// WASM file on disk instead.
vi.mock("sql.js/dist/sql-wasm.wasm?url", () => ({
  default: createRequire(import.meta.url).resolve("sql.js/dist/sql-wasm.wasm"),
}));

import { SqlJsDatabase } from "../SqlJsDatabase";
import { StorageReadError, isStorageReadError } from "../persistenceErrors";

const WASM = createRequire(import.meta.url).resolve(
  "sql.js/dist/sql-wasm.wasm",
);

/** A stored database holding one user row, as a previous session left it. */
async function storedDatabaseWithUserData(): Promise<Uint8Array> {
  const SQL = await initSqlJs({ locateFile: () => WASM });
  const db = new SQL.Database();
  db.run("CREATE TABLE user_marker (value TEXT)");
  db.run("INSERT INTO user_marker VALUES ('keep me')");
  const bytes = db.export();
  db.close();
  return bytes;
}

async function readMarker(bytes: Uint8Array): Promise<string | null> {
  const SQL = await initSqlJs({ locateFile: () => WASM });
  const db = new SQL.Database(bytes);
  try {
    const rows = db.exec("SELECT value FROM user_marker");
    return (rows[0]?.values[0]?.[0] as string | undefined) ?? null;
  } catch {
    return null;
  } finally {
    db.close();
  }
}

let opened: SqlJsDatabase[] = [];
async function open(
  options?: Parameters<typeof SqlJsDatabase.create>[0],
): Promise<SqlJsDatabase> {
  const db = await SqlJsDatabase.create(options);
  opened.push(db);
  return db;
}

beforeEach(() => {
  idb.data.clear();
  idb.getError = null;
  idb.setError = null;
  idb.sets = [];
});

afterEach(() => {
  vi.useRealTimers();
  for (const db of opened) db.close();
  opened = [];
});

describe("SqlJsDatabase.create", () => {
  it("starts a fresh database and stores its schema when nothing is stored", async () => {
    await open();
    expect(idb.sets).toHaveLength(1);
  });

  it("restores the stored database without writing it back", async () => {
    idb.data.set("main", await storedDatabaseWithUserData());
    const db = await open();
    expect(db.get<{ value: string }>("SELECT value FROM user_marker")).toEqual({
      value: "keep me",
    });
    expect(idb.sets).toHaveLength(0);
  });

  it("never overwrites the stored database when reading it fails", async () => {
    const stored = await storedDatabaseWithUserData();
    idb.data.set("main", stored);
    idb.getError = Object.assign(new Error("transient"), {
      name: "UnknownError",
    });

    const result = SqlJsDatabase.create();
    await expect(result).rejects.toBeInstanceOf(StorageReadError);
    await expect(result).rejects.toSatisfy(isStorageReadError);

    // Nothing was written, and the user's data is still what is stored.
    expect(idb.sets).toHaveLength(0);
    expect(await readMarker(idb.data.get("main")!)).toBe("keep me");

    // The next successful read gets it back.
    idb.getError = null;
    const db = await open();
    expect(db.get<{ value: string }>("SELECT value FROM user_marker")).toEqual({
      value: "keep me",
    });
  });
});

describe("SqlJsDatabase background flush", () => {
  it("reports a failed debounced flush instead of leaving an unhandled rejection", async () => {
    const onPersistError = vi.fn();
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const db = await open({ onPersistError });
      vi.useFakeTimers();
      idb.setError = Object.assign(new Error("quota"), {
        name: "QuotaExceededError",
      });
      db.run("CREATE TABLE t (x INTEGER)");
      await vi.advanceTimersByTimeAsync(250);
      vi.useRealTimers();
      await new Promise((r) => setTimeout(r, 10));

      expect(onPersistError).toHaveBeenCalledTimes(1);
      expect((onPersistError.mock.calls[0][0] as Error).name).toBe(
        "QuotaExceededError",
      );
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it("writes pending changes when the page is hidden, without waiting for the debounce", async () => {
    const db = await open();
    vi.useFakeTimers();
    const before = idb.sets.length;
    db.run("CREATE TABLE t (x INTEGER)");
    db.run("INSERT INTO t VALUES (42)");

    window.dispatchEvent(new Event("pagehide"));
    await vi.advanceTimersByTimeAsync(0);

    expect(idb.sets.length).toBe(before + 1);
    // The debounce was consumed: no second write follows.
    await vi.advanceTimersByTimeAsync(500);
    expect(idb.sets.length).toBe(before + 1);
  });

  it("does not write on page hide when nothing is pending", async () => {
    await open();
    const before = idb.sets.length;
    window.dispatchEvent(new Event("pagehide"));
    await new Promise((r) => setTimeout(r, 10));
    expect(idb.sets.length).toBe(before);
  });

  it("stops listening for page hide once closed", async () => {
    const db = await open();
    opened = opened.filter((d) => d !== db);
    db.run("CREATE TABLE t (x INTEGER)");
    db.close();
    const before = idb.sets.length;
    window.dispatchEvent(new Event("pagehide"));
    await new Promise((r) => setTimeout(r, 10));
    expect(idb.sets.length).toBe(before);
  });
});
