/**
 * The `response_status` / `idtag_info_status` assertions' shared check, split
 * out of ScenarioAssertions.ts to keep that file under the line limit.
 */

import type { AssertionResult, AssertionSpec } from "../scenario/ScenarioTypes";
import { frameIndices, makeResult } from "./assertionResult";
import { findCall, findResponseFor, type Direction, type Frame } from "./ocpp";

/** Shared implementation for `response_status` / `idtag_info_status`:
 *  find the `occurrence`-th CALL for `action` in `direction`, its response
 *  paired by OCPP-J uniqueId, and check the status at `statusPath`. */
export function evaluateResponseStatus(
  spec: AssertionSpec,
  frames: readonly Frame[],
  action: string,
  expected: string | readonly string[],
  direction: Direction,
  occurrence: number,
  statusPath: "status" | "idTagInfo.status",
): AssertionResult {
  const allowed = typeof expected === "string" ? [expected] : expected;
  const expectedStatus = allowed.join(" | ");
  const description =
    statusPath === "status"
      ? `${action} -> status ${expectedStatus}`
      : `${action} -> idTagInfo.status ${expectedStatus}`;

  const call = findCall(frames, direction, action, occurrence);
  if (!call) {
    return makeResult(
      spec,
      "failed",
      description,
      `no ${direction} CALL found for action=${action} (occurrence ${occurrence})`,
    );
  }
  const response = findResponseFor(frames, call);
  if (!response) {
    return makeResult(
      spec,
      "failed",
      description,
      `no response frame found for uniqueId=${call.uniqueId} (${action})`,
      frameIndices(frames, call),
    );
  }
  const refs = frameIndices(frames, call, response);
  if (response.kind === "callerror") {
    return makeResult(
      spec,
      "failed",
      description,
      `expected CALLRESULT, got CALLERROR ${response.errorCode}: ${response.errorDescription}`,
      refs,
    );
  }

  // `idTagInfo.status` is the 1.6 shape; 2.x answers carry `idTokenInfo.status`.
  const actualStatus =
    statusPath === "status"
      ? (response.payload as { status?: unknown } | null)?.status
      : ((
          response.payload as {
            idTagInfo?: { status?: unknown };
            idTokenInfo?: { status?: unknown };
          } | null
        )?.idTagInfo?.status ??
        (
          response.payload as {
            idTokenInfo?: { status?: unknown };
          } | null
        )?.idTokenInfo?.status);
  if (typeof actualStatus === "string" && allowed.includes(actualStatus)) {
    return makeResult(spec, "passed", description, undefined, refs);
  }
  return makeResult(
    spec,
    "failed",
    description,
    `expected ${statusPath}=${allowed.length > 1 ? `one of ${expectedStatus}` : expectedStatus}, got ${statusPath}=${String(actualStatus)} (uniqueId=${call.uniqueId})`,
    refs,
  );
}
