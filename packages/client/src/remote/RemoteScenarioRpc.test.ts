import { describe, expect, it, vi } from "vitest";
import {
  RemoteScenarioRpc,
  type RemoteScenarioRpcHost,
} from "./RemoteScenarioRpc";

function setup(answer?: unknown) {
  const rpc = vi.fn(async (..._a: unknown[]) => answer);
  const runCpRpc = vi.fn(async (..._a: unknown[]) => answer);
  const host = {
    rpc,
    runCpRpc,
    setBounded: vi.fn((m: Map<unknown, unknown>, k: unknown, v: unknown) => {
      m.set(k, v);
    }),
    activeScenarioStatus: new Map(),
  } as unknown as RemoteScenarioRpcHost;
  return { api: new RemoteScenarioRpc(host), rpc, runCpRpc, host };
}

type Api = RemoteScenarioRpc;

describe("commands on a connector's scenario", () => {
  it.each([
    [
      "runScenario",
      (a: Api) => a.runScenario("CP", 2, "s"),
      "run_scenario",
      { connector: 2, scenarioId: "s" },
    ],
    [
      "stopScenario",
      (a: Api) => a.stopScenario("CP", 2, "s"),
      "stop_scenario",
      { connector: 2, scenarioId: "s" },
    ],
    [
      "resetScenario",
      (a: Api) => a.resetScenario("CP", 2, "s"),
      "scenario_reset",
      { connector: 2, scenarioId: "s" },
    ],
    [
      "retryScenarioWait",
      (a: Api) => a.retryScenarioWait("CP", 2, "s"),
      "retry_scenario_wait",
      { connector: 2, scenarioId: "s" },
    ],
    [
      "continueScenarioWait",
      (a: Api) => a.continueScenarioWait("CP", 2, "s"),
      "continue_scenario_wait",
      { connector: 2, scenarioId: "s" },
    ],
    [
      "removeScenario",
      (a: Api) => a.removeScenario("CP", 2, "s"),
      "remove_scenario",
      { connector: 2, scenarioId: "s" },
    ],
    [
      "stopAllScenarios",
      (a: Api) => a.stopAllScenarios("CP", 2),
      "stop_all_scenarios",
      { connector: 2 },
    ],
    [
      "extendScenarioWait",
      (a: Api) => a.extendScenarioWait("CP", 2, "s", 30),
      "extend_scenario_wait",
      { connector: 2, scenarioId: "s", seconds: 30 },
    ],
    [
      "stepScenario default",
      (a: Api) => a.stepScenario("CP", 2, "s"),
      "step_scenario",
      { connector: 2, scenarioId: "s", force: false },
    ],
    [
      "stepScenario forced",
      (a: Api) => a.stepScenario("CP", 2, "s", true),
      "step_scenario",
      { connector: 2, scenarioId: "s", force: true },
    ],
    [
      "listScenarios",
      (a: Api) => a.listScenarios("CP", 2),
      "list_scenarios",
      { connector: 2 },
    ],
    [
      "getScenario",
      (a: Api) => a.getScenario("CP", 2, "s"),
      "get_scenario",
      { connector: 2, scenarioId: "s" },
    ],
  ])("%s", async (_n, call, method, params) => {
    const { api, runCpRpc, rpc } = setup();
    await call(api);
    expect(runCpRpc).toHaveBeenCalledWith("CP", method, params);
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("empty answers", () => {
  it("lists become empty arrays and lookups null", async () => {
    const { api } = setup(undefined);
    expect(await api.listScenarios("CP", 1)).toEqual([]);
    expect(await api.getScenario("CP", 1, "s")).toBeNull();
    expect(await api.getScenarioReport("CP", 1, "s")).toBeNull();
    expect(await api.getScenarioStatus("CP", 1, "s")).toBeNull();
    expect(await api.getScenarioTemplates()).toEqual([]);
    expect(await api.listScenarioDefinitions("CP", null)).toEqual([]);
  });
  it("loads and runs answer an empty scenario id", async () => {
    const { api } = setup(undefined);
    expect(await api.loadScenario("CP", 1, { id: "x" } as never)).toEqual({
      scenarioId: "",
    });
    expect(await api.loadScenarioTemplate("CP", "t", 1)).toEqual({
      scenarioId: "",
    });
    expect(await api.runScenarioFile("CP", "f.json")).toEqual({
      scenarioId: "",
    });
    expect(await api.runScenarioTemplate("CP", "t")).toEqual({
      scenarioId: "",
    });
  });
  it("a given answer is returned", async () => {
    const { api } = setup({ scenarioId: "abc" });
    expect(await api.runScenarioTemplate("CP", "t")).toEqual({
      scenarioId: "abc",
    });
  });
});

describe("loading", () => {
  it("loadScenarioTemplate adds EV settings only when given", async () => {
    const a = setup();
    await a.api.loadScenarioTemplate("CP", "t", 2);
    expect(a.runCpRpc).toHaveBeenCalledWith("CP", "load_scenario_template", {
      templateId: "t",
      connector: 2,
    });
    const b = setup();
    await b.api.loadScenarioTemplate("CP", "t", 2, { initialSoc: 20 } as never);
    expect(b.runCpRpc).toHaveBeenCalledWith("CP", "load_scenario_template", {
      templateId: "t",
      connector: 2,
      evSettings: { initialSoc: 20 },
    });
  });

  it("loadScenario passes the definition as scenario", async () => {
    const { api, runCpRpc } = setup();
    const definition = { id: "s", name: "S" } as never;
    await api.loadScenario("CP", 3, definition);
    expect(runCpRpc).toHaveBeenCalledWith("CP", "load_scenario", {
      connector: 3,
      scenario: definition,
    });
  });
});

describe("runScenarioFile and runScenarioTemplate", () => {
  it("default to connector 1", async () => {
    const f = setup();
    await f.api.runScenarioFile("CP", "a.json");
    expect(f.runCpRpc).toHaveBeenCalledWith("CP", "run_scenario_file", {
      connector: 1,
      file: "a.json",
    });
    const t = setup();
    await t.api.runScenarioTemplate("CP", "tpl");
    expect(t.runCpRpc).toHaveBeenCalledWith("CP", "run_scenario_template", {
      connector: 1,
      templateId: "tpl",
    });
  });

  it("use the given connector", async () => {
    const f = setup();
    await f.api.runScenarioFile("CP", "a.json", { connectorId: 4 });
    expect(
      (f.runCpRpc.mock.calls[0][2] as { connector: number }).connector,
    ).toBe(4);
  });

  it("template run options are sent only when set, false and 0 included", async () => {
    const { api, runCpRpc } = setup();
    await api.runScenarioTemplate("CP", "tpl", {
      connectorId: 2,
      strict: false,
      once: false,
      maxDurationSeconds: 0,
      evSettings: { a: 1 } as never,
    });
    expect(runCpRpc).toHaveBeenCalledWith("CP", "run_scenario_template", {
      connector: 2,
      templateId: "tpl",
      evSettings: { a: 1 },
      strict: false,
      once: false,
      maxDurationSeconds: 0,
    });
  });
});

describe("status and report", () => {
  it("getScenarioStatus remembers the request for the reconnect refetch", async () => {
    const { api, host } = setup({ state: "running" });
    expect(await api.getScenarioStatus("CP", 2, "s")).toEqual({
      state: "running",
    });
    expect([...host.activeScenarioStatus.values()]).toEqual([
      { cpId: "CP", connector: 2, scenarioId: "s" },
    ]);
  });

  it("asking twice for the same scenario keeps one entry; another scenario adds one", async () => {
    const { api, host } = setup();
    await api.getScenarioStatus("CP", 2, "s");
    await api.getScenarioStatus("CP", 2, "s");
    expect(host.activeScenarioStatus.size).toBe(1);
    await api.getScenarioStatus("CP", 2, "other");
    await api.getScenarioStatus("CP", 3, "s");
    expect(host.activeScenarioStatus.size).toBe(3);
  });

  it("getScenarioReport sends runId only when given", async () => {
    const a = setup();
    await a.api.getScenarioReport("CP", 1, "s");
    expect(a.runCpRpc).toHaveBeenCalledWith("CP", "scenario_report", {
      connector: 1,
      scenarioId: "s",
    });
    const b = setup();
    await b.api.getScenarioReport("CP", 1, "s", "run-7");
    expect(b.runCpRpc).toHaveBeenCalledWith("CP", "scenario_report", {
      connector: 1,
      scenarioId: "s",
      runId: "run-7",
    });
  });
});

describe("definitions", () => {
  const def = { id: "d", name: "D" } as never;

  it("list passes the connector id, null for the charge point", async () => {
    const { api, rpc } = setup([def]);
    expect(await api.listScenarioDefinitions("CP", null)).toEqual([def]);
    expect(rpc).toHaveBeenCalledWith("scenario.definitions.list", {
      cpId: "CP",
      connectorId: null,
    });
  });

  it("save returns the saved definition, or the given one when the answer is empty", async () => {
    const saved = setup({ id: "d", name: "Saved" });
    expect(await saved.api.saveScenarioDefinition("CP", 1, def)).toEqual({
      id: "d",
      name: "Saved",
    });
    expect(saved.rpc).toHaveBeenCalledWith("scenario.definitions.save", {
      cpId: "CP",
      connectorId: 1,
      definition: def,
    });
    const empty = setup(undefined);
    expect(await empty.api.saveScenarioDefinition("CP", 1, def)).toBe(def);
  });

  it("replace returns the answer, or a copy of the given list when empty", async () => {
    const list = [def] as never;
    const full = setup([{ id: "x" }]);
    expect(
      await full.api.replaceConnectorScenarioDefinitions("CP", 1, list),
    ).toEqual([{ id: "x" }]);
    const empty = setup(undefined);
    const out = await empty.api.replaceConnectorScenarioDefinitions(
      "CP",
      null,
      list,
    );
    expect(out).toEqual(list);
    expect(out).not.toBe(list);
  });

  it("delete names the definition", async () => {
    const { api, rpc } = setup();
    await api.deleteScenarioDefinition("CP", 2, "d");
    expect(rpc).toHaveBeenCalledWith("scenario.definitions.delete", {
      cpId: "CP",
      connectorId: 2,
      definitionId: "d",
    });
  });

  it("templates are listed with an empty param object", async () => {
    const { api, rpc } = setup([{ id: "t" }]);
    expect(await api.getScenarioTemplates()).toEqual([{ id: "t" }]);
    expect(rpc).toHaveBeenCalledWith("scenario.templates", {});
  });
});
