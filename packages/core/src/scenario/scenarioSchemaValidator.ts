/**
 * Advisory JSON Schema validation for scenario files (issue #214).
 *
 * Validates a parsed scenario value against `packages/core/schema/scenario.schema.json`
 * (Draft 2020-12). This is intentionally WARNING-ONLY: every call site that
 * uses {@link validateScenarioSchema} logs the result and keeps loading the
 * scenario regardless of `valid`. No existing scenario file — including
 * ones authored before this schema existed — should ever fail to load
 * because of a schema mismatch. The one caller that treats `valid: false` as
 * fatal is `runExportK6`, which is a build step and not a load.
 *
 * A handful of rules the schema states in prose but Draft 2020-12 cannot
 * express are checked here alongside Ajv and reported in the same
 * `<instancePath> <message>` shape, so that every caller gets them for free:
 * the auto-meter curve's non-decreasing ordinates (#332) and, schema 1.16,
 * the data of the station-verb nodes (`stationVerbData.ts`).
 *
 * An opt-in `strict` option (ARCH-11) additionally reports `data` keys the
 * schema does not declare for the node's type. No caller sets it yet.
 *
 * Uses the same Ajv Draft 2020-12 build (`ajv/dist/2020`) already vendored
 * for this project's generated OCPP payload schemas, with the same
 * permissive compiler options as `packages/ocpp/src/validate.ts` (allErrors so a
 * single warning can list every problem, strict/strictSchema/validateFormats
 * off to match the hand-authored, non-formats-heavy schema here).
 */
import Ajv2020 from "ajv/dist/2020";
import type { ValidateFunction } from "ajv";
import scenarioSchema from "../../schema/scenario.schema.json";
import { normalizeCurvePoints } from "../cp/domain/connector/MeterValueCurve";
import { stationVerbSchemaErrors } from "./stationVerbData";

export interface ScenarioSchemaValidationResult {
  valid: boolean;
  /** Short, human-readable messages, one per Ajv error (empty when valid). */
  errors: string[];
}

const ajv = new Ajv2020({
  allErrors: true,
  strict: false,
  strictSchema: false,
  validateFormats: false,
});

let compiled: ValidateFunction | null = null;

function getValidator(): ValidateFunction {
  if (!compiled) {
    compiled = ajv.compile(scenarioSchema);
  }
  return compiled;
}

export interface ScenarioSchemaValidationOptions {
  /**
   * Also report every key of a node's `data` that the schema does not
   * declare for that node type (or for every node, `baseNodeData`). The
   * schema itself allows unknown keys (`additionalProperties: true`), so a
   * misspelt optional field such as `timout` is otherwise silently ignored.
   * Off by default: the default stays advisory and unchanged.
   */
  strict?: boolean;
}

/** Validate a parsed scenario value against the published scenario schema.
 *  Never throws; a non-object/invalid value simply comes back `valid: false`
 *  with Ajv's error list. Callers use this for advisory warnings only. */
export function validateScenarioSchema(
  value: unknown,
  options: ScenarioSchemaValidationOptions = {},
): ScenarioSchemaValidationResult {
  const validate = getValidator();
  const valid = validate(value) === true;
  // The auto-meter curve's ordinates and, schema 1.16, the station-verb
  // nodes' data (checked with the schemas of the control-plane operations
  // they wrap).
  const curveErrors = [
    ...descendingCurveErrors(value),
    ...stationVerbSchemaErrors(value),
  ];
  const strictErrors = options.strict ? unknownNodeDataFieldErrors(value) : [];
  if (valid && curveErrors.length === 0 && strictErrors.length === 0) {
    return { valid: true, errors: [] };
  }
  const errors = valid
    ? []
    : (validate.errors ?? []).map((error) =>
        `${error.instancePath || "/"} ${error.message ?? ""}`.trim(),
      );
  return { valid: false, errors: [...errors, ...curveErrors, ...strictErrors] };
}

type JsonSchemaNode = Record<string, unknown>;

const isSchemaNode = (v: unknown): v is JsonSchemaNode =>
  typeof v === "object" && v !== null && !Array.isArray(v);

let dataFieldsByType: ReadonlyMap<string, ReadonlySet<string>> | null = null;

/**
 * The `data` keys the schema declares per node type, read from the schema
 * itself so that it stays the only list: the properties of
 * `$defs/baseNodeData` plus, for each `if type ... then data` branch of
 * `$defs/node`, the properties of that `data` subschema, following `allOf`,
 * `$ref` into `$defs`, and nested `then` / `else`.
 */
function knownDataFieldsByType(): ReadonlyMap<string, ReadonlySet<string>> {
  if (dataFieldsByType) return dataFieldsByType;
  const root = scenarioSchema as unknown as JsonSchemaNode;
  const defs = (isSchemaNode(root.$defs) ? root.$defs : {}) as Record<
    string,
    unknown
  >;
  const collect = (
    schema: unknown,
    into: Set<string>,
    seen: Set<unknown>,
  ): void => {
    if (!isSchemaNode(schema) || seen.has(schema)) return;
    seen.add(schema);
    if (isSchemaNode(schema.properties)) {
      for (const key of Object.keys(schema.properties)) into.add(key);
    }
    if (typeof schema.$ref === "string" && schema.$ref.startsWith("#/$defs/")) {
      collect(defs[schema.$ref.slice("#/$defs/".length)], into, seen);
    }
    if (Array.isArray(schema.allOf)) {
      for (const sub of schema.allOf) collect(sub, into, seen);
    }
    collect(schema.then, into, seen);
    collect(schema.else, into, seen);
  };
  const base = new Set<string>();
  collect(defs.baseNodeData, base, new Set());
  const node = isSchemaNode(defs.node) ? defs.node : {};
  const typeSchema =
    isSchemaNode(node.properties) && isSchemaNode(node.properties.type)
      ? node.properties.type
      : {};
  const types = Array.isArray(typeSchema.enum)
    ? (typeSchema.enum as unknown[]).filter(
        (t): t is string => typeof t === "string",
      )
    : [];
  const map = new Map<string, Set<string>>(
    types.map((t) => [t, new Set(base)]),
  );
  for (const branch of Array.isArray(node.allOf) ? node.allOf : []) {
    if (!isSchemaNode(branch) || !isSchemaNode(branch.if)) continue;
    const cond = isSchemaNode(branch.if.properties)
      ? branch.if.properties.type
      : undefined;
    if (!isSchemaNode(cond)) continue;
    const branchTypes =
      typeof cond.const === "string"
        ? [cond.const]
        : Array.isArray(cond.enum)
          ? (cond.enum as unknown[]).filter(
              (t): t is string => typeof t === "string",
            )
          : [];
    const then = isSchemaNode(branch.then) ? branch.then : {};
    const data = isSchemaNode(then.properties)
      ? then.properties.data
      : undefined;
    for (const t of branchTypes) {
      const fields = map.get(t);
      if (fields) collect(data, fields, new Set());
    }
  }
  dataFieldsByType = map;
  return map;
}

/**
 * Strict mode (ARCH-11): one error per `data` key the schema does not
 * declare for the node's type. Nodes of an unknown type are left to the
 * schema's own `type` enum error. Shape-defensive like the curve check.
 */
function unknownNodeDataFieldErrors(value: unknown): string[] {
  if (typeof value !== "object" || value === null) return [];
  const { nodes } = value as { nodes?: unknown };
  if (!Array.isArray(nodes)) return [];
  const known = knownDataFieldsByType();
  const errors: string[] = [];
  nodes.forEach((node, nodeIndex) => {
    if (typeof node !== "object" || node === null) return;
    const { type, data } = node as { type?: unknown; data?: unknown };
    if (typeof type !== "string") return;
    const fields = known.get(type);
    if (!fields || typeof data !== "object" || data === null) return;
    for (const key of Object.keys(data)) {
      if (fields.has(key)) continue;
      errors.push(
        `/nodes/${nodeIndex}/data/${key} is not a field of a "${type}" node (strict)`,
      );
    }
  });
  return errors;
}

/**
 * The auto-meter curve's ordering rule, which JSON Schema cannot state (#332).
 *
 * `curvePoint.value` is cumulative energy delivered, so a point below one the
 * curve already reached at an earlier time drives the energy register
 * backwards and can put `meterStop` below `meterStart`. Only the *descending*
 * case is reported here: a negative ordinate already fails the schema's
 * `minimum: 0` and a point that is not a `{ time, value }` pair already fails
 * its `required` / `type`, and repeating either would put the same point in
 * the warning twice.
 *
 * Defensive about shape throughout — this runs on a freshly parsed JSON value
 * that has, by construction, just failed or not yet passed validation.
 */
function descendingCurveErrors(value: unknown): string[] {
  if (typeof value !== "object" || value === null) return [];
  const { nodes } = value as { nodes?: unknown };
  if (!Array.isArray(nodes)) return [];

  const errors: string[] = [];
  nodes.forEach((node, nodeIndex) => {
    if (typeof node !== "object" || node === null) return;
    const { type, data } = node as { type?: unknown; data?: unknown };
    if (type !== "meterValue") return;
    if (typeof data !== "object" || data === null) return;
    const { curvePoints } = data as { curvePoints?: unknown };
    if (!Array.isArray(curvePoints)) return;

    for (const correction of normalizeCurvePoints(curvePoints).corrections) {
      if (correction.problem !== "decreasing") continue;
      errors.push(
        `/nodes/${nodeIndex}/data/curvePoints/${correction.index}/value ` +
          `must be >= ${correction.correctedTo}, the value already delivered ` +
          `at an earlier time (a curve ordinate is cumulative energy in kWh)`,
      );
    }
  });
  return errors;
}
