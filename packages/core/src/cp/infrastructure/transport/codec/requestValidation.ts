import { withoutUndefinedMembers } from "../../../shared/withoutUndefinedMembers";
import {
  hasPayloadSchema,
  payloadViolation,
} from "../../../shared/ocppPayloads";
import type { OcppSchemaVersion } from "../../../shared/ocppPayloads";

/** The verdict on a CALL request payload the station sends. */
export interface RequestValidationResult {
  valid: boolean;
  errors: string[];
}

const LABELS: Readonly<Record<OcppSchemaVersion, string>> = {
  "1.6": "v16",
  "2.0.1": "v201",
  "2.1": "v21",
};

/**
 * Validate a CALL (or 2.1 SEND) request payload against the bundled JSON
 * schema of `version`, formats not checked (#476). An action with no schema is
 * invalid. Never throws.
 *
 * It judges what the frame would carry: a payload built in code may set an
 * optional member to `undefined`, which JSON drops and the SDK validator
 * refuses, so a refused payload is judged again without those members, as the
 * encoder drops them. Most payloads have none, and are walked once.
 */
export function validateRequest(
  version: OcppSchemaVersion,
  action: string,
  payload: unknown,
): RequestValidationResult {
  if (!hasPayloadSchema(version, action, "request")) {
    return {
      valid: false,
      errors: [
        `No ${LABELS[version]} request validator for action "${action}"`,
      ],
    };
  }
  // A warning on what the station sends, which a test may send malformed on
  // purpose: formats are not checked, as before the SDK (#476).
  const check = (judged: unknown) =>
    payloadViolation(version, action, "request", judged, "ignore");
  let violation = check(payload);
  if (violation) {
    const written = withoutUndefinedMembers(payload);
    if (written !== payload) violation = check(written);
  }
  return violation
    ? { valid: false, errors: violation.issues.map((issue) => issue.message) }
    : { valid: true, errors: [] };
}

/** A warning if an outgoing request is schema-invalid, else null. */
export function outgoingRequestWarning(
  version: OcppSchemaVersion,
  action: string,
  payload: unknown,
): string | null {
  const result = validateRequest(version, action, payload);
  if (result.valid) return null;
  return `Outgoing ${action} failed ${LABELS[version]} schema validation: ${result.errors.join("; ")}`;
}
