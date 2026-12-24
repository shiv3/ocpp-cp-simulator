import { describe, expect, it } from "vitest";

import { preflightMessage, preflightScenario } from "../scenarioPreflight";
import { scenarioTemplates } from "../../../../utils/scenarioTemplates";

const node = (
  id: string,
  type: string,
  data: Record<string, unknown> = {},
) => ({
  id,
  type,
  position: { x: 0, y: 0 },
  data: { label: id, ...data },
});

const line = (...ids: string[]) =>
  ids.slice(1).map((target, i) => ({
    id: `e${i}`,
    source: ids[i]!,
    target,
  }));

describe("preflightScenario", () => {
  it("a well-formed scenario has no errors and no warnings", () => {
    const r = preflightScenario({
      nodes: [
        node("s", "start"),
        node("d", "delay", { delaySeconds: 1 }),
        node("e", "end"),
      ],
      edges: line("s", "d", "e"),
      assertions: [{ id: "a", type: "ocpp_sent", action: "Heartbeat" }],
    });
    expect(r).toEqual({ errors: [], warnings: [] });
  });

  it("a missing start node is an error", () => {
    const r = preflightScenario({ nodes: [node("e", "end")], edges: [] });
    expect(r.errors).toEqual(["missingStart"]);
  });

  it("a second edge that never runs is a warning, not an error", () => {
    const r = preflightScenario({
      nodes: [
        node("s", "start"),
        node("d", "delay", { delaySeconds: 1 }),
        node("x", "delay", { delaySeconds: 1 }),
        node("e", "end"),
      ],
      edges: [
        ...line("s", "d", "e"),
        { id: "extra", source: "d", target: "x" },
        { id: "x-e", source: "x", target: "e" },
      ],
    });
    expect(r.errors).toEqual([]);
    expect(r.warnings.some((w) => w.startsWith("extraOutgoing"))).toBe(true);
  });

  it("duplicate node ids are an error", () => {
    const r = preflightScenario({
      nodes: [node("s", "start"), node("d", "delay"), node("d", "end")],
      edges: line("s", "d"),
    });
    expect(r.errors).toContain('two nodes have the id "d"');
  });

  it("assertion shape problems are errors, named by assertion id", () => {
    const r = preflightScenario({
      nodes: [node("s", "start"), node("e", "end")],
      edges: line("s", "e"),
      assertions: [
        { id: "t1", type: "state_transition", status: "Charging" },
        { id: "t2", type: "bogus" },
        { id: "t2", type: "ocpp_sent", action: "Heartbeat" },
        { type: "ocpp_sent", action: "Heartbeat" },
      ],
    });
    expect(r.errors).toEqual([
      'two assertions have the id "t2"',
      "assertion #3 has no id",
      `assertion "t1": state_transition requires 'targetStatus'`,
      'assertion "t2": unknown assertion type: bogus',
    ]);
    expect(preflightMessage("x", r)).toMatch(/^scenario "x" cannot run: /);
  });

  it("fields an assertion type does not read are errors, a CALL that is not there is not", () => {
    const base = { action: "Heartbeat" };
    const r = preflightScenario({
      nodes: [node("s", "start"), node("e", "end")],
      edges: line("s", "e"),
      assertions: [
        { id: "a", type: "ocpp_sent", ...base, payload: {} },
        { id: "b", type: "ocpp_absent", ...base, occurrence: 1 },
        { id: "c", type: "ocpp_sent", ...base, connectorId: "1" },
        { id: "d", type: "payload_match", ...base, payload: {}, evseId: 1 },
        { id: "e", type: "callresult_received", ...base, occurrence: "any" },
        { id: "f", type: "payload_match", ...base, payload: {}, of: "x" },
        { id: "m", type: "no_unexpected", actions: "Heartbeat" },
        { id: "g", type: "ocpp_sent", action: "X requires Y" },
        { id: "h", type: "payload_match", ...base, payload: {} },
      ],
    });
    expect(r.errors.map((e) => /^assertion "(\w)"/.exec(e)?.[1])).toEqual([
      "a",
      "b",
      "c",
      "d",
      "e",
      "f",
      "m",
    ]);
  });

  it("assertions that are not a list are an error", () => {
    const r = preflightScenario({
      nodes: [node("s", "start"), node("e", "end")],
      edges: line("s", "e"),
      assertions: { id: "a" },
    });
    expect(r.errors).toEqual(["assertions must be a list"]);
  });

  it("every bundled template passes", () => {
    for (const template of scenarioTemplates) {
      const def = template.createScenario("CP-PREFLIGHT", 1);
      expect({ id: template.id, ...preflightScenario(def) }).toEqual({
        id: template.id,
        errors: [],
        warnings: [],
      });
    }
  });
});
