import { afterEach, describe, expect, it } from "bun:test";
import { BunSqliteDatabase } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/BunSqliteDatabase";
import { runMigrations } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/schema";
import { OCPPStatus } from "@ocpp-cp-simulator/core/cp/domain/types/OcppTypes";
import { CPRegistry } from "../../server/CPRegistry";
import { EventBus } from "../../server/eventBus";
import {
  exportCpSnapshot,
  importCpSnapshot,
} from "../../server/rpc/cpSnapshot";
import {
  createRuntimeDeps,
  runRpc,
  type RuntimeSocketIoDeps,
} from "../../server/socketServer";
import { setProcessSteppedTime, setProcessTimeScale } from "../../timeScale";
import type { ChargePointInitOptions } from "../../types";

const ORIGIN = Date.parse("2031-02-03T04:00:00Z");
const VEHICLE = {
  modelName: "Test car",
  batteryCapacityKwh: 60,
  maxChargingPowerKw: 50,
  initialSoc: 20,
  targetSoc: 100,
  vehicleBehavior: {
    preset: "target-soc",
    intent: { requestedEnergyWh: 2000 },
  },
};

const init = (cpId: string): ChargePointInitOptions => ({
  cpId,
  wsUrl: "ws://127.0.0.1:65534/never",
  connectors: 1,
  vendor: "v",
  model: "m",
  basicAuth: null,
  chargerCapabilities: {
    connectors: [
      {
        connectorId: 1,
        maxDeliveryPowerW: 50_000,
        meter: { energyFromPower: true },
      },
    ],
  },
});

const registries: CPRegistry[] = [];
afterEach(() => {
  for (const r of registries.splice(0)) {
    for (const id of r.list()) r.remove(id, { notify: false });
  }
  setProcessTimeScale(1);
});

/** Two stations on one stepped clock, `src` 30 s into a 60 s sample interval
 *  of a running transaction. */
async function halfway() {
  setProcessSteppedTime(ORIGIN);
  const db = BunSqliteDatabase.open(":memory:");
  runMigrations(db);
  const bus = new EventBus();
  const registry = new CPRegistry(bus, db, {} as never);
  registries.push(registry);
  const deps: RuntimeSocketIoDeps = createRuntimeDeps({ registry, bus });
  const advance = (seconds: number) =>
    runRpc(deps, { method: "clock.advance", params: { by: seconds * 1000 } });
  const meter = (cpId: string) =>
    registry.get(cpId)!.chargePoint.getConnector(1)!;
  const src = registry.create(init("src"));
  registry.create(init("dst"));
  src.chargePoint.configuration.applyChange("MeterValueSampleInterval", "60");
  // Nothing listens: the station starts its transaction offline.
  src.chargePoint.configuration.applyChange(
    "AllowOfflineTxForUnknownId",
    "true",
  );
  src.setEVSettings(1, VEHICLE as never);
  src.chargePoint.evPlugIn(1);
  await advance(10);
  await src.chargePoint.startTransaction("TAG", 1);
  src.chargePoint.updateConnectorStatus(1, OCPPStatus.Charging);
  await advance(30);
  return { registry, deps, advance, meter };
}

const samplesOf = (registry: CPRegistry, cpId: string) =>
  registry.get(cpId)!.chargePoint.timers.snapshot().deadlines[
    "meterSampling:1"
  ];

/** The MeterValues waiting for the CSMS: their time and register. */
const waiting = (registry: CPRegistry, cpId: string) =>
  registry
    .get(cpId)!
    .chargePoint.stationStore.loadOutbox()
    .filter((row) => row.action === "MeterValues")
    .map((row) => {
      const [value] = (
        JSON.parse(row.payload) as {
          meterValue: { timestamp: string; sampledValue: unknown[] }[];
        }
      ).meterValue;
      return { at: value.timestamp, sampled: value.sampledValue };
    });

describe("an import that keeps the open session goes on where it was", () => {
  it("samples when it was due, counts the energy from there on, and stops at the vehicle's target", async () => {
    const { registry, deps, advance, meter } = await halfway();
    // A fraction of a watt-hour is on its way too.
    await advance(1);
    const { file } = exportCpSnapshot(deps, { cpId: "src" });
    const report = importCpSnapshot(deps, {
      cpId: "dst",
      file,
      keepOpenSession: true,
    });
    expect(report.notRestored).not.toContain("connectors.vehicle");
    expect(samplesOf(registry, "dst")).toMatchObject({
      dueAt: ORIGIN + 70_000,
      periodMs: 60_000,
    });
    expect(meter("dst").evSettings).toEqual(meter("src").evSettings);

    // Up to the first sample nothing reads the register in between.
    await advance(29);
    const first = waiting(registry, "src");
    expect(first).toHaveLength(1);
    expect(waiting(registry, "dst")).toEqual(first);
    expect(meter("dst").meterValue).toBe(833);
    expect(meter("dst").liveState.read().metering).toEqual(
      meter("src").liveState.read().metering!,
    );

    await advance(300);
    expect(waiting(registry, "src").length).toBeGreaterThan(2);
    expect(waiting(registry, "dst")).toEqual(waiting(registry, "src"));
    for (const cpId of ["src", "dst"]) {
      expect(meter(cpId).status).toBe(OCPPStatus.SuspendedEV);
      expect(meter(cpId).meterValue).toBe(meter("src").meterValue);
      expect(meter(cpId).meterValue).toBeLessThan(2030);
    }
  });

  it("adds nothing for the time the station was away, and keeps the phase of its samples", async () => {
    const { registry, deps, advance, meter } = await halfway();
    const { file } = exportCpSnapshot(deps, { cpId: "src" });
    const at = meter("src").meterValue;
    await advance(100);
    importCpSnapshot(deps, { cpId: "dst", file, keepOpenSession: true });
    expect(meter("dst").meterValue).toBe(at);
    // Due at 70 and 130 s; it is 140 s now.
    expect(samplesOf(registry, "dst").dueAt).toBe(ORIGIN + 190_000);
  });

  it("names the vehicle as not restored when the file has none, and when the session is dropped", async () => {
    const { deps, meter } = await halfway();
    const { file } = exportCpSnapshot(deps, { cpId: "src" });
    const older = structuredClone(file) as {
      snapshot: { connectors: { data: Record<string, { vehicle?: unknown }> } };
    } & typeof file;
    delete older.snapshot.connectors.data["1"].vehicle;
    const report = importCpSnapshot(deps, {
      cpId: "dst",
      file: older,
      keepOpenSession: true,
    });
    expect(report.notRestored).toContain("connectors.vehicle");

    const dropped = importCpSnapshot(deps, {
      cpId: "dst",
      file,
      replace: true,
    });
    expect(dropped.notRestored).toContain("connectors.vehicle");
    expect(meter("dst").evSettings.modelName).not.toBe("Test car");
  });

  it("refuses a file whose vehicle or metering is not one, before anything changes", async () => {
    const { registry, deps } = await halfway();
    const { file } = exportCpSnapshot(deps, { cpId: "src" });
    const before = registry.get("dst");
    for (const broken of [
      { vehicle: { settings: { modelName: "x" } } },
      { vehicle: null },
      { metering: { integratedAt: "now", carryWh: 0 } },
    ]) {
      const bad = structuredClone(file) as unknown as {
        snapshot: { connectors: { data: Record<string, object> } };
      };
      Object.assign(bad.snapshot.connectors.data["1"], broken);
      expect(() =>
        importCpSnapshot(deps, {
          cpId: "dst",
          file: bad as never,
          keepOpenSession: true,
        }),
      ).toThrow(/connector 1 has a (vehicle|metering)/);
    }
    expect(registry.get("dst")).toBe(before);
  });
});
