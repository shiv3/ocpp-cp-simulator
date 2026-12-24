import { afterEach, describe, expect, it } from "bun:test";
import { CLIChargePointService } from "../service";
import { BunSqliteDatabase as BunDb } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/BunSqliteDatabase";
import type { ScenarioDefinition } from "@ocpp-cp-simulator/core/cp/application/scenario/ScenarioTypes";
import { ScenarioNodeType } from "@ocpp-cp-simulator/core/cp/application/scenario/ScenarioTypes";
import { setProcessTimeScale } from "../timeScale";
import { testCpInit } from "./testCpInit";

/**
 * The daemon's scenario executor runs on the station clock (docs/entities/
 * cli.md, `--time-scale`): wait timeouts and `maxDurationSeconds` count
 * station time, so they speed up with the scale like `delay` nodes do.
 */

/** start -> remoteStartTrigger (no timeout) -> end, bounded at 30 s. */
function boundedWait(connectorId: number): ScenarioDefinition {
  return {
    id: `bounded-wait-${connectorId}`,
    name: "Bounded wait",
    targetType: "connector",
    targetId: connectorId,
    maxDurationSeconds: 30,
    nodes: [
      {
        id: "start-1",
        type: ScenarioNodeType.START,
        position: { x: 0, y: 0 },
        data: { label: "Start" },
      },
      {
        id: "trigger-remote-start",
        type: ScenarioNodeType.REMOTE_START_TRIGGER,
        position: { x: 0, y: 1 },
        data: { label: "Wait RemoteStart", timeout: 0 },
      },
      {
        id: "end-1",
        type: ScenarioNodeType.END,
        position: { x: 0, y: 2 },
        data: { label: "End" },
      },
    ],
    edges: [
      { id: "e1", source: "start-1", target: "trigger-remote-start" },
      { id: "e2", source: "trigger-remote-start", target: "end-1" },
    ],
    createdAt: "2026-12-24T00:00:00Z",
    updatedAt: "2026-12-24T00:00:00Z",
  };
}

describe("daemon scenario runs on the station clock", () => {
  afterEach(() => setProcessTimeScale(1));

  it("ends a 30 s maxDurationSeconds bound in station time under --time-scale", async () => {
    setProcessTimeScale(1000);
    const svc = new CLIChargePointService(
      testCpInit({ cpId: "station-clock-cp" }),
      BunDb.open(":memory:"),
    );
    const id = svc.loadScenario(1, boundedWait(1));
    svc.runScenario(1, id);

    // 30 s of station time is 30 ms of wall time at scale 1000; on the wall
    // clock the run would still be parked when the deadline passes.
    const deadline = Date.now() + 3_000;
    let state: string | undefined;
    while (Date.now() < deadline) {
      state = svc.getScenarioStatus(1, id)?.state;
      if (state === "completed" || state === "error" || state === "idle") {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    svc.cleanup();
    expect(state).toBe("completed");
  });
});
