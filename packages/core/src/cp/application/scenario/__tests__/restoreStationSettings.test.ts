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

  const cfg = (id: string, value: string, key = "HeartbeatInterval") =>
    node(id, ScenarioNodeType.CONFIG_SET, { label: id, key, value });

  it("leave a value somebody else changed during the run", async () => {
    const cp = newChargePoint("CP-RESTORE-OUTSIDE");
    const connector = cp.getConnector(1)!;
    const before = cp.configuration.getInteger("HeartbeatInterval");
    const executor = new ScenarioExecutor(
      linearScenario("outside", [
        cfg("cfg", "240"),
        node("delay", ScenarioNodeType.DELAY, { label: "d", delaySeconds: 0 }),
      ]),
      {
        ...createScenarioExecutorCallbacks({ chargePoint: cp, connector }),
        onNodeExecute: (nodeId: string) => {
          // The CSMS changes it after the scenario did (ChangeConfiguration).
          if (nodeId === "delay") {
            cp.configuration.applyChange("HeartbeatInterval", "600");
          }
        },
      },
    );
    await executor.start();
    expect(before).not.toBe(600);
    expect(cp.configuration.getInteger("HeartbeatInterval")).toBe(600);
  });

  it("leave an unlock outcome somebody else changed during the run", async () => {
    const cp = newChargePoint("CP-RESTORE-UNLOCK-OUTSIDE");
    const connector = cp.getConnector(1)!;
    const executor = new ScenarioExecutor(
      linearScenario("unlock-outside", [
        node("unlock", ScenarioNodeType.UNLOCK_OUTCOME, {
          label: "u",
          outcome: "UnlockFailed",
        }),
        node("delay", ScenarioNodeType.DELAY, { label: "d", delaySeconds: 0 }),
      ]),
      {
        ...createScenarioExecutorCallbacks({ chargePoint: cp, connector }),
        onNodeExecute: (nodeId: string) => {
          if (nodeId === "delay") connector.unlockResponse = "NotSupported";
        },
      },
    );
    await executor.start();
    expect(connector.unlockResponse).toBe("NotSupported");
  });

  it("do not put back a write that was refused", async () => {
    const cp = newChargePoint("CP-RESTORE-REFUSED");
    const connector = cp.getConnector(1)!;
    // A value the key's type refuses: nothing changes, so nothing is recorded.
    const executor = new ScenarioExecutor(
      linearScenario("refused", [
        cfg("bad", "not-a-number"),
        node("delay", ScenarioNodeType.DELAY, { label: "d", delaySeconds: 0 }),
      ]),
      {
        ...createScenarioExecutorCallbacks({ chargePoint: cp, connector }),
        onNodeExecute: (nodeId: string) => {
          if (nodeId === "delay") {
            cp.configuration.applyChange("HeartbeatInterval", "700");
          }
        },
      },
    );
    await executor.start();
    expect(cp.configuration.getInteger("HeartbeatInterval")).toBe(700);
  });

  it("are put back when the run is stopped", async () => {
    const cp = newChargePoint("CP-RESTORE-STOP");
    const connector = cp.getConnector(1)!;
    const before = cp.configuration.getInteger("HeartbeatInterval");
    const executor = new ScenarioExecutor(
      linearScenario("stopped", [
        cfg("cfg", "240"),
        node("wait", ScenarioNodeType.DELAY, { label: "w", delaySeconds: 600 }),
      ]),
      {
        ...createScenarioExecutorCallbacks({ chargePoint: cp, connector }),
        onNodeExecute: (nodeId: string) => {
          if (nodeId === "wait") queueMicrotask(() => void executor.stop());
        },
      },
    );
    await executor.start();
    expect(cp.configuration.getInteger("HeartbeatInterval")).toBe(before);
  });

  it("are put back when the run errors", async () => {
    const cp = newChargePoint("CP-RESTORE-ERROR");
    const connector = cp.getConnector(1)!;
    const before = cp.configuration.getInteger("HeartbeatInterval");
    const executor = new ScenarioExecutor(
      linearScenario("errored", [
        cfg("cfg", "240"),
        node("bad", ScenarioNodeType.DELAY, { label: "b", delaySeconds: -1 }),
      ]),
      createScenarioExecutorCallbacks({ chargePoint: cp, connector }),
    );
    await executor.start();
    expect(executor.getContext().state).toBe("error");
    expect(cp.configuration.getInteger("HeartbeatInterval")).toBe(before);
  });

  it("of two runs on one station: the last to end puts back the value from before the first, and never a value of the other run", async () => {
    const cp = newChargePoint("CP-RESTORE-TWO");
    const connector = cp.getConnector(1)!;
    const before = cp.configuration.getInteger("HeartbeatInterval");
    let endFirst!: () => void;
    const hold = new Promise<void>((resolve) => (endFirst = resolve));
    const first = new ScenarioExecutor(
      linearScenario("first", [
        cfg("a", "240"),
        node("wait", ScenarioNodeType.DELAY, { label: "w", delaySeconds: 0 }),
      ]),
      {
        ...createScenarioExecutorCallbacks({ chargePoint: cp, connector }),
        onNodeExecute: async (nodeId: string) => {
          if (nodeId === "wait") await hold;
        },
      } as never,
    );
    const firstDone = first.start();
    await Promise.resolve();
    const second = new ScenarioExecutor(
      linearScenario("second", [cfg("b", "500")]),
      createScenarioExecutorCallbacks({ chargePoint: cp, connector }),
    );
    await second.start();
    // The second run ended while the first still holds the key: 500 stays.
    expect(cp.configuration.getInteger("HeartbeatInterval")).toBe(500);
    endFirst();
    await firstDone;
    expect(cp.configuration.getInteger("HeartbeatInterval")).toBe(before);
  });
});
