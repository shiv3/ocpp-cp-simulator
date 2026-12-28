import {
  payloadViolation,
  type OcppSchemaVersion,
} from "@ocpp-cp-simulator/ocpp/validate";
import { violationKind, type ViolationKind } from "./violationKind";
/** What the endpoint validates: an inbound CALL's or SEND's request, or an
 *  inbound CALLRESULT's response, for the action of the CALL. */
export interface RpcValidationTarget {
  readonly direction: "request" | "response";
  readonly action: string;
  readonly payload: unknown;
}

/** A payload the validator refused: the kind decides the error code, through
 *  the endpoint's dialect. */
export interface RpcViolation {
  readonly kind: ViolationKind;
  /** At most 255 characters (2.x ErrorDescription is string[255]). */
  readonly description: string;
}

/** Returns null for a payload it accepts or cannot judge. */
export type RpcValidator = (target: RpcValidationTarget) => RpcViolation | null;

export type { OcppSchemaVersion };

/**
 * A validator over the OCA JSON schemas, the SDK's validator of `version`
 * (formats included). An action with no schema for `version` is let
 * through: a CALL for an unknown action is answered by the missing handler
 * (NotImplemented), not by the validator.
 */
export function ocppSchemaValidator(version: OcppSchemaVersion): RpcValidator {
  return ({ direction, action, payload }) => {
    const violation = payloadViolation(version, action, direction, payload);
    if (!violation) return null;
    const detail = violation.issues.map((issue) => issue.message).join("; ");
    return {
      kind: violationKind(violation.issues),
      description: (detail
        ? `Invalid ${action} ${direction}: ${detail}`
        : `Invalid ${action} ${direction}`
      ).slice(0, 255),
    };
  };
}
