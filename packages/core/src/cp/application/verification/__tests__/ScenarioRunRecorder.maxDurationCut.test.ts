import { describe, expect, it } from "vitest";
import { ScenarioRunRecorder } from "../ScenarioRunRecorder";
import { InMemoryScenarioRunRepository } from "../ScenarioRunRepository";
import { LogType, Logger } from "../../../shared/Logger";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import type { Connector } from "../../../domain/connector/Connector";
import type { ScenarioDefinition } from "../../scenario/ScenarioTypes";

/**
 * SCN-05: a run that `maxDurationSeconds` cut while a wait was still parked
 * never saw what it waited for. Absence-only assertions pass on such a run,
 * so the verdict is BLOCKED, not PASS; a cut outside any wait (a bounded
 * soak) keeps its verdict.
 */

function setup() {
  const logger = new Logger();
  const chargePoint = {
    id: "CP",
    logger,
    timeline: { endRun: () => {}, record: () => {} },
    connectors: new Map(),
  } as unknown as ChargePoint;
  const recorder = new ScenarioRunRecorder({
    chargePoint,
    runs: new InMemoryScenarioRunRepository(),
    simulatorVersion: () => "test",
    ocppVersion: () => "OCPP-1.6J",
  });
  const connector = {
    id: 1,
    status: "Available",
    meterValue: 0,
    transaction: null,
  } as unknown as Connector;
  const definition = {
    id: "s",
    name: "s",
    assertions: [
      { id: "no-stop", type: "ocpp_absent", action: "StopTransaction" },
    ],
  } as unknown as ScenarioDefinition;
  return (cut: {
    endedBy?: "maxDuration";
    endedWhileWaitingOn?: string[];
  }) => {
    recorder.begin("s", connector, {});
    logger.info(`Sent: [2,"1","Heartbeat",{}]`, LogType.WEBSOCKET);
    return recorder.finalize({
      scenarioId: "s",
      connectorId: 1,
      runId: "r",
      definition,
      executionState: "completed",
      blocked: false,
      errors: [],
      timeout: null,
      ...cut,
    })!;
  };
}

describe("ScenarioRunRecorder: a maxDurationSeconds cut", () => {
  it("is BLOCKED when the cut landed on a parked wait", () => {
    const r = setup()({
      endedBy: "maxDuration",
      endedWhileWaitingOn: ["wait-remote-start"],
    });
    expect(r.verdict).toBe("BLOCKED");
    expect(r.endedBy).toBe("maxDuration");
    expect(r.endedWhileWaitingOn).toEqual(["wait-remote-start"]);
  });

  it("keeps its verdict when no wait was parked (a bounded soak)", () => {
    const r = setup()({ endedBy: "maxDuration" });
    expect(r.verdict).toBe("PASS");
    expect(r.endedWhileWaitingOn).toBeUndefined();
  });

  it("ignores a waiting list without the cut", () => {
    const r = setup()({ endedWhileWaitingOn: ["w"] });
    expect(r.verdict).toBe("PASS");
  });
});
