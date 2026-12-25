import type { ChargePoint } from "@ocpp-cp-simulator/core/cp/domain/charge-point/ChargePoint";
import {
  externalLimitsOf,
  peekExternalLimits,
  type ExternalLimitLease,
  type ExternalLimitStore,
} from "@ocpp-cp-simulator/core/cp/domain/charge-point/ExternalLimitStore";
import type {
  ElectricalEffectiveWire,
  ElectricalLimitSnapshotWire,
  ElectricalLimitWire,
} from "@ocpp-cp-simulator/contracts/methods/electricalMethods";

/**
 * The daemon's read model of the external electrical limits (#931): what a
 * connector is bound by now, from the same operating point the energy
 * register and MeterValues read. No second calculation.
 */

/** A finite number, or `null` for "no cap" (JSON has no Infinity). */
function finiteOrNull(value: number): number | null {
  return Number.isFinite(value) ? value : null;
}

export function effectiveLimitOf(
  chargePoint: ChargePoint,
  connectorId: number,
): ElectricalEffectiveWire {
  const point = chargePoint.getConnector(connectorId)?.operatingPoint();
  return {
    connectorId,
    externalCapW: point ? finiteOrNull(point.externalCapW) : null,
    boundW: point ? finiteOrNull(point.boundW) : null,
    limitedBy: point?.limitedBy ?? "none",
  };
}

export function limitToWire(lease: ExternalLimitLease): ElectricalLimitWire {
  return { ...lease };
}

/** `connectors[].electricalLimit` of the status: `undefined` unless the
 *  connector has an active limit, so the status is unchanged without one. */
export function electricalLimitSnapshotOf(
  chargePoint: ChargePoint,
  connectorId: number,
): ElectricalLimitSnapshotWire | undefined {
  const limits = peekExternalLimits(chargePoint)?.list(connectorId) ?? [];
  if (limits.length === 0) return undefined;
  const { externalCapW, boundW, limitedBy } = effectiveLimitOf(
    chargePoint,
    connectorId,
  );
  return {
    externalCapW,
    boundW,
    limitedBy,
    limits: limits.map(limitToWire),
  };
}

/** The `electrical_limit` event of a charge point (see cliEvents.ts). */
export interface ElectricalLimitEventData extends ElectricalEffectiveWire {
  readonly reason: "set" | "renew" | "clear" | "expire";
  readonly limits: readonly ElectricalLimitWire[];
}

const bound = new WeakSet<ExternalLimitStore>();

/**
 * The station's store, with `emit` attached the first time: it is called
 * when a change of the limits moves the connector's effective external cap
 * or bound (a renewal that changes nothing stays quiet). Expiry fires it too,
 * from the station's clock.
 */
export function externalLimitsWithEvents(
  chargePoint: ChargePoint,
  emit: (data: ElectricalLimitEventData) => void,
): ExternalLimitStore {
  const store = externalLimitsOf(chargePoint);
  if (bound.has(store)) return store;
  bound.add(store);
  const last = new Map<number, string>();
  store.onChange((connectorId, reason) => {
    const effective = effectiveLimitOf(chargePoint, connectorId);
    const key = JSON.stringify([effective.externalCapW, effective.boundW]);
    if (last.get(connectorId) === key) return;
    if (effective.externalCapW === null) last.delete(connectorId);
    else last.set(connectorId, key);
    emit({
      ...effective,
      reason,
      limits: store.list(connectorId).map(limitToWire),
    });
  });
  return store;
}
