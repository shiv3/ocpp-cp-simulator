import { project201ChargingState } from "../../../../station-kernel/projections";
import type { ConnectorFacts } from "../../../../station-kernel/document";
import type { TransactionChargingState } from "../../../domain/connector/Transaction";
import { OCPPStatus } from "../../../domain/types/OcppTypes";

/** What a status that is only sent, not taken, says about the energy. */
const STATED: Partial<Record<OCPPStatus, TransactionChargingState>> = {
  [OCPPStatus.Charging]: "Charging",
  [OCPPStatus.SuspendedEV]: "SuspendedEV",
  [OCPPStatus.SuspendedEVSE]: "SuspendedEVSE",
};

/**
 * The `chargingState` an Updated event announces when the connector changes:
 * the three in which energy is offered. `EVConnected` and `Idle` come with
 * the event of their cause (Started, CablePluggedIn), never on their own.
 */
export function energyChargingState(
  facts: ConnectorFacts,
  stated?: OCPPStatus,
): TransactionChargingState | null {
  if (stated !== undefined) return STATED[stated] ?? null;
  return facts.energyTransfer === "idle"
    ? null
    : project201ChargingState(facts);
}
