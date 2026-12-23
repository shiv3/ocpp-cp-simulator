// The run recorder with station observations (schema 1.14) on a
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
    recorder.begin("s", s.connector, { assertions });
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
      assertions: [
        { id: "x", type: "message_interval", action: "MeterValues" },
      ],
    });
    expect(lines).toEqual([
      "Scenario s: assertion x will fail: message_interval requires 'minMs' or 'maxMs'",
    ]);
    recorder.dispose();
  });
});
