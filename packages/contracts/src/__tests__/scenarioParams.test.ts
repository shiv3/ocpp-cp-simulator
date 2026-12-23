import { describe, expect, it } from "vitest";
import { METHODS } from "../methods";

type Name = keyof typeof METHODS;

const accepts = (method: Name, params: unknown): boolean =>
  METHODS[method].params.safeParse(params).success;

const scenario = {
  id: "s1",
  name: "S",
  targetType: "connector",
  nodes: [],
  edges: [],
};

describe("scenario commands that name a run", () => {
  const named: Name[] = [
    "run_scenario",
    "scenario_status",
    "get_scenario",
    "stop_scenario",
    "scenario_reset",
    "step_scenario",
    "retry_scenario_wait",
    "continue_scenario_wait",
    "remove_scenario",
    "scenario_report",
    "run_scenario_file",
  ];
  it.each(named)("%s needs a connector and a non-empty scenario id", (m) => {
    const key = m === "run_scenario_file" ? "file" : "scenarioId";
    expect(accepts(m, { connector: 1, [key]: "x" })).toBe(true);
    expect(accepts(m, { connector: 1, [key]: "" })).toBe(false);
    expect(accepts(m, { connector: 1 })).toBe(false);
    expect(accepts(m, { [key]: "x" })).toBe(false);
    expect(accepts(m, { connector: 0, [key]: "x" })).toBe(false);
  });
});

describe("connector-only scenario commands", () => {
  it.each(["list_scenarios", "stop_all_scenarios"] as const)("%s", (m) => {
    expect(accepts(m, { connector: 2 })).toBe(true);
    expect(accepts(m, {})).toBe(false);
    expect(accepts(m, { connector: 0 })).toBe(false);
  });
  it("list_scenario_templates takes nothing", () => {
    expect(accepts("list_scenario_templates", {})).toBe(true);
  });
});

describe("load_scenario", () => {
  it("needs a file or a scenario", () => {
    expect(accepts("load_scenario", { connector: 1 })).toBe(false);
    const r = METHODS.load_scenario.params.safeParse({ connector: 1 });
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(r.error.issues[0].message).toBe(
        "load_scenario needs a file or a scenario",
      );
    }
  });
  it("a file alone is enough, even an empty path (the loader reports it)", () => {
    expect(accepts("load_scenario", { connector: 1, file: "a.json" })).toBe(
      true,
    );
  });
  it("a scenario alone is enough when it is loadable", () => {
    expect(accepts("load_scenario", { connector: 1, scenario })).toBe(true);
  });
  it("a scenario with no id is refused, not stored under undefined", () => {
    const noId: Record<string, unknown> = { ...scenario };
    delete noId.id;
    expect(accepts("load_scenario", { connector: 1, scenario: noId })).toBe(
      false,
    );
  });
  it("a scenario with a wrong target type or non-array nodes is refused", () => {
    expect(
      accepts("load_scenario", {
        connector: 1,
        scenario: { ...scenario, targetType: "x" },
      }),
    ).toBe(false);
    expect(
      accepts("load_scenario", {
        connector: 1,
        scenario: { ...scenario, nodes: {} },
      }),
    ).toBe(false);
  });
  it("keeps editor-only fields of a scenario", () => {
    const r = METHODS.load_scenario.params.safeParse({
      connector: 1,
      scenario: { ...scenario, viewport: { x: 1 } },
    });
    expect(r.success).toBe(true);
    if (r.success) {
      expect((r.data.scenario as Record<string, unknown>).viewport).toEqual({
        x: 1,
      });
    }
  });
});

describe("run_scenario and run_scenario_template options", () => {
  it("run_scenario takes strict and awaitArmed booleans", () => {
    expect(
      accepts("run_scenario", {
        connector: 1,
        scenarioId: "s",
        strict: true,
        awaitArmed: false,
      }),
    ).toBe(true);
    expect(
      accepts("run_scenario", {
        connector: 1,
        scenarioId: "s",
        awaitArmed: "yes",
      }),
    ).toBe(false);
  });
  it("run_scenario_template bounds maxDurationSeconds to 0..86400", () => {
    const base = { connector: 1, templateId: "t" };
    expect(
      accepts("run_scenario_template", { ...base, maxDurationSeconds: 0 }),
    ).toBe(true);
    expect(
      accepts("run_scenario_template", { ...base, maxDurationSeconds: 86_400 }),
    ).toBe(true);
    expect(
      accepts("run_scenario_template", { ...base, maxDurationSeconds: 86_401 }),
    ).toBe(false);
    expect(
      accepts("run_scenario_template", { ...base, maxDurationSeconds: -1 }),
    ).toBe(false);
  });
  it("run_scenario_template needs a template id", () => {
    expect(
      accepts("run_scenario_template", { connector: 1, templateId: "" }),
    ).toBe(false);
    expect(
      accepts("run_scenario_template", {
        connector: 1,
        templateId: "t",
        once: true,
      }),
    ).toBe(true);
  });
  it("load_scenario_template needs a template id and takes EV settings", () => {
    expect(
      accepts("load_scenario_template", { connector: 1, templateId: "t" }),
    ).toBe(true);
    expect(
      accepts("load_scenario_template", {
        connector: 1,
        templateId: "t",
        evSettings: { a: 1 },
      }),
    ).toBe(true);
    expect(accepts("load_scenario_template", { connector: 1 })).toBe(false);
  });
});

describe("scenario_report format", () => {
  it("is json or junit", () => {
    const base = { connector: 1, scenarioId: "s" };
    expect(accepts("scenario_report", { ...base, format: "junit" })).toBe(true);
    expect(accepts("scenario_report", { ...base, format: "json" })).toBe(true);
    expect(accepts("scenario_report", { ...base, format: "html" })).toBe(false);
    expect(accepts("scenario_report", { ...base, runId: "" })).toBe(false);
  });
});

describe("extend_scenario_wait", () => {
  it("seconds are a whole number from 1 to 3600", () => {
    const base = { connector: 1, scenarioId: "s" };
    expect(accepts("extend_scenario_wait", { ...base, seconds: 1 })).toBe(true);
    expect(accepts("extend_scenario_wait", { ...base, seconds: 3600 })).toBe(
      true,
    );
    expect(accepts("extend_scenario_wait", { ...base, seconds: 0 })).toBe(
      false,
    );
    expect(accepts("extend_scenario_wait", { ...base, seconds: 3601 })).toBe(
      false,
    );
    expect(accepts("extend_scenario_wait", { ...base, seconds: 1.5 })).toBe(
      false,
    );
    expect(accepts("extend_scenario_wait", base)).toBe(false);
  });
});

describe("step_scenario", () => {
  it("force is an optional boolean", () => {
    const base = { connector: 1, scenarioId: "s" };
    expect(accepts("step_scenario", base)).toBe(true);
    expect(accepts("step_scenario", { ...base, force: true })).toBe(true);
    expect(accepts("step_scenario", { ...base, force: 1 })).toBe(false);
  });
});
