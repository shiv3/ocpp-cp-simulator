// The observation assertions (schema 1.15) end to end: a real station
// against the fake CSMS, its run recorded by the ScenarioRunRecorder that the
// daemon and the web console use, the assertions judged in the run report.
//
// - station_state: a CSMS power limit (SetChargingProfile, 3000 W) is visible
//   in the power the connector delivers;
// - message_interval: MeterValueSampleInterval=10 gives MeterValues every 10 s;
// - recovery_time: the station is back with a BootNotification after a drop.
import { expect, test } from "bun:test";
import { OCPPStatus } from "../../cp/domain/types/OcppTypes";
import { VirtualClock } from "../../cp/shared/clock";
import { LogType } from "../../cp/shared/Logger";
import { ScenarioRunRecorder } from "../../cp/application/verification/ScenarioRunRecorder";
import { InMemoryScenarioRunRepository } from "../../cp/application/verification/ScenarioRunRepository";
import type {
  AssertionResult,
  AssertionSpec,
  ScenarioDefinition,
} from "../../cp/application/scenario/ScenarioTypes";
import { Rig } from "./rig";

/** Open a recorded run on connector 1; `finish()` closes it and returns the
 *  assertion results by id. */
function record(rig: Rig, assertions: AssertionSpec[]) {
  const recorder = new ScenarioRunRecorder({
    chargePoint: rig.cp,
    runs: new InMemoryScenarioRunRepository(),
    simulatorVersion: () => "test",
    ocppVersion: () => rig.version,
  });
  const connector = rig.cp.connectors.get(1);
  if (!connector) throw new Error("connector 1 missing");
  // The rig silences the logger; the transcript is built from its
  // WebSocket lines.
  rig.cp.logger.setEnabledTypes(LogType.WEBSOCKET);
  recorder.begin("observations", connector, { assertions });
  return {
    finish(): Record<string, AssertionResult> {
      const report = recorder.finalize({
        scenarioId: "observations",
        connectorId: 1,
        runId: "run-1",
        definition: {
          id: "observations",
          name: "observations",
          assertions,
        } as ScenarioDefinition,
        executionState: "completed",
        blocked: false,
        errors: [],
        timeout: null,
      });
      if (!report) throw new Error("no report");
      return Object.fromEntries(report.assertions.map((a) => [a.id, a]));
    },
  };
}

/** A 1.6 station on a VirtualClock wired to the fake CSMS in memory. */
async function virtualRig() {
  const clock = new VirtualClock();
  const rig = await Rig.create({
    version: "1.6",
    memory: true,
    simulation: { clock, seed: "observations" },
  });
  const pause = async (ms: number) => {
    for (let done = 0; done < ms; done += 1000) {
      await clock.advanceBy(Math.min(1000, ms - done));
      await rig.csms.settle();
    }
  };
  return { rig, pause };
}

async function charge(rig: Rig): Promise<void> {
  rig.plugIn(1);
  await rig.csms.settle();
  await rig.cp.startTransaction("TAG-1", 1);
  await rig.csms.settle();
  rig.cp.updateConnectorStatus(1, OCPPStatus.Charging);
  await rig.csms.settle();
}

const afterProfile = {
  action: "SetChargingProfile",
  direction: "received" as const,
};

test("station_state: a CSMS power limit is visible in the delivered power", async () => {
  const { rig, pause } = await virtualRig();
  try {
    const run = record(rig, [
      // Before the limit the vehicle takes more than 3000 W.
      {
        id: "above-before",
        type: "station_state",
        quantity: "acceptedW",
        afterMs: 4000,
        min: 3001,
      },
      {
        id: "limit-reached",
        type: "station_state",
        quantity: "acceptedW",
        anchor: afterProfile,
        window: "reaches",
        durationMs: 2000,
        equals: 3000,
        tolerance: { abs: 1 },
      },
      {
        id: "limit-held",
        type: "station_state",
        quantity: "acceptedW",
        anchor: afterProfile,
        afterMs: 1000,
        window: "holds",
        durationMs: 30_000,
        max: 3000,
      },
      {
        id: "limit-reported",
        type: "station_state",
        quantity: "scheduleLimitW",
        anchor: afterProfile,
        afterMs: 1000,
        equals: 3000,
      },
      // Must fail: the power does not stay above 100 kW after the limit.
      {
        id: "not-above",
        type: "station_state",
        quantity: "acceptedW",
        anchor: afterProfile,
        afterMs: 1000,
        window: "holds",
        durationMs: 5000,
        min: 100_000,
      },
      // Must fail as not evaluated: the window closes after the run ends.
      {
        id: "past-the-end",
        type: "station_state",
        quantity: "acceptedW",
        anchor: afterProfile,
        afterMs: 2000,
        window: "holds",
        durationMs: 3_600_000,
        max: 3000,
      },
    ]);
    await charge(rig);
    await pause(5000);
    await rig.csms.call("SetChargingProfile", {
      connectorId: 1,
      csChargingProfiles: {
        chargingProfileId: 1,
        stackLevel: 0,
        chargingProfilePurpose: "TxDefaultProfile",
        chargingProfileKind: "Absolute",
        chargingSchedule: {
          chargingRateUnit: "W",
          chargingSchedulePeriod: [{ startPeriod: 0, limit: 3000 }],
        },
      },
    });
    await rig.csms.settle();
    await pause(40_000);
    const r = run.finish();
    expect(r["above-before"].status).toBe("passed");
    expect(r["limit-reached"].status).toBe("passed");
    expect(r["limit-reached"].measuredMs).toBeLessThanOrEqual(2000);
    expect(r["limit-held"].status).toBe("passed");
    expect(r["limit-held"].evidence).toMatch(
      /^acceptedW between 3000 and 3000 over \d+ sample\(s\) from \+1\.000 s to \+31\.000 s after received SetChargingProfile #0; expected <= 3000$/,
    );
    expect(r["limit-reported"].status).toBe("passed");
    expect(r["not-above"].status).toBe("failed");
    expect(r["not-above"].detail).toMatch(/^acceptedW = 3000 at \+1\.000 s /);
    expect(r["past-the-end"].status).toBe("failed");
    expect(r["past-the-end"].detail).toMatch(/^not evaluated: the run ended/);
  } finally {
    await rig.dispose();
  }
}, 60_000);

test("message_interval: MeterValueSampleInterval=10 spaces MeterValues by 10 s", async () => {
  const { rig, pause } = await virtualRig();
  try {
    await rig.csms.call("ChangeConfiguration", {
      key: "MeterValueSampleInterval",
      value: "10",
    });
    await rig.csms.settle();
    const run = record(rig, [
      {
        id: "every-10s",
        type: "message_interval",
        action: "MeterValues",
        minMs: 9000,
        maxMs: 11_000,
        minCount: 5,
      },
      // Must fail: 10 s is wider than 5 s.
      {
        id: "every-5s",
        type: "message_interval",
        action: "MeterValues",
        maxMs: 5000,
      },
    ]);
    await charge(rig);
    await pause(60_000);
    const r = run.finish();
    expect(r["every-10s"].status).toBe("passed");
    expect(r["every-10s"].evidence).toMatch(
      /^\d+ sent MeterValues CALL\(s\), spacing \d+ to \d+ ms; expected \[9000, 11000\] ms$/,
    );
    expect(r["every-5s"].status).toBe("failed");
    expect(r["every-5s"].measuredMs).toBeGreaterThan(5000);
  } finally {
    await rig.dispose();
  }
}, 60_000);

test("recovery_time: the station is back with a BootNotification after a drop", async () => {
  const rig = await Rig.create({ version: "1.6" });
  try {
    const run = record(rig, [
      {
        id: "boot-after-reconnect",
        type: "recovery_time",
        event: "reconnected",
        action: "BootNotification",
        maxMs: 10_000,
      },
      {
        id: "boot-after-drop",
        type: "recovery_time",
        event: "disconnected",
        action: "BootNotification",
        maxMs: 60_000,
      },
      // Must fail: there was no power loss in this run.
      {
        id: "no-power-event",
        type: "recovery_time",
        event: "power_restored",
        action: "StatusNotification",
        maxMs: 60_000,
      },
    ]);
    rig.csms.dropConnection();
    await rig.reconnected(2);
    await rig.csms.settle();
    const r = run.finish();
    expect(r["boot-after-reconnect"].status).toBe("passed");
    expect(r["boot-after-reconnect"].evidence).toMatch(
      /^1 reconnected\(s\), BootNotification after \d+ ms; expected <= 10000 ms$/,
    );
    expect(r["boot-after-drop"].status).toBe("passed");
    expect(r["boot-after-drop"].measuredMs).toBeGreaterThanOrEqual(
      r["boot-after-reconnect"].measuredMs!,
    );
    expect(r["no-power-event"].status).toBe("failed");
    expect(r["no-power-event"].detail).toBe("no power_restored in the run");
  } finally {
    await rig.dispose();
  }
}, 60_000);
