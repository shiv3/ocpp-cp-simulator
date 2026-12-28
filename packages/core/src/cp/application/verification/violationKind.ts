import type { ValidationIssue } from "@ocpp-cp-simulator/ocpp/validate";

/**
 * The four kinds of payload violation OCPP-J tells apart (1.6 §4.2.3 and
 * 2.0.1 / 2.1 Part 4 §4.3 Table 8), independent of the version's spelling of
 * the error code.
 */
export type ViolationKind = "format" | "occurrence" | "type" | "property";

/** The kind of each category of the SDK validator. The engine's own limits
 *  and a missing schema are not specified by OCPP: a format violation. */
const KIND_OF_CATEGORY: Readonly<
  Record<ValidationIssue["category"], ViolationKind>
> = {
  structure: "format",
  occurrence: "occurrence",
  type: "type",
  value: "property",
  limit: "format",
  "unknown-action": "format",
};

/**
 * The kind of the first issue, which is the one the SDK validator's error
 * code names. An empty list is a `format` violation (the caller found the
 * payload invalid by another route).
 */
export function violationKind(
  issues: readonly Pick<ValidationIssue, "category">[],
): ViolationKind {
  const [first] = issues;
  return first === undefined ? "format" : KIND_OF_CATEGORY[first.category];
}
