import { describe, expect, it, vi } from "vitest";
import { ScenarioExecutor } from "../ScenarioExecutor";
import type { ScenarioNodeData } from "../ScenarioTypes";
import { ScenarioNodeType } from "../ScenarioTypes";
import { linearScenario, node } from "./scenarioFixtures";
import { unresolvedFromPath } from "../nodes/fromPositions";

/** SCN-08: a `$from` where the node does not resolve it fails the run. */

const seed = () =>
  node("seed", ScenarioNodeType.SET_STATE, {
    label: "seed",
    key: "tag",
    value: "TAG-1",
  });

describe("unresolvedFromPath", () => {
  it("names the first field the node does not resolve", () => {
    expect(
      unresolvedFromPath("transaction", {
        action: "start",
        tagId: { $from: "state.tag" },
      }),
    ).toBe("tagId");
    expect(
      unresolvedFromPath("csmsCallTrigger", {
        action: "Reset",
        payload: { type: { $from: "state.t" } },
      }),
    ).toBe("payload.type");
    expect(
      unresolvedFromPath("statusNotification", {
        status: "Faulted",
        info: [{ $from: "state.i" }],
      }),
    ).toBe("info.0");
  });

  it("accepts the documented positions and ordinary objects", () => {
    expect(
      unresolvedFromPath("ocppCall", {
        action: "Authorize",
        payload: { idTag: { $from: "state.tag" } },
      }),
    ).toBeUndefined();
    expect(
      unresolvedFromPath("callResponse", {
        kind: "result",
        payload: { a: { $from: "call.payload.requestId" } },
      }),
    ).toBeUndefined();
    expect(
      unresolvedFromPath("notify", { requestId: { $from: "state.r" } }),
    ).toBeUndefined();
    expect(
      unresolvedFromPath("setState", { key: "k", value: { $from: "state.x" } }),
    ).toBeUndefined();
    expect(
      unresolvedFromPath("switch", {
        value: { $from: "state.x" },
        cases: ["a"],
      }),
    ).toBeUndefined();
    // Another key next to $from: an ordinary object.
    expect(
      unresolvedFromPath("dataTransfer", {
        vendorId: "v",
        data: { $from: "state.x", other: 1 },
      }),
    ).toBeUndefined();
  });
});

describe("a $from the node does not resolve", () => {
  it("fails the run before the step reaches the station", async () => {
    const onStartTransaction = vi.fn(async () => undefined);
    const errors: Error[] = [];
    const executor = new ScenarioExecutor(
      linearScenario("from-tagid", [
        seed(),
        node("tx", ScenarioNodeType.TRANSACTION, {
          label: "start",
          action: "start",
          tagId: { $from: "state.tag" },
        } as unknown as ScenarioNodeData),
      ]),
      { onStartTransaction, onError: (e) => errors.push(e) },
    );
    await executor.start();
    expect(executor.getContext().state).toBe("error");
    expect(onStartTransaction).not.toHaveBeenCalled();
    expect(errors[0]?.message).toBe(
      'transaction: "$from" in tagId is not resolved there; "$from" works in ' +
        "ocppCall and callResponse payload, notify requestId, switch value, " +
        "setState value and loop until",
    );
  });
});
