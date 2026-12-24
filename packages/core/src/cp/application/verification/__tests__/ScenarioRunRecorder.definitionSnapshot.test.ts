import { describe, expect, it } from "vitest";
import { ScenarioRunRecorder } from "../ScenarioRunRecorder";
import { InMemoryScenarioRunRepository } from "../ScenarioRunRepository";
import { LogType, Logger } from "../../../shared/Logger";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import type { Connector } from "../../../domain/connector/Connector";
import type { ScenarioDefinition } from "../../scenario/ScenarioTypes";

/**
 * SCN-10 (d): the report judges the definition the run executed, as it was
 * at `begin`, not the one installed when the run ends. Editing a scenario
 * while it runs must not change what its run is judged by.
 */

const def = (name: string, assertions: unknown[]): ScenarioDefinition =>
  ({ id: "s", name, assertions }) as unknown as ScenarioDefinition;

const ran = def("as run", [
  { id: "no-heartbeat", type: "ocpp_absent", action: "Heartbeat" },
]);
const editedLater = def("edited", []);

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
  const run = (begun: ScenarioDefinition | undefined) => {
    recorder.begin("s", connector, begun ? { definition: begun } : {});
    logger.info(`Sent: [2,"1","Heartbeat",{}]`, LogType.WEBSOCKET);
    return recorder.finalize({
      scenarioId: "s",
      connectorId: 1,
      runId: "r",
      definition: editedLater,
      executionState: "completed",
      blocked: false,
      errors: [],
      timeout: null,
    })!;
  };
  return { run };
}

describe("ScenarioRunRecorder: the definition is snapshotted at begin", () => {
  it("judges the assertions of the definition that ran", () => {
    const r = setup().run(ran);
    expect(r.scenarioName).toBe("as run");
    expect(r.assertions.map((a) => a.id)).toEqual(["no-heartbeat"]);
    expect(r.verdict).toBe("FAIL");
  });

  it("falls back to the finalize definition when begin had none", () => {
    const r = setup().run(undefined);
    expect(r.scenarioName).toBe("edited");
    expect(r.verdict).toBe("SKIPPED");
  });
});
