import type { Params } from "@ocpp-cp-simulator/contracts/index";
import type {
  CreateChargePointParams,
  ProbeConnectionParams,
} from "../interfaces/ChargePointServiceTypes";

/**
 * Fold `supervisionUrls` into the wire shape.
 *
 * The control plane expresses several supervision URLs as an array `wsUrl`
 * (#296); `CreateChargePointParams` keeps them in a field of their own because
 * that is what the charge point consumes. Forwarding the typed shape verbatim
 * meant the schema stripped the unknown key and the call succeeded while
 * quietly creating a single-URL charge point — the failure mode this whole
 * translation exists to avoid.
 */
export function toWireCreateParams(
  params: CreateChargePointParams,
): Params<"cp.create"> {
  const { supervisionUrls, ...rest } = params;
  if (!supervisionUrls || supervisionUrls.length <= 1) {
    return rest as Params<"cp.create">;
  }
  return { ...rest, wsUrl: [...supervisionUrls] } as Params<"cp.create">;
}

/**
 * `cp.probe` takes the `cp.create` body plus `timeoutMs` (#1132), so the wire
 * shape is the create shape with the budget carried along.
 */
export function toWireProbeParams(
  params: ProbeConnectionParams,
): Params<"cp.probe"> {
  return toWireCreateParams(params) as Params<"cp.probe">;
}
