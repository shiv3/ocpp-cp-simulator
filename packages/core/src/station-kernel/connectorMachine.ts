import type { ConnectorFacts, EnergyTransfer } from "./document";

/**
 * The connector state machine, as pure functions: `reduceConnectorFacts`
 * changes the facts, `connectorPhaseOf` reads the one version-neutral phase
 * out of them. The phase is never stored, so it cannot disagree with the
 * facts.
 */

/** What happens at a connector. */
export type ConnectorInput =
  | { readonly type: "plugIn" }
  | { readonly type: "unplug" }
  | { readonly type: "setEvReady"; readonly ready: boolean }
  /** Somebody comes to the connector without a cable. */
  | { readonly type: "occupy" }
  /** What went on here is over, but the connector has not been left. */
  | { readonly type: "finish" }
  /** The connector is given back. A cable that is still in it stays. */
  | { readonly type: "vacate" }
  | { readonly type: "startSession" }
  | { readonly type: "endSession" }
  | { readonly type: "setEnergyTransfer"; readonly to: EnergyTransfer }
  | { readonly type: "suspendEnergyOffer"; readonly on: boolean }
  | { readonly type: "holdEnergy"; readonly on: boolean }
  | { readonly type: "raiseFault" }
  | { readonly type: "clearFault" }
  | { readonly type: "reserve" }
  | { readonly type: "endReservation" }
  /** The station stops, or starts again, to offer the connector. */
  | { readonly type: "withdraw" }
  | { readonly type: "offer" }
  /** Show the connector as if its open session were not there, or stop to. */
  | { readonly type: "hideSession"; readonly on: boolean }
  | { readonly type: "overrideInoperative"; readonly on: boolean };

/**
 * The next facts. An input that means nothing now (a vacate during a session)
 * returns the same object.
 */
export function reduceConnectorFacts(
  facts: ConnectorFacts,
  input: ConnectorInput,
): ConnectorFacts {
  switch (input.type) {
    case "plugIn":
      return {
        ...facts,
        cable: "plugged",
        evReady: true,
        freedWithCable: false,
      };
    case "unplug": {
      const next: ConnectorFacts = {
        ...facts,
        cable: "unplugged",
        evReady: true,
        freedWithCable: false,
      };
      // While nothing goes on here, the connector is left with the cable.
      return facts.inSession || facts.energyTransfer !== "idle"
        ? next
        : left(next);
    }
    case "setEvReady":
      return { ...facts, evReady: input.ready };
    case "occupy":
      return {
        ...facts,
        occupied: true,
        finishing: false,
        freedWithCable: false,
      };
    case "finish":
      return showsSession(facts) ? facts : { ...left(facts), finishing: true };
    case "vacate":
      return showsSession(facts)
        ? facts
        : { ...left(facts), freedWithCable: facts.cable === "plugged" };
    case "startSession":
      return facts.inSession
        ? facts
        : {
            ...facts,
            finishing: false,
            inSession: true,
            sessionHidden: false,
          };
    case "endSession":
      return facts.inSession
        ? {
            ...facts,
            finishing: true,
            inSession: false,
            sessionHidden: false,
            energyTransfer: "idle",
          }
        : facts;
    case "setEnergyTransfer": {
      // Whoever asks for energy during a hold gets none: the station holds it.
      const held =
        input.to === "charging" && facts.energyHeld && facts.inSession;
      return { ...facts, energyTransfer: held ? "suspendedEVSE" : input.to };
    }
    case "suspendEnergyOffer":
      return { ...facts, energyOfferSuspended: input.on };
    case "holdEnergy":
      return { ...facts, energyHeld: input.on };
    case "raiseFault":
      return { ...facts, faulted: true };
    case "clearFault":
      return { ...facts, faulted: false };
    case "reserve":
      return { ...facts, reserved: true };
    case "endReservation":
      return { ...facts, reserved: false };
    case "hideSession":
      return { ...facts, sessionHidden: input.on && facts.inSession };
    case "withdraw":
      return { ...facts, withdrawn: true };
    case "offer":
      return { ...facts, withdrawn: false };
    case "overrideInoperative":
      return { ...facts, inoperativeOverridden: input.on };
  }
}

const showsSession = (facts: ConnectorFacts): boolean =>
  facts.inSession && !facts.sessionHidden;

const left = (facts: ConnectorFacts): ConnectorFacts => ({
  ...facts,
  occupied: false,
  finishing: false,
  energyTransfer: "idle",
});

/** The facts of a connector plus what its surroundings impose on it. */
export interface ConnectorView extends ConnectorFacts {
  /** Station, EVSE and connector are all operative. */
  readonly operative: boolean;
  /** Another connector of the EVSE is in use, and the station shows it here
   *  (OCPP 1.6; 2.x has the EVSE for it). */
  readonly blocked: boolean;
}

export type ConnectorPhase =
  | "faulted"
  | "inUse"
  | "unavailable"
  | "reserved"
  | "finishing"
  | "occupied"
  | "blocked"
  | "free";

/**
 * The first that applies. A connector the station withdrew shows nothing of
 * what goes on at it, a fault included. An open session outranks an Inoperative
 * availability (the change waits for the session to end, OCPP 1.6 §5.2).
 */
export function connectorPhaseOf(view: ConnectorView): ConnectorPhase {
  if (view.withdrawn) return "unavailable";
  if (view.faulted) return "faulted";
  if (showsSession(view) || view.energyTransfer !== "idle") return "inUse";
  if (!view.operative && !view.inoperativeOverridden) return "unavailable";
  if (view.reserved) return "reserved";
  if (view.finishing) return "finishing";
  if (view.occupied) return "occupied";
  if (view.cable === "plugged" && !view.freedWithCable) return "occupied";
  return view.blocked ? "blocked" : "free";
}
