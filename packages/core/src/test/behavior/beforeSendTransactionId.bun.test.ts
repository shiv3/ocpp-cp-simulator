import { afterEach, expect, test } from "bun:test";
import type { Behavior } from "@ocpp-cp-simulator/contracts/behavior";
import { runBehavior, type BehaviorRun } from "./runBehavior";

let run: BehaviorRun | undefined;
afterEach(async () => {
  await run?.dispose();
  run = undefined;
});

const seen: Array<{ action: string; transactionId: unknown }> = [];
const watcher: Behavior = {
  api: 1,
  id: "watch-tx",
  beforeSend: {
    StopTransaction: (p) => {
      seen.push({
        action: "StopTransaction",
        transactionId: (p as { transactionId: unknown }).transactionId,
      });
      return undefined;
    },
    MeterValues: (p) => {
      seen.push({
        action: "MeterValues",
        transactionId: (p as { transactionId?: unknown }).transactionId,
      });
      return undefined;
    },
  },
};

/** Starts a transaction and stops it while the CSMS has not answered the start. */
const quickStop: Behavior = {
  api: 1,
  id: "driver",
  requires: ["physical"],
  main: async (ctx) => {
    ctx.plugIn(1);
    await ctx.sleep(500);
    ctx.startCharging(1, "TAG");
    await ctx.sleep(500);
    ctx.stopCharging(1, "Local");
  },
};

test("beforeSend of StopTransaction sees the id the CSMS assigned to a start that was unanswered when the stop was made", async () => {
  seen.length = 0;
  run = await runBehavior({
    version: "1.6",
    behaviors: [quickStop, watcher],
    responders: { StartTransaction: () => "silent" },
  });
  await run.advanceInSteps(1_000, 500);
  const start = run.callsOf("StartTransaction")[0]!;
  // The CSMS answers late, after the station queued the stop behind the start.
  (run.csms as unknown as { sendRaw(f: object, w: unknown[]): void }).sendRaw(
    {
      dir: "CSMS>",
      kind: "result",
      id: start.id,
      payload: { transactionId: 77 },
    },
    [3, start.id, { transactionId: 77, idTagInfo: { status: "Accepted" } }],
  );
  await run.advanceInSteps(1_000, 500);
  expect(run.callsOf("StopTransaction")[0]!.payload).toMatchObject({
    transactionId: 77,
  });
  expect(seen.filter((s) => s.action === "StopTransaction")).toEqual([
    { action: "StopTransaction", transactionId: 77 },
  ]);
});
