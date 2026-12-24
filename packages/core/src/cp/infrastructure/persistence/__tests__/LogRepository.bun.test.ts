// Runs under `bun test`: uses the bun:sqlite-backed Database port.
import { afterEach, describe, expect, it } from "bun:test";

import { LogLevel, LogType, type LogEntry } from "../../../shared/Logger";
import { BunSqliteDatabase } from "../BunSqliteDatabase";
import { LogRepository } from "../LogRepository";
import { runMigrations } from "../schema";

// Behaviour documented in the class comment of LogRepository.ts:
// newest-first `list` limit, per-CP retention cap of 10k rows, flush on read.

const opened: BunSqliteDatabase[] = [];
afterEach(() => {
  for (const db of opened.splice(0)) db.close();
});

function openDb(): BunSqliteDatabase {
  const db = BunSqliteDatabase.open(":memory:");
  runMigrations(db);
  opened.push(db);
  return db;
}

const at = (n: number) => new Date(Date.UTC(2026, 11, 24, 0, 0, 0) + n * 1000);
const log = (n: number, level = LogLevel.INFO): LogEntry => ({
  timestamp: at(n),
  level,
  type: LogType.OCPP,
  message: `m${n}`,
});
const count = (db: BunSqliteDatabase, cp: string): number =>
  db.get<{ c: number }>("SELECT COUNT(*) AS c FROM logs WHERE cp_id = ?", [cp])!
    .c;

describe("LogRepository.list", () => {
  it("returns the newest `limit` rows of the CP in chronological order", () => {
    const repo = new LogRepository(openDb());
    for (let i = 0; i < 10; i++) repo.append("CP1", log(i));
    expect(repo.list("CP1", 3).map((e) => e.message)).toEqual([
      "m7",
      "m8",
      "m9",
    ]);
  });

  it("flushes buffered entries so the caller sees its own writes, per CP", () => {
    const repo = new LogRepository(openDb());
    repo.append("CP1", log(0));
    repo.append("CP2", log(1));
    expect(repo.list("CP1").map((e) => e.message)).toEqual(["m0"]);
    expect(repo.list("CP2").map((e) => e.message)).toEqual(["m1"]);
  });

  it("round-trips timestamp, level and type", () => {
    const repo = new LogRepository(openDb());
    repo.append("CP1", log(5, LogLevel.ERROR));
    const [e] = repo.list("CP1");
    expect(e.timestamp.toISOString()).toBe(at(5).toISOString());
    expect(e.level).toBe(LogLevel.ERROR);
    expect(e.type).toBe(LogType.OCPP);
  });

  it("is a no-op without a database", () => {
    const repo = new LogRepository(null);
    repo.append("CP1", log(0));
    expect(repo.list("CP1")).toEqual([]);
  });

  it("close() flushes pending entries and ignores later appends", () => {
    const db = openDb();
    const repo = new LogRepository(db);
    repo.append("CP1", log(0));
    repo.close();
    repo.append("CP1", log(1));
    repo.flush();
    expect(count(db, "CP1")).toBe(1);
  });
});

describe("LogRepository retention prune", () => {
  // Class comment: "we trim per-CP rows back to MAX_PER_CP (10 000)"; the sweep runs
  // after 500 appended rows once a CP exceeds 11 000 rows.
  function seed(db: BunSqliteDatabase, cp: string, rows: number): void {
    db.exec("BEGIN");
    for (let i = 0; i < rows; i++) {
      db.run(
        "INSERT INTO logs (cp_id, timestamp, level, log_type, message) VALUES (?, ?, 'INFO', 'OCPP', ?)",
        [cp, at(i).toISOString(), `s${i}`],
      );
    }
    db.exec("COMMIT");
  }

  it("keeps the newest 10 000 rows of an over-full CP and leaves other CPs alone", () => {
    const db = openDb();
    seed(db, "CP1", 11_000);
    seed(db, "CP2", 20);
    const repo = new LogRepository(db);
    for (let i = 0; i < 500; i++) repo.append("CP1", log(100_000 + i));
    repo.flush();
    expect(count(db, "CP1")).toBe(10_000);
    expect(count(db, "CP2")).toBe(20);
    const newest = repo.list("CP1", 1)[0];
    expect(newest.message).toBe("m100499");
    const oldest = db.get<{ message: string }>(
      "SELECT message FROM logs WHERE cp_id = 'CP1' ORDER BY id ASC LIMIT 1",
    )!;
    // 11 500 rows trimmed to the newest 10 000: 1 500 oldest seeds dropped
    expect(oldest.message).toBe("s1500");
  });

  it("does not trim a CP at or below the 11 000 hysteresis threshold", () => {
    const db = openDb();
    seed(db, "CP1", 10_500);
    const repo = new LogRepository(db);
    for (let i = 0; i < 500; i++) repo.append("CP1", log(i));
    repo.flush();
    expect(count(db, "CP1")).toBe(11_000);
  });

  it("an entry appended after a prune is stored and listed newest", () => {
    const db = openDb();
    seed(db, "CP1", 11_000);
    const repo = new LogRepository(db);
    for (let i = 0; i < 500; i++) repo.append("CP1", log(i));
    repo.flush(); // prune happens here
    repo.append("CP1", log(999_999));
    expect(repo.list("CP1", 2).map((e) => e.message)).toEqual([
      "m499",
      "m999999",
    ]);
    expect(count(db, "CP1")).toBe(10_001);
  });
});
