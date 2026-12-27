import { describe, expect, test } from "bun:test";
import { LogLevel, LogType } from "@ocpp-cp-simulator/core/cp/shared/Logger";
import { selectLogWindow } from "@ocpp-cp-simulator/core/cp/shared/window";
import { BunSqliteDatabase } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/BunSqliteDatabase";
import { LogRepository } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/LogRepository";
import type { CPRegistry } from "../CPRegistry";
import { listStoredLogs } from "../registryStoredLogs";

type Row = {
  timestamp: string;
  level: string;
  log_type: string;
  message: string;
};

function fakeDb(rows: Row[]) {
  const calls: { sql: string; params: unknown }[] = [];
  return {
    calls,
    db: {
      all: (sql: string, params: unknown) => {
        calls.push({ sql, params });
        return rows;
      },
    } as never,
  };
}

function fakeRegistry(service: unknown) {
  return { get: () => service } as unknown as CPRegistry;
}

const service = (logs: unknown[] = []) => {
  const state = { flushed: 0 };
  return {
    state,
    service: {
      flushLogs: () => {
        state.flushed++;
      },
      getInMemoryLogs: () => logs,
    },
  };
};

describe("listStoredLogs", () => {
  test("flushes the charge point's logs first, so the database is current", async () => {
    const s = service();
    const { db } = fakeDb([]);
    await listStoredLogs(fakeRegistry(s.service), db, "CP1");
    expect(s.state.flushed).toBe(1);
  });

  test("reads the rows of the charge point in id order", async () => {
    const s = service();
    const { db, calls } = fakeDb([]);
    await listStoredLogs(fakeRegistry(s.service), db, "CP1");
    expect(calls).toHaveLength(1);
    expect(calls[0].params).toEqual(["CP1"]);
    expect(calls[0].sql).toContain("WHERE cp_id = ?");
    expect(calls[0].sql).toContain("ORDER BY id ASC");
  });

  test("maps rows to entries with the cp id", async () => {
    const s = service();
    const { db } = fakeDb([
      { timestamp: "t1", level: "INFO", log_type: "OCPP", message: "hello" },
      { timestamp: "t2", level: "ERROR", log_type: "General", message: "bad" },
    ]);
    expect(await listStoredLogs(fakeRegistry(s.service), db, "CP1")).toEqual([
      {
        timestamp: "t1",
        level: "INFO",
        type: "OCPP",
        cpId: "CP1",
        message: "hello",
      },
      {
        timestamp: "t2",
        level: "ERROR",
        type: "General",
        cpId: "CP1",
        message: "bad",
      },
    ]);
  });

  test("redacts secrets in stored messages", async () => {
    const s = service();
    const { db } = fakeDb([
      {
        timestamp: "t",
        level: "INFO",
        log_type: "OCPP",
        message: "connect wss://user:hunter2@csms.example/ocpp",
      },
    ]);
    const [entry] = await listStoredLogs(fakeRegistry(s.service), db, "CP1");
    expect(entry.message).not.toContain("hunter2");
  });

  test("without rows it falls back to the in-memory logs, with a level name and an ISO time", async () => {
    const at = new Date("2026-12-24T00:00:00.000Z");
    const s = service([
      { timestamp: at, level: LogLevel.WARN, type: LogType.OCPP, message: "m" },
    ]);
    const { db } = fakeDb([]);
    expect(await listStoredLogs(fakeRegistry(s.service), db, "CP1")).toEqual([
      {
        timestamp: "2026-12-24T00:00:00.000Z",
        level: LogLevel[LogLevel.WARN],
        type: LogType.OCPP,
        cpId: "CP1",
        message: "m",
      },
    ]);
  });

  test("with no database at all it uses the in-memory logs", async () => {
    const s = service([
      {
        timestamp: new Date(0),
        level: LogLevel.INFO,
        type: LogType.GENERAL,
        message: "x",
      },
    ]);
    const out = await listStoredLogs(fakeRegistry(s.service), null, "CP1");
    expect(out).toHaveLength(1);
    expect(out[0].cpId).toBe("CP1");
  });

  test("an unknown level number is reported as INFO", async () => {
    const s = service([
      {
        timestamp: new Date(0),
        level: 99,
        type: LogType.GENERAL,
        message: "x",
      },
    ]);
    const [entry] = await listStoredLogs(fakeRegistry(s.service), null, "CP1");
    expect(entry.level).toBe("INFO");
  });

  test("rows win over the in-memory logs when there are any", async () => {
    const s = service([
      {
        timestamp: new Date(0),
        level: LogLevel.INFO,
        type: LogType.GENERAL,
        message: "memory",
      },
    ]);
    const { db } = fakeDb([
      { timestamp: "t", level: "INFO", log_type: "General", message: "stored" },
    ]);
    const out = await listStoredLogs(fakeRegistry(s.service), db, "CP1");
    expect(out.map((e) => e.message)).toEqual(["stored"]);
  });

  test("an unknown charge point with stored rows still lists them, and flushes nothing", async () => {
    const { db } = fakeDb([
      { timestamp: "t", level: "INFO", log_type: "General", message: "old" },
    ]);
    const out = await listStoredLogs(fakeRegistry(undefined), db, "GONE");
    expect(out).toHaveLength(1);
  });

  test("an unknown charge point with nothing stored lists nothing", async () => {
    expect(await listStoredLogs(fakeRegistry(undefined), null, "GONE")).toEqual(
      [],
    );
    const { db } = fakeDb([]);
    expect(await listStoredLogs(fakeRegistry(undefined), db, "GONE")).toEqual(
      [],
    );
  });
});

test("rows come back in the order they were written, whatever their times (#1739)", async () => {
  const db = BunSqliteDatabase.open(":memory:");
  try {
    const repo = new LogRepository(db, 1000);
    const times = ["2031-02-03T10:00:00Z", "2031-02-03T04:00:00Z"];
    [...times, times[1]!, times[0]!].forEach((iso, i) =>
      repo.append("CP1", {
        timestamp: new Date(iso),
        level: LogLevel.INFO,
        type: LogType.OCPP,
        message: `line ${i}`,
      }),
    );
    repo.flush();
    const rows = await listStoredLogs(fakeRegistry(undefined), db, "CP1");
    expect(rows.map((r) => r.message)).toEqual([
      "line 0",
      "line 1",
      "line 2",
      "line 3",
    ]);
    // `limit` keeps the newest by order, not by time.
    expect(selectLogWindow(rows, { limit: 2 }).map((r) => r.message)).toEqual([
      "line 2",
      "line 3",
    ]);
    repo.close();
  } finally {
    db.close();
  }
});
