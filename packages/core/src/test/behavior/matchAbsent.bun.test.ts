import { afterEach, describe, expect, test } from "bun:test";
import type { Behavior } from "@ocpp-cp-simulator/contracts/behavior";
import { behaviorShapeProblem } from "../../cp/application/engine/behaviorFit";
import { runBehavior, type BehaviorRun } from "./runBehavior";

let run: BehaviorRun | undefined;
afterEach(async () => {
  await run?.dispose();
  run = undefined;
});

/** Answers NotSupported to what the `match` selects, lets everything else through. */
const refusing = (
  action: string,
  match: Record<string, unknown>,
): Behavior => ({
  api: 1,
  id: "refuse",
  onCall: {
    [action]: {
      mode: "replace",
      match,
      handle: () => ({ error: { code: "NotSupported", description: "no" } }),
    },
  },
});

const isError = (frame: { kind: string }): boolean => frame.kind === "error";

describe("onCall.match: an absent field and connector 0", () => {
  test("a GetConfiguration without a key list is refused, one with a key list is answered", async () => {
    run = await runBehavior({
      version: "1.6",
      behaviors: [
        refusing("GetConfiguration", { key: { $match: { exists: false } } }),
      ],
    });
    expect(isError(await run.call("GetConfiguration", {}))).toBe(true);
    const listed = await run.call("GetConfiguration", {
      key: ["HeartbeatInterval"],
    });
    expect(listed.kind).toBe("result");
  });

  test("an unrestricted GetConfiguration with an empty list is not 'absent'", async () => {
    run = await runBehavior({
      version: "1.6",
      behaviors: [
        refusing("GetConfiguration", { key: { $match: { exists: false } } }),
      ],
    });
    expect((await run.call("GetConfiguration", { key: [] })).kind).toBe(
      "result",
    );
  });

  test("ChangeAvailability for connector 0 only", async () => {
    run = await runBehavior({
      version: "1.6",
      behaviors: [refusing("ChangeAvailability", { connectorId: 0 })],
    });
    expect(
      isError(
        await run.call("ChangeAvailability", {
          connectorId: 0,
          type: "Inoperative",
        }),
      ),
    ).toBe(true);
    expect(
      (
        await run.call("ChangeAvailability", {
          connectorId: 1,
          type: "Inoperative",
        })
      ).kind,
    ).toBe("result");
  });

  test("a matcher with a comparison selects by value", async () => {
    run = await runBehavior({
      version: "1.6",
      behaviors: [
        refusing("ChangeAvailability", { connectorId: { $match: { gte: 1 } } }),
      ],
    });
    expect(
      isError(
        await run.call("ChangeAvailability", {
          connectorId: 2,
          type: "Operative",
        }),
      ),
    ).toBe(true);
    expect(
      (
        await run.call("ChangeAvailability", {
          connectorId: 0,
          type: "Operative",
        })
      ).kind,
    ).toBe("result");
  });

  test("a matcher that cannot be evaluated refuses the behavior when it loads", () => {
    const problem = behaviorShapeProblem(
      refusing("GetConfiguration", { key: { $match: { nope: true } } }),
    );
    expect(problem).toMatch(/onCall\.GetConfiguration\.match: key: .*nope/);
  });
});
