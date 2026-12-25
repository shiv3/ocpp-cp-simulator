/**
 * The constructs of the scenario format this runtime knows. A file that uses
 * one it does not know would run with that part silently skipped, so the load
 * gate (`loadableScenario.ts`) refuses it instead: an unknown node type always,
 * an unknown edge kind or top-level field when the file declares a newer minor
 * `schemaVersion` than this runtime, and any file of another major version.
 */
import scenarioSchema from "../../schema/scenario.schema.json";
import {
  SCENARIO_SCHEMA_VERSION,
  ScenarioFlowNodeType,
  ScenarioNodeType,
} from "../cp/application/scenario/ScenarioTypes";

/** Every node `type` the executor runs: the steps and the flow-control nodes. */
export const KNOWN_NODE_TYPES: ReadonlySet<string> = new Set<string>([
  ...Object.values(ScenarioNodeType),
  ...Object.values(ScenarioFlowNodeType),
]);

/** A node whose `type` is present but not one this runtime runs. */
export interface UnknownNodeType {
  /** The node's `id` as written (`String()` of it when it is not a string). */
  nodeId: string;
  /** The `type` as written. */
  type: unknown;
}

/**
 * The nodes whose `type` this runtime does not know, in file order. A node
 * without a `type` (undefined or null) is not listed: legacy files mark START
 * and END by label alone, and the executor treats those as such. Entries that
 * are not objects are skipped (the schema check reports them).
 */
export function unknownNodeTypes(nodes: readonly unknown[]): UnknownNodeType[] {
  const found: UnknownNodeType[] = [];
  for (const node of nodes) {
    if (typeof node !== "object" || node === null) continue;
    const { id, type } = node as { id?: unknown; type?: unknown };
    if (type === undefined || type === null) continue;
    if (typeof type === "string" && KNOWN_NODE_TYPES.has(type)) continue;
    found.push({ nodeId: String(id), type });
  }
  return found;
}

/** The load error for one {@link UnknownNodeType}. */
export const describeUnknownNodeType = ({
  nodeId,
  type,
}: UnknownNodeType): string =>
  `scenario node "${nodeId}" has unknown type ${JSON.stringify(type)}`;

/** Every edge `kind` this runtime follows (schema 1.8 `timeout`, 1.10
 *  `loop`), as the published schema lists them. */
export const KNOWN_EDGE_KINDS: ReadonlySet<string> = new Set<string>(
  scenarioSchema.$defs.edge.properties.kind.enum,
);

/** Every top-level field of the published schema. */
export const KNOWN_TOP_LEVEL_FIELDS: ReadonlySet<string> = new Set<string>(
  Object.keys(scenarioSchema.properties),
);

/** `major.minor` of a declared schema version, or null when it is not one. */
export function parseSchemaVersion(v: unknown): [number, number] | null {
  if (typeof v !== "string") return null;
  const m = /^(\d+)\.(\d+)(?:\..*)?$/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2])] : null;
}

/**
 * What a file uses that this runtime does not know, apart from node types
 * ({@link unknownNodeTypes} refuses those whatever the version): edges whose
 * `kind` is present but not one this runtime follows, and top-level fields the
 * published schema does not have. One line each, in file order (edges, then
 * fields).
 */
export function unknownFlowConstructs(def: Record<string, unknown>): string[] {
  const found: string[] = [];
  if (Array.isArray(def.edges)) {
    for (const edge of def.edges as unknown[]) {
      if (typeof edge !== "object" || edge === null) continue;
      const { id, kind } = edge as { id?: unknown; kind?: unknown };
      if (kind === undefined || kind === null) continue;
      if (typeof kind === "string" && KNOWN_EDGE_KINDS.has(kind)) continue;
      found.push(
        `edge "${String(id)}" has unknown kind ${JSON.stringify(kind)}`,
      );
    }
  }
  for (const field of Object.keys(def)) {
    if (!KNOWN_TOP_LEVEL_FIELDS.has(field)) {
      found.push(`unknown top-level field "${field}"`);
    }
  }
  return found;
}

/**
 * Why this runtime refuses a file for its declared `schemaVersion`, or null
 * when it does not. A different major is refused (a major is a breaking
 * change of the format). A newer minor is refused only when the file uses a
 * construct this runtime does not know ({@link unknownFlowConstructs}): an
 * older runtime would otherwise run it with that part ignored, and an ignored
 * timeout or loop edge, or an ignored bound, changes the flow or the verdict.
 * A newer minor that uses only known constructs loads. No version, or one
 * that is not `major.minor`, is never refused here.
 */
export function schemaVersionRefusal(
  def: Record<string, unknown>,
  runtimeVersion: string = SCENARIO_SCHEMA_VERSION,
): string | null {
  const declared = parseSchemaVersion(def.schemaVersion);
  const mine = parseSchemaVersion(runtimeVersion)!;
  if (!declared) return null;
  const quoted = JSON.stringify(def.schemaVersion);
  if (declared[0] !== mine[0]) {
    return `scenario schemaVersion ${quoted} is format version ${declared[0]}.x; this simulator reads ${mine[0]}.x (up to ${runtimeVersion})`;
  }
  if (declared[1] <= mine[1]) return null;
  const unknown = unknownFlowConstructs(def);
  if (unknown.length === 0) return null;
  return `scenario schemaVersion ${quoted} is newer than this simulator (${runtimeVersion}) and uses what it does not know: ${unknown.join(", ")}`;
}

/** True when the file declares a minor version newer than this runtime's
 *  (same major). */
export function isNewerMinor(
  declared: unknown,
  runtimeVersion: string = SCENARIO_SCHEMA_VERSION,
): boolean {
  const have = parseSchemaVersion(declared);
  const mine = parseSchemaVersion(runtimeVersion)!;
  return !!have && have[0] === mine[0] && have[1] > mine[1];
}
