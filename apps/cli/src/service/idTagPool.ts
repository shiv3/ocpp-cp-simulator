import type { IdTagTypes } from "@ocpp-cp-simulator/core/cp/domain/auth/IdTagPool";
import type { ChargePointTransportOptions } from "@ocpp-cp-simulator/core/cp/domain/charge-point/ChargePoint";
import type { ChargePointInitOptions } from "../types";

export type { IdTagTypes };

/**
 * The id-tag pool of an init as the charge point's transport options (#299,
 * NEED-34). Each key is absent when unset, so a station without a pool, or
 * with a pool of plain strings, is built exactly as before.
 */
export function idTagPoolOptionsOf(
  o: Pick<
    ChargePointInitOptions,
    "idTags" | "idTagTypes" | "idTagDistribution"
  >,
): Partial<ChargePointTransportOptions> {
  return {
    ...(o.idTags ? { idTags: o.idTags } : {}),
    ...(o.idTagTypes ? { idTagTypes: o.idTagTypes } : {}),
    ...(o.idTagDistribution ? { idTagDistribution: o.idTagDistribution } : {}),
  };
}
