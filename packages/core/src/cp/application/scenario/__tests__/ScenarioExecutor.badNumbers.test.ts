import { describe, expect, it } from "vitest";
import { OCPPStatus } from "../../../domain/types/OcppTypes";
import { VirtualClock } from "../../../shared/clock";
import { ScenarioExecutor } from "../ScenarioExecutor";
import type { ScenarioNodeData } from "../ScenarioTypes";
import { ScenarioNodeType } from "../ScenarioTypes";
import { linearScenario, node } from "./scenarioFixtures";

/**
 * SCN-20: an invalid number fails its node instead of silently changing
 * meaning (a delay that never ends or does not wait, a bounded wait that
 * waits forever).
 */

async function runOn(data: ScenarioNodeData, type: ScenarioNodeType) {
  const clock = new VirtualClock();
  const executor = new ScenarioExecutor(
    linearScenario("bad-number", [node("n", type, data)]),
    { onWaitForStatus: () => new Promise<void>(() => undefined) },
    undefined,
    { clock },
  );
  const running = executor.start();
  await clock.advanceBy(3_600_000);
  await running;
  return executor.getContext();
}

describe("invalid numbers in delay and wait nodes", () => {
  it("fails a delay without delaySeconds", async () => {
    const ctx = await runOn(
      { label: "Delay" } as ScenarioNodeData,
      ScenarioNodeType.DELAY,
    );
    expect(ctx.state).toBe("error");
    expect(ctx.error).toMatch(/delaySeconds/);
  });

  it("fails a delay with a negative delaySeconds", async () => {
    const ctx = await runOn(
      { label: "Delay", delaySeconds: -1 } as ScenarioNodeData,
      ScenarioNodeType.DELAY,
    );
    expect(ctx.state).toBe("error");
  });

  it("fails a wait with a negative timeout instead of waiting forever", async () => {
    const ctx = await runOn(
      {
        label: "Wait",
        targetStatus: OCPPStatus.Charging,
        timeout: -5,
      } as ScenarioNodeData,
      ScenarioNodeType.STATUS_TRIGGER,
    );
    expect(ctx.state).toBe("error");
    expect(ctx.error).toMatch(/timeout/);
  });

  it("still parks a wait with timeout 0 (forever)", async () => {
    const clock = new VirtualClock();
    const executor = new ScenarioExecutor(
      linearScenario("forever", [
        node("n", ScenarioNodeType.STATUS_TRIGGER, {
          label: "Wait",
          targetStatus: OCPPStatus.Charging,
          timeout: 0,
        } as ScenarioNodeData),
      ]),
      { onWaitForStatus: () => new Promise<void>(() => undefined) },
      undefined,
      { clock },
    );
    const running = executor.start();
    await clock.advanceBy(3_600_000);
    expect(executor.getContext().state).toBe("waiting");
    executor.stop();
    await running;
  });
});
