import { describe, expect, it } from "vitest";

import scenarioSchema from "../../../schema/scenario.schema.json";
import { SCENARIO_SCHEMA_VERSION } from "../../cp/application/scenario/ScenarioTypes";
import { scenarioTemplates } from "../../utils/scenarioTemplates";
import {
  KNOWN_NODE_TYPES,
  schemaVersionRefusal,
  unknownFlowConstructs,
} from "../knownConstructs";
import {
  assertLoadableScenario,
  checkLoadableScenario,
} from "../loadableScenario";

const [major, minor] = SCENARIO_SCHEMA_VERSION.split(".").map(Number) as [
  number,
  number,
];
const nextMinor = `${major}.${minor + 1}`;

const def = (extra: Record<string, unknown> = {}) => ({
  id: "s1",
  name: "One",
  targetType: "connector",
  nodes: [
    { id: "s", type: "start" },
    { id: "w", type: "statusTrigger", data: { timeout: 5 } },
    { id: "e", type: "end" },
  ],
  edges: [
    { id: "e1", source: "s", target: "w" },
    { id: "e2", source: "w", target: "e" },
  ],
  ...extra,
});

describe("schemaVersion refusal (forward compatibility)", () => {
  it("refuses a file of another major version, whatever it uses", () => {
    expect(() => assertLoadableScenario(def({ schemaVersion: "2.0" }))).toThrow(
      `Invalid scenario: scenario schemaVersion "2.0" is format version 2.x; this simulator reads 1.x (up to ${SCENARIO_SCHEMA_VERSION})`,
    );
    expect(schemaVersionRefusal(def({ schemaVersion: "0.9" }))).toMatch(
      /format version 0\.x/,
    );
  });

  it("refuses a newer minor that uses an edge kind this runtime does not follow", () => {
    const file = def({ schemaVersion: nextMinor });
    file.edges[1] = { ...file.edges[1]!, kind: "retry" } as never;
    expect(checkLoadableScenario(file).errors).toEqual([
      `scenario schemaVersion "${nextMinor}" is newer than this simulator (${SCENARIO_SCHEMA_VERSION}) and uses what it does not know: edge "e2" has unknown kind "retry"`,
    ]);
  });

  it("refuses a newer minor with a top-level field the schema does not have", () => {
    expect(
      checkLoadableScenario(
        def({ schemaVersion: nextMinor, requires: ["retryEdges"] }),
      ).errors,
    ).toEqual([
      `scenario schemaVersion "${nextMinor}" is newer than this simulator (${SCENARIO_SCHEMA_VERSION}) and uses what it does not know: unknown top-level field "requires"`,
    ]);
  });

  it("loads a newer minor that uses only known constructs, with an info diagnostic", () => {
    const check = checkLoadableScenario(def({ schemaVersion: nextMinor }));
    expect(check.errors).toEqual([]);
    expect(check.diagnostics).toEqual([
      {
        code: "newerSchemaVersion",
        severity: "info",
        data: { was: nextMinor, runtime: SCENARIO_SCHEMA_VERSION },
      },
    ]);
  });

  it("keeps ignoring unknown fields and kinds in files of this or an older version, or with no version", () => {
    for (const schemaVersion of [undefined, "1.0", SCENARIO_SCHEMA_VERSION]) {
      const file = def({ schemaVersion, viewport: { x: 0, y: 0, zoom: 1 } });
      file.edges[1] = { ...file.edges[1]!, kind: "retry" } as never;
      expect(checkLoadableScenario(file).errors, String(schemaVersion)).toEqual(
        [],
      );
    }
    // A version that is not major.minor is the schema check's business.
    expect(schemaVersionRefusal(def({ schemaVersion: "next" }))).toBeNull();
    expect(schemaVersionRefusal(def({ schemaVersion: 2 }))).toBeNull();
  });

  it("knows every edge kind, top-level field and node type of the published schema", () => {
    const file = def({ schemaVersion: nextMinor });
    for (const field of Object.keys(scenarioSchema.properties)) {
      (file as Record<string, unknown>)[field] ??= null;
    }
    file.edges = scenarioSchema.$defs.edge.properties.kind.enum.map(
      (kind, i) => ({ id: `k${i}`, source: "s", target: "e", kind }),
    ) as never;
    expect(unknownFlowConstructs(file)).toEqual([]);
    const nodeTypes = scenarioSchema.$defs.node.properties.type
      .enum as string[];
    expect([...nodeTypes].sort()).toEqual([...KNOWN_NODE_TYPES].sort());
  });

  it("stamps every shipped template with this runtime's schemaVersion", () => {
    for (const template of scenarioTemplates) {
      const scenario = template.createScenario("CP-1", 1);
      expect(scenario.schemaVersion, template.id).toBe(SCENARIO_SCHEMA_VERSION);
      expect(checkLoadableScenario(scenario).errors, template.id).toEqual([]);
    }
  });
});
