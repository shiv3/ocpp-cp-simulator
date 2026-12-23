import { describe, expect, it } from "vitest";
import { validateScenarioSchema } from "../scenarioSchemaValidator";
import { validateScenarioGraph } from "../scenarioGraphValidator";
import {
  STATION_VERB_NODE_TYPES,
  stationVerbDataErrors,
} from "../stationVerbData";
import { ScenarioNodeType } from "../../cp/application/scenario/ScenarioTypes";
import scenarioSchema from "../../../schema/scenario.schema.json";

// Schema 1.15: the station-verb nodes validate on load with the schemas of
// the control-plane operations they wrap, and the same check fails the run.

const scenario = (type: string, data: Record<string, unknown>) => ({
  schemaVersion: "1.15",
  id: "s",
  name: "s",
  targetType: "connector",
  targetId: 1,
  nodes: [
    {
      id: "start",
      type: "start",
      position: { x: 0, y: 0 },
      data: { label: "Start" },
    },
    { id: "n", type, position: { x: 0, y: 1 }, data: { label: "n", ...data } },
    {
      id: "end",
      type: "end",
      position: { x: 0, y: 2 },
      data: { label: "End" },
    },
  ],
  edges: [
    { id: "e1", source: "start", target: "n" },
    { id: "e2", source: "n", target: "end" },
  ],
});

const VALID: Record<(typeof STATION_VERB_NODE_TYPES)[number], object> = {
  evReady: { ready: false },
  presentToken: { tagId: "TAG-1", idTokenType: "ISO15693" },
  powerCycle: { restoreAfterMs: 0, transactions: "end" },
  networkFault: { action: "trigger", ruleId: "cut" },
  modem: { command: "replace_sim", sim: { iccid: "8944501234567890123" } },
  setVehicle: { settings: { maxChargingPowerKw: 22, targetSoc: 90 } },
};

describe("station-verb node types", () => {
  it("are node types the runtime and the published schema know", () => {
    const schemaTypes = scenarioSchema.$defs.node.properties.type.enum;
    for (const type of STATION_VERB_NODE_TYPES) {
      expect(Object.values(ScenarioNodeType) as string[]).toContain(type);
      expect(schemaTypes).toContain(type);
    }
  });

  it.each(Object.entries(VALID))("%s: valid data passes", (type, data) => {
    expect(validateScenarioSchema(scenario(type, data as never))).toEqual({
      valid: true,
      errors: [],
    });
    expect(stationVerbDataErrors(type, data)).toEqual([]);
  });

  it.each([
    ["evReady", {}, "evReady: ready:"],
    ["presentToken", { tagId: "" }, "presentToken: tagId:"],
    [
      "presentToken",
      { tagId: "T", idTokenType: "Card" },
      "presentToken: idTokenType:",
    ],
    ["powerCycle", {}, "powerCycle: restoreAfterMs:"],
    ["powerCycle", { restoreAfterMs: -1 }, "powerCycle: restoreAfterMs:"],
    [
      "powerCycle",
      { restoreAfterMs: 1, transactions: "keep" },
      "powerCycle: transactions:",
    ],
    [
      "networkFault",
      { action: "apply", ruleId: "cut" },
      'networkFault: action: expected "trigger"',
    ],
    ["networkFault", { action: "trigger" }, "networkFault: ruleId:"],
    ["modem", { command: "reboot" }, "modem: command:"],
    ["setVehicle", { settings: [] }, "setVehicle: settings:"],
  ])("%s %j is refused on load and at run time", (type, data, message) => {
    const errors = stationVerbDataErrors(type, data);
    expect(errors.join("; ")).toContain(message);
    const schema = validateScenarioSchema(scenario(type, data));
    expect(schema.valid).toBe(false);
    expect(schema.errors.join("; ")).toContain(`/nodes/1/data ${message}`);
  });

  it("checks nothing for other node types", () => {
    expect(stationVerbDataErrors("delay", { anything: 1 })).toEqual([]);
    expect(stationVerbDataErrors(undefined, null)).toEqual([]);
  });

  it("notes the version in a file that declares an older one", () => {
    const old = {
      ...scenario("evReady", { ready: true }),
      schemaVersion: "1.14",
    };
    expect(
      validateScenarioGraph(old as never).filter(
        (i) => i.code === "newerConstruct",
      ),
    ).toEqual([
      {
        code: "newerConstruct",
        severity: "info",
        nodeId: "n",
        data: { since: "1.15", declared: "1.14" },
      },
    ]);
    expect(
      validateScenarioGraph(scenario("evReady", { ready: true }) as never),
    ).toEqual([]);
  });
});
