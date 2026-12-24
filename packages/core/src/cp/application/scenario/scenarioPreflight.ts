/**
 * The checks a host runs before it starts a scenario run. The editor shows
 * the same graph diagnostics while a scenario is drawn; a file run from the
 * daemon, the CLI, a suite or the k6 host used to start without them, so a
 * defect surfaced only as a FAIL at the end of the run (an assertion with a
 * typo) or not at all.
 *
 * - errors: the run cannot do what the file says. Graph diagnostics of
 *   severity `error` (`validateScenarioGraph`: no START, a `callResponse` or
 *   `$from` on a path that holds no CALL / answer), two nodes with one id,
 *   an assertion the evaluator would fail without reading a single frame
 *   (unknown type, a field its type requires missing), two assertions with
 *   one id, `assertions` that is not a list.
 * - warnings: graph diagnostics of severity `warning` (a second edge that
 *   never runs, an unreachable node, ...). The run starts; the host prints
 *   them.
 *
 * The JSON schema check stays advisory (see scenarioSchemaValidator.ts).
 */
import { validateScenarioGraph } from "../../../scenario/scenarioGraphValidator";
import type {
  GraphEdgeLike,
  GraphNodeLike,
} from "../../../scenario/scenarioGraph";
import type { GraphIssue } from "../../../scenario/scenarioConnectionRules";
import { evaluateAssertions } from "../verification/ScenarioAssertions";
import type { AssertionSpec } from "./ScenarioTypes";

export interface ScenarioPreflight {
  errors: string[];
  warnings: string[];
}

/** A result detail that comes from the evaluator's own shape checks, which
 *  run before any frame is read. */
const SHAPE_PROBLEM = new RegExp(
  [
    String.raw`^\w+ requires `,
    "^unknown assertion type",
    String.raw`^('\w+'|occurrence "\w+"|connectorId/evseId) (is|are) (only|not) supported by `,
    "^(connectorId|evseId) must be ",
    "^payload_match(:| 'of') ",
  ].join("|"),
);

function describeIssue(issue: GraphIssue): string {
  const where = [
    issue.nodeId !== undefined ? `node "${issue.nodeId}"` : undefined,
    issue.edgeId !== undefined ? `edge "${issue.edgeId}"` : undefined,
  ].filter((x) => x !== undefined);
  return where.length > 0 ? `${issue.code} (${where.join(", ")})` : issue.code;
}

function assertionProblems(assertions: unknown): string[] {
  if (assertions === undefined || assertions === null) return [];
  if (!Array.isArray(assertions)) return ["assertions must be a list"];
  const problems: string[] = [];
  const ids = new Set<string>();
  const specs: AssertionSpec[] = [];
  assertions.forEach((spec: unknown, i) => {
    if (typeof spec !== "object" || spec === null || Array.isArray(spec)) {
      problems.push(`assertion #${i} is not an object`);
      return;
    }
    const { id } = spec as { id?: unknown };
    if (typeof id !== "string" || id === "") {
      problems.push(`assertion #${i} has no id`);
    } else if (ids.has(id)) {
      problems.push(`two assertions have the id "${id}"`);
    } else {
      ids.add(id);
    }
    specs.push(spec as AssertionSpec);
  });
  // An empty transcript: only the shape checks can fail with their detail. A
  // field of the wrong type may make the evaluator throw instead.
  for (const spec of specs) {
    try {
      const [result] = evaluateAssertions([spec], [], []);
      if (
        result?.status === "failed" &&
        SHAPE_PROBLEM.test(result.detail ?? "")
      ) {
        problems.push(`assertion "${spec.id}": ${result.detail}`);
      }
    } catch (err) {
      problems.push(
        `assertion "${spec.id}": malformed (${err instanceof Error ? err.message : String(err)})`,
      );
    }
  }
  return problems;
}

/** Every problem a run of `def` would hit, worked out without running it. */
export function preflightScenario(def: {
  nodes: readonly GraphNodeLike[];
  edges: readonly GraphEdgeLike[];
  assertions?: unknown;
  schemaVersion?: unknown;
}): ScenarioPreflight {
  const errors: string[] = [];
  const warnings: string[] = [];

  const nodeIds = new Set<string>();
  for (const node of def.nodes) {
    if (nodeIds.has(node.id)) errors.push(`two nodes have the id "${node.id}"`);
    nodeIds.add(node.id);
  }

  for (const issue of validateScenarioGraph(def)) {
    if (issue.severity === "error") errors.push(describeIssue(issue));
    else if (issue.severity === "warning") warnings.push(describeIssue(issue));
  }

  errors.push(...assertionProblems(def.assertions));
  return { errors, warnings };
}

/** One line for a host to print or throw: `scenario "<id>" cannot run: ...`. */
export function preflightMessage(
  scenarioId: string,
  preflight: ScenarioPreflight,
): string {
  return `scenario "${scenarioId}" cannot run: ${preflight.errors.join("; ")}`;
}

/** A run refused before it started; the message says why. */
export class ScenarioNotRunnableError extends Error {
  constructor(scenarioId: string, preflight: ScenarioPreflight) {
    super(preflightMessage(scenarioId, preflight));
    this.name = "ScenarioNotRunnableError";
  }
}

/** Throws {@link ScenarioNotRunnableError} when `def` cannot run as written;
 *  returns the warnings otherwise. */
export function requireRunnable(
  scenarioId: string,
  def: Parameters<typeof preflightScenario>[0],
): string[] {
  const preflight = preflightScenario(def);
  if (preflight.errors.length > 0) {
    throw new ScenarioNotRunnableError(scenarioId, preflight);
  }
  return preflight.warnings;
}
