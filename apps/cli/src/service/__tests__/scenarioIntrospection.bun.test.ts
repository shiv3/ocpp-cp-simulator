import { describe, expect, test } from "bun:test";
import { LastRunStatuses } from "../lastRunStatuses";
import {
  scenarioIntrospection,
  type ScenarioIntrospectionHost,
} from "../scenarioIntrospection";

const def = (name: string, extra: Record<string, unknown> = {}) =>
  ({ id: name, name, ...extra }) as never;

function host(
  over: Partial<{
    scenarios: [string, { definition: unknown; connectorId: number }][];
    executors: [string, { getContext: () => Record<string, unknown> }][];
    runIds: [string, string][];
    last: [string, Record<string, unknown>][];
    results: Record<string, unknown>;
  }> = {},
) {
  const last = new LastRunStatuses();
  for (const [k, v] of over.last ?? []) last.set(k, v as never);
  const h = {
    scenarios: new Map(over.scenarios ?? []),
    executors: new Map(over.executors ?? []),
    runIdByScenario: new Map(over.runIds ?? []),
    lastRunStatusByScenario: last,
    getScenarioRunResult: (sid: string, rid: string) =>
      over.results?.[`${sid}/${rid}`],
  } as unknown as ScenarioIntrospectionHost;
  return scenarioIntrospection(h);
}

describe("installed", () => {
  test("lists id, name, connector and enabled", () => {
    const i = host({
      scenarios: [
        ["a", { definition: def("A"), connectorId: 1 }],
        ["b", { definition: def("B", { enabled: false }), connectorId: 0 }],
      ],
    });
    expect(i.installed()).toEqual([
      { id: "a", name: "A", connectorId: 1, enabled: true },
      { id: "b", name: "B", connectorId: 0, enabled: false },
    ]);
  });

  test("a scenario with enabled undefined or true counts as enabled", () => {
    const i = host({
      scenarios: [
        ["a", { definition: def("A", { enabled: true }), connectorId: 1 }],
      ],
    });
    expect(i.installed()[0].enabled).toBe(true);
  });

  test("no scenarios gives an empty list", () => {
    expect(host().installed()).toEqual([]);
  });
});

describe("activeRuns", () => {
  const exec = (ctx: Record<string, unknown>) => ({ getContext: () => ctx });

  test("a running executor is a run with its step and run id", () => {
    const i = host({
      scenarios: [["a", { definition: def("A"), connectorId: 2 }]],
      executors: [["a", exec({ state: "running", currentNodeId: "n1" })]],
      runIds: [["a", "run-1"]],
    });
    expect(i.activeRuns()).toEqual([
      {
        runId: "run-1",
        scenarioId: "a",
        scenarioName: "A",
        connectorId: 2,
        state: "running",
        stepNodeId: "n1",
      },
    ]);
  });

  test("an idle executor is reported as running", () => {
    const i = host({
      scenarios: [["a", { definition: def("A"), connectorId: 1 }]],
      executors: [["a", exec({ state: "idle" })]],
    });
    expect(i.activeRuns()[0].state).toBe("running");
  });

  test("waiting keeps its state and carries the deadline when there is one", () => {
    const i = host({
      scenarios: [["a", { definition: def("A"), connectorId: 1 }]],
      executors: [["a", exec({ state: "waiting", waitDeadlineAt: 1234 })]],
    });
    const [run] = i.activeRuns();
    expect(run.state).toBe("waiting");
    expect(run.waitDeadlineAt).toBe(1234);
  });

  test("no deadline leaves the key out", () => {
    const i = host({
      scenarios: [["a", { definition: def("A"), connectorId: 1 }]],
      executors: [["a", exec({ state: "paused" })]],
    });
    expect("waitDeadlineAt" in i.activeRuns()[0]).toBe(false);
  });

  test("finished executors are not active", () => {
    const i = host({
      scenarios: [
        ["a", { definition: def("A"), connectorId: 1 }],
        ["b", { definition: def("B"), connectorId: 1 }],
      ],
      executors: [
        ["a", exec({ state: "completed" })],
        ["b", exec({ state: "error" })],
      ],
    });
    expect(i.activeRuns()).toEqual([]);
  });

  test("an executor of a removed scenario still shows, on connector 0 with no name", () => {
    const i = host({ executors: [["gone", exec({ state: "running" })]] });
    const [run] = i.activeRuns();
    expect(run.connectorId).toBe(0);
    expect(run.runId).toBe("");
    expect("scenarioName" in run).toBe(false);
  });
});

describe("lastRun", () => {
  const result = (over: Record<string, unknown>) => ({
    endedAt: "2026-12-24T00:00:00.000Z",
    ...over,
  });
  const lastOf = (
    status: Record<string, unknown>,
    res?: Record<string, unknown>,
  ) =>
    host({
      scenarios: [["a", { definition: def("A"), connectorId: 2 }]],
      last: [["a", status]],
      results: res ? { "a/r1": res } : {},
    }).lastRun();

  test("is null before any run finished", () => {
    expect(host().lastRun()).toBeNull();
  });

  test("is null when the entry was deleted or has no run id", () => {
    const i = host({ last: [["a", { state: "completed" }]] });
    expect(i.lastRun()).toBeNull();
    const deleted = new LastRunStatuses();
    deleted.set("a", { runId: "r1" } as never);
    deleted.delete("a");
    expect(
      scenarioIntrospection({
        scenarios: new Map(),
        executors: new Map(),
        runIdByScenario: new Map(),
        lastRunStatusByScenario: deleted,
        getScenarioRunResult: () => undefined,
      } as never).lastRun(),
    ).toBeNull();
  });

  test("a passing verdict is passed, with the end time as epoch ms", () => {
    const r = lastOf(
      { runId: "r1", state: "completed" },
      result({ verdict: "PASS" }),
    );
    expect(r).toEqual({
      runId: "r1",
      scenarioId: "a",
      connectorId: 2,
      outcome: "passed",
      endedAt: Date.parse("2026-12-24T00:00:00.000Z"),
    });
  });

  test("FAIL is failed, BLOCKED is error, stopped wins over a verdict", () => {
    expect(
      lastOf({ runId: "r1", state: "completed" }, result({ verdict: "FAIL" }))
        ?.outcome,
    ).toBe("failed");
    expect(
      lastOf(
        { runId: "r1", state: "completed" },
        result({ verdict: "BLOCKED" }),
      )?.outcome,
    ).toBe("error");
    expect(
      lastOf(
        { runId: "r1", state: "completed" },
        result({ verdict: "FAIL", stopped: true }),
      )?.outcome,
    ).toBe("stopped");
  });

  test("an error state is error even when the stored verdict says pass", () => {
    expect(
      lastOf({ runId: "r1", state: "error" }, result({ verdict: "PASS" }))
        ?.outcome,
    ).toBe("error");
  });

  test("with no stored result a completed run counts as passed and has no end time", () => {
    const r = lastOf({ runId: "r1", state: "completed" });
    expect(r?.outcome).toBe("passed");
    expect(r && "endedAt" in r).toBe(false);
  });

  test("a scenario that was removed since reports connector 0", () => {
    const i = host({
      last: [["a", { runId: "r1", state: "completed" }]],
    });
    expect(i.lastRun()?.connectorId).toBe(0);
  });
});

describe("definition", () => {
  test("returns the installed definition or undefined", () => {
    const d = def("A");
    const i = host({ scenarios: [["a", { definition: d, connectorId: 1 }]] });
    expect(i.definition("a")).toBe(d);
    expect(i.definition("nope")).toBeUndefined();
  });
});
