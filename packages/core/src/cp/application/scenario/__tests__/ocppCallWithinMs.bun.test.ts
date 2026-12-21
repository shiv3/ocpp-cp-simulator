import { describe, expect, it } from "bun:test";
import { startMockCsms } from "../../../infrastructure/transport/__tests__/mockCsms";
import {
  answerEverythingElse,
  bootedChargePoint,
  callOf,
} from "../../../infrastructure/transport/__tests__/stationHarness";
import { ScenarioExecutor } from "../ScenarioExecutor";
import { createScenarioExecutorCallbacks } from "../ScenarioRuntime";
import { ScenarioNodeType } from "../ScenarioTypes";
import { linearScenario, node } from "./scenarioFixtures";

/**
 * `withinMs` counts from the moment the CALL is written to the socket, not
 * from the moment the node asks for it: a CALL that waits behind another one
 * in the station's queue has not been waiting for the CSMS yet. Driven through
 * the real station, queue and transport.
 */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function run(
  version: "OCPP-1.6J" | "OCPP-2.0.1",
  withinMs: number,
  heartbeatAnswerDelayMs: number,
  dataTransferAnswerDelayMs: number,
): Promise<{ state: string; errors: string[] }> {
  const csms = startMockCsms();
  const cp = await bootedChargePoint(csms, `CP-${version}`, version);
  const stop = answerEverythingElse(csms, ["DataTransfer", "Heartbeat"]);
  const answered = new Set<string>();
  const answerLater = (action: string, delayMs: number) => {
    const tick = setInterval(() => {
      for (const frame of csms.received) {
        if (!callOf(action)(frame) || answered.has(frame[1] as string))
          continue;
        answered.add(frame[1] as string);
        setTimeout(
          () =>
            csms.replyCallResult(
              frame[1] as string,
              action === "Heartbeat"
                ? { currentTime: "2026-09-30T00:00:00.000Z" }
                : { status: "Accepted" },
            ),
          delayMs,
        );
      }
    }, 2);
    return () => clearInterval(tick);
  };
  const stopDt = answerLater("DataTransfer", dataTransferAnswerDelayMs);
  const stopHb = answerLater("Heartbeat", heartbeatAnswerDelayMs);
  const errors: string[] = [];
  try {
    const connector = cp.getConnector(1)!;
    const scenario = linearScenario("within-queue", [
      node("dt", ScenarioNodeType.DATA_TRANSFER, {
        label: "dt",
        vendorId: "V",
      }),
      node("call", ScenarioNodeType.OCPP_CALL, {
        label: "Heartbeat",
        action: "Heartbeat",
        payload: {},
        withinMs,
      }),
    ]);
    const executor = new ScenarioExecutor(
      scenario,
      createScenarioExecutorCallbacks({
        chargePoint: cp,
        connector,
        hooks: { onError: (e) => errors.push(e.message) },
      }),
    );
    await executor.start();
    return { state: executor.getContext().state, errors };
  } finally {
    stop();
    stopDt();
    stopHb();
    cp.disconnect();
    await csms.stop();
    await sleep(10);
  }
}

describe("ocppCall withinMs through the station's queue", () => {
  for (const version of ["OCPP-1.6J", "OCPP-2.0.1"] as const) {
    it(`${version}: time spent queued behind another CALL does not count`, async () => {
      // The DataTransfer takes 400 ms to answer; the Heartbeat is answered at
      // once once it is on the wire, well inside the 200 ms bound.
      const r = await run(version, 200, 0, 400);
      expect(r.errors).toEqual([]);
      expect(r.state).toBe("completed");
    });

    it(`${version}: a slow answer after the CALL was written still fails`, async () => {
      const r = await run(version, 100, 300, 0);
      expect(r.state).toBe("error");
      expect(r.errors[0]).toContain("more than withinMs 100");
    });
  }
});
