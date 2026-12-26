import { afterEach, expect, test } from "bun:test";
import type { Behavior } from "@ocpp-cp-simulator/contracts/behavior";
import { OCPPStatus } from "../../cp/domain/types/OcppTypes";
import { runBehavior, type BehaviorRun } from "./runBehavior";
import { definition, startScenario } from "./runScenario";

let run: BehaviorRun | undefined;
afterEach(async () => {
  await run?.dispose();
  run = undefined;
});

const driver: Behavior = {
  api: 1,
  id: "driver",
  requires: ["physical"],
  main: async (ctx) => {
    ctx.plugIn(1);
    await ctx.sleep(500);
    ctx.startCharging(1, "TAG");
  },
};

const faulted = (extra: Record<string, unknown> = {}) =>
  definition([
    {
      id: "f",
      type: "statusChange",
      data: { status: "Faulted", ...extra },
    },
  ]);

test("a statusChange that carries an errorCode fails the run and sends nothing", async () => {
  run = await runBehavior({ version: "1.6", behaviors: [driver] });
  await run.advanceInSteps(3_000, 500);
  const before = run.callsOf("StatusNotification").length;
  const s = startScenario(run, faulted({ errorCode: "GroundFailure" }));
  await run.advanceInSteps(2_000, 500);
  expect(s.state()).toBe("error");
  expect(s.error()).toContain("statusChange does not take errorCode");
  expect(s.error()).toContain("statusNotification");
  expect(run.callsOf("StatusNotification")).toHaveLength(before);
  expect(run.cp.getConnector(1)!.status).toBe(OCPPStatus.Charging);
});

test("a plain statusChange to Faulted still reports Faulted with NoError and stays Faulted", async () => {
  run = await runBehavior({ version: "1.6", behaviors: [driver] });
  await run.advanceInSteps(3_000, 500);
  const s = startScenario(run, faulted());
  await run.advanceInSteps(60_000, 5_000);
  expect(s.state()).toBe("completed");
  expect(run.callsOf("StatusNotification").at(-1)!.payload).toEqual({
    connectorId: 1,
    errorCode: "NoError",
    status: "Faulted",
  });
  expect(run.cp.getConnector(1)!.status).toBe(OCPPStatus.Faulted);
});

test("a statusNotification node reports the errorCode", async () => {
  run = await runBehavior({ version: "1.6", behaviors: [driver] });
  await run.advanceInSteps(3_000, 500);
  const s = startScenario(
    run,
    definition([
      {
        id: "n",
        type: "statusNotification",
        data: { status: "Faulted", errorCode: "GroundFailure" },
      },
    ]),
  );
  await run.advanceInSteps(2_000, 500);
  expect(s.state()).toBe("completed");
  expect(run.callsOf("StatusNotification").at(-1)!.payload).toMatchObject({
    status: "Faulted",
    errorCode: "GroundFailure",
  });
});
