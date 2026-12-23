// Configurable lifecycle timings (#1153): `default.lifecycle` params
// rebootDelayMs and queueResumeDelayMs. Defaults add no wait.
import { afterEach, describe, expect, test } from "bun:test";
import { runBehavior, type BehaviorRun } from "./runBehavior";
import { definition, startScenario, type Step } from "./runScenario";

let run: BehaviorRun | undefined;
afterEach(async () => {
  await run?.dispose();
  run = undefined;
});

const use = (params?: Record<string, unknown>): Step => ({
  id: "use-lifecycle",
  type: "useBehavior",
  data: { behaviorId: "default.lifecycle", ...(params ? { params } : {}) },
});
const wait = (seconds: number): Step => ({
  id: `wait-${seconds}`,
  type: "delay",
  data: { delaySeconds: seconds },
});
const resetCall = (version: "1.6" | "2.0.1") =>
  version === "1.6"
    ? { type: "Soft" }
    : { type: "Immediate" };

describe("default.lifecycle rebootDelayMs", () => {
  for (const version of ["1.6", "2.0.1"] as const) {
    test(`holds the boot back after a Reset (${version})`, async () => {
      run = await runBehavior({ version });
      startScenario(
        run,
        definition([use({ rebootDelayMs: 4000 }), wait(60)]),
      );
      await run.settle();
      await run.call("Reset", resetCall(version));
      await run.settle();
      const boots = () => run!.callsOf("BootNotification").length;
      expect(boots()).toBe(0);
      await run.advance(3999);
      expect(boots()).toBe(0);
      await run.advance(1);
      expect(boots()).toBe(1);
    });

    test(`default boots in the turn it always did (${version})`, async () => {
      run = await runBehavior({ version });
      await run.call("Reset", resetCall(version));
      await run.settle();
      expect(run.callsOf("BootNotification")).toHaveLength(1);
    });
  }

  test("a power loss during the gap cancels the reboot", async () => {
    run = await runBehavior({ version: "1.6" });
    startScenario(run, definition([use({ rebootDelayMs: 4000 }), wait(60)]));
    await run.settle();
    await run.call("Reset", { type: "Soft" });
    await run.settle();
    run.cp.powerLoss();
    await run.advance(10_000);
    expect(run.callsOf("BootNotification")).toHaveLength(0);
  });

  test("a value that does not fit the schema is refused at arm time", async () => {
    run = await runBehavior({ version: "1.6" });
    const handle = startScenario(
      run,
      definition([use({ rebootDelayMs: -1 }), wait(5)]),
    );
    await run.settle();
    await run.call("Reset", { type: "Soft" });
    await run.settle();
    // The refused layer never applied: the boot was not held back.
    expect(run.callsOf("BootNotification")).toHaveLength(1);
    void handle;
  });
});

describe("default.lifecycle queueResumeDelayMs", () => {
  test("holds the flush of the pending queue back after an Accepted boot", async () => {
    run = await runBehavior({ version: "1.6" });
    const flushes: number[] = [];
    const outbox = (
      run.cp as unknown as { _outbox: { flushPendingQueue(): unknown } }
    )._outbox;
    const original = outbox.flushPendingQueue.bind(outbox);
    outbox.flushPendingQueue = () => {
      flushes.push(run!.clock.now());
      return original();
    };
    startScenario(
      run,
      definition([use({ queueResumeDelayMs: 3000 }), wait(60)]),
    );
    await run.settle();
    const t0 = run.clock.now();
    run.cp.boot("RemoteReset");
    await run.settle();
    expect(run.callsOf("BootNotification")).toHaveLength(1);
    expect(flushes).toHaveLength(0);
    await run.advance(2999);
    expect(flushes).toHaveLength(0);
    await run.advance(1);
    expect(flushes).toEqual([t0 + 3000]);
  });

  test("default flushes right after the boot", async () => {
    run = await runBehavior({ version: "1.6" });
    let flushes = 0;
    const outbox = (
      run.cp as unknown as { _outbox: { flushPendingQueue(): unknown } }
    )._outbox;
    const original = outbox.flushPendingQueue.bind(outbox);
    outbox.flushPendingQueue = () => {
      flushes++;
      return original();
    };
    run.cp.boot("RemoteReset");
    await run.settle();
    expect(flushes).toBe(1);
  });
});
