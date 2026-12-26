// Work a behavior starts and does not await ends with the handler that
// started it: it is dropped quietly and reported on the station, and no
// rejection reaches the process.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Behavior } from "@ocpp-cp-simulator/contracts/behavior";
import { runBehavior, type BehaviorRun } from "./runBehavior";

let run: BehaviorRun | undefined;
let rejections: unknown[] = [];
const onRejection = (reason: unknown): void => {
  rejections.push(reason);
};
beforeEach(() => {
  rejections = [];
  process.on("unhandledRejection", onRejection);
});
afterEach(async () => {
  await run?.dispose();
  run = undefined;
  await Bun.sleep(20);
  process.off("unhandledRejection", onRejection);
});

const warnings = (r: BehaviorRun): string[] => {
  const out: string[] = [];
  const warn = r.cp.logger.warn.bind(r.cp.logger);
  r.cp.logger.warn = ((message: string, type?: unknown) => {
    out.push(message);
    return (warn as (m: string, t?: unknown) => void)(message, type);
  }) as never;
  return out;
};

describe("work a behavior leaves running", () => {
  test("an onCall handler that starts a wait and returns: dropped, reported, no rejection", async () => {
    const behavior: Behavior = {
      api: 1,
      id: "detached",
      onCall: {
        GetConfiguration: {
          mode: "replace",
          handle: (_req, ctx) => {
            void (async () => {
              await ctx.sleep(5_000);
              ctx.log("never reached");
            })();
            return { response: { configurationKey: [] } };
          },
        },
      },
    };
    run = await runBehavior({ version: "1.6", behaviors: [behavior] });
    const seen = warnings(run);
    const answer = await run.call("GetConfiguration", {});
    expect(answer.kind).toBe("result");
    await run.advance(10_000);
    await Bun.sleep(20);
    expect(rejections).toEqual([]);
    expect(seen.join("\n")).toMatch(
      /detached: 1 wait\(s\) it left running when its handler ended were cancelled/,
    );
  });

  test("the same for an extend handler and a handler's after() that is not awaited", async () => {
    const behavior: Behavior = {
      api: 1,
      id: "detached-extend",
      onCall: {
        Reset: {
          mode: "extend",
          handle: (req, ctx) => {
            void ctx.sleep(1_000);
            return {
              response: ctx.defaultBehavior(req),
              after: async () => {
                void ctx.sleep(1_000);
              },
            };
          },
        },
      },
    };
    run = await runBehavior({ version: "1.6", behaviors: [behavior] });
    await run.call("Reset", { type: "Soft" });
    await run.advance(5_000);
    await Bun.sleep(20);
    expect(rejections).toEqual([]);
  });

  test("an on.callReceived hook that leaves a wait running: no rejection when the behavior stops", async () => {
    const behavior: Behavior = {
      api: 1,
      id: "detached-hook",
      on: {
        callReceived: (_event, ctx) => {
          void ctx.sleep(60_000);
        },
      },
    };
    run = await runBehavior({ version: "1.6", behaviors: [behavior] });
    await run.call("GetConfiguration", {});
    await run.dispose();
    run = undefined;
    await Bun.sleep(20);
    expect(rejections).toEqual([]);
  });

  test("a main that leaves a wait running: no rejection when the behavior stops", async () => {
    const behavior: Behavior = {
      api: 1,
      id: "detached-main",
      main: async (ctx) => {
        void ctx.sleep(60_000);
      },
    };
    run = await runBehavior({ version: "1.6", behaviors: [behavior] });
    await run.advance(1_000);
    await run.dispose();
    run = undefined;
    await Bun.sleep(20);
    expect(rejections).toEqual([]);
  });

  test("beforeSend that starts a wait it cannot await: no rejection when the behavior stops", async () => {
    const behavior: Behavior = {
      api: 1,
      id: "detached-send",
      beforeSend: {
        StatusNotification: (payload, ctx) => {
          void ctx.sleep(60_000);
          return payload;
        },
      },
    };
    run = await runBehavior({ version: "1.6", behaviors: [behavior] });
    run.cp.updateConnectorStatus(1, "Preparing" as never);
    await run.settle();
    await run.dispose();
    run = undefined;
    await Bun.sleep(20);
    expect(rejections).toEqual([]);
  });

  test("an awaiting handler cut off by a closing connection still unwinds with its error handled", async () => {
    const behavior: Behavior = {
      api: 1,
      id: "awaiting",
      onCall: {
        GetConfiguration: {
          mode: "replace",
          handle: async (_req, ctx) => {
            await ctx.sleep(5_000);
            return { response: { configurationKey: [] } };
          },
        },
      },
    };
    run = await runBehavior({ version: "1.6", behaviors: [behavior] });
    run.callNoWait("GetConfiguration", {});
    await run.settle();
    run.csms.dropConnection();
    await run.advance(10_000);
    await Bun.sleep(20);
    expect(rejections).toEqual([]);
  });
});
