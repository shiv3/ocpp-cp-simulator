import type { VehicleSnapshot } from "@ocpp-cp-simulator/vehicle/contracts";
import type { VehicleStatusWire } from "@ocpp-cp-simulator/contracts/events";

/**
 * The status-surface view of a connector's vehicle behavior (#835): its
 * snapshot's phase, demand and objective, JSON-safe (`Infinity`, "no limit of
 * its own", becomes `null`). `undefined` without a snapshot (no behavior or no
 * cable), so a status without a behavior carries no `vehicle` key at all.
 */
export function vehicleStatusOf(
  snapshot: VehicleSnapshot | null,
): VehicleStatusWire | undefined {
  if (!snapshot) return undefined;
  const { demand, objective } = snapshot;
  return {
    phase: snapshot.phase,
    readyToCharge: demand.readyToCharge,
    requestedPowerW: Number.isFinite(demand.requestedPowerW)
      ? demand.requestedPowerW
      : null,
    stopRequested: demand.stopRequested,
    ...(demand.reason !== undefined && { reason: demand.reason }),
    objective: {
      status: objective.status,
      ...(objective.remainingSoc !== undefined && {
        remainingSoc: objective.remainingSoc,
      }),
      ...(objective.remainingWh !== undefined && {
        remainingWh: objective.remainingWh,
      }),
    },
  };
}
