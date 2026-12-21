/**
 * #1166: the `hook` of a `csmsCallTrigger`. A run with a hook runner arms the
 * wait, starts the hook, and counts only calls that arrive after it started.
 */
import { describe, expect, it } from "vitest";

import { ScenarioExecutor } from "../ScenarioExecutor";
import { createScenarioExecutorCallbacks } from "../ScenarioRuntime";
import type {
  ScenarioHookContext,
  ScenarioHookResult,
  ScenarioHooks,
} from "../ScenarioHooks";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { createChargePoint } from "../../../infrastructure/charge-point/createChargePoint";
import { DefaultBootNotification } from "../../../domain/types/OcppTypes";
import type {
  ScenarioDefinition,
  ScenarioExecutorCallbacks,
  ScenarioNode,
} from "../ScenarioTypes";

function newChargePoint(id: string): ChargePoint {
  const cp = createChargePoint(
    id,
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
  return cp;
}

const node = (id: string, type: string, data: object = {}): ScenarioNode =>
  ({
    id,
    type,
    position: { x: 0, y: 0 },
    data: { label: id, ...data },
  }) as unknown as ScenarioNode;

const wait = (id: string, data: object): ScenarioNode =>
  node(id, "csmsCallTrigger", { action: "Reset", ...data });

const scenario = (
  nodes: ScenarioNode[],
  edges: Array<[string, string]>,
): ScenarioDefinition => ({
  id: "hook-scenario",
  name: "hook-scenario",
  targetType: "connector",
  targetId: 1,
  nodes: [node("start", "start"), ...nodes, node("end", "end")],
  edges: edges.map(([source, target]) => ({
    id: `${source}>${target}`,
    source,
    target,
  })),
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

const single = (data: object) =>
  scenario(
    [wait("w", data)],
    [
      ["start", "w"],
      ["w", "end"],
    ],
  );

type Started = {
  name: string;
  context: ScenarioHookContext;
  signal: AbortSignal;
  /** Was the wait already armed when the hook started? */
  armed: boolean;
  finish: (result: ScenarioHookResult) => void;
  fail: (error: Error) => void;
};

/** A runner whose hooks stay open until the test finishes them. */
function manualRunner(cp: ChargePoint) {
  const started: Started[] = [];
  const hooks: ScenarioHooks = {
    run: (name, context, signal) =>
      new Promise<ScenarioHookResult>((resolve, reject) => {
        started.push({
          name,
          context,
          signal,
          armed: cp.events.listenerCount("incomingCallReceived") > 0,
          finish: resolve,
          fail: reject,
        });
      }),
  };
  return { hooks, started };
}

const ok: ScenarioHookResult = { exitCode: 0, timedOut: false, stderrTail: "" };
const tick = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));

function run(
  cp: ChargePoint,
  definition: ScenarioDefinition,
  options: {
    hooks?: ScenarioHooks;
    onError?: (e: Error) => void;
    log?: (message: string, level?: string) => void;
  } = {},
) {
  const callbacks: ScenarioExecutorCallbacks = {
    ...createScenarioExecutorCallbacks({
      chargePoint: cp,
      connector: cp.getConnector(1)!,
      ...(options.hooks ? { scenarioHooks: options.hooks } : {}),
    }),
    ...(options.onError ? { onError: options.onError } : {}),
    ...(options.log ? { log: options.log as never } : {}),
  };
  const executor = new ScenarioExecutor(definition, callbacks);
  return { executor, done: executor.start() };
}

describe("csmsCallTrigger hook (#1166)", () => {
  it("arms the wait, then starts the hook with the run's context; the call it causes releases the node", async () => {
    const cp = newChargePoint("CP-HOOK-OK");
    const { hooks, started } = manualRunner(cp);
    const next = node("next", "csmsCallTrigger", {
      action: "GetConfiguration",
    });
    const { executor, done } = run(
      cp,
      scenario(
        [wait("w", { hook: "reset_soft" }), next],
        [
          ["start", "w"],
          ["w", "next"],
          ["next", "end"],
        ],
      ),
      { hooks },
    );
    await tick();

    expect(started).toHaveLength(1);
    expect(started[0]!.name).toBe("reset_soft");
    expect(started[0]!.armed).toBe(true);
    expect(started[0]!.context).toEqual({
      cpId: "CP-HOOK-OK",
      connectorId: 1,
      evseId: 1,
      idToken: "",
      transactionId: "",
    });

    // The CSMS reacts to the hook; the REST request is still being answered.
    cp.notifyIncomingCall("Reset", { type: "Soft" });
    await tick();
    // The node went on (the next wait is armed) and the hook, still open, was
    // not killed by the call it caused.
    expect(started).toHaveLength(1);
    expect(started[0]!.signal.aborted).toBe(false);
    started[0]!.finish(ok);
    executor.stop();
    await done;
  });

  it("does not count a call that arrived before the hook started", async () => {
    const cp = newChargePoint("CP-HOOK-EARLY");
    const { hooks, started } = manualRunner(cp);
    const errors: Error[] = [];
    // The CSMS sent Reset on its own, before the node armed its wait.
    cp.notifyIncomingCall("Reset", { type: "Hard" });
    const { done } = run(cp, single({ hook: "reset_soft", timeout: 1 }), {
      hooks,
      onError: (e) => errors.push(e),
    });
    await tick();
    expect(started).toHaveLength(1);
    // The hook exits cleanly but causes no call: the node times out.
    started[0]!.finish(ok);
    await done;
    expect(errors.map((e) => e.message)).toEqual([
      "Timeout waiting for CSMS call Reset (1s)",
    ]);
  });

  it("fails the node with the exit code and a redacted stderr tail when the hook exits non-zero", async () => {
    const cp = newChargePoint("CP-HOOK-FAIL");
    const { hooks, started } = manualRunner(cp);
    const errors: Error[] = [];
    const { done } = run(cp, single({ hook: "remote_start" }), {
      hooks,
      onError: (e) => errors.push(e),
    });
    await tick();
    started[0]!.finish({
      exitCode: 22,
      timedOut: false,
      stderrTail: "curl: (22) HTTP 500\nAuthorization: Bearer abc.def.ghi\n",
    });
    await done;

    expect(errors).toHaveLength(1);
    const message = errors[0]!.message;
    expect(message).toContain('hook "remote_start" failed with exit code 22');
    expect(message).toContain("HTTP 500");
    expect(message).not.toContain("abc.def.ghi");
    // The armed wait was withdrawn with the failed node.
    expect(cp.events.listenerCount("incomingCallReceived")).toBe(0);
  });

  it("fails the node when the hook times out", async () => {
    const cp = newChargePoint("CP-HOOK-TIMEOUT");
    const { hooks, started } = manualRunner(cp);
    const errors: Error[] = [];
    const { done } = run(cp, single({ hook: "reset_hard" }), {
      hooks,
      onError: (e) => errors.push(e),
    });
    await tick();
    started[0]!.finish({ exitCode: null, timedOut: true, stderrTail: "" });
    await done;
    expect(errors.map((e) => e.message)).toEqual([
      'csmsCallTrigger(Reset): hook "reset_hard" timed out',
    ]);
  });

  it("fails the node when the runner rejects (for example an unknown name)", async () => {
    const cp = newChargePoint("CP-HOOK-REJECT");
    const errors: Error[] = [];
    const hooks: ScenarioHooks = {
      run: () => Promise.reject(new Error("no hook named nope")),
    };
    const { done } = run(cp, single({ hook: "nope" }), {
      hooks,
      onError: (e) => errors.push(e),
    });
    await done;
    expect(errors[0]!.message).toContain("no hook named nope");
  });

  it("aborts the hook when the run is stopped during it", async () => {
    const cp = newChargePoint("CP-HOOK-STOP");
    const { hooks, started } = manualRunner(cp);
    const { executor, done } = run(cp, single({ hook: "reset_soft" }), {
      hooks,
    });
    await tick();
    expect(started[0]!.signal.aborted).toBe(false);

    executor.stop();
    await done;
    expect(started[0]!.signal.aborted).toBe(true);
    expect(cp.events.listenerCount("incomingCallReceived")).toBe(0);
  });

  it("aborts the hook when the node's timeout expires first", async () => {
    const cp = newChargePoint("CP-HOOK-NODE-TIMEOUT");
    const { hooks, started } = manualRunner(cp);
    const errors: Error[] = [];
    const { done } = run(cp, single({ hook: "reset_soft", timeout: 1 }), {
      hooks,
      onError: (e) => errors.push(e),
    });
    await done;
    expect(started[0]!.signal.aborted).toBe(true);
    expect(errors[0]!.message).toMatch(/Timeout waiting for CSMS call Reset/);
  });

  it("goes on when the call has already arrived and the hook then fails, and says so in the log", async () => {
    // The CSMS sends the CALL before it answers the REST request that the
    // hook made, so a failing hook after the call does not undo what the node
    // waits for. The failure is logged, not hidden.
    const cp = newChargePoint("CP-HOOK-LATE-FAIL");
    const { hooks, started } = manualRunner(cp);
    const errors: Error[] = [];
    const logs: string[] = [];
    const { done } = run(cp, single({ hook: "reset_soft" }), {
      hooks,
      onError: (e) => errors.push(e),
      log: (m) => logs.push(m),
    });
    await tick();
    cp.notifyIncomingCall("Reset", { type: "Soft" });
    await done;
    started[0]!.finish({ exitCode: 7, timedOut: false, stderrTail: "late" });
    await tick();

    expect(errors).toEqual([]);
    expect(
      logs.some((m) =>
        /Hook "reset_soft" failed with exit code 7: late; the CSMS call had arrived/.test(
          m,
        ),
      ),
    ).toBe(true);
  });

  it("ends a hook that outlived its node when the run ends", async () => {
    const cp = newChargePoint("CP-HOOK-DETACHED");
    const { hooks, started } = manualRunner(cp);
    const callbacks = createScenarioExecutorCallbacks({
      chargePoint: cp,
      connector: cp.getConnector(1)!,
      scenarioHooks: hooks,
    });
    const executor = new ScenarioExecutor(
      single({ hook: "reset_soft" }),
      callbacks,
    );
    const done = executor.start();
    await tick();
    cp.notifyIncomingCall("Reset", {});
    await done;
    // The executor reports the run's end to the runtime.
    expect(started[0]!.signal.aborted).toBe(true);
  });

  it("runs one hook per parallel branch that waits for the same action; one call releases both", async () => {
    const cp = newChargePoint("CP-HOOK-PARALLEL");
    const { hooks, started } = manualRunner(cp);
    const errors: Error[] = [];
    const definition = scenario(
      [
        node("P", "parallel"),
        wait("a", { hook: "reset_soft" }),
        wait("b", { hook: "reset_hard" }),
        node("J", "join"),
      ],
      [
        ["start", "P"],
        ["P", "a"],
        ["P", "b"],
        ["a", "J"],
        ["b", "J"],
        ["J", "end"],
      ],
    );
    const { done } = run(cp, definition, {
      hooks,
      onError: (e) => errors.push(e),
    });
    await tick();
    expect(started.map((s) => s.name).sort()).toEqual([
      "reset_hard",
      "reset_soft",
    ]);
    expect(started.every((s) => s.armed)).toBe(true);

    cp.notifyIncomingCall("Reset", { type: "Soft" });
    await done;
    expect(errors).toEqual([]);
    for (const s of started) s.finish(ok);
  });

  it("a failing hook in one parallel branch fails the run and withdraws both waits", async () => {
    const cp = newChargePoint("CP-HOOK-PARALLEL-FAIL");
    const { hooks, started } = manualRunner(cp);
    const errors: Error[] = [];
    const definition = scenario(
      [
        node("P", "parallel"),
        wait("a", { hook: "reset_soft" }),
        wait("b", { hook: "reset_hard" }),
        node("J", "join"),
      ],
      [
        ["start", "P"],
        ["P", "a"],
        ["P", "b"],
        ["a", "J"],
        ["b", "J"],
        ["J", "end"],
      ],
    );
    const { done } = run(cp, definition, {
      hooks,
      onError: (e) => errors.push(e),
    });
    await tick();
    const failing = started.find((s) => s.name === "reset_hard")!;
    failing.finish({ exitCode: 3, timedOut: false, stderrTail: "" });
    await done;
    await tick();
    expect(errors.map((e) => e.message)).toEqual([
      'csmsCallTrigger(Reset): hook "reset_hard" failed with exit code 3',
    ]);
    expect(cp.events.listenerCount("incomingCallReceived")).toBe(0);
    expect(started.find((s) => s.name === "reset_soft")!.signal.aborted).toBe(
      true,
    );
  });

  it("without a runner the node behaves as without the field: it waits, no error, no extra log line", async () => {
    const logsWith: string[] = [];
    const logsWithout: string[] = [];
    for (const [data, logs] of [
      [{ hook: "reset_soft" }, logsWith],
      [{}, logsWithout],
    ] as const) {
      const cp = newChargePoint("CP-HOOK-NONE");
      const errors: Error[] = [];
      const { done } = run(cp, single(data), {
        onError: (e) => errors.push(e),
        log: (m) => logs.push(m),
      });
      await tick();
      cp.notifyIncomingCall("Reset", {});
      await done;
      expect(errors).toEqual([]);
    }
    expect(logsWith).toEqual(logsWithout);
    expect(logsWith.length).toBeGreaterThan(0);
  });

  it("reads the transaction id in the form the CSMS knows", async () => {
    const cp = newChargePoint("CP-HOOK-CTX");
    const connector = cp.getConnector(1)!;
    const base = {
      id: 4711,
      connectorId: 1,
      tagId: "TOKEN-OK",
      meterStart: 0,
      meterStop: null,
      startTime: new Date(),
      stopTime: null,
      meterSent: false,
    };
    connector.transaction = base as never;
    const seen: ScenarioHookContext[] = [];
    const callbacks = createScenarioExecutorCallbacks({
      chargePoint: cp,
      connector,
      scenarioHooks: {
        run: async (_name, context) => {
          seen.push(context);
          return ok;
        },
      },
    });
    await callbacks.onRunHook!("remote_stop", new AbortController().signal);
    connector.transaction = { ...base, cpTransactionId: "7b0f-uuid" } as never;
    await callbacks.onRunHook!("remote_stop", new AbortController().signal);
    connector.transaction = { ...base, startUnanswered: true } as never;
    await callbacks.onRunHook!("remote_stop", new AbortController().signal);

    expect(seen.map((c) => [c.idToken, c.transactionId])).toEqual([
      ["TOKEN-OK", "4711"],
      ["TOKEN-OK", "7b0f-uuid"],
      ["TOKEN-OK", ""],
    ]);
  });
});
