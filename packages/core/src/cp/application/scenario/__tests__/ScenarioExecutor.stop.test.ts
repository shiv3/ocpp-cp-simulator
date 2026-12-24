import { describe, it, expect, vi } from "vitest";
import { EventEmitter } from "../../../shared/EventEmitter";
import type { ScenarioEvents } from "../ScenarioTypes";
import { ScenarioExecutor } from "../ScenarioExecutor";
import type { ScenarioDefinition } from "../ScenarioTypes";
import { ScenarioNodeType } from "../ScenarioTypes";

// Regression: stopping a scenario while its auto-meter node is waiting out
// `maxTime` must (a) stop the auto-meter immediately and (b) never let the
// flow advance to the downstream node. Before the fix, stop() neither aborted
// the maxTime wait nor stopped the scheduler, so `maxTime` seconds later the
// node "completed" and a stale "Stop Transaction" fired — ending an unrelated
// charge that had since started on the same connector.
function autoMeterThenStopScenario(): ScenarioDefinition {
  return {
    id: "stop-during-auto-meter",
    name: "Stop during auto-meter",
    targetType: "connector",
    targetId: 1,
    nodes: [
      {
        id: "start",
        type: ScenarioNodeType.START,
        position: { x: 0, y: 0 },
        data: { label: "Start" },
      },
      {
        id: "auto-meter",
        type: ScenarioNodeType.METER_VALUE,
        position: { x: 0, y: 100 },
        data: {
          label: "Auto MeterValue",
          value: 0,
          sendMessage: false,
          autoIncrement: true,
          incrementInterval: 1,
          incrementAmount: 10,
          maxValue: 999999,
          maxTime: 0.2,
        },
      },
      {
        id: "stop-tx",
        type: ScenarioNodeType.TRANSACTION,
        position: { x: 0, y: 200 },
        data: { label: "Stop Transaction", action: "stop" },
      },
    ],
    edges: [
      { id: "e1", source: "start", target: "auto-meter" },
      { id: "e2", source: "auto-meter", target: "stop-tx" },
    ],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    defaultExecutionMode: "oneshot",
    enabled: true,
    trigger: { type: "manual" },
  };
}

describe("ScenarioExecutor stop during auto-meter", () => {
  it("stops the auto-meter promptly and does not advance to the downstream node", async () => {
    const onStartAutoMeterValue = vi.fn();
    const onStopAutoMeterValue = vi.fn();
    const onStopTransaction = vi.fn(async () => {});

    const executor = new ScenarioExecutor(autoMeterThenStopScenario(), {
      onStartAutoMeterValue,
      onStopAutoMeterValue,
      onStopTransaction,
    });

    const execution = executor.start();

    // Let the flow reach the auto-meter node and begin its maxTime wait.
    await new Promise((r) => setTimeout(r, 50));
    expect(onStartAutoMeterValue).toHaveBeenCalledTimes(1);
    expect(onStopTransaction).not.toHaveBeenCalled();

    // Stop mid-wait: the auto-meter must be cancelled now, not after maxTime.
    executor.stop();
    expect(onStopAutoMeterValue).toHaveBeenCalled();

    // Wait well past maxTime (0.2s) to prove the stale timer never advances.
    await new Promise((r) => setTimeout(r, 600));
    await execution.catch(() => {});

    expect(onStopTransaction).not.toHaveBeenCalled();
  });
});

// A run's last node may leave frames still going out (a fire-and-forget
// DataTransfer queued behind another CALL): the executor waits for
// `onRunEnding` before it reports the run completed, so the transcript the
// recorder closes then holds them. A stop ends the wait.
describe("ScenarioExecutor onRunEnding", () => {
  function twoNodeScenario(): ScenarioDefinition {
    return {
      id: "run-ending",
      name: "Run ending",
      targetType: "connector",
      targetId: 1,
      nodes: [
        {
          id: "start",
          type: ScenarioNodeType.START,
          position: { x: 0, y: 0 },
          data: { label: "Start" },
        },
        {
          id: "end",
          type: ScenarioNodeType.END,
          position: { x: 0, y: 100 },
          data: { label: "End" },
        },
      ],
      edges: [{ id: "e1", source: "start", target: "end" }],
    } as ScenarioDefinition;
  }

  it("does not complete before onRunEnding resolves", async () => {
    let release: () => void = () => undefined;
    const ending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const executor = new ScenarioExecutor(twoNodeScenario(), {
      onRunEnding: () => ending,
    });
    let finished = false;
    const run = executor.start().then(() => {
      finished = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(finished).toBe(false);
    release();
    await run;
    expect(finished).toBe(true);
  });

  it("stop() ends the wait", async () => {
    let enteredWait: () => void = () => undefined;
    const inWait = new Promise<void>((resolve) => {
      enteredWait = resolve;
    });
    const completed = vi.fn();
    const events = new EventEmitter<ScenarioEvents>();
    events.on("executionCompleted", completed);
    const executor = new ScenarioExecutor(
      twoNodeScenario(),
      {
        onRunEnding: () => {
          enteredWait();
          return new Promise<void>(() => undefined);
        },
      },
      events,
    );
    const run = executor.start();
    await inWait;
    executor.stop();
    await run;
    expect(completed).not.toHaveBeenCalled();
    expect(executor.getContext().state).toBe("idle");
  });

  it("passes the largest response_time maxMs as the answer wait, else none", async () => {
    const waits: unknown[] = [];
    const run = async (assertions: ScenarioDefinition["assertions"]) => {
      const executor = new ScenarioExecutor(
        {
          ...twoNodeScenario(),
          assertions,
        } as ScenarioDefinition,
        {
          onRunEnding: async (wait) => {
            waits.push(wait?.answerWithinMs);
          },
        },
      );
      await executor.start();
    };
    await run([
      { id: "a", type: "response_time", action: "Heartbeat", maxMs: 3000 },
      { id: "b", type: "response_time", action: "Heartbeat", maxMs: 5000 },
      { id: "c", type: "ocpp_sent", action: "Heartbeat" },
    ]);
    await run([{ id: "c", type: "ocpp_sent", action: "Heartbeat" }]);
    await run(undefined);
    expect(waits).toEqual([5000, undefined, undefined]);
  });
});
