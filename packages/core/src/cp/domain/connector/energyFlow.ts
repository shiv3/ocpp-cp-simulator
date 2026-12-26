import { OCPPStatus } from "../types/OcppTypes";
import type { Transaction } from "./Transaction";
import type { EvConnectionState } from "./EvConnection";

/** What {@link energyFlowsByTransaction} reads off a connector. */
export interface EnergyFlowSource {
  readonly status: OCPPStatus;
  readonly transaction: Transaction | null;
  readonly evConnection: EvConnectionState;
  readonly energyOfferSuspended: boolean;
  invalidIdAllowanceUsedUp(): boolean;
}

/**
 * 2.x only: the transaction itself says energy flows although the connector
 * still shows Preparing. A 2.x session has no StartTransaction.conf to move
 * Preparing to Charging, so a session begun with the cable in (its Started
 * event already reports chargingState Charging) would offer 0 W and every
 * periodic sample would read 0. Energy flows when the id token is authorised,
 * the cable is in and the EV asks for energy, the last reported chargingState
 * is Charging, and nothing holds the offer (a suspension, a refused id, an
 * ended authorisation). A charging-profile limit of 0 still resolves to 0 W
 * in the resolver. No status is written and no frame is sent.
 */
export function energyFlowsByTransaction(c: EnergyFlowSource): boolean {
  const tx = c.transaction;
  return (
    c.status === OCPPStatus.Preparing &&
    tx !== null &&
    tx.stopTime === null &&
    tx.cpTransactionId !== undefined &&
    tx.awaitingAuthorization !== true &&
    tx.authorizationEnded !== true &&
    (tx.cpLastTransactionEventChargingState ?? tx.startChargingState) ===
      "Charging" &&
    c.evConnection === "connected-ready" &&
    !c.energyOfferSuspended &&
    !c.invalidIdAllowanceUsedUp()
  );
}
