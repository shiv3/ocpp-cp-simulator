import { afterEach, describe, expect, test } from "bun:test";
import { PENDING_IDENTITY_OVERRIDE } from "@ocpp-cp-simulator/core/cp/domain/charge-point/chargePointIdentity";
import { BunSqliteDatabase } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/BunSqliteDatabase";
import { perChargePointTables } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/schema";
import { renameChargePointRows } from "../renameChargePointRows";

const open: BunSqliteDatabase[] = [];
afterEach(() => {
  while (open.length > 0) open.pop()?.close();
});

function freshDb(): BunSqliteDatabase {
  const db = BunSqliteDatabase.open(":memory:");
  open.push(db);
  return db;
}

function addChargePoint(db: BunSqliteDatabase, cpId: string): void {
  db.run(
    "INSERT INTO charge_points (cp_id, ws_url, connectors, vendor, model, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    [cpId, "ws://csms", 1, "V", "M", "2026-12-24T00:00:00Z"],
  );
}

function addConfig(db: BunSqliteDatabase, cpId: string, key: string): void {
  db.run("INSERT INTO configuration (cp_id, key, value) VALUES (?, ?, ?)", [
    cpId,
    key,
    "v",
  ]);
}

const configKeys = (db: BunSqliteDatabase, cpId: string): string[] =>
  db
    .all<{ key: string }>(
      'SELECT "key" AS key FROM configuration WHERE cp_id = ? ORDER BY "key"',
      [cpId],
    )
    .map((r) => r.key);

const hasChargePoint = (db: BunSqliteDatabase, cpId: string): boolean =>
  (db.get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM charge_points WHERE cp_id = ?",
    [cpId],
  )?.n ?? 0) > 0;

describe("renameChargePointRows", () => {
  test("moves the charge point row and its per-charge-point rows", () => {
    const db = freshDb();
    addChargePoint(db, "OLD");
    addConfig(db, "OLD", "HeartbeatInterval");
    renameChargePointRows(db, "OLD", "NEW");
    expect(hasChargePoint(db, "OLD")).toBe(false);
    expect(hasChargePoint(db, "NEW")).toBe(true);
    expect(configKeys(db, "OLD")).toEqual([]);
    expect(configKeys(db, "NEW")).toEqual(["HeartbeatInterval"]);
  });

  test("leaves other charge points alone", () => {
    const db = freshDb();
    addChargePoint(db, "OLD");
    addChargePoint(db, "OTHER");
    addConfig(db, "OTHER", "K");
    renameChargePointRows(db, "OLD", "NEW");
    expect(hasChargePoint(db, "OTHER")).toBe(true);
    expect(configKeys(db, "OTHER")).toEqual(["K"]);
  });

  test("renaming to the same id does nothing", () => {
    const db = freshDb();
    addChargePoint(db, "SAME");
    let ran = false;
    renameChargePointRows(db, "SAME", "SAME", () => {
      ran = true;
    });
    expect(hasChargePoint(db, "SAME")).toBe(true);
    expect(ran).toBe(false);
  });

  test("the pending identity row is dropped, the others are kept", () => {
    const db = freshDb();
    addChargePoint(db, "OLD");
    addConfig(db, "OLD", PENDING_IDENTITY_OVERRIDE);
    addConfig(db, "OLD", "Other");
    renameChargePointRows(db, "OLD", "NEW");
    expect(configKeys(db, "NEW")).toEqual(["Other"]);
  });

  test("a new id that exists is refused and nothing moves", () => {
    const db = freshDb();
    addChargePoint(db, "OLD");
    addChargePoint(db, "NEW");
    addConfig(db, "OLD", "K");
    expect(() => renameChargePointRows(db, "OLD", "NEW")).toThrow(
      "cpId already exists: NEW",
    );
    expect(configKeys(db, "OLD")).toEqual(["K"]);
    expect(configKeys(db, "NEW")).toEqual([]);
  });

  test("the extra step runs inside the transaction, after the tables", () => {
    const db = freshDb();
    addChargePoint(db, "OLD");
    const seen: boolean[] = [];
    renameChargePointRows(db, "OLD", "NEW", () => {
      seen.push(hasChargePoint(db, "NEW"));
      db.run("UPDATE charge_points SET vendor = ? WHERE cp_id = ?", [
        "Changed",
        "NEW",
      ]);
    });
    expect(seen).toEqual([true]);
    expect(
      db.get<{ vendor: string }>(
        "SELECT vendor FROM charge_points WHERE cp_id = ?",
        ["NEW"],
      )?.vendor,
    ).toBe("Changed");
  });

  test("a failing extra step rolls everything back and rethrows", () => {
    const db = freshDb();
    addChargePoint(db, "OLD");
    addConfig(db, "OLD", "K");
    expect(() =>
      renameChargePointRows(db, "OLD", "NEW", () => {
        throw new Error("step failed");
      }),
    ).toThrow("step failed");
    expect(hasChargePoint(db, "OLD")).toBe(true);
    expect(hasChargePoint(db, "NEW")).toBe(false);
    expect(configKeys(db, "OLD")).toEqual(["K"]);
    // The connection is usable again: no transaction is left open.
    expect(() => renameChargePointRows(db, "OLD", "NEW2")).not.toThrow();
  });

  test("every per-charge-point table has a cp_id column the update can reach", () => {
    const db = freshDb();
    for (const table of perChargePointTables()) {
      const columns = db
        .all<{ name: string }>(`PRAGMA table_info(${table})`)
        .map((c) => c.name);
      expect(columns).toContain("cp_id");
    }
  });
});
