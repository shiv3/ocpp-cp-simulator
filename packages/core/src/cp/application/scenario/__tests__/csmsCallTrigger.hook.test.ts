/**
 * #1166: the `hook` of a `csmsCallTrigger`. A run with a hook runner arms the
 * wait, starts the hook, and counts only calls that arrive after it started.
 */
import { describe, expect, it, vi } from "vitest";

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
          armed:
            cp.events.listenerCount("incomingCallReceived") +
              cp.events.listenerCount("remoteStartReceived") +
              cp.events.listenerCount("remoteStopReceived") >
            0,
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
      // The node that waits, and the milliseconds spent waiting for a
      // transaction id first (none here).
      nodeId: "w",
      waitedMs: 0,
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

  it("waits, within a bound, for the id of a 1.6 transaction whose start is unanswered", async () => {
    const cp = newChargePoint("CP-HOOK-WAIT");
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
    const ready = (limit: number) =>
      createScenarioExecutorCallbacks({
        chargePoint: cp,
        connector,
        scenarioHooks: { transactionIdWaitMs: limit, run: async () => ok },
      }).onHookReady!;

    // No transaction: the hook starts at once.
    connector.transaction = undefined as never;
    expect(ready(500)(new AbortController().signal)).toBeUndefined();
    // A transaction with its id: at once.
    connector.transaction = base as never;
    expect(ready(500)(new AbortController().signal)).toBeUndefined();
    // No wait asked for: at once, with the empty id as before.
    connector.transaction = { ...base, startUnanswered: true } as never;
    expect(ready(0)(new AbortController().signal)).toBeUndefined();

    // The conf arrives while the run waits.
    const waiting = ready(2000)(new AbortController().signal)!;
    setTimeout(() => {
      connector.transaction = { ...base, startUnanswered: false } as never;
    }, 100);
    const waited = await waiting;
    expect(waited).toBeGreaterThanOrEqual(80);
    expect(waited).toBeLessThan(1500);

    // It never arrives: the wait ends at the bound.
    connector.transaction = { ...base, startUnanswered: true } as never;
    const bounded = await ready(150)(new AbortController().signal)!;
    expect(bounded).toBeGreaterThanOrEqual(140);
    expect(bounded).toBeLessThan(1000);

    // The wait is aborted with the node.
    const abort = new AbortController();
    const aborted = ready(5000)(abort.signal)!;
    setTimeout(() => abort.abort(), 50);
    await expect(aborted).rejects.toThrow("withdrawn");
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
    await callbacks.onRunHook!(
      "remote_stop",
      new AbortController().signal,
      "n1",
      0,
    );
    connector.transaction = { ...base, cpTransactionId: "7b0f-uuid" } as never;
    await callbacks.onRunHook!(
      "remote_stop",
      new AbortController().signal,
      "n1",
      0,
    );
    connector.transaction = { ...base, startUnanswered: true } as never;
    await callbacks.onRunHook!(
      "remote_stop",
      new AbortController().signal,
      "n1",
      0,
    );

    expect(seen.map((c) => [c.idToken, c.transactionId])).toEqual([
      ["TOKEN-OK", "4711"],
      ["TOKEN-OK", "7b0f-uuid"],
      ["TOKEN-OK", ""],
    ]);
  });
});

describe("hook on remoteStartTrigger, remoteStopTrigger and reservationTrigger (#1166)", () => {
  const nodes = [
    ["remoteStartTrigger", "remote_start", "remoteStartReceived"],
    ["remoteStopTrigger", "remote_stop", "remoteStopReceived"],
    ["reservationTrigger", "reserve_now", null],
  ] as const;

  it.each(nodes)(
    "%s: no runner means the node waits as today (no hook, no extra log)",
    async (type) => {
      const logs: string[][] = [[], []];
      for (const [i, data] of [{ hook: "x" }, {}].entries()) {
        const cp = newChargePoint("CP-HOOK-TRIG-NONE");
        const definition = scenario(
          [node("w", type, { timeout: 1, ...data })],
          [
            ["start", "w"],
            ["w", "end"],
          ],
        );
        const { done } = run(cp, definition, {
          onError: () => undefined,
          log: (m) => logs[i]!.push(m),
        });
        await done;
      }
      expect(logs[0]).toEqual(logs[1]);
    },
  );

  it("remoteStartTrigger: arms first; a remote start before the wait does not satisfy it", async () => {
    const cp = newChargePoint("CP-HOOK-RS");
    const { hooks, started } = manualRunner(cp);
    // Already happened before the node armed: nobody is listening.
    cp.events.emit("remoteStartReceived", { connectorId: 1, tagId: "OLD" });
    const errors: Error[] = [];
    const { done } = run(
      cp,
      scenario(
        [node("w", "remoteStartTrigger", { hook: "remote_start", timeout: 1 })],
        [
          ["start", "w"],
          ["w", "end"],
        ],
      ),
      { hooks, onError: (e) => errors.push(e) },
    );
    await tick();
    expect(started).toHaveLength(1);
    expect(started[0]!.name).toBe("remote_start");
    expect(started[0]!.armed).toBe(true);
    // The old call did not release it: the node is still parked, then times out.
    await done;
    expect(errors.map((e) => e.message)).toEqual([
      "Timeout waiting for remote start (1s)",
    ]);
    expect(started[0]!.signal.aborted).toBe(true);
  });

  it("remoteStartTrigger: the call the hook causes releases it and the tag is captured as before", async () => {
    const cp = newChargePoint("CP-HOOK-RS2");
    const { hooks, started } = manualRunner(cp);
    const startTx = vi.fn().mockResolvedValue({ started: true });
    const callbacks: ScenarioExecutorCallbacks = {
      ...createScenarioExecutorCallbacks({
        chargePoint: cp,
        connector: cp.getConnector(1)!,
        scenarioHooks: hooks,
      }),
      onStartTransaction: startTx,
    };
    const executor = new ScenarioExecutor(
      scenario(
        [
          node("w", "remoteStartTrigger", { hook: "remote_start" }),
          node("tx", "transaction", { action: "start" }),
        ],
        [
          ["start", "w"],
          ["w", "tx"],
          ["tx", "end"],
        ],
      ),
      callbacks,
    );
    const done = executor.start();
    await tick();
    cp.events.emit("remoteStartReceived", {
      connectorId: 1,
      tagId: "FROM-CSMS",
    });
    await done;
    expect(startTx.mock.calls[0]![0]).toBe("FROM-CSMS");
    expect(started[0]!.signal.aborted).toBe(true); // ended with the run
  });

  it("remoteStopTrigger: hook failure fails the node and unregisters the stop handler", async () => {
    const cp = newChargePoint("CP-HOOK-RSTOP");
    const { hooks, started } = manualRunner(cp);
    const errors: Error[] = [];
    const { done } = run(
      cp,
      scenario(
        [node("w", "remoteStopTrigger", { hook: "remote_stop" })],
        [
          ["start", "w"],
          ["w", "end"],
        ],
      ),
      { hooks, onError: (e) => errors.push(e) },
    );
    await tick();
    started[0]!.finish({ exitCode: 9, timedOut: false, stderrTail: "no" });
    await done;
    expect(errors.map((e) => e.message)).toEqual([
      'remoteStopTrigger: hook "remote_stop" failed with exit code 9: no',
    ]);
    expect(cp.events.listenerCount("remoteStopReceived")).toBe(0);
  });

  it("remoteStopTrigger: stopping the run aborts the hook", async () => {
    const cp = newChargePoint("CP-HOOK-RSTOP2");
    const { hooks, started } = manualRunner(cp);
    const { executor, done } = run(
      cp,
      scenario(
        [node("w", "remoteStopTrigger", { hook: "remote_stop" })],
        [
          ["start", "w"],
          ["w", "end"],
        ],
      ),
      { hooks },
    );
    await tick();
    executor.stop();
    await done;
    expect(started[0]!.signal.aborted).toBe(true);
    expect(cp.events.listenerCount("remoteStopReceived")).toBe(0);
  });

  it("reservationTrigger: a reservation that already stands does not satisfy a hooked wait; without a runner it still does", async () => {
    for (const withRunner of [true, false]) {
      const cp = newChargePoint(`CP-HOOK-RES-${withRunner}`);
      const connector = cp.getConnector(1)!;
      const standing = { reservationId: 5 };
      vi.spyOn(
        cp.reservationManager,
        "getReservationForConnector",
      ).mockReturnValue(standing as never);
      const { hooks, started } = manualRunner(cp);
      const errors: Error[] = [];
      const { done } = run(
        cp,
        scenario(
          [
            node("w", "reservationTrigger", {
              hook: "reserve_now",
              timeout: 1,
            }),
          ],
          [
            ["start", "w"],
            ["w", "end"],
          ],
        ),
        { ...(withRunner ? { hooks } : {}), onError: (e) => errors.push(e) },
      );
      await done;
      expect(connector).toBeDefined();
      if (withRunner) {
        expect(started).toHaveLength(1);
        expect(errors.map((e) => e.message)).toEqual([
          "Timeout waiting for reservation (1s)",
        ]);
      } else {
        expect(errors).toEqual([]);
      }
      vi.restoreAllMocks();
    }
  });

  it("reservationTrigger: a new reservation after the hook started releases it", async () => {
    const cp = newChargePoint("CP-HOOK-RES2");
    const { hooks, started } = manualRunner(cp);
    const standing: { current?: { reservationId: number } } = {};
    vi.spyOn(
      cp.reservationManager,
      "getReservationForConnector",
    ).mockImplementation(() => standing.current as never);
    const errors: Error[] = [];
    const { done } = run(
      cp,
      scenario(
        [node("w", "reservationTrigger", { hook: "reserve_now" })],
        [
          ["start", "w"],
          ["w", "end"],
        ],
      ),
      { hooks, onError: (e) => errors.push(e) },
    );
    await tick();
    expect(started).toHaveLength(1);
    standing.current = { reservationId: 8 };
    cp.getConnector(1)!.events.emit("statusChange", {} as never);
    await done;
    expect(errors).toEqual([]);
    vi.restoreAllMocks();
  });
});
