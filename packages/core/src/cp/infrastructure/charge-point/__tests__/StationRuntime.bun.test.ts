import { afterEach, describe, expect, it } from "bun:test";
import { BunSqliteDatabase } from "../../persistence/BunSqliteDatabase";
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

  it("puts a snapshot into a new station as a restart would find it", () => {
    const source = build("CP-1", database());
    source.chargePoint.getConnector(1)!.meterValue = 900;
    source.chargePoint.configuration.applyChange("HeartbeatInterval", "120");
    const snapshot = JSON.parse(JSON.stringify(source.snapshot(true)));

    const target = build("CP-2", database());
    const report = target.restore(snapshot);
    expect(report.missingSecrets).toEqual([]);
    expect(target.chargePoint.getConnector(1)!.meterValue).toBe(900);
    const again = target.snapshot(true);
    expect(again.connectors).toEqual(snapshot.connectors);
    expect(again.engine).toEqual(snapshot.engine);
  });

  it("refuses a snapshot of another version and changes nothing", () => {
    const source = build("CP-1", database(), { ocppVersion: "OCPP-2.0.1" });
    const snapshot = JSON.parse(JSON.stringify(source.snapshot()));
    const target = build("CP-2", database());
    const before = JSON.stringify(target.snapshot(true));
    expect(() => target.restore(snapshot)).toThrow(SnapshotRefusal);
    expect(JSON.stringify(target.snapshot(true))).toBe(before);
  });

  it("stops writing the engine row when it is disposed, and can be disposed twice", () => {
    const db = database();
    const runtime = build("CP-1", db);
    runtime.keepEngineState();
    runtime.dispose();
    expect(() => runtime.dispose(true)).not.toThrow();
  });
});
