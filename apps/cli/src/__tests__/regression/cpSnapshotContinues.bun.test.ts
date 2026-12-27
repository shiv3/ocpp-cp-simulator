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

  it("keeps the seconds it had when the snapshot is taken between two of them", async () => {
    const { registry, deps, advance, meter } = await halfway();
    await advance(0.999);
    const { file } = exportCpSnapshot(deps, { cpId: "src" });
    importCpSnapshot(deps, { cpId: "dst", file, keepOpenSession: true });
    const seconds = (cpId: string) => meter(cpId).liveState.read().seconds;
    expect(seconds("src")).toEqual({
      register: ORIGIN + 41_000,
      vehicle: ORIGIN + 41_000,
      vehicleFirst: true,
    });
    expect(seconds("dst")).toEqual(seconds("src"));

    // 2 kWh at 50 kW are 144 s: both vehicles stop in the same second, not
    // one of them a moment earlier.
    const stopped: Record<string, number> = {};
    for (let ms = 1_000; ms <= 120_000; ms += 500) {
      await advance(ms === 1_000 ? 0.001 : 0.5);
      for (const cpId of ["src", "dst"])
        if (meter(cpId).status === OCPPStatus.SuspendedEV) stopped[cpId] ??= ms;
    }
    expect(stopped.src).toBeGreaterThan(0);
    expect(stopped.dst).toBe(stopped.src);
    expect(waiting(registry, "dst")).toEqual(waiting(registry, "src"));
  });

  it("does not look at the vehicle earlier than the uninterrupted station does", async () => {
    const { deps, advance, meter } = await halfway();
    const paused: Record<string, number> = {};
    const at = async (ms: number, step: number) => {
      await advance(step / 1000);
      for (const cpId of ["src", "dst"])
        if (meter(cpId).status === OCPPStatus.SuspendedEV) paused[cpId] ??= ms;
    };
    // Plugged in 40 s ago; the pause begins half a second after a look.
    meter("src").applyEvSettingsOverride({
      vehicleBehavior: {
        policy: {
          type: "manual-suspend",
          pauses: [{ afterMs: 42_500, durationMs: 60_000 }],
        },
      },
    });
    await advance(2.999);
    expect(meter("src").status).toBe(OCPPStatus.Charging);
    const { file } = exportCpSnapshot(deps, { cpId: "src" });
    importCpSnapshot(deps, { cpId: "dst", file, keepOpenSession: true });
    await at(0, 0);
    await at(1, 1);
    await at(1_001, 1_000);
    expect(paused).toEqual({ src: 1, dst: 1 });
  });

  it("sends a sample that is due right after the import as the uninterrupted station does", async () => {
    const { registry, deps, advance } = await halfway();
    // Due at 70 s, where a second of the register ends too.
    await advance(29.999);
    const { file } = exportCpSnapshot(deps, { cpId: "src" });
    importCpSnapshot(deps, { cpId: "dst", file, keepOpenSession: true });
    await advance(0.001);
    expect(waiting(registry, "src")).toHaveLength(1);
    expect(waiting(registry, "dst")).toEqual(waiting(registry, "src"));
  });

  it("reads the seconds of a build that ran a timer for each of them", async () => {
    const { deps, advance, meter } = await halfway();
    await advance(0.999);
    const { file } = exportCpSnapshot(deps, { cpId: "src" });
    const timed = structuredClone(file) as unknown as {
      snapshot: {
        connectors: { data: Record<string, { seconds?: unknown }> };
        station: { timers: { deadlines: Record<string, object> } };
      };
    };
    delete timed.snapshot.connectors.data["1"].seconds;
    const due = { dueAt: ORIGIN + 41_000, periodMs: 1_000 };
    Object.assign(timed.snapshot.station.timers.deadlines, {
      "vehicleTick:1": { ...due, seq: 900 },
      "importTick:1": { ...due, seq: 901 },
    });
    importCpSnapshot(deps, {
      cpId: "dst",
      file: timed as never,
      keepOpenSession: true,
    });
    expect(meter("dst").liveState.read().seconds).toEqual(
      meter("src").liveState.read().seconds!,
    );
  });

  it("starts the seconds anew for the file of a build that did not keep the vehicle", async () => {
    const { deps, advance, meter } = await halfway();
    await advance(0.999);
    const { file } = exportCpSnapshot(deps, { cpId: "src" });
    const older = structuredClone(file) as {
      snapshot: { connectors: { data: Record<string, { vehicle?: unknown }> } };
    } & typeof file;
    delete older.snapshot.connectors.data["1"].vehicle;
    importCpSnapshot(deps, {
      cpId: "dst",
      file: older,
      keepOpenSession: true,
    });
    expect(meter("dst").liveState.read().seconds?.register).toBe(
      ORIGIN + 40_999 + 1_000,
    );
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

  it("tries to connect again when the station of the file would have, with keepConnection", async () => {
    const { registry, deps, advance } = await halfway();
    const linkOf = (cpId: string) =>
      (
        registry.get(cpId)!.chargePoint.snapshot().connection!.data as {
          link: string;
          reconnect?: { attempts: number; dueAt: number };
        }
      ).reconnect;
    const refused = async (cpId: string, attempts: number) => {
      const deadline = Date.now() + 10_000;
      while (linkOf(cpId)?.attempts !== attempts) {
        if (Date.now() > deadline)
          throw new Error(`no attempt ${attempts} of ${cpId}`);
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    };
    registry.get("src")!.chargePoint.connect();
    await refused("src", 1);
    await advance(1);
    await refused("src", 2);
    await advance(0.5);
    const { file } = exportCpSnapshot(deps, { cpId: "src" });
    const report = importCpSnapshot(deps, {
      cpId: "dst",
      file,
      keepOpenSession: true,
      keepConnection: true,
    });
    expect(report.notRestored).not.toContain("connection");
    expect(linkOf("dst")).toEqual(linkOf("src")!);
    // The second attempt waits two seconds, half of one has passed.
    expect(linkOf("dst")!.dueAt).toBe(ORIGIN + 43_000);

    await advance(1.499);
    expect(linkOf("dst")!.attempts).toBe(2);
    await advance(0.001);
    for (const cpId of ["src", "dst"]) await refused(cpId, 3);
    expect(linkOf("dst")).toEqual(linkOf("src")!);
  });

  it("refuses a file whose connection is not one, before anything changes", async () => {
    const { registry, deps } = await halfway();
    const { file } = exportCpSnapshot(deps, { cpId: "src" });
    const saved = { cpId: "dst", replace: true, keepConnection: true };
    const reservation = {
      reservationId: 1,
      connectorId: 1,
      idTag: "TAG",
      expiresAt: ORIGIN,
      createdAt: ORIGIN,
    };
    const profile = {
      chargingProfileId: 1,
      connectorId: 0,
      chargingSchedulePeriods: [{ startPeriod: 0, limit: 1 }],
    };
    const fileWith = (
      outage: Record<string, unknown>,
      station: Record<string, unknown> = {},
    ) => {
      const broken = structuredClone(file) as {
        snapshot: {
          connection: { data: Record<string, unknown> };
          station: Record<string, unknown>;
        };
      };
      Object.assign(broken.snapshot.station, station);
      Object.assign(broken.snapshot.connection.data, {
        link: "waiting",
        reconnect: { attempts: 1, dueAt: ORIGIN + 99_000 },
        outage: {
          since: ORIGIN,
          status: "Available",
          withdrawn: [[1, "Available"]],
          reservations: [reservation],
          profiles: [profile],
          ...outage,
        },
      });
      return broken as unknown as Record<string, unknown>;
    };
    const before = registry.get("dst");
    const rows = exportCpSnapshot(deps, { cpId: "dst" });
    for (const broken of [
      fileWith({ profiles: [null] }),
      fileWith({ profiles: [{ ...profile, chargingSchedulePeriods: null }] }),
      fileWith({ profiles: [{ ...profile, chargingSchedulePeriods: [null] }] }),
      fileWith({ reservations: [{ ...reservation, idTag: 5 }] }),
      fileWith({ reservations: [{ ...reservation, parentIdTag: 5 }] }),
      fileWith({ reservations: [{ ...reservation, connectorType: {} }] }),
      fileWith({ withdrawn: [[1, "Broken"]] }),
      fileWith({ status: "Charging" }),
      fileWith({}, { registration: null }),
      fileWith({}, { timers: {} }),
      fileWith({}, { timers: { deadlines: { bootRetry: null } } }),
    ]) {
      expect(() => importCpSnapshot(deps, { ...saved, file: broken })).toThrow(
        /the snapshot's/,
      );
      expect(registry.get("dst")).toBe(before);
      expect(exportCpSnapshot(deps, { cpId: "dst" })).toEqual(rows);
    }
    // The same file with nothing broken in it is taken.
    importCpSnapshot(deps, { ...saved, file: fileWith({}) });
    expect(registry.get("dst")).not.toBe(before);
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
