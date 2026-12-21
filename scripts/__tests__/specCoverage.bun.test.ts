import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { scenarioTemplates } from "../../packages/core/src/utils/scenarioTemplates";
import {
  coverageOf,
  END,
  renderTable,
  replaceTable,
  START,
  unknownCitations,
  type RequirementList,
} from "../spec-coverage";

const list: RequirementList = {
  version: "2.0.1",
  requirements: [
    { id: "B01.FR.01", block: "B", binds: "csms", wireTestable: true },
    { id: "B01.FR.02", block: "B", binds: "both", wireTestable: true },
    { id: "B01.FR.03", block: "B", binds: "station" },
    { id: "B01.FR.04", block: "B", binds: "csms", wireTestable: false },
    { id: "G02.FR.01", block: "G", binds: "csms", wireTestable: true },
  ],
};

describe("spec-coverage (#1170)", () => {
  it("counts only csms/both and wire-testable ids; the rest is left out", () => {
    const c = coverageOf(list, [{ templateId: "t", specRefs: ["B01.FR.02"] }]);
    expect(c.errors).toEqual([]);
    expect(c.rows[0]).toMatchObject({
      block: "B",
      total: 2,
      covered: 1,
      stationOnly: 1,
      notWire: 1,
      uncovered: ["B01.FR.01"],
    });
  });

  it("errors: station-only, not wire-testable, cited twice, listed twice", () => {
    const c = coverageOf(list, [
      { templateId: "t", specRefs: ["B01.FR.03", "B01.FR.04", "G02.FR.01"] },
      { templateId: "u", specRefs: ["G02.FR.01", "G02.FR.01"] },
    ]);
    expect(c.errors).toEqual([
      "t: B01.FR.03 binds only the station",
      "t: B01.FR.04 cannot be judged on the wire",
      "u: G02.FR.01 is cited twice",
    ]);
    const dup = coverageOf(
      { ...list, requirements: [...list.requirements, list.requirements[0]!] },
      [],
    );
    expect(dup.errors).toEqual(["2.0.1: B01.FR.01 is listed twice"]);
  });

  it("an unknown id is reported", () => {
    expect(
      unknownCitations([list], [{ templateId: "t", specRefs: ["Z99.FR.01"] }]),
    ).toEqual(["t: Z99.FR.01 is not in any requirement list"]);
  });

  it("the table is deterministic and replaces only the marked part", () => {
    const t = renderTable([coverageOf(list, [])]);
    expect(renderTable([coverageOf(list, [])])).toBe(t);
    const doc = `a\n${START}\nold\n${END}\nb\n`;
    expect(replaceTable(doc, t)).toBe(`a\n${t}\nb\n`);
    expect(() => replaceTable("none", t)).toThrow();
  });

  it("the shipped lists and every template citation are sound", () => {
    const lists = [
      "docs/spec-requirements/ocpp-16.json",
      "docs/spec-requirements/ocpp-201.json",
      "docs/spec-requirements/ocpp-j-16.json",
      "docs/spec-requirements/ocpp-j-201.json",
    ].map((p) => JSON.parse(readFileSync(p, "utf8")) as RequirementList);
    const citations = scenarioTemplates
      .filter((t) => t.specRefs !== undefined)
      .map((t) => ({ templateId: t.id, specRefs: t.specRefs ?? [] }));
    expect(citations.length).toBeGreaterThan(0);
    expect(unknownCitations(lists, citations)).toEqual([]);
    for (const l of lists) expect(coverageOf(l, citations).errors).toEqual([]);
    for (const l of lists) {
      for (const r of l.requirements) {
        expect(["csms", "station", "both"]).toContain(r.binds);
        expect(typeof r.wireTestable).toBe(
          r.binds === "station" ? "undefined" : "boolean",
        );
      }
    }
    // An id is cited only by a template written for its version.
    for (const t of scenarioTemplates) {
      for (const id of t.specRefs ?? []) {
        const version = id.startsWith("1.6") ? "1.6" : "2.0.1";
        expect(t.ocppVersions.includes(version)).toBe(true);
      }
    }
  });
});
