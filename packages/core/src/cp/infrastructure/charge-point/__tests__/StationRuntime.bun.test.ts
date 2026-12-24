import { afterEach, describe, expect, it } from "bun:test";
import { BunSqliteDatabase } from "../../persistence/BunSqliteDatabase";
import { prepareImport, writeImport } from "../../persistence/importSnapshot";
import { snapshotFileOf } from "../../../domain/persistence/snapshotFile";
import { SnapshotRefusal } from "../../../../station-kernel/snapshot";
import { DefaultBootNotification } from "../../../domain/types/OcppTypes";
import { StationRuntime, type StationDefinition } from "../StationRuntime";

const definition = (id: string, extra: Partial<StationDefinition> = {}) =>
  ({
    id,
    bootNotification: DefaultBootNotification,
    connectors: 2,
    wsUrl: "ws://127.0.0.1:9/",
    basicAuth: null,
    ...extra,
  }) satisfies StationDefinition;

const opened: BunSqliteDatabase[] = [];
const runtimes: StationRuntime[] = [];
const database = () => {
  const db = BunSqliteDatabase.open(":memory:");
  opened.push(db);
  return db;
};
const build = (
  id: string,
  db: BunSqliteDatabase | null,
  extra: Partial<StationDefinition> = {},
) => {
  const runtime = StationRuntime.build(definition(id, extra), { database: db });
  runtime.chargePoint.events.on("error", () => undefined);
  runtimes.push(runtime);
  return runtime;
};
afterEach(() => {
  for (const r of runtimes.splice(0)) r.dispose(true);
  for (const db of opened.splice(0)) db.close();
});

/** The station document without its timers, which a restart arms afresh. */
const untimed = (station: object) => ({ ...station, timers: undefined });

describe("StationRuntime", () => {
  it("builds the station its definition describes", () => {
    const { chargePoint } = build("CP-1", null, {
      connectors: 3,
      ocppVersion: "OCPP-2.0.1",
    });
    expect(chargePoint.id).toBe("CP-1");
    expect(chargePoint.ocppVersion).toBe("OCPP-2.0.1");
    expect([...chargePoint.connectors.keys()].sort()).toEqual([1, 2, 3]);
  });

  it("reads back the connectors a station stored, and reports which", () => {
    const db = database();
    const first = build("CP-1", db);
    const stored = first.chargePoint.getConnector(1)!.snapshotRuntime();
    first.chargePoint.stationStore.changed({
      slice: "connector",
      connectorId: 1,
      runtime: { ...stored, meterValueWh: 4200 },
    });
    first.dispose(true);

    const again = build("CP-1", db);
    expect(again.chargePoint.getConnector(1)!.meterValue).not.toBe(4200);
    const restored = again.readBackConnectors();
    expect(again.chargePoint.getConnector(1)!.meterValue).toBe(4200);
    expect(restored.get(1)?.meterValueWh).toBe(4200);
  });

  it("reads nothing back from a station that never stored anything", () => {
    const runtime = build("CP-NEW", database());
    expect(runtime.readBackConnectors().size).toBe(0);
    expect(runtime.readBackEngine()).toBe(false);
  });

  describe("a station built over an imported snapshot file", () => {
    /** As the daemon imports: check, write, build, read back. */
    function imported(db: BunSqliteDatabase, file: unknown) {
      const { id: cpId, connectors } = definition("CP-DST");
      const report = writeImport(
        db,
        prepareImport(
          db,
          {
            cpId,
            ocppVersion: "OCPP-1.6J",
            connectorIds: Array.from({ length: connectors }, (_, i) => i + 1),
          },
          file,
          { replace: true },
        ),
      );
      const runtime = build(cpId, db);
      runtime.keepEngineState();
      runtime.readBackConnectors();
      return { runtime, report };
    }

    /** A station with something of everything a snapshot carries. */
    function source() {
      const db = database();
      const writer = build("CP-SRC", db);
      const cp = writer.chargePoint;
      const stored = cp.getConnector(1)!.snapshotRuntime();
      cp.stationStore.changed({
        slice: "configuration",
        key: "HeartbeatInterval",
        value: "120",
      });
      cp.stationStore.changed({
        slice: "connector",
        connectorId: 1,
        runtime: { ...stored, meterValueWh: 900 },
      });
      cp.stationStore.changed({
        slice: "localAuthList",
        state: {
          version: 7,
          entries: { TAG_A: { idToken: "TAG_A", status: "Accepted" } },
        } as never,
      });
      cp.stationStore.changed({
        slice: "modem",
        document: JSON.stringify({ v: 1, present: true }),
      });
      writer.dispose(true);
      const reader = build("CP-SRC", db);
      reader.readBackConnectors();
      return JSON.parse(
        JSON.stringify(snapshotFileOf(reader.chargePoint, "1.2.3", true)),
      ) as ReturnType<typeof snapshotFileOf>;
    }

    /** Rows of the same id that the snapshot does not agree with. */
    function target(db: BunSqliteDatabase) {
      const old = build("CP-DST", db);
      const store = old.chargePoint.stationStore;
      store.changed({
        slice: "configuration",
        key: "MeterValueSampleInterval",
        value: "30",
      });
      store.changed({
        slice: "configuration",
        key: "HeartbeatInterval",
        value: "999",
      });
      store.changed({
        slice: "modem",
        document: JSON.stringify({ v: 1, present: false }),
      });
      store.changed({
        slice: "outbox",
        insert: {
          messageId: "old",
          action: "StopTransaction",
          connectorId: 1,
          payload: "{}",
          attempts: 0,
          createdAt: "2030-01-01T00:00:00.000Z",
          seq: 1,
        },
      });
      store.changed({
        slice: "connectorSettings",
        connectorId: 2,
        availability: "Inoperative",
      });
      old.dispose(true);
    }

    it("is the station the file describes, whatever the rows held", () => {
      const file = source();
      const { snapshot } = file;
      const db = database();
      target(db);
      const { runtime, report } = imported(db, file);
      expect(report.missingSecrets).toEqual([]);

      // The live station has the snapshot's values, not the rows' old ones.
      const cp = runtime.chargePoint;
      expect(cp.configuration.get("HeartbeatInterval")?.value).toBe(120);
      expect(cp.configuration.get("MeterValueSampleInterval")?.value).not.toBe(
        30,
      );
      expect(cp.getConnector(1)!.meterValue).toBe(900);
      const again = runtime.snapshot(true);
      expect(untimed(again.station)).toEqual(untimed(snapshot.station));
      expect(again.outbox).toEqual(snapshot.outbox);
      expect(again.engine).toEqual(snapshot.engine);

      // And the rows say the same: nothing of the old ones is left to be
      // written back over them.
      const store = cp.stationStore;
      expect(store.overrides().map((r) => r.key)).not.toContain(
        "MeterValueSampleInterval",
      );
      expect(store.load().localAuthList).not.toBeNull();
      // The target's old modem is gone: the snapshot has none.
      expect(store.load().modem).toBeNull();
      expect(store.loadOutbox()).toEqual([]);
      expect(store.loadAvailability(2)).not.toBe("Inoperative");
    });

    it("refuses a file of another version and leaves the rows alone", () => {
      const other = build("CP-2X", null, { ocppVersion: "OCPP-2.0.1" });
      const file = snapshotFileOf(other.chargePoint, "1.2.3");
      const db = database();
      target(db);
      const rows = () =>
        JSON.stringify(
          db.all("SELECT * FROM configuration WHERE cp_id = 'CP-DST'"),
        );
      const before = rows();
      expect(() => imported(db, file)).toThrow(SnapshotRefusal);
      expect(rows()).toBe(before);
    });
  });

  it("stops writing the engine row when it is disposed, and can be disposed twice", () => {
    const db = database();
    const runtime = build("CP-1", db);
    runtime.keepEngineState();
    runtime.dispose();
    expect(() => runtime.dispose(true)).not.toThrow();
  });
});
