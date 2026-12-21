import { describe, expect, it, vi } from "vitest";
import { ScaledClock, VirtualClock } from "../../../shared/clock";
import { ScenarioExecutor } from "../ScenarioExecutor";
import type { ScenarioExecutorCallbacks } from "../ScenarioTypes";
import { ScenarioNodeType } from "../ScenarioTypes";
import { linearScenario, node } from "./scenarioFixtures";

/**
 * `withinMs` on an ocppCall node (schema 1.14): an answer later than the bound
 * fails the run; the bound itself passes. The CSMS is a fake that answers after
 * a delay on the virtual clock, so the threshold is exact.
 */

const answer = {
  kind: "callResult" as const,
  messageId: "m1",
  sentFrame: "[]",
  payload: {},
};

function run(
  withinMs: number | undefined,
  answerAfterMs: number | null,
  extra: Record<string, unknown> = {},
) {
  const clock = new VirtualClock();
  const onError = vi.fn();
  const onSendOcppCall = vi.fn(
    () =>
      new Promise<typeof answer>((resolve, reject) => {
        // `null`: no answer; the station's own 25 s call timeout rejects.
        if (answerAfterMs === null) {
          clock.setTimeout(
            () => reject(new Error("no answer in 25 s")),
            25_000,
          );
        } else {
          clock.setTimeout(() => resolve(answer), answerAfterMs);
        }
      }),
  );
  const callbacks: ScenarioExecutorCallbacks = { onSendOcppCall, onError };
  const executor = new ScenarioExecutor(
    linearScenario("within", [
      node("call", ScenarioNodeType.OCPP_CALL, {
        label: "Heartbeat",
        action: "Heartbeat",
        payload: {},
        ...(withinMs === undefined ? {} : { withinMs }),
        ...extra,
      }),
    ]),
    callbacks,
    undefined,
    { clock },
  );
  return { clock, executor, onError, onSendOcppCall };
}

async function finish(r: ReturnType<typeof run>, advanceMs: number) {
  const running = r.executor.start();
  await r.clock.advanceBy(advanceMs);
  await running;
}

describe("ocppCall withinMs (schema 1.14)", () => {
  it("passes an answer 1 ms inside the bound", async () => {
    const r = run(100, 99);
    await finish(r, 200);
    expect(r.executor.getContext().state).toBe("completed");
  });

  it("passes an answer exactly at the bound", async () => {
    const r = run(100, 100);
    await finish(r, 200);
    expect(r.executor.getContext().state).toBe("completed");
  });

  it("fails the run on an answer 1 ms past the bound, naming the measured time", async () => {
    const r = run(100, 101);
    await finish(r, 200);
    expect(r.executor.getContext().state).toBe("error");
    expect(r.onError).toHaveBeenCalledWith(
      expect.objectContaining({
        message:
          "ocppCall(Heartbeat): the answer took 101 ms, more than withinMs 100",
      }),
    );
  });

  it("without withinMs a slow answer is fine, as before", async () => {
    const r = run(undefined, 20_000);
    await finish(r, 21_000);
    expect(r.executor.getContext().state).toBe("completed");
  });

  it("fails on no answer with the call's own failure, not a late one", async () => {
    const r = run(100, null);
    await finish(r, 26_000);
    expect(r.executor.getContext().state).toBe("error");
    expect(r.onError).toHaveBeenCalledWith(
      expect.objectContaining({ message: "no answer in 25 s" }),
    );
  });

  it("a withinMs of 0 accepts only an instant answer", async () => {
    const instant = run(0, 0);
    await finish(instant, 10);
    expect(instant.executor.getContext().state).toBe("completed");
    const late = run(0, 1);
    await finish(late, 10);
    expect(late.executor.getContext().state).toBe("error");
  });

  it.each([-1, Number.NaN, "100", null])(
    "refuses a withinMs of %j before sending anything",
    async (bad) => {
      const r = run(undefined, 0, { withinMs: bad });
      await finish(r, 10);
      expect(r.executor.getContext().state).toBe("error");
      expect(r.onSendOcppCall).not.toHaveBeenCalled();
    },
  );

  it("refuses withinMs on a SEND, which is never answered", async () => {
    const r = run(100, 0, { messageType: "send" });
    await finish(r, 10);
    expect(r.executor.getContext().state).toBe("error");
    expect(r.onError).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining("does not apply to a SEND"),
      }),
    );
  });

  it("counts real time under a scaled clock, not scaled station time", async () => {
    vi.useFakeTimers();
    try {
      const clock = new ScaledClock(10);
      const onSendOcppCall = vi.fn(
        () =>
          new Promise<typeof answer>((resolve) => {
            // 50 real ms pass: 500 ms of station time.
            setTimeout(() => resolve(answer), 50);
          }),
      );
      const executor = new ScenarioExecutor(
        linearScenario("scaled", [
          node("call", ScenarioNodeType.OCPP_CALL, {
            label: "Heartbeat",
            action: "Heartbeat",
            payload: {},
            withinMs: 60,
          }),
        ]),
        { onSendOcppCall },
        undefined,
        { clock },
      );
      const running = executor.start();
      await vi.advanceTimersByTimeAsync(60);
      await running;
      expect(executor.getContext().state).toBe("completed");
    } finally {
      vi.useRealTimers();
    }
  });
});
