import { afterEach, describe, expect, test } from "bun:test";
import { runBehavior, type BehaviorRun } from "../behavior/runBehavior";
import { definition, startScenario, type Step } from "../behavior/runScenario";

/**
 * `configSet` with `failIfRefused`: the run fails when the station refuses
 * the write, and a secret is not written from a scenario. Without it
 * nothing changes: a refusal is only logged. The value is put back when the
 * run ends either way (a start value belongs in the blueprint seed).
 */
let runs: BehaviorRun[] = [];
afterEach(async () => {
  for (const r of runs) await r.dispose();
  runs = [];
});

const set = (key: string, value: string, failIfRefused?: boolean): Step => ({
  id: "c",
  type: "configSet",
  data: {
    key,
    value,
    ...(failIfRefused === undefined ? {} : { failIfRefused }),
  },
});

async function outcome(steps: Step[]) {
  const run = await runBehavior({ version: "1.6" });
  runs.push(run);
  const sc = startScenario(run, definition(steps, "a"));
  await run.settle();
  await sc.finished;
  return { run, sc };
}

describe("configSet failIfRefused", () => {
  test("an unknown key fails the run with the key named", async () => {
    const { sc } = await outcome([set("NoSuchKey", "1", true)]);
    expect(sc.state()).toBe("error");
    expect(sc.error()).toContain("NoSuchKey");
    expect(sc.error()).toContain("not a key");
  });

  test("a value that is not valid fails the run", async () => {
    const { sc } = await outcome([set("HeartbeatInterval", "abc", true)]);
    expect(sc.state()).toBe("error");
    expect(sc.error()).toContain("HeartbeatInterval");
  });

  test("a secret is refused", async () => {
    const { sc, run } = await outcome([
      set("AuthorizationKey", "0123456789abcdef", true),
    ]);
    expect(sc.state()).toBe("error");
    expect(sc.error()).toContain("secret");
    expect(run.cp.configuration.get("AuthorizationKey")?.value).not.toBe(
      "0123456789abcdef",
    );
  });

  test("off by default: the same refusals do not fail the run", async () => {
    for (const step of [
      set("NoSuchKey", "1"),
      set("HeartbeatInterval", "abc"),
      set("NoSuchKey", "1", false),
    ]) {
      const { sc } = await outcome([step]);
      expect(sc.state()).toBe("completed");
    }
  });

  test("a valid write passes and is put back at the end of the run", async () => {
    const run = await runBehavior({ version: "1.6" });
    runs.push(run);
    const before = run.cp.configuration.getBoolean("AuthorizeBeforeLocalStart");
    const sc = startScenario(
      run,
      definition(
        [
          set("AuthorizeBeforeLocalStart", "false", true),
          { id: "w", type: "delay", data: { delaySeconds: 30 } },
        ],
        "a",
      ),
    );
    await run.settle();
    expect(run.cp.configuration.getBoolean("AuthorizeBeforeLocalStart")).toBe(
      false,
    );
    await sc.stop();
    expect(run.cp.configuration.getBoolean("AuthorizeBeforeLocalStart")).toBe(
      before,
    );
  });
});
