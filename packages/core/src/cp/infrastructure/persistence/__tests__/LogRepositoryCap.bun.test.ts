// Runs under `bun test`: the SQLite implementation uses the `bun:sqlite` built-in.
import { afterEach, describe, expect, it } from "bun:test";

import { LogLevel, type LogEntry } from "../../../shared/Logger";
import { BunSqliteDatabase } from "../BunSqliteDatabase";
import {
  DEFAULT_LOG_MAX_ROWS_PER_CP,
  LogRepository,
  MIN_LOG_MAX_ROWS_PER_CP,
  setDefaultLogMaxRowsPerCp,
} from "../LogRepository";

/** The configurable per-charge-point retention of the persisted log. */

const opened: BunSqliteDatabase[] = [];
afterEach(() => {
  setDefaultLogMaxRowsPerCp(DEFAULT_LOG_MAX_ROWS_PER_CP);
  for (const db of opened.splice(0)) db.close();
});

function open(): BunSqliteDatabase {
  const db = BunSqliteDatabase.open(":memory:");
  opened.push(db);
  return db;
}

function entry(n: number): LogEntry {
  return {
    timestamp: new Date(Date.UTC(2026, 11, 24, 0, 0, n % 60)),
    level: LogLevel.INFO,
    type: "OCPP" as LogEntry["type"],
    message: `m${n}`,
  };
}

/** Appends `rows` rows; the retention sweep runs every 500 inserted rows. */
function fill(repo: LogRepository, cpId: string, rows: number): void {
  for (let i = 0; i < rows; i++) repo.append(cpId, entry(i));
  repo.flush();
}

const count = (db: BunSqliteDatabase, cpId: string): number =>
  db.get<{ n: number }>("SELECT COUNT(*) AS n FROM logs WHERE cp_id = ?", [
    cpId,
  ])?.n ?? 0;

describe("LogRepository retention cap", () => {
  it("keeps the latest rows up to a custom cap per charge point", () => {
    const db = open();
    const repo = new LogRepository(db, 200);
    fill(repo, "CP-A", 1000);
    fill(repo, "CP-B", 120);
    expect(count(db, "CP-A")).toBe(200);
    // Under the cap, nothing is dropped.
    expect(count(db, "CP-B")).toBe(120);
    const newest = repo.list("CP-A", 1)[0];
    expect(newest?.message).toBe("m999");
  });

  it("raises 0 and values below the minimum to the minimum", () => {
    for (const requested of [0, 1, MIN_LOG_MAX_ROWS_PER_CP - 1]) {
      const db = open();
      const repo = new LogRepository(db, requested);
      fill(repo, "CP-A", 1000);
      expect(count(db, "CP-A")).toBe(MIN_LOG_MAX_ROWS_PER_CP);
    }
  });

  it("rejects negative and non-integer caps", () => {
    for (const bad of [-1, 1.5, Number.NaN, Infinity]) {
      expect(() => new LogRepository(open(), bad)).toThrow(RangeError);
      expect(() => setDefaultLogMaxRowsPerCp(bad)).toThrow(RangeError);
    }
  });

  it("uses the 10,000 default without an argument, and the process default once set", () => {
    const db = open();
    const repo = new LogRepository(db);
    fill(repo, "CP-A", 700);
    expect(count(db, "CP-A")).toBe(700);

    setDefaultLogMaxRowsPerCp(150);
    const capped = open();
    const repo2 = new LogRepository(capped);
    fill(repo2, "CP-A", 1000);
    expect(count(capped, "CP-A")).toBe(150);
    // An explicit cap still wins over the process default.
    const explicit = open();
    fill(new LogRepository(explicit, 300), "CP-A", 1000);
    expect(count(explicit, "CP-A")).toBe(300);
  });
});

describe("a clock that starts again before the stored lines (#1739)", () => {
  it("trims and reads by insertion, so the newest lines stay", () => {
    const db = open();
    const at = (iso: string, message: string): LogEntry => ({
      ...entry(0),
      timestamp: new Date(iso),
      message,
    });
    const first = new LogRepository(db, 100);
    for (let i = 0; i < 100; i++) {
      first.append("CP1", at("2031-02-03T10:00:00Z", `first ${i}`));
    }
    first.close();
    // The daemon again on the same database, with an earlier --time-origin and
    // a clock that stands still. The sweep runs every 500 rows.
    const second = new LogRepository(db, 100);
    for (let i = 0; i < 500; i++) {
      second.append("CP1", at("2031-02-03T04:00:00Z", `second ${i}`));
    }
    second.flush();
    const kept = second.list("CP1", 1000).map((e) => e.message);
    expect(kept).toEqual(
      Array.from({ length: 100 }, (_, i) => `second ${i + 400}`),
    );
    second.close();
  });
});
