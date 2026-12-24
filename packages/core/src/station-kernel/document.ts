/**
 * The facts of a station (docs/analyses/station-core.md), as plain JSON. No
 * field holds an OCPP 1.6 or 2.x wire value: a status is a projection of the
 * facts (`projections.ts`), made for one protocol version.
 *
 * Nothing in this directory may import anything outside it (the `kernel`
 * layer of scripts/check-package-boundaries.ts).
 */

export type CableState = "unplugged" | "plugged";

/** What the energy path of a connector does. */
export type EnergyTransfer =
  "idle" | "charging" | "suspendedEV" | "suspendedEVSE";

/** What is true at one connector. */
export interface ConnectorFacts {
  readonly cable: CableState;
  /** Whether the EV asks for energy; means something only with a cable in. */
  readonly evReady: boolean;
  /** A cable is in the connector and it does not show: the connector was given
   *  back all the same, or nothing has followed the plug-in yet. */
  readonly freedWithCable: boolean;
  /** Somebody is at the connector without a cable (a bay sensor, a presented
   *  tag). */
  readonly occupied: boolean;
  /** A session or a presence ended here and the connector has not been left
   *  yet. */
  readonly finishing: boolean;
  readonly faulted: boolean;
  readonly reserved: boolean;
  /** The station does not offer the connector, whatever its availability: it
   *  has not booted yet, lost its CSMS while idle, or is resetting the EVSE. */
  readonly withdrawn: boolean;
  /** The connector was put into use although it is Inoperative. */
  readonly inoperativeOverridden: boolean;
  /** A session is open. */
  readonly inSession: boolean;
  /** The open session does not show: the connector was given a state that
   *  denies it (free, finishing or reserved), or the session has just been
   *  opened on a connector nobody was at. */
  readonly sessionHidden: boolean;
  /** Apart from the session: energy can flow without one. */
  readonly energyTransfer: EnergyTransfer;
  /** The EV side asked for nothing or went away while the session stays: no
   *  energy is offered until it comes back. */
  readonly energyOfferSuspended: boolean;
  /** The CSMS refused the id of the open session and the station keeps the
   *  session: no energy until the session ends. */
  readonly energyHeld: boolean;
}

export function initialConnectorFacts(): ConnectorFacts {
  return {
    cable: "unplugged",
    evReady: true,
    freedWithCable: false,
    occupied: false,
    finishing: false,
    faulted: false,
    reserved: false,
    withdrawn: true,
    inoperativeOverridden: false,
    inSession: false,
    sessionHidden: false,
    energyTransfer: "idle",
    energyOfferSuspended: false,
    energyHeld: false,
  };
}
