import { describe, expect, it } from "vitest";

import { ScenarioExecutor } from "../ScenarioExecutor";
import { createScenarioExecutorCallbacks } from "../ScenarioRuntime";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { createChargePoint } from "../../../infrastructure/charge-point/createChargePoint";
import { DefaultBootNotification } from "../../../domain/types/OcppTypes";
import type {
  ScenarioDefinition,
  ScenarioExecutorCallbacks,
} from "../ScenarioTypes";
import { ScenarioNodeType } from "../ScenarioTypes";

const NodeType = ScenarioNodeType;

// Steps that would do nothing fail the run instead of reading as done.

function timeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<T>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function newChargePoint(id: string): ChargePoint {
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

function oneStep(
  type: ScenarioNodeType,
  data: Record<string, unknown>,
): ScenarioDefinition {
  const now = new Date().toISOString();
  return {
    id: `silent-${type}`,
    name: `silent ${type}`,
    targetType: "connector",
    targetId: 1,
    trigger: { type: "manual" },
    defaultExecutionMode: "oneshot",
    enabled: true,
    createdAt: now,
    updatedAt: now,
    nodes: [
      {
        id: "start-1",
        type: NodeType.START,
        position: { x: 0, y: 0 },
        data: { label: "Start" },
      },
      {
        id: "step",
        type,
        position: { x: 0, y: 100 },
        data: { label: "Step", ...data },
      },
      {
        id: "end-1",
        type: NodeType.END,
        position: { x: 0, y: 200 },
        data: { label: "End" },
      },
    ],
    edges: [
      { id: "e1", source: "start-1", target: "step" },
      { id: "e2", source: "step", target: "end-1" },
    ],
  };
}

async function run(
  def: ScenarioDefinition,
  over: Partial<ScenarioExecutorCallbacks> = {},
  start?: Parameters<ScenarioExecutor["start"]>[0],
): Promise<{ state: string; errors: string[] }> {
  const cp = newChargePoint(`CP-${def.id}`);
  const connector = cp.getConnector(1)!;
  const errors: string[] = [];
  const executor = new ScenarioExecutor(def, {
    ...createScenarioExecutorCallbacks({ chargePoint: cp, connector }),
    ...over,
    onError: (e: Error) => errors.push(e.message),
  });
  try {
    await timeout(executor.start(start), 2000);
    return { state: executor.getContext().state, errors };
  } finally {
    executor.stop();
  }
}

describe("steps that would do nothing fail the run", () => {
  it("notification with an unsupported message type", async () => {
    const r = await run(
      oneStep(NodeType.NOTIFICATION, {
        messageType: "Authorize",
        payload: { idTag: "T1" },
      }),
    );
    expect(r.state).toBe("error");
    expect(r.errors.join("\n")).toMatch(/"Authorize" is not supported/);
  });

  it("notification StatusNotification without payload.status", async () => {
    const r = await run(
      oneStep(NodeType.NOTIFICATION, {
        messageType: "StatusNotification",
        payload: {},
      }),
    );
    expect(r.state).toBe("error");
    expect(r.errors.join("\n")).toMatch(/needs payload\.status/);
  });

  it("transaction stop without a transaction", async () => {
    const r = await run(oneStep(NodeType.TRANSACTION, { action: "stop" }));
    expect(r.state).toBe("error");
    expect(r.errors.join("\n")).toMatch(/has no transaction/);
  });

  it('transaction stop without a transaction and ifNoTransaction "skip"', async () => {
    const r = await run(
      oneStep(NodeType.TRANSACTION, {
        action: "stop",
        ifNoTransaction: "skip",
      }),
    );
    expect(r.errors).toEqual([]);
    expect(r.state).toBe("completed");
  });

  it("bounded auto meter without a transaction", async () => {
    const r = await run(
      oneStep(NodeType.METER_VALUE, {
        value: 0,
        sendMessage: false,
        autoIncrement: true,
        incrementInterval: 1,
        incrementAmount: 10,
        maxValue: 1000,
      }),
    );
    expect(r.state).toBe("error");
    expect(r.errors.join("\n")).toMatch(/maxValue bound can never be reached/);
  });

  it('bounded auto meter without a transaction and ifNoTransaction "skip"', async () => {
    const r = await run(
      oneStep(NodeType.METER_VALUE, {
        value: 0,
        sendMessage: false,
        autoIncrement: true,
        incrementInterval: 1,
        incrementAmount: 10,
        maxValue: 1000,
        ifNoTransaction: "skip",
      }),
    );
    expect(r.errors).toEqual([]);
    expect(r.state).toBe("completed");
  });

  // A start that ran and left no transaction (the CSMS denied it, or the
  // station ended it) is for the assertions to judge: the flow goes on.
  const afterDeniedStart = (
    type: ScenarioNodeType,
    data: Record<string, unknown>,
  ) => {
    const def = oneStep(type, data);
    const tx = {
      id: "tx-start",
      type: NodeType.TRANSACTION,
      position: { x: 0, y: 50 },
      data: { label: "Tx", action: "start", tagId: "BAD" },
    } as ScenarioDefinition["nodes"][number];
    return run(
      {
        ...def,
        nodes: [...def.nodes, tx],
        edges: [
          { id: "e0", source: "start-1", target: "tx-start" },
          { id: "e1", source: "tx-start", target: "step" },
          { id: "e2", source: "step", target: "end-1" },
        ],
      },
      { onStartTransaction: async () => ({ started: false }) },
    );
  };
  const boundedMeter = {
    value: 0,
    sendMessage: false,
    autoIncrement: true,
    maxValue: 1000,
  };

  it("stop and bounded meter after a denied start go on", async () => {
    for (const r of [
      await afterDeniedStart(NodeType.TRANSACTION, { action: "stop" }),
      await afterDeniedStart(NodeType.METER_VALUE, boundedMeter),
    ]) {
      expect(r.errors).toEqual([]);
      expect(r.state).toBe("completed");
    }
  });

  it.each([
    [{ denialStatus: "Blocked" }, "Blocked"],
    [{ refusal: "starting" as const }, "starting"],
    [{}, "refused"],
  ])("a start that did not begin logs why: %o", async (why, reason) => {
    const lines: string[] = [];
    await run(
      oneStep(NodeType.TRANSACTION, { action: "start", tagId: "BAD" }),
      {
        onStartTransaction: async () => ({ started: false, ...why }),
        log: (line) => lines.push(line),
      },
    );
    expect(lines).toContain(
      `Transaction start denied (${reason}); continuing scenario`,
    );
  });

  it("a resumed run remembers the start it ran before", async () => {
    const def = oneStep(NodeType.TRANSACTION, { action: "stop" });
    const tx = {
      id: "tx-start",
      type: NodeType.TRANSACTION,
      position: { x: 0, y: 50 },
      data: { label: "Tx", action: "start" },
    } as ScenarioDefinition["nodes"][number];
    const r = await run(
      {
        ...def,
        nodes: [...def.nodes, tx],
        edges: [...def.edges, { id: "e3", source: "tx-start", target: "step" }],
      },
      {},
      {
        resumeFromNodeId: "tx-start",
        executedNodes: ["start-1", "tx-start"],
      },
    );
    expect(r.errors).toEqual([]);
    expect(r.state).toBe("completed");
  });

  it('ifNoTransaction "fail" fails even after a denied start', async () => {
    const r = await afterDeniedStart(NodeType.TRANSACTION, {
      action: "stop",
      ifNoTransaction: "fail",
    });
    expect(r.state).toBe("error");
  });
});
