/**
 * The facts of a station (docs/analyses/station-core.md), as plain JSON. No
 * field holds an OCPP 1.6 or 2.x wire value: a status is a projection of the
 * facts (`projections.ts`), made for one protocol version.
 *
 * Nothing in this directory may import anything outside it (the `kernel`
 * layer of scripts/check-package-boundaries.ts).
 */

export type CableState = "unplugged" | "plugged";

/** What the energy path of an open session does. */
export type EnergyTransfer =
  "idle" | "charging" | "suspendedEV" | "suspendedEVSE";

export interface SessionFacts {
  readonly energyTransfer: EnergyTransfer;
}

/** What is true at one connector. */
export interface ConnectorFacts {
  readonly cable: CableState;
  /** Somebody is at the connector without a cable (a bay sensor, a presented
   *  tag). */
  readonly occupied: boolean;
  /** A session ended here and the connector has not been left yet. */
  readonly finishing: boolean;
  readonly faulted: boolean;
  readonly reserved: boolean;
  /** The open session, or null. */
  readonly session: SessionFacts | null;
}

export function initialConnectorFacts(): ConnectorFacts {
  return {
    cable: "unplugged",
    occupied: false,
    finishing: false,
    faulted: false,
    reserved: false,
    session: null,
  };
}
