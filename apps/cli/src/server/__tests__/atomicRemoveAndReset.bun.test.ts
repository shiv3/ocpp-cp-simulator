import { describe, expect, it } from "bun:test";

import type { Database } from "@ocpp-cp-simulator/core/cp/domain/persistence/Database";
import { BunSqliteDatabase } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/BunSqliteDatabase";
import { resetSimulatorState } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/resetState";
import { persistRemove } from "../registry/persistence";

/**
 * A charge point delete and a `state.reset` empty many tables. Either all of
 * them are emptied or none is, and a failure reaches the caller: before, each
 * DELETE ran on its own and its error was swallowed, so a failure half-way
 * left `connector_runtime` / `pending_messages` rows behind a deleted
 * `charge_points` row, and the operation still reported success.
 */

/** The database, with the DELETE on `table` failing like a busy or full disk. */
function failingOn(db: Database, table: string): Database {
  return new Proxy(db, {
    get(target, prop, receiver) {
      if (prop === "run") {
        return (sql: string, params?: unknown[]) => {
          if (sql.startsWith(`DELETE FROM ${table}`)) {
            throw new Error("SQLITE_BUSY: database is locked");
          }
          return target.run(sql, params as never);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

function seeded(): Database {
  const db = BunSqliteDatabase.open(":memory:");
  db.run(
    "INSERT INTO charge_points (cp_id, ws_url, connectors, vendor, model, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    ["CP-1", "ws://x", 1, "v", "m", new Date(0).toISOString()],
  );
  db.run(
    "INSERT INTO pending_messages (cp_id, message_id, action, payload, created_at) VALUES (?, ?, ?, ?, ?)",
    ["CP-1", "m1", "StopTransaction", "{}", new Date(0).toISOString()],
  );
  return db;
}

function count(db: Database, table: string): number {
  return db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)!.n;
}

describe("persistRemove", () => {
  it("rolls every table back and throws when one DELETE fails", () => {
    const db = seeded();
    // `connector_runtime` comes after `charge_points` and `pending_messages`.
    expect(() =>
      persistRemove(failingOn(db, "connector_runtime"), "CP-1"),
    ).toThrow("SQLITE_BUSY");
    expect(count(db, "charge_points")).toBe(1);
    expect(count(db, "pending_messages")).toBe(1);
    db.close();
  });

  it("removes every row when nothing fails", () => {
    const db = seeded();
    persistRemove(db, "CP-1");
    expect(count(db, "charge_points")).toBe(0);
    expect(count(db, "pending_messages")).toBe(0);
    db.close();
  });
});

describe("resetSimulatorState", () => {
  it("rolls every table back and throws when one DELETE fails", () => {
    const db = seeded();
    expect(() =>
      resetSimulatorState(failingOn(db, "connector_runtime")),
    ).toThrow("SQLITE_BUSY");
    expect(count(db, "charge_points")).toBe(1);
    expect(count(db, "pending_messages")).toBe(1);
    db.close();
  });

  it("empties every table when nothing fails", () => {
    const db = seeded();
    resetSimulatorState(db);
    expect(count(db, "charge_points")).toBe(0);
    expect(count(db, "pending_messages")).toBe(0);
    db.close();
  });
});
