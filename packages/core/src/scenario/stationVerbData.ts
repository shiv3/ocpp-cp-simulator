/**
 * Schema 1.15: the data checks of the station-verb nodes (`evReady`,
 * `presentToken`, `powerCycle`, `networkFault`, `modem`, `setVehicle`).
 *
 * Each node wraps one control-plane operation, so its data is checked with
 * that operation's own parameter schema (`packages/contracts`): a value the
 * control plane refuses is refused here with the same words. One function serves the load
 * (`validateScenarioSchema`, advisory like every schema finding) and the run
 * (the executor fails the node with these messages), so the two never
 * disagree.
 */
import type { z } from "zod";
import { CP_COMMAND_METHODS } from "@ocpp-cp-simulator/contracts/methods/cpCommandMethods";
import { NETWORK_POWER_METHODS } from "@ocpp-cp-simulator/contracts/methods/networkPowerMethods";
import { modemCommandSchema } from "@ocpp-cp-simulator/contracts/modem";

/** The node types this module checks, in the order of the format docs. */
export const STATION_VERB_NODE_TYPES = [
  "evReady",
  "presentToken",
  "powerCycle",
  "networkFault",
  "modem",
  "setVehicle",
] as const;

export type StationVerbNodeType = (typeof STATION_VERB_NODE_TYPES)[number];

const isStationVerb = (type: unknown): type is StationVerbNodeType =>
  typeof type === "string" &&
  (STATION_VERB_NODE_TYPES as readonly string[]).includes(type);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Only the named fields that are present: node data also carries `label`,
 *  `description` and editor fields, which the strict control-plane schemas
 *  would refuse. */
const pick = (
  data: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const key of keys) if (data[key] !== undefined) out[key] = data[key];
  return out;
};

const issuesOf = (
  type: StationVerbNodeType,
  schema: z.ZodTypeAny,
  value: unknown,
): string[] => {
  const result = schema.safeParse(value);
  if (result.success) return [];
  return result.error.issues.map((issue) => {
    const path = issue.path.map(String).join(".");
    return `${type}: ${path === "" ? "" : `${path}: `}${issue.message}`;
  });
};

const EV_READY = CP_COMMAND_METHODS.ev_ready.params.pick({ ready: true });

const PRESENT_TOKEN = CP_COMMAND_METHODS.authorize.params.extend({
  tagId: CP_COMMAND_METHODS.authorize.params.shape.tagId.unwrap(),
});

const POWER_LOSS = NETWORK_POWER_METHODS["power.loss"].params.omit({
  cpId: true,
});
const POWER_CYCLE = POWER_LOSS.extend({
  restoreAfterMs: POWER_LOSS.shape.restoreAfterMs.unwrap(),
});

const MODEM = modemCommandSchema.omit({ cpId: true });

function networkFaultIssues(data: Record<string, unknown>): string[] {
  if (data.action !== "trigger") {
    return [
      'networkFault: action: expected "trigger", got ' +
        JSON.stringify(data.action),
    ];
  }
  return typeof data.ruleId === "string" && data.ruleId !== ""
    ? []
    : ["networkFault: ruleId: names the manual-disconnect rule to fire"];
}

/**
 * What is wrong with the `data` of a station-verb node, one message per
 * problem, each starting with the node type. Empty when the data is fine and
 * for every other node type.
 */
export function stationVerbDataErrors(type: unknown, data: unknown): string[] {
  if (!isStationVerb(type)) return [];
  if (!isRecord(data)) return [`${type}: data must be an object`];
  switch (type) {
    case "evReady":
      return issuesOf(type, EV_READY, pick(data, ["ready"]));
    case "presentToken":
      return issuesOf(
        type,
        PRESENT_TOKEN,
        pick(data, ["tagId", "idTokenType"]),
      );
    case "powerCycle":
      return issuesOf(
        type,
        POWER_CYCLE,
        pick(data, [
          "restoreAfterMs",
          "transactions",
          "txResumptionTimeoutSeconds",
        ]),
      );
    case "networkFault":
      return networkFaultIssues(data);
    case "modem":
      return issuesOf(
        type,
        MODEM,
        pick(data, ["command", "sim", "networkInterface", "reporting"]),
      );
    case "setVehicle":
      return isRecord(data.settings)
        ? []
        : ["setVehicle: settings: expected an object of EV settings"];
  }
}

/** Every station-verb data problem of a scenario value, in the
 *  `<instancePath> <message>` shape of the schema check. */
export function stationVerbSchemaErrors(value: unknown): string[] {
  if (!isRecord(value) || !Array.isArray(value.nodes)) return [];
  const errors: string[] = [];
  value.nodes.forEach((node, index) => {
    if (!isRecord(node)) return;
    for (const message of stationVerbDataErrors(node.type, node.data)) {
      errors.push(`/nodes/${index}/data ${message}`);
    }
  });
  return errors;
}
