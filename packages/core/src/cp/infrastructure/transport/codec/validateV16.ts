import { payloadViolation } from "@ocpp-cp-simulator/ocpp/validate";
import type { OCPPErrorCodeV16 } from "@ocpp-cp-simulator/ocpp/enums";
import {
  outgoingRequestWarning,
  validateRequest,
  type RequestValidationResult,
} from "./requestValidation";

export type V16ValidationResult = RequestValidationResult;

/** Validate an OCPP 1.6 CALL request payload against the bundled JSON schema. Never throws. */
export function validateV16Request(
  action: string,
  payload: unknown,
): V16ValidationResult {
  return validateRequest("1.6", action, payload);
}

/** Returns a warning string if an outgoing v16 CALL request is schema-invalid, else null. */
export function outgoingV16Warning(
  action: string,
  payload: unknown,
): string | null {
  return outgoingRequestWarning("1.6", action, payload);
}

/** What an inbound 1.6J CALL is answered with when its payload is invalid. */
export interface InboundV16Violation {
  readonly errorCode: OCPPErrorCodeV16;
  readonly description: string;
}

/**
 * Check an inbound 1.6J CALL payload against the bundled request schema. The
 * OCPP-J 1.6 §4.2.3 error code is the SDK validator's for the first issue
 * (open-ocpp-stack/ocpp-ts `categoryCodes`): `FormationViolation` for a
 * payload that is not an object or has an undeclared property,
 * `OccurenceConstraintViolation` (the spelling of the 1.6 spec) for a
 * missing field or a wrong array size, `TypeConstraintViolation` for a wrong
 * JSON type or format, `PropertyConstraintViolation` for an invalid value
 * (enum, range, length).
 *
 * Returns `null` when valid, and for an action without a request schema
 * (the handler lookup answers `NotImplemented` for those). Never throws.
 */
export function inboundV16Violation(
  action: string,
  payload: unknown,
): InboundV16Violation | null {
  const violation = payloadViolation("1.6", action, "request", payload);
  if (!violation) return null;
  const description = `Invalid ${action} payload: ${violation.issues
    .map((issue) => issue.message)
    .join("; ")}`.slice(0, 255);
  return { errorCode: violation.code as OCPPErrorCodeV16, description };
}
