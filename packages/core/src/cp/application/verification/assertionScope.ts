/**
 * The connector / EVSE scope of an assertion (SCN-03), see
 * packages/core/src/scenario/connectorScope.ts.
 */
import {
  findAllCalls,
  findCall,
  type CallFrame,
  type Direction,
  type Frame,
} from "./ocpp";
import { makeResult } from "./assertionResult";
import type {
  AssertionResult,
  AssertionSpec,
} from "../scenario/ScenarioTypes";
import {
  connectorScopeOf,
  connectorScopeProblem,
  describeConnectorScope,
  payloadInConnectorScope,
  type ConnectorScope,
} from "../../../scenario/connectorScope";

/** Assertion types that read `connectorId` / `evseId`; every other type
 *  refuses them instead of ignoring them. */
const SCOPED_TYPES: ReadonlySet<string> = new Set([
  "ocpp_sent",
  "ocpp_received",
  "ocpp_absent",
  "state_transition",
]);

/** The scope `spec` names (`scope`, and `where` for its texts), or the
 *  failed result when it cannot be used (`refused`). */
export function assertionScope(
  spec: AssertionSpec,
  fallbackDescription: string,
): { scope?: ConnectorScope; where: string; refused?: AssertionResult } {
  const scope = connectorScopeOf(spec);
  if (!scope) return { where: "" };
  const problem = connectorScopeProblem(scope);
  if (problem || !SCOPED_TYPES.has(spec.type)) {
    const supported = [...SCOPED_TYPES].join(", ");
    return {
      where: "",
      refused: makeResult(
        spec,
        "failed",
        fallbackDescription,
        problem ??
          `connectorId/evseId are only supported by ${supported}, not ${spec.type}`,
      ),
    };
  }
  return { scope, where: describeConnectorScope(scope) };
}

/** True when `frame`'s payload is within `scope` (always without one). */
export function inScope(
  scope: ConnectorScope | undefined,
  frame: CallFrame,
): boolean {
  return !scope || payloadInConnectorScope(scope, frame.payload);
}

/** The first CALL of `action` in `direction`, within `scope` when given. */
export function firstCall(
  frames: readonly Frame[],
  direction: Direction,
  action: string,
  scope: ConnectorScope | undefined,
): CallFrame | undefined {
  if (!scope) return findCall(frames, direction, action);
  return findAllCalls(frames, direction, action).find((f) =>
    inScope(scope, f),
  );
}
