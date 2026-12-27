import { afterEach, describe, expect, it } from "bun:test";

import { ScenarioExecutor } from "../../../application/scenario/ScenarioExecutor";
import { createScenarioExecutorCallbacks } from "../../../application/scenario/ScenarioRuntime";
import type {
  ScenarioDefinition,
  ScenarioEvents,
} from "../../../application/scenario/ScenarioTypes";
import { EventEmitter } from "../../../shared/EventEmitter";
import { startMockCsms } from "./mockCsms";
import { answerEverythingElse, bootedChargePoint } from "./stationHarness";

/** The `frameRule` node and the run-end rule: what a run armed goes away with
 *  it, runs on one station do not touch each other's rules. */
const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function station() {
  const csms = startMockCsms();
  cleanups.push(() => csms.stop());
  const cp = await bootedChargePoint(csms, "CP-RULE-RUNS", "OCPP-1.6J", {
    chargerCapabilities: { connectors: [] },
  });
  cleanups.push(() => cp.disconnect());
  cleanups.push(answerEverythingElse(csms, ["BootNotification"]));
  return { csms, cp };
}

const rule = { when: { on: "sent:Heartbeat" }, do: "lose" } as const;

function scenario(data: Record<string, unknown>): ScenarioDefinition {
  return {
    id: "frame-rule",
    name: "frame rule",
    targetType: "connector",
    targetId: 1,
    nodes: [
      {
        id: "s",
        type: "start",
        data: { label: "Start" },
        position: { x: 0, y: 0 },
      },
      { id: "r", type: "frameRule", data, position: { x: 0, y: 100 } },
      {
        id: "e",
        type: "end",
        data: { label: "End" },
        position: { x: 0, y: 200 },
      },
    ],
    edges: [
      { id: "e1", source: "s", target: "r" },
      { id: "e2", source: "r", target: "e" },
    ],
  } as unknown as ScenarioDefinition;
}

describe("frameRule node and run end", () => {
  it("arms for the run and takes the rules out when it ends", async () => {
    const { cp } = await station();
    const events = new EventEmitter<ScenarioEvents>();
    const done = new Promise<void>((resolve) =>
      events.on("execution.completed", () => resolve()),
    );
    const callbacks = createScenarioExecutorCallbacks({
      chargePoint: cp,
      connector: cp.getConnector(1)!,
    });
    const seen: number[] = [];
    const executor = new ScenarioExecutor(
      scenario({ label: "arm", rules: [rule] }),
      {
        ...callbacks,
        onFrameRule: (data) => {
          const n = callbacks.onFrameRule!(data);
          seen.push(cp.wireRules.armedCount);
          return n;
        },
      },
      events,
    );
    void executor.start();
    await done;
    expect(seen).toEqual([1]);
    expect(cp.wireRules.armedCount).toBe(0);
  }, 20_000);

  it("a rule the station refuses fails the run", async () => {
    const { cp } = await station();
    const events = new EventEmitter<ScenarioEvents>();
    const failed = new Promise<string>((resolve) =>
      events.on("execution.error", (info) => resolve(JSON.stringify(info))),
    );
    const executor = new ScenarioExecutor(
      scenario({
        label: "arm",
        rules: [{ when: { on: "sent:Heartbeat" }, do: "suppress" }],
      }),
      createScenarioExecutorCallbacks({
        chargePoint: cp,
        connector: cp.getConnector(1)!,
      }),
      events,
    );
    void executor.start();
    expect(await failed).toMatch(/answer/);
    expect(cp.wireRules.armedCount).toBe(0);
  }, 20_000);

  it("overlapping runs each remove only their own rules", async () => {
    const { cp } = await station();
    const params = { chargePoint: cp, connector: cp.getConnector(1)! };
    const a = createScenarioExecutorCallbacks(params);
    const b = createScenarioExecutorCallbacks(params);
    a.onFrameRule!({ action: "arm", rules: [rule] } as never);
    b.onFrameRule!({
      action: "arm",
      rules: [rule, { ...rule, do: "delay", forMs: 5 }],
    } as never);
    expect(cp.wireRules.armedCount).toBe(3);
    a.onRunEnded?.();
    expect(cp.wireRules.armedCount).toBe(2);
    b.onRunEnded?.();
    expect(cp.wireRules.armedCount).toBe(0);
  }, 20_000);
});
