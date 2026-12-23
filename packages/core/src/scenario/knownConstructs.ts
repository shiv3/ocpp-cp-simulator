/**
 * The constructs of the scenario format this runtime knows. A file that uses
 * one it does not know would run with that part silently skipped, so the load
 * gate (`loadableScenario.ts`) refuses it instead.
 */
import {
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
