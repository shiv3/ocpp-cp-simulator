import {
  outgoingRequestWarning,
  validateRequest,
  type RequestValidationResult,
} from "./requestValidation";

export type V21ValidationResult = RequestValidationResult;

/** Validate an OCPP 2.1 CALL request payload against the bundled JSON schema. Never throws. */
export function validateV21Request(
  action: string,
  payload: unknown,
): V21ValidationResult {
  return validateRequest("2.1", action, payload);
}

/** Returns a warning string if an outgoing v21 CALL request is schema-invalid, else null. */
export function outgoingV21Warning(
  action: string,
  payload: unknown,
): string | null {
  return outgoingRequestWarning("2.1", action, payload);
}
