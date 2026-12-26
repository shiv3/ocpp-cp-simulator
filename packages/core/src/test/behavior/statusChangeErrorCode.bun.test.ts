import { afterEach, expect, test } from "bun:test";
import type { Behavior } from "@ocpp-cp-simulator/contracts/behavior";
import { OCPPStatus } from "../../cp/domain/types/OcppTypes";
import { runBehavior, type BehaviorRun } from "./runBehavior";
import { validateScenarioGraph } from "../../scenario/scenarioGraphValidator";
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

test("a saved statusChange that carries an errorCode still runs: it warns once and sends NoError", async () => {
  run = await runBehavior({ version: "1.6", behaviors: [driver] });
  await run.advanceInSteps(3_000, 500);
  const logged: Array<[string, string | undefined]> = [];
  const s = startScenario(run, faulted({ errorCode: "GroundFailure" }), {
    log: (message, level) => logged.push([message, level]),
  });
  await run.advanceInSteps(2_000, 500);
  expect(s.state()).toBe("completed");
  expect(run.callsOf("StatusNotification").at(-1)!.payload).toEqual({
    connectorId: 1,
    errorCode: "NoError",
    status: "Faulted",
  });
  const warnings = logged.filter(
    ([m, l]) => l === "warn" && /ignores errorCode/.test(m),
  );
  expect(warnings).toHaveLength(1);
  expect(warnings[0]![0]).toContain("statusNotification");
});

test("the validation reports the ignored fields of a statusChange node", () => {
  const issues = validateScenarioGraph(
    faulted({ errorCode: "GroundFailure", info: "x" }),
  );
  expect(issues).toContainEqual({
    code: "statusChangeFieldIgnored",
    nodeId: "f",
    severity: "warning",
    data: { fields: ["errorCode", "info"] },
  });
  expect(validateScenarioGraph(faulted())).not.toContainEqual(
    expect.objectContaining({ code: "statusChangeFieldIgnored" }),
  );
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
