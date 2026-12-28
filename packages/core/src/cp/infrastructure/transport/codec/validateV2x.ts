import { payloadViolation } from "@ocpp-cp-simulator/ocpp/validate";
import { OCPPErrorCodeV201 } from "@ocpp-cp-simulator/ocpp/enums";
import { OCPP_2_0_1, OCPP_2_1 } from "../../../domain/types/OcppVersion";

/** What an inbound 2.0.1 / 2.1 CALL is answered with when its payload is invalid. */
export interface InboundV2xViolation {
  readonly errorCode: OCPPErrorCodeV201;
  readonly description: string;
}

/**
 * Pick the OCPP-J 2.0.1 / 2.1 Part 4 §4.3 error code for a payload the
 * request validator already refused. The code is the SDK validator's for the
 * first issue (open-ocpp-stack/ocpp-ts `categoryCodes`):
 * `OccurrenceConstraintViolation` for a missing required property or a wrong
 * array size, `TypeConstraintViolation` for a wrong JSON type or format,
 * `PropertyConstraintViolation` for an invalid value (enum, range, length),
 * `ProtocolError` for a payload that is not an object or has an unknown
 * property ("not conform the PDU structure"). Never throws; a payload the
 * schema does not refuse is a `FormatViolation`.
 *
 * The payload is classified against the schema of the station's own version
 * (#750): a 2.1-only action has no 2.0.1 schema, and a shared action's 2.1
 * schema can differ from the 2.0.1 one.
 */
export function inboundV2xViolation(
  action: string,
  payload: unknown,
  ocppVersion: string = OCPP_2_0_1,
): InboundV2xViolation {
  const violation = payloadViolation(
    ocppVersion === OCPP_2_1 ? "2.1" : "2.0.1",
    action,
    "request",
    payload,
  );
  const detail = violation?.issues.map((issue) => issue.message).join("; ");
  return {
    errorCode:
      (violation?.code as OCPPErrorCodeV201 | undefined) ??
      OCPPErrorCodeV201.FormatViolation,
    // OCPP-J 2.0.1 / 2.1 Part 4 §4.2.3: ErrorDescription is string[255].
    description: (detail
      ? `Invalid ${action} payload: ${detail}`
      : `Invalid ${action} payload`
    ).slice(0, 255),
  };
}
