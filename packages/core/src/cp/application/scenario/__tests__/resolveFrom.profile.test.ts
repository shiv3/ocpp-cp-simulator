/** #1166: the `$from` root `profile`. */
import { describe, expect, it, vi } from "vitest";
import { resolveFrom, resolveFromOrMissing } from "../resolveFrom";
import { ScenarioExecutor } from "../ScenarioExecutor";
import { createScenarioExecutorCallbacks } from "../ScenarioRuntime";
import type { ScenarioExecutorCallbacks } from "../ScenarioTypes";
import { ScenarioNodeType } from "../ScenarioTypes";
import { createChargePoint } from "../../../infrastructure/charge-point/createChargePoint";
import { DefaultBootNotification } from "../../../domain/types/OcppTypes";
import { linearScenario, node } from "./scenarioFixtures";

const profile = {
  id_tokens: { valid: "TOKEN-OK", invalid: "TOKEN-REFUSED" },
  connector_id: 1,
};
const scope = (p?: Record<string, unknown>) => ({
  exchange: null,
  state: {},
  ...(p ? { profile: p } : {}),
});

describe("$from root profile (#1166)", () => {
  it("reads own properties of the profile at any depth", () => {
    expect(
      resolveFrom(
        {
          token: { $from: "profile.id_tokens.valid" },
          c: { $from: "profile.connector_id" },
        },
        scope(profile),
        "t",
      ),
    ).toEqual({ token: "TOKEN-OK", c: 1 });
  });

  it("has no access to the prototype chain", () => {
    for (const path of [
      "profile.constructor",
      "profile.toString",
      "profile.__proto__",
      "profile.id_tokens.hasOwnProperty",
    ]) {
      expect(() => resolveFrom({ $from: path }, scope(profile), "t")).toThrow(
        /names nothing in the profile/,
      );
    }
  });

  it("gives a copy: the profile cannot be changed through what a node reads", () => {
    const read = resolveFrom(
      { $from: "profile.id_tokens" },
      scope(profile),
      "t",
    ) as Record<string, string>;
    read.valid = "CHANGED";
    expect(profile.id_tokens.valid).toBe("TOKEN-OK");
  });

  it("without a profile a reference fails with a clear error", () => {
    expect(() =>
      resolveFrom(
        { $from: "profile.id_tokens.valid" },
        scope(),
        "ocppCall(Authorize)",
      ),
    ).toThrow(
      /ocppCall\(Authorize\): \$from "profile\.id_tokens\.valid" needs a profile; this run has none/,
    );
  });

  it("a key the profile lacks is an error, and MISSING in a switch", () => {
    expect(() =>
      resolveFrom({ $from: "profile.nope" }, scope(profile), "t"),
    ).toThrow(/names nothing in the profile/);
    expect(
      typeof resolveFromOrMissing(
        { $from: "profile.nope" },
        scope(profile),
        "t",
      ),
    ).toBe("symbol");
  });

  it("an unknown root still lists profile among the roots", () => {
    expect(() => resolveFrom({ $from: "nope.x" }, scope(profile), "t")).toThrow(
      /"profile\."/,
    );
  });
});

describe("a run's profile (#1166)", () => {
  function sentPayload(withProfile: boolean) {
    const cp = createChargePoint(
      "CP-PROFILE",
      DefaultBootNotification,
      1,
      "ws://127.0.0.1:9/",
      null,
      null,
      null,
      {},
      [],
      "OCPP-1.6J",
      {},
    );
    cp.events.on("error", () => undefined);
    const base = createScenarioExecutorCallbacks({
      chargePoint: cp,
      connector: cp.getConnector(1)!,
      ...(withProfile ? { profile } : {}),
    });
    const onSendOcppCall = vi.fn().mockResolvedValue({
      messageId: "m",
      action: "Authorize",
      kind: "result",
      payload: {},
    });
    const errors: Error[] = [];
    const callbacks: ScenarioExecutorCallbacks = {
      ...base,
      onSendOcppCall,
      onError: (e) => errors.push(e),
    };
    const scenario = linearScenario("profile-read", [
      node("call", ScenarioNodeType.OCPP_CALL, {
        label: "call",
        action: "Authorize",
        payload: { idTag: { $from: "profile.id_tokens.valid" } },
      }),
    ]);
    return {
      run: new ScenarioExecutor(scenario, callbacks).start(),
      onSendOcppCall,
      errors,
    };
  }

  it("reaches a node through the runtime", async () => {
    const { run, onSendOcppCall, errors } = sentPayload(true);
    await run;
    expect(errors).toEqual([]);
    expect(onSendOcppCall.mock.calls[0]![0].payload).toEqual({
      idTag: "TOKEN-OK",
    });
  });

  it("without a profile the node fails the run with the clear error", async () => {
    const { run, onSendOcppCall, errors } = sentPayload(false);
    await run;
    expect(onSendOcppCall).not.toHaveBeenCalled();
    expect(errors[0]!.message).toMatch(/needs a profile; this run has none/);
  });

  it("the runtime keeps a frozen copy, so the caller's object cannot change under a run", () => {
    const cp = createChargePoint(
      "CP-P2",
      DefaultBootNotification,
      1,
      "ws://127.0.0.1:9/",
      null,
      null,
      null,
      {},
      [],
      "OCPP-1.6J",
      {},
    );
    cp.events.on("error", () => undefined);
    const mine = { a: { b: 1 } };
    const callbacks = createScenarioExecutorCallbacks({
      chargePoint: cp,
      connector: cp.getConnector(1)!,
      profile: mine,
    });
    mine.a.b = 2;
    const seen = callbacks.onReadProfile!() as { a: { b: number } };
    expect(seen.a.b).toBe(1);
    expect(Object.isFrozen(seen)).toBe(true);
    expect(Object.isFrozen(seen.a)).toBe(true);
  });
});
