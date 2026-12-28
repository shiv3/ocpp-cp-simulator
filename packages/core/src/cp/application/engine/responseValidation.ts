import { V16_TO_V201_CSMS_ACTION } from "../../domain/types/csmsActionNames";
import { isOcpp2Version } from "../../domain/types/OcppVersion";
import { withoutUndefinedMembers } from "../../shared/withoutUndefinedMembers";
import { hasPayloadSchema, payloadViolation } from "../../shared/ocppPayloads";
import { SCHEMA_SETS } from "../../shared/ocppSchemaSets";
import type { OcppSchemaVersion } from "../../shared/ocppPayloads";

/** The schema version of a station's OCPP version. */
export function responseSchemaVersion(ocppVersion: string): OcppSchemaVersion {
  return ocppVersion === "OCPP-2.1"
    ? "2.1"
    : isOcpp2Version(ocppVersion)
      ? "2.0.1"
      : "1.6";
}

/**
 * Check a response a behavior produced against the bundled JSON schema of
 * `action`'s response. Returns the problems, or `[]` when it is valid or when
 * no schema is bundled for the action (nothing to check against).
 */
export function responseProblems(
  action: string,
  ocppVersion: string,
  response: unknown,
): string[] {
  const violation = payloadViolation(
    responseSchemaVersion(ocppVersion),
    action,
    "response",
    // What the frame carries: JSON drops an undefined member, the SDK
    // validator refuses one.
    withoutUndefinedMembers(response),
    // A behavior may answer with a malformed date on purpose: formats are
    // not checked, as before the SDK (#476).
    "ignore",
  );
  return violation ? violation.issues.map((issue) => issue.message) : [];
}

/**
 * The canned response `ctx.accepted` / `ctx.rejected` return: `{ status }`
 * when the response schema takes that status, `{}` for an acceptance whose
 * response has no fields (1.6 `UpdateFirmware`). Throws when the action has
 * no such response on this version. `action` may be spelled as either
 * version spells it.
 */
export function cannedResponse(
  action: string,
  ocppVersion: string,
  kind: "accepted" | "rejected",
): Record<string, unknown> {
  const name = isOcpp2Version(ocppVersion)
    ? (V16_TO_V201_CSMS_ACTION[action] ?? action)
    : action;
  const helper = kind === "accepted" ? "ctx.accepted" : "ctx.rejected";
  const version = responseSchemaVersion(ocppVersion);
  if (!hasPayloadSchema(version, name, "response")) {
    throw new Error(
      `${helper}("${action}"): no response schema is bundled for ${name} on ${ocppVersion}`,
    );
  }
  const status = kind === "accepted" ? "Accepted" : "Rejected";
  const candidates: Array<Record<string, unknown>> = [{ status }];
  if (kind === "accepted") candidates.push({});
  for (const candidate of candidates) {
    if (
      payloadViolation(version, name, "response", candidate, "ignore") === null
    )
      return candidate;
  }
  throw new Error(
    `${helper}("${action}"): the ${name} response on ${ocppVersion} has no ${status} answer; build the response by hand`,
  );
}

function lowerFirst(value: string): string {
  return `${value.charAt(0).toLowerCase()}${value.slice(1)}`;
}

/**
 * The `ctx.accepted` / `ctx.rejected` answers of every 1.6 action that has
 * one; the k6 export writes them into the generated project because the k6
 * host has no schemas.
 */
export function cannedResponses16(): Record<
  string,
  { accepted?: Record<string, unknown>; rejected?: Record<string, unknown> }
> {
  const out: Record<
    string,
    { accepted?: Record<string, unknown>; rejected?: Record<string, unknown> }
  > = {};
  // In the order the generated schema record listed them (#1750 kept it).
  const actions = Object.keys(SCHEMA_SETS.V16.response).sort((a, b) =>
    lowerFirst(a).localeCompare(lowerFirst(b)),
  );
  for (const action of actions) {
    for (const kind of ["accepted", "rejected"] as const) {
      try {
        (out[action] ??= {})[kind] = cannedResponse(action, "OCPP-1.6J", kind);
      } catch {
        // no such answer for this action
      }
    }
    if (Object.keys(out[action] ?? {}).length === 0) delete out[action];
  }
  return out;
}
