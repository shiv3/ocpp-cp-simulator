/**
 * Fields the presence assertions (`ocpp_sent`, `ocpp_received`,
 * `ocpp_absent`) used to accept and ignore (SCN-11): a check that reads as
 * "sent with this payload" or "not sent the second time" passed on any CALL
 * of the action. They now fail with a reason instead.
 */
import { makeResult } from "./assertionResult";
import type {
  AssertionResult,
  AssertionSpec,
} from "../scenario/ScenarioTypes";

/** The failed result for a field `spec`'s presence type does not read, or
 *  `undefined` when there is none (or `spec` is another type). */
export function ignoredPresenceField(
  spec: AssertionSpec,
  fallbackDescription: string,
): AssertionResult | undefined {
  const presence =
    spec.type === "ocpp_sent" ||
    spec.type === "ocpp_received" ||
    spec.type === "ocpp_absent";
  if (presence && spec.payload !== undefined) {
    return makeResult(
      spec,
      "failed",
      fallbackDescription,
      `'payload' is only supported by payload_match, not ${spec.type}`,
    );
  }
  if (spec.type === "ocpp_absent" && spec.occurrence !== undefined) {
    return makeResult(
      spec,
      "failed",
      fallbackDescription,
      "'occurrence' is only supported by the types that find one CALL, not ocpp_absent",
    );
  }
  return undefined;
}

/** " (occurrence N)" for an `occurrence` past the first, else "". */
export function nthLabel(nth: number): string {
  return nth > 0 ? ` (occurrence ${nth})` : "";
}
