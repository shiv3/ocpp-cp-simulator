import { OCPPStatus } from "../types/OcppTypes";
import type { Transaction } from "./Transaction";
import type { EvConnectionState } from "./EvConnection";
import type { OperatingPoint } from "./OperatingPoint";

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

/**
 * Whether the CSMS takes the session to be `Charging`: the connector says so,
 * or on 2.x the transaction does while the connector still shows `Preparing`.
 * A pause, by the vehicle or by the EVSE, is a change from this (E02.FR.13).
 */
export function isCharging(c: EnergyFlowSource): boolean {
  return c.status === OCPPStatus.Charging || energyFlowsByTransaction(c);
}

/** The session is charging or held by the EVSE: a limit of 0 can pause it, or
 *  its end resume it. */
export function limitCanPause(c: EnergyFlowSource): boolean {
  return isCharging(c) || c.status === OCPPStatus.SuspendedEVSE;
}

/** Whether a charging limit of 0 W is in force: the EVSE holds the energy
 *  back. A V2X period that discharges has an import cap of 0 and is not a pause
 *  (#1159). */
export function heldByLimit(c: { operatingPoint(): OperatingPoint }): boolean {
  const { scheduleLimitW, dischargeRequestW } = c.operatingPoint();
  return scheduleLimitW <= 0 && dischargeRequestW <= 0;
}
