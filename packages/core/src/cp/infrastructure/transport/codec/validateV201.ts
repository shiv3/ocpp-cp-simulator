import {
  outgoingRequestWarning,
  validateRequest,
  type RequestValidationResult,
} from "./requestValidation";

export type V201ValidationResult = RequestValidationResult;

/** Validate an OCPP 2.0.1 CALL request payload against the bundled JSON schema. Never throws. */
export function validateV201Request(
  action: string,
  payload: unknown,
): V201ValidationResult {
  return validateRequest("2.0.1", action, payload);
}

/** Returns a warning string if an outgoing v201 CALL request is schema-invalid, else null. */
export function outgoingV201Warning(
  action: string,
  payload: unknown,
): string | null {
  return outgoingRequestWarning("2.0.1", action, payload);
}
