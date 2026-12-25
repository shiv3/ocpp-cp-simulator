import { describe, expect, it } from "vitest";

import { ScenarioExecutor } from "../ScenarioExecutor";
import { createScenarioExecutorCallbacks } from "../ScenarioRuntime";
import { createChargePoint } from "../../../infrastructure/charge-point/createChargePoint";
import { DefaultBootNotification } from "../../../domain/types/OcppTypes";
import { ScenarioNodeType } from "../ScenarioTypes";
import { linearScenario, node } from "./scenarioFixtures";

/** SCN-13: settings a run changes on the station end with the run. */

function newChargePoint(id: string) {
  const cp = createChargePoint(
    id,
    DefaultBootNotification,
    1,
    "ws://127.0.0.1:9/",
    null,
    null,
    null,
    {},
    [],
    "OCPP-1.6J",
    {},
  );
  cp.events.on("error", () => undefined);
  return cp;
}

describe("station settings set by a scenario", () => {
  it("are put back when the run ends", async () => {
    const cp = newChargePoint("CP-RESTORE");
    const connector = cp.getConnector(1)!;
    const unlockBefore = connector.unlockResponse;
    const heartbeatBefore = cp.configuration.getInteger("HeartbeatInterval");
    let seenDuringRun: { unlock?: string; heartbeat?: number } = {};

    const executor = new ScenarioExecutor(
      linearScenario("restore", [
        node("unlock", ScenarioNodeType.UNLOCK_OUTCOME, {
          label: "unlock",
          outcome: "UnlockFailed",
        }),
        node("cfg", ScenarioNodeType.CONFIG_SET, {
          label: "cfg",
          key: "HeartbeatInterval",
          value: "123",
        }),
        node("cfg2", ScenarioNodeType.CONFIG_SET, {
          label: "cfg2",
          key: "HeartbeatInterval",
          value: "456",
        }),
      ]),
      {
        ...createScenarioExecutorCallbacks({ chargePoint: cp, connector }),
        onNodeExecute: (nodeId: string) => {
          // Called as cfg2 starts: the first two nodes have run.
          if (nodeId === "cfg2") {
            seenDuringRun = {
              unlock: connector.unlockResponse,
              heartbeat: cp.configuration.getInteger("HeartbeatInterval"),
            };
          }
        },
      },
    );
    await executor.start();

    expect(executor.getContext().state).toBe("completed");
    expect(connector.unlockResponse).toBe(unlockBefore);
    expect(cp.configuration.getInteger("HeartbeatInterval")).toBe(
      heartbeatBefore,
    );
    // The run itself saw its own settings.
    expect(seenDuringRun).toEqual({ unlock: "UnlockFailed", heartbeat: 123 });
  });
});
