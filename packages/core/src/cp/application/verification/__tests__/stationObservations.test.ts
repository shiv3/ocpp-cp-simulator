// The run recorder with station observations (schema 1.15) on a
// VirtualClock: events and the observation assertions in one report, with
// hand-computed times.
import { describe, expect, it } from "vitest";
import { ScenarioRunRecorder } from "../ScenarioRunRecorder";
import { InMemoryScenarioRunRepository } from "../ScenarioRunRepository";
import { StationObserver } from "../stationObservations";
import { LogType, Logger } from "../../../shared/Logger";
import { EventEmitter } from "../../../shared/EventEmitter";
import { VirtualClock } from "../../../shared/clock";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import type { Connector } from "../../../domain/connector/Connector";
import type {
  AssertionSpec,
  ScenarioDefinition,
} from "../../scenario/ScenarioTypes";

function station() {
  const clock = new VirtualClock();
  const logger = new Logger();
  const events = new EventEmitter<Record<string, unknown>>();
  const chargePoint = {
    id: "CP",
    logger,
    clock,
    events,
    timeline: { endRun: () => {}, record: () => {} },
    connectors: new Map(),
  } as unknown as ChargePoint;
  const connector = {
    id: 1,
    status: "Charging",
    meterValue: 0,
    transaction: null,
  } as unknown as Connector;
  const wire = (text: string) => logger.info(text, LogType.WEBSOCKET);
  return { clock, chargePoint, connector, events, wire };
}

function recorderOf(chargePoint: ChargePoint) {
  return new ScenarioRunRecorder({
    chargePoint,
    runs: new InMemoryScenarioRunRepository(),
    simulatorVersion: () => "test",
    ocppVersion: () => "1.6",
  });
}

describe("StationObserver", () => {
  it("records connection and power events, reconnected only after a disconnect", async () => {
    const s = station();
    const observer = new StationObserver(s.chargePoint);
    observer.start();
    s.events.emit("connected", undefined);
    await s.clock.advanceBy(1000);
    s.events.emit("disconnected", { code: 1006, reason: "" });
    await s.clock.advanceBy(3000);
    s.events.emit("connected", undefined);
    s.events.emit("powerRestored", {});
    const obs = observer.finish();
    expect(obs.timeScale).toBe(1);
    expect(obs.endedAt - obs.startedAt).toBe(4000);
    expect(obs.events.map((e) => [e.kind, e.t - obs.startedAt])).toEqual([
      ["connected", 0],
      ["disconnected", 1000],
      ["connected", 4000],
      ["reconnected", 4000],
      ["power_restored", 4000],
    ]);
    // detached: nothing more is recorded
    s.events.emit("disconnected", { code: 1006, reason: "" });
    expect(obs.events).toHaveLength(5);
  });
});

describe("ScenarioRunRecorder with observation assertions", () => {
  it("judges message intervals and recovery time in the report", async () => {
    const s = station();
    const recorder = recorderOf(s.chargePoint);
    const assertions: AssertionSpec[] = [
      {
        id: "meter",
        type: "message_interval",
        action: "MeterValues",
        minMs: 2000,
        maxMs: 2000,
        minCount: 3,
      },
      {
        id: "back",
        type: "recovery_time",
        event: "reconnected",
        action: "StatusNotification",
        maxMs: 100,
      },
    ];
    recorder.begin("s", s.connector, {
      definition: { id: "s", name: "s", assertions } as ScenarioDefinition,
    });
    s.wire(`Sent: [2,"m1","MeterValues",{}]`); // 0 s
    await s.clock.advanceBy(2000);
    s.wire(`Sent: [2,"m2","MeterValues",{}]`); // 2 s
    await s.clock.advanceBy(2000);
    s.wire(`Sent: [2,"m3","MeterValues",{}]`); // 4 s
    s.events.emit("disconnected", { code: 1006, reason: "" });
    await s.clock.advanceBy(3000);
    s.events.emit("connected", undefined); // 7 s
    await s.clock.advanceBy(40);
    s.wire(`Sent: [2,"s1","StatusNotification",{}]`); // 7.04 s
    const report = recorder.finalize({
      scenarioId: "s",
      connectorId: 1,
      runId: "r",
      definition: { id: "s", name: "s", assertions } as ScenarioDefinition,
      executionState: "completed",
      blocked: false,
      errors: [],
      timeout: null,
    })!;
    const byId = Object.fromEntries(report.assertions.map((a) => [a.id, a]));
    expect(byId.meter).toMatchObject({ status: "passed", measuredMs: 2000 });
    expect(byId.back).toMatchObject({ status: "passed", measuredMs: 40 });
    expect(byId.back.evidence).toBe(
      "1 reconnected(s), StatusNotification after 40 ms; expected <= 100 ms",
    );
    expect(report.verdict).toBe("PASS");
  });

  it("without observations a recovery_time fails as not evaluated", () => {
    const s = station();
    const recorder = recorderOf(s.chargePoint);
    const assertions: AssertionSpec[] = [
      {
        id: "back",
        type: "recovery_time",
        event: "reconnected",
        action: "BootNotification",
        maxMs: 100,
      },
    ];
    // begin without the assertions: nothing is observed
    recorder.begin("s", s.connector);
    const report = recorder.finalize({
      scenarioId: "s",
      connectorId: 1,
      runId: "r",
      definition: { id: "s", name: "s", assertions } as ScenarioDefinition,
      executionState: "completed",
      blocked: false,
      errors: [],
      timeout: null,
    })!;
    expect(report.assertions[0].status).toBe("failed");
    expect(report.assertions[0].detail).toMatch(/^not evaluated: /);
    expect(report.verdict).toBe("FAIL");
  });

  it("logs a malformed observation assertion when the run starts", () => {
    const s = station();
    const lines: string[] = [];
    s.chargePoint.logger.on(
      `log.${LogType.SCENARIO}`,
      (e: { message: string }) => lines.push(e.message),
    );
    const recorder = recorderOf(s.chargePoint);
    recorder.begin("s", s.connector, {
      definition: {
        id: "s",
        name: "s",
        assertions: [
          { id: "x", type: "message_interval", action: "MeterValues" },
        ],
      } as ScenarioDefinition,
    });
    expect(lines).toEqual([
      "Scenario s: assertion x will fail: message_interval requires 'minMs' or 'maxMs'",
    ]);
    recorder.dispose();
  });
});

/** A station whose connector reports the power of `state`. */
function sampledStation() {
  const s = station();
  const state = { acceptedW: 0, limitW: Infinity, status: "Preparing" };
  const connectorEvents = new EventEmitter<Record<string, unknown>>();
  const connector = {
    id: 1,
    get status() {
      return state.status;
    },
    meterValue: 0,
    transaction: null,
    events: connectorEvents,
    operatingPoint: () => ({
      acceptedW: state.acceptedW,
      offeredW: state.acceptedW,
      currentA: state.acceptedW / 230,
      offeredCurrentA: state.acceptedW / 230,
      scheduleLimitW: state.limitW,
      boundW: state.limitW,
      soc: null,
      activePhases: 1,
      limitedBy: Number.isFinite(state.limitW) ? "schedule" : "none",
    }),
  } as unknown as Connector;
  return { ...s, connector, state, connectorEvents };
}

describe("StationObserver samples", () => {
  it("samples at the start, every second of station clock, on connector events and at the end", async () => {
    const s = sampledStation();
    const observer = new StationObserver(
      s.chargePoint,
      undefined,
      s.connector,
      true,
    );
    observer.start(); // t = 0
    await s.clock.advanceBy(1500); // periodic sample at 1000
    s.state.acceptedW = 7000;
    s.connectorEvents.emit("statusChange", {}); // event sample at 1500
    await s.clock.advanceBy(500); // periodic sample at 2000
    const obs = observer.finish(); // end sample at 2000
    const start = obs.startedAt;
    expect(obs.samples!.map((x) => [x.t - start, x.acceptedW])).toEqual([
      [0, 0],
      [1000, 0],
      [1500, 7000],
      [2000, 7000],
      [2000, 7000],
    ]);
    expect(obs.samples![0].scheduleLimitW).toBeNull();
    // detached: nothing more is recorded, no timer left
    await s.clock.advanceBy(5000);
    expect(obs.samples).toHaveLength(5);
    expect(s.clock.pending).toBe(0);
  });

  it("takes no samples and arms no timer without station_state", async () => {
    const s = sampledStation();
    const observer = new StationObserver(
      s.chargePoint,
      undefined,
      s.connector,
      false,
    );
    observer.start();
    expect(s.clock.pending).toBe(0);
    expect(observer.finish().samples).toBeNull();
  });
});

describe("ScenarioRunRecorder with station_state", () => {
  it("judges a CSMS limit in the delivered power next to the other observations", async () => {
    const s = sampledStation();
    const recorder = recorderOf(s.chargePoint);
    const afterProfile = {
      action: "SetChargingProfile",
      direction: "received" as const,
    };
    const assertions: AssertionSpec[] = [
      {
        id: "limit",
        type: "station_state",
        quantity: "acceptedW",
        anchor: afterProfile,
        window: "reaches",
        durationMs: 2000,
        max: 3680,
      },
      {
        id: "held",
        type: "station_state",
        quantity: "acceptedW",
        anchor: afterProfile,
        afterMs: 1000,
        window: "holds",
        durationMs: 5000,
        max: 3680,
      },
      {
        id: "cause",
        type: "station_state",
        quantity: "limitedBy",
        anchor: afterProfile,
        afterMs: 1000,
        equals: "schedule",
      },
      {
        id: "meter",
        type: "message_interval",
        action: "MeterValues",
        minMs: 2000,
        maxMs: 2000,
        minCount: 3,
      },
    ];
    recorder.begin("s", s.connector, {
      definition: { id: "s", name: "s", assertions } as ScenarioDefinition,
    });
    s.state.status = "Charging";
    s.state.acceptedW = 7360;
    s.connectorEvents.emit("statusChange", {});
    s.wire(`Sent: [2,"m1","MeterValues",{}]`); // 0 s
    await s.clock.advanceBy(2000);
    s.wire(`Sent: [2,"m2","MeterValues",{}]`); // 2 s
    s.wire(`Received: [2,"p1","SetChargingProfile",{}]`); // 2 s
    await s.clock.advanceBy(500);
    s.state.acceptedW = 3680; // applied at 2.5 s
    s.state.limitW = 3680;
    s.connectorEvents.emit("scheduleLimitChange", {});
    await s.clock.advanceBy(1500);
    s.wire(`Sent: [2,"m3","MeterValues",{}]`); // 4 s
    await s.clock.advanceBy(5000); // the run ends at 9 s
    const report = recorder.finalize({
      scenarioId: "s",
      connectorId: 1,
      runId: "r",
      definition: { id: "s", name: "s", assertions } as ScenarioDefinition,
      executionState: "completed",
      blocked: false,
      errors: [],
      timeout: null,
    })!;
    const byId = Object.fromEntries(report.assertions.map((a) => [a.id, a]));
    // limit at 2.5 s, 500 ms after the CALL at 2 s
    expect(byId.limit).toMatchObject({ status: "passed", measuredMs: 500 });
    // window 3 s..8 s: samples at 3, 4, 5, 6, 7 and 8 s
    expect(byId.held.evidence).toBe(
      "acceptedW between 3680 and 3680 over 6 sample(s) from +1.000 s to +6.000 s after received SetChargingProfile #0; expected <= 3680",
    );
    expect(byId.cause.status).toBe("passed");
    expect(byId.meter).toMatchObject({ status: "passed", measuredMs: 2000 });
    expect(report.verdict).toBe("PASS");
    expect(s.clock.pending).toBe(0);
  });

  it("logs a malformed station_state when the run starts", () => {
    const s = sampledStation();
    const lines: string[] = [];
    s.chargePoint.logger.on(
      `log.${LogType.SCENARIO}`,
      (e: { message: string }) => lines.push(e.message),
    );
    const recorder = recorderOf(s.chargePoint);
    recorder.begin("s", s.connector, {
      definition: {
        id: "s",
        name: "s",
        assertions: [{ id: "x", type: "station_state", quantity: "acceptedW" }],
      } as ScenarioDefinition,
    });
    expect(lines).toEqual([
      "Scenario s: assertion x will fail: station_state requires 'equals', 'min' or 'max'",
    ]);
    recorder.dispose();
    expect(s.clock.pending).toBe(0);
  });
});
