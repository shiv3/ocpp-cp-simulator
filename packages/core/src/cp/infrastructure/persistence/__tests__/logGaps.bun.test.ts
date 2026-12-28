// Runs under `bun test`: the SQLite implementation uses the `bun:sqlite` built-in.
import { describe, expect, it } from "bun:test";
import type { Database } from "../../../domain/persistence/Database";
import { BunSqliteDatabase } from "../BunSqliteDatabase";
import { clearLogRows, readLogGap, trimLogRows } from "../logGaps";
import { MIGRATIONS } from "../migrations";
import { runMigrations } from "../schema";

function addRows(db: Database, cpId: string, rows: number): void {
  for (let i = 0; i < rows; i++) {
    db.run(
      "INSERT INTO logs (cp_id, timestamp, level, log_type, message) " +
        "VALUES (?, 't', 'INFO', 'OCPP', ?)",
      [cpId, `m${i}`],
    );
  }
}

const count = (db: Database, cpId: string): number =>
  db.get<{ n: number }>("SELECT COUNT(*) AS n FROM logs WHERE cp_id = ?", [
    cpId,
  ])!.n;

function open(): Database {
  const db = BunSqliteDatabase.open(":memory:");
  runMigrations(db);
  return db;
}

/** A database as the version before the counter left it. */
function olderDatabase(rows: Record<string, number>): Database {
  const db = open();
  for (const [cpId, n] of Object.entries(rows)) addRows(db, cpId, n);
  db.exec("DROP TABLE log_gaps");
  const before = MIGRATIONS.filter((m) => m.version < 45);
  db.run("UPDATE schema_meta SET value = ? WHERE key = 'version'", [
    String(before[before.length - 1].version),
  ]);
  runMigrations(db);
  return db;
}

describe("log gaps", () => {
  it("adds up what the retention deletes, per charge point", () => {
    const db = open();
    addRows(db, "A", 10);
    addRows(db, "B", 10);
    trimLogRows(db, "A", 10, 4);
    addRows(db, "A", 3);
    trimLogRows(db, "A", 7, 4);
    expect(count(db, "A")).toBe(4);
    expect(readLogGap(db, "A")).toEqual({ deleted: 9, cleared: false });
    expect(readLogGap(db, "B")).toEqual({ deleted: 0, cleared: false });
  });

  it("deletes nothing that it cannot count", () => {
    const db = open();
    addRows(db, "A", 10);
    db.exec("DROP TABLE log_gaps");
    expect(() => trimLogRows(db, "A", 10, 4)).toThrow();
    expect(count(db, "A")).toBe(10);
  });

  it("starts again after a clear, and says there was one", () => {
    const db = open();
    addRows(db, "A", 10);
    trimLogRows(db, "A", 10, 4);
    clearLogRows(db, "A");
    expect(count(db, "A")).toBe(0);
    expect(readLogGap(db, "A")).toEqual({ deleted: 0, cleared: true });
    // Nothing to clear is no gap.
    clearLogRows(db, "B");
    expect(readLogGap(db, "B")).toEqual({ deleted: 0, cleared: false });
  });

  it("does not know what an older version deleted, unless it cannot have", () => {
    const db = olderDatabase({ FEW: 99, MANY: 100 });
    expect(readLogGap(db, "FEW").deleted).toBe(0);
    expect(readLogGap(db, "MANY").deleted).toBeNull();
    trimLogRows(db, "MANY", 100, 60);
    expect(readLogGap(db, "MANY").deleted).toBe(40);
    addRows(db, "MANY", 60);
    runMigrations(db);
    expect(readLogGap(db, "MANY").deleted).toBe(40);
  });
});
