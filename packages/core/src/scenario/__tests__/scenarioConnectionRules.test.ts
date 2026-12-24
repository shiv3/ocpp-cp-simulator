import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ScenarioNodeType } from "../../cp/application/scenario/ScenarioTypes";
import { scenarioTemplates } from "../../utils/scenarioTemplates";
import {
  CONNECTION_RULES,
  connectionRule,
  type ConnectionRule,
  type ConnectionRuleTable,
} from "../scenarioConnectionRules";
import { validateScenarioGraph } from "../scenarioGraphValidator";
import { node, edge, codes } from "./scenarioConnectionRulesKit";

// Compile-time guard: the table must name every node type. If a new
// ScenarioNodeType is added without a rule, `tsc -b` fails on
// CONNECTION_RULES itself; this checks the table type keeps demanding it.
// @ts-expect-error a table that leaves node types out does not compile
const _partial: ConnectionRuleTable = {
  [ScenarioNodeType.START]: { out: "parallel", call: () => "none" },
};
type MissingRules = Exclude<ScenarioNodeType, keyof typeof CONNECTION_RULES>;
const _noneMissing: [MissingRules] extends [never] ? true : false = true;
// @ts-expect-error out is a closed set, not a number
const _badOut: ConnectionRule = { out: 1, call: () => "none" };

describe("connectionRule", () => {
  it("has a rule for every node type at run time too", () => {
    for (const type of Object.values(ScenarioNodeType)) {
      expect(CONNECTION_RULES[type], type).toBeDefined();
    }
    expect(_noneMissing).toBe(true);
  });

  it("START fans out, END ends the branch, the rest leave by their first edge", () => {
    expect(connectionRule("start").out).toBe("parallel");
    expect(connectionRule("end").out).toBe("none");
    expect(connectionRule("delay").out).toBe("next");
    expect(connectionRule("remoteStartTrigger").out).toBe("next");
    expect(connectionRule("not-a-type").out).toBe("next");
    expect(connectionRule("constructor").out).toBe("next");
    expect(connectionRule(undefined).out).toBe("next");
  });

  it("derives the CALL effect from the node data", () => {
    const trigger = connectionRule("csmsCallTrigger");
    expect(trigger.call({ behavior: "replace" })).toBe("takesOver");
    expect(trigger.call({ behavior: "observe" })).toBe("none");
    expect(trigger.call(undefined)).toBe("none");
    expect(connectionRule("callResponse").call(undefined)).toBe("answers");
    const call = connectionRule("ocppCall");
    expect(call.call({ payload: { id: { $from: "call.messageId" } } })).toBe(
      "reads",
    );
    expect(call.call({ payload: { id: { $from: "x", other: 1 } } })).toBe(
      "none",
    );
    expect(connectionRule("delay").call(undefined)).toBe("none");
  });
});

describe("validateScenarioGraph", () => {
  it("accepts a chain, a fan-out from START, a loop and a join", () => {
    const nodes = [node("s", "start"), node("a"), node("b"), node("e", "end")];
    expect(
      codes({ nodes, edges: [edge("s", "a"), edge("a", "b"), edge("b", "e")] }),
    ).toEqual([]);
    expect(
      codes({ nodes, edges: [edge("s", "a"), edge("s", "b"), edge("a", "e")] }),
    ).toEqual([]);
    expect(
      codes({ nodes, edges: [edge("s", "a"), edge("a", "b"), edge("b", "a")] }),
    ).toEqual([]);
    expect(
      codes({ nodes, edges: [edge("s", "a"), edge("s", "b"), edge("a", "b")] }),
    ).toEqual([]);
  });

  it("flags a fork anywhere but START: only the first edge runs", () => {
    const issues = validateScenarioGraph({
      nodes: [node("s", "start"), node("a"), node("b"), node("c")],
      edges: [edge("s", "a"), edge("a", "b"), edge("a", "c")],
    });
    expect(issues).toEqual([
      { code: "extraOutgoing", nodeId: "a", severity: "warning" },
    ]);
  });

  it("flags a missing START as an error, and extra STARTs", () => {
    expect(validateScenarioGraph({ nodes: [node("a")], edges: [] })).toEqual([
      { code: "missingStart", severity: "error" },
    ]);
    expect(
      codes({
        nodes: [node("s1", "start"), node("s2", "start")],
        edges: [],
      }),
    ).toEqual(["multipleStart"]);
  });

  // The executor starts from the origin only; another START runs as a step,
  // first edge only, and only when an edge reaches it (ScenarioExecutor
  // permissive test "ignores a second START").
  it("starts nothing from a second START", () => {
    expect(
      validateScenarioGraph({
        nodes: [node("s1", "start"), node("a"), node("s2", "start"), node("b")],
        edges: [edge("s1", "a"), edge("s2", "b")],
      }),
    ).toEqual([
      { code: "multipleStart", nodeId: "s2", severity: "warning" },
      { code: "unreachable", nodeId: "b", severity: "warning" },
    ]);
    // Reached by an edge, it runs as a step: on along its first edge only.
    expect(
      validateScenarioGraph({
        nodes: [node("s1", "start"), node("s2", "start"), node("a"), node("b")],
        edges: [edge("s1", "s2"), edge("s2", "a"), edge("s2", "b")],
      }),
    ).toEqual([
      { code: "multipleStart", nodeId: "s2", severity: "warning" },
      { code: "extraOutgoing", nodeId: "s2", severity: "warning" },
    ]);
    // Its edges hand the branch no fresh CALL slot.
    expect(
      codes({
        nodes: [
          node("s1", "start"),
          node("t", "csmsCallTrigger", {
            action: "Reset",
            behavior: "replace",
          }),
          node("s2", "start"),
          node("r", "callResponse", { kind: "result" }),
        ],
        edges: [edge("s1", "t"), edge("t", "s2"), edge("s2", "r")],
      }),
    ).toEqual(["multipleStart"]);
  });

  it("flags edges into a fanning START, out of END and to missing nodes", () => {
    const nodes = [node("s", "start"), node("a"), node("e", "end")];
    // Re-entering a single-branch START is just a loop.
    expect(codes({ nodes, edges: [edge("s", "a"), edge("a", "s")] })).toEqual(
      [],
    );
    expect(
      codes({
        nodes,
        edges: [edge("s", "a"), edge("s", "e"), edge("a", "s")],
      }),
    ).toEqual(["edgeIntoStart"]);
    expect(codes({ nodes, edges: [edge("s", "a"), edge("e", "a")] })).toEqual([
      "edgeOutOfEnd",
    ]);
    expect(
      codes({ nodes, edges: [edge("s", "a"), edge("a", "gone")] }),
    ).toEqual(["danglingEdge"]);
  });

  it("flags a node no path from START reaches, but not a lone END", () => {
    expect(
      codes({
        nodes: [
          node("s", "start"),
          node("a"),
          node("orphan"),
          node("e", "end"),
        ],
        edges: [edge("s", "a")],
      }),
    ).toEqual(["unreachable"]);
  });

  it("treats a node labelled End as the end of its branch, like the executor", () => {
    expect(
      codes({
        nodes: [
          node("s", "start"),
          node("a", "statusChange", { label: "End" }),
          node("b"),
        ],
        edges: [edge("s", "a"), edge("a", "b")],
      }),
    ).toEqual(["edgeOutOfEnd", "unreachable"]);
  });

  it("starts from the first node labelled Start when there is no START", () => {
    expect(
      codes({
        nodes: [node("s", "delay", { label: "Start" }), node("a")],
        edges: [edge("s", "a"), edge("s", "a")],
      }),
    ).toEqual([]);
  });

  it("every shipped template is clean", () => {
    for (const template of scenarioTemplates) {
      const def = template.createScenario("cp", null);
      expect(validateScenarioGraph(def), template.id).toEqual([]);
    }
  });

  it("every docs example scenario is clean", () => {
    const dir = fileURLToPath(
      new URL("../../../../../docs/examples/scenarios", import.meta.url),
    );
    const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const def = JSON.parse(readFileSync(join(dir, file), "utf-8"));
      expect(validateScenarioGraph(def), file).toEqual([]);
    }
  });
});
