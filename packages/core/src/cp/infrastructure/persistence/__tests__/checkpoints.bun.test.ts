import { afterEach, describe, expect, it, spyOn } from "bun:test";
import type { ConnectorRuntimeSnapshot } from "../../../domain/persistence/ConnectorRuntimeRepository";
import { noDatabaseRepositories } from "../../../domain/persistence/noDatabaseRepositories";
import { RepositoryStationStore } from "../../../domain/persistence/RepositoryStationStore";
import {
  type OCPPAvailability,
  OCPPStatus,
} from "../../../domain/types/OcppTypes";
import { VirtualClock } from "../../../shared/clock";
import { BunSqliteDatabase } from "../BunSqliteDatabase";
import { CHECKPOINT_WITHIN_MS, Checkpoints } from "../checkpoints";
import { runMigrations } from "../schema";
import { SqliteConnectorRuntimeRepository } from "../SqliteConnectorRuntimeRepository";

const runtime = (meterValueWh: number): ConnectorRuntimeSnapshot => ({
  status: OCPPStatus.Charging,
  availability: "Operative" as OCPPAvailability,
  scheduledAvailability: null,
  transaction: null,
  meterValueWh,
  socPercent: null,
  socAwaitsNextTransaction: false,
  lastAutoStartedScenarioKey: null,
});

function setup() {
  const db = BunSqliteDatabase.open(":memory:");
  runMigrations(db);
  const wall = new VirtualClock();
  const schedule = new Checkpoints(db, wall);
  const connectorRuntime = new SqliteConnectorRuntimeRepository(db);
  Object.assign(connectorRuntime, { checkpoints: schedule });
  const store = (cpId: string) =>
    new RepositoryStationStore(
      { ...noDatabaseRepositories(), connectorRuntime },
      cpId,
    );
  const stored = () =>
    db
      .all<{ cp_id: string; meter_value_wh: number }>(
        "SELECT cp_id, meter_value_wh FROM connector_runtime ORDER BY cp_id",
      )
      .map((r) => [r.cp_id, r.meter_value_wh]);
  return { db, wall, schedule, connectorRuntime, store, stored };
}

let restore: Array<() => void> = [];
afterEach(() => {
  for (const undo of restore) undo();
  restore = [];
});
function quietWarnings() {
  const warn = spyOn(console, "warn").mockImplementation(() => undefined);
  restore.push(() => warn.mockRestore());
  return warn;
}

describe("checkpoints of the connector rows", () => {
  it("writes what waits within the bound, with the value of that moment", async () => {
    const { wall, store, stored } = setup();
    let wh = 1;
    const a = store("A");
    a.connectorMoved(1, () => runtime(wh));
    await wall.advanceBy(CHECKPOINT_WITHIN_MS - 1);
    wh = 7;
    // Moving again does not put it off.
    a.connectorMoved(1, () => runtime(wh));
    expect(stored()).toEqual([]);
    await wall.advanceBy(1);
    expect(stored()).toEqual([["A", 7]]);
    expect(wall.pending).toBe(0);
  });

  it("is brought forward by a read of the row and by any other write", () => {
    const { wall, store, stored } = setup();
    const a = store("A");
    a.connectorMoved(1, () => runtime(5));
    expect(a.loadConnector(1)?.meterValueWh).toBe(5);
    a.connectorMoved(1, () => runtime(6));
    a.changed({ slice: "outbox", clear: true });
    expect(stored()).toEqual([["A", 6]]);
    expect(wall.pending).toBe(0);
  });

  it("writes every station at once", () => {
    const { schedule, store, stored } = setup();
    store("A").connectorMoved(1, () => runtime(1));
    store("B").connectorMoved(1, () => runtime(2));
    schedule.all();
    expect(stored()).toEqual([
      ["A", 1],
      ["B", 2],
    ]);
  });

  it("keeps a row that could not be written, and tries again", async () => {
    const warn = quietWarnings();
    const { wall, connectorRuntime, store, stored } = setup();
    const save = spyOn(connectorRuntime, "save").mockImplementationOnce(() => {
      throw new Error("disk full");
    });
    restore.push(() => save.mockRestore());
    const a = store("A");
    a.connectorMoved(1, () => runtime(3));
    a.checkpoint();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(stored()).toEqual([]);
    await wall.advanceBy(CHECKPOINT_WITHIN_MS);
    expect(stored()).toEqual([["A", 3]]);
  });

  it("tries a change again that could not be written, though nothing moves any more", async () => {
    const { wall, connectorRuntime, store, stored } = setup();
    const save = spyOn(connectorRuntime, "save").mockImplementationOnce(() => {
      throw new Error("disk full");
    });
    restore.push(() => save.mockRestore());
    const a = store("A");
    expect(() =>
      a.changed({ slice: "connector", connectorId: 1, runtime: runtime(4) }),
    ).toThrow("disk full");
    expect(stored()).toEqual([]);
    await wall.advanceBy(CHECKPOINT_WITHIN_MS);
    expect(stored()).toEqual([["A", 4]]);
    expect(wall.pending).toBe(0);
  });

  it("keeps every row when the common commit fails", async () => {
    quietWarnings();
    const { db, wall, schedule, store, stored } = setup();
    store("A").connectorMoved(1, () => runtime(1));
    store("B").connectorMoved(1, () => runtime(2));
    const exec = db.exec.bind(db);
    let releases = 0;
    // The outermost RELEASE is the commit: the third, after one per station.
    const failing = spyOn(db, "exec").mockImplementation((sql: string) => {
      if (sql.startsWith("RELEASE") && ++releases === 3) {
        throw new Error("disk full");
      }
      exec(sql);
    });
    restore.push(() => failing.mockRestore());
    schedule.all();
    expect(stored()).toEqual([]);
    await wall.advanceBy(CHECKPOINT_WITHIN_MS);
    expect(stored()).toEqual([
      ["A", 1],
      ["B", 2],
    ]);
  });

  it("writes nothing for a closed store, or without a database", () => {
    const { wall, store, stored } = setup();
    const a = store("A");
    a.connectorMoved(1, () => runtime(1));
    a.close();
    a.connectorMoved(1, () => runtime(2));
    a.checkpoint();
    expect(stored()).toEqual([]);
    expect(wall.pending).toBe(0);
    const none = new RepositoryStationStore(noDatabaseRepositories(), "N");
    none.connectorMoved(1, () => {
      throw new Error("nobody asks for it");
    });
    none.checkpoint();
  });
});
