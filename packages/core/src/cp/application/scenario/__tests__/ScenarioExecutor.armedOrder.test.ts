import { describe, expect, it } from "vitest";
import { OCPPStatus } from "../../../domain/types/OcppTypes";
import { VirtualClock } from "../../../shared/clock";
import { ScenarioExecutor } from "../ScenarioExecutor";
import type { ScenarioNodeData } from "../ScenarioTypes";
import { ScenarioNodeType } from "../ScenarioTypes";
import { linearScenario, node } from "./scenarioFixtures";

/**
 * SCN-16: the "waiting" state is published only after the wait's listener is
 * attached. A host that releases `awaitArmed` callers on "waiting" must never
 * release them before the scenario can see the call they send.
 */
describe("a parked wait is published after its listener is attached", () => {
  it("emits the waiting state after onWaitForStatus was called", async () => {
    const clock = new VirtualClock();
    const order: string[] = [];
    const executor = new ScenarioExecutor(
      linearScenario("armed-order", [
        node("wait", ScenarioNodeType.STATUS_TRIGGER, {
          label: "Wait Charging",
          targetStatus: OCPPStatus.Charging,
          timeout: 0,
        } as ScenarioNodeData),
      ]),
      {
        onWaitForStatus: () => {
          order.push("listener");
          return new Promise<void>(() => undefined);
        },
        onStateChange: (ctx) => {
          if (ctx.state === "waiting") order.push("waiting");
        },
      },
      undefined,
      { clock },
    );
    const running = executor.start();
    await clock.advanceBy(1_000);
    expect(order.slice(0, 2)).toEqual(["listener", "waiting"]);
    executor.stop();
    await running;
  });
});
