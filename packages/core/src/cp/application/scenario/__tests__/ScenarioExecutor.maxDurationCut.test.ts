import { describe, expect, it } from "vitest";
import { OCPPStatus } from "../../../domain/types/OcppTypes";
import { VirtualClock } from "../../../shared/clock";
import { ScenarioExecutor } from "../ScenarioExecutor";
import type { ScenarioDefinition } from "../ScenarioTypes";
import { ScenarioNodeType } from "../ScenarioTypes";
import { linearScenario, node } from "./scenarioFixtures";

/**
 * SCN-05: a run cut by `maxDurationSeconds` reports the waits that were still
 * parked, so the hosts can tell "cut while waiting" from a bounded soak.
 */

const parkedOnStatus = (): ScenarioDefinition => ({
  ...linearScenario("cut-while-waiting", []),
  maxDurationSeconds: 30,
  nodes: [
    node("start", ScenarioNodeType.START, { label: "Start" }),
    node("wait-charging", ScenarioNodeType.STATUS_TRIGGER, {
      label: "Wait Charging",
      targetStatus: OCPPStatus.Charging,
      timeout: 0,
    }),
    node("end", ScenarioNodeType.END, { label: "End" }),
  ],
  edges: [
    { id: "e1", source: "start", target: "wait-charging" },
    { id: "e2", source: "wait-charging", target: "end" },
  ],
});

const delayOnly = (): ScenarioDefinition => ({
  ...linearScenario("cut-in-delay", []),
  maxDurationSeconds: 30,
  nodes: [
    node("start", ScenarioNodeType.START, { label: "Start" }),
    node("soak", ScenarioNodeType.DELAY, { label: "Soak", delaySeconds: 600 }),
    node("end", ScenarioNodeType.END, { label: "End" }),
  ],
  edges: [
    { id: "e1", source: "start", target: "soak" },
    { id: "e2", source: "soak", target: "end" },
  ],
});

async function runCut(scenario: ScenarioDefinition): Promise<ScenarioExecutor> {
  const clock = new VirtualClock();
  const executor = new ScenarioExecutor(
    scenario,
    // The status never comes: the wait stays parked until the bound.
    { onWaitForStatus: () => new Promise<void>(() => undefined) },
    undefined,
    { clock },
  );
  const running = executor.start();
  await clock.advanceBy(31_000);
  await running;
  return executor;
}

describe("maxDurationSeconds cut while waiting", () => {
  it("lists the wait that was still parked at the cut", async () => {
    const ctx = (await runCut(parkedOnStatus())).getContext();
    expect(ctx.state).toBe("completed");
    expect(ctx.endedBy).toBe("maxDuration");
    expect(ctx.endedWhileWaitingOn).toEqual(["wait-charging"]);
  });

  it("lists nothing when the cut lands outside a wait", async () => {
    const ctx = (await runCut(delayOnly())).getContext();
    expect(ctx.endedBy).toBe("maxDuration");
    expect(ctx.endedWhileWaitingOn).toBeUndefined();
  });
});
