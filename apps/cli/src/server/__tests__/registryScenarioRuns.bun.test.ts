import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { RegistryScenarioRuns } from "../registryScenarioRuns";

const dir = mkdtempSync(path.join(tmpdir(), "scenario-runs-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const scenario = {
  id: "s1",
  name: "S",
  targetType: "connector",
  nodes: [
    {
      id: "start",
      type: "start",
      position: { x: 0, y: 0 },
      data: { label: "S" },
    },
    { id: "end", type: "end", position: { x: 0, y: 1 }, data: { label: "E" } },
  ],
  edges: [{ id: "e", source: "start", target: "end" }],
};

function file(name: string, content: unknown): string {
  const p = path.join(dir, name);
  writeFileSync(
    p,
    typeof content === "string" ? content : JSON.stringify(content),
  );
  return p;
}

function setup(over: { running?: boolean; loadId?: string } = {}) {
  const calls: unknown[][] = [];
  const service = {
    isScenarioRunning: (id: string) => (
      calls.push(["isRunning", id]),
      over.running ?? false
    ),
    loadScenario: (...a: unknown[]) => (
      calls.push(["load", ...a]),
      over.loadId ?? "s1"
    ),
    loadScenarioTemplate: (...a: unknown[]) => (
      calls.push(["loadTemplate", ...a]),
      over.loadId ?? "tpl-1"
    ),
    runScenario: (...a: unknown[]) => void calls.push(["run", ...a]),
  };
  const runs = new RegistryScenarioRuns(() => service as never);
  return { runs, calls };
}

describe("runScenarioFile", () => {
  test("loads without auto start, then runs on connector 1 by default", async () => {
    const { runs, calls } = setup();
    const out = await runs.runScenarioFile("CP1", file("a.json", scenario));
    expect(out).toEqual({ scenarioId: "s1" });
    expect(calls).toEqual([
      ["isRunning", "s1"],
      ["load", 1, scenario, { autoStart: false }],
      ["run", 1, "s1"],
    ]);
  });

  test("refuses a definition that cannot run before it replaces the installed one", async () => {
    const { runs, calls } = setup();
    const broken = { ...scenario, nodes: [], edges: [] };
    await expect(
      runs.runScenarioFile("CP1", file("broken.json", broken)),
    ).rejects.toThrow(/"s1" cannot run: missingStart/);
    expect(calls).toEqual([["isRunning", "s1"]]);
  });

  test("uses the connector asked for", async () => {
    const { runs, calls } = setup();
    await runs.runScenarioFile("CP1", file("b.json", scenario), {
      connectorId: 3,
    });
    expect(calls.find((c) => c[0] === "run")).toEqual(["run", 3, "s1"]);
  });

  test("a strict option, true or false, is passed to the run", async () => {
    for (const strict of [true, false]) {
      const { runs, calls } = setup();
      await runs.runScenarioFile("CP1", file("c.json", scenario), { strict });
      expect(calls.find((c) => c[0] === "run")).toEqual([
        "run",
        1,
        "s1",
        { strict },
      ]);
    }
  });

  test("hands the exact source text to the watch hook", async () => {
    const { runs } = setup();
    const text = JSON.stringify(scenario, null, 2);
    let seen = "";
    await runs.runScenarioFile("CP1", file("d.json", text), {
      onSourceText: (t) => {
        seen = t;
      },
    });
    expect(seen).toBe(text);
  });

  test("a file that is not a scenario is refused with its path, and nothing is loaded", async () => {
    const { runs, calls } = setup();
    const p = file("e.json", { hello: "world" });
    await expect(runs.runScenarioFile("CP1", p)).rejects.toThrow(
      `file does not contain a scenario definition: ${p}`,
    );
    expect(calls).toEqual([]);
  });

  test("a scenario already running is refused before anything is installed", async () => {
    const { runs, calls } = setup({ running: true });
    await expect(
      runs.runScenarioFile("CP1", file("f.json", scenario)),
    ).rejects.toThrow("Scenario s1 is already running");
    expect(calls.some((c) => c[0] === "load")).toBe(false);
    expect(calls.some((c) => c[0] === "run")).toBe(false);
  });

  test("invalid JSON and a missing file reject", async () => {
    const { runs } = setup();
    await expect(
      runs.runScenarioFile("CP1", file("g.json", "{ nope")),
    ).rejects.toThrow();
    await expect(
      runs.runScenarioFile("CP1", path.join(dir, "missing.json")),
    ).rejects.toThrow(/ENOENT|no such file/i);
  });

  test("the id of the loaded scenario is what runs and is returned", async () => {
    const { runs, calls } = setup({ loadId: "renamed" });
    const out = await runs.runScenarioFile("CP1", file("h.json", scenario));
    expect(out).toEqual({ scenarioId: "renamed" });
    expect(calls.find((c) => c[0] === "run")).toEqual(["run", 1, "renamed"]);
  });

  test("an unknown charge point id fails through the lookup", async () => {
    const runs = new RegistryScenarioRuns(() => {
      throw new Error("no charge point CP9");
    });
    await expect(
      runs.runScenarioFile("CP9", file("i.json", scenario)),
    ).rejects.toThrow("no charge point CP9");
  });
});

describe("runScenarioTemplate", () => {
  test("loads the template without auto start and runs it on connector 1", async () => {
    const { runs, calls } = setup();
    const out = await runs.runScenarioTemplate("CP1", "tpl");
    expect(out).toEqual({ scenarioId: "tpl-1" });
    expect(calls).toEqual([
      ["loadTemplate", "tpl", 1, undefined, { autoStart: false }],
      ["run", 1, "tpl-1"],
    ]);
  });

  test("once loads the instance disabled", async () => {
    const { runs, calls } = setup();
    await runs.runScenarioTemplate("CP1", "tpl", { once: true });
    expect(calls[0]).toEqual([
      "loadTemplate",
      "tpl",
      1,
      undefined,
      { autoStart: false, enabled: false },
    ]);
  });

  test("once false does not disable", async () => {
    const { runs, calls } = setup();
    await runs.runScenarioTemplate("CP1", "tpl", { once: false });
    expect((calls[0][4] as Record<string, unknown>).enabled).toBeUndefined();
  });

  test("a max duration, 0 included, is passed on", async () => {
    for (const maxDurationSeconds of [0, 30]) {
      const { runs, calls } = setup();
      await runs.runScenarioTemplate("CP1", "tpl", { maxDurationSeconds });
      expect((calls[0][4] as Record<string, unknown>).maxDurationSeconds).toBe(
        maxDurationSeconds,
      );
    }
  });

  test("EV settings and connector are passed to the load", async () => {
    const { runs, calls } = setup();
    await runs.runScenarioTemplate("CP1", "tpl", {
      connectorId: 2,
      evSettings: { a: 1 } as never,
    });
    expect(calls[0].slice(0, 4)).toEqual(["loadTemplate", "tpl", 2, { a: 1 }]);
  });

  test("strict is passed to the run only when given", async () => {
    const a = setup();
    await a.runs.runScenarioTemplate("CP1", "tpl");
    expect(a.calls.at(-1)).toEqual(["run", 1, "tpl-1"]);
    const b = setup();
    await b.runs.runScenarioTemplate("CP1", "tpl", { strict: false });
    expect(b.calls.at(-1)).toEqual(["run", 1, "tpl-1", { strict: false }]);
  });
});
