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
  /** Somebody comes to the connector without a cable. */
  | { readonly type: "occupy" }
  /** The connector is given back: nobody is at it and no cable is in it. */
  | { readonly type: "vacate" }
  | { readonly type: "startSession" }
  | { readonly type: "endSession" }
  | { readonly type: "setEnergyTransfer"; readonly to: EnergyTransfer }
  | { readonly type: "raiseFault" }
  | { readonly type: "clearFault" }
  | { readonly type: "reserve" }
  | { readonly type: "endReservation" };

/**
 * The next facts. An input that means nothing now (a vacate or an energy
 * change against the session state) returns the same object.
 */
export function reduceConnectorFacts(
  facts: ConnectorFacts,
  input: ConnectorInput,
): ConnectorFacts {
  switch (input.type) {
    case "plugIn":
      return { ...facts, cable: "plugged" };
    case "unplug":
      // Without a session the connector is left with the cable.
      return facts.session
        ? { ...facts, cable: "unplugged" }
        : left({ ...facts, cable: "unplugged" });
    case "occupy":
      return { ...facts, occupied: true };
    case "vacate":
      return facts.session ? facts : left({ ...facts, cable: "unplugged" });
    case "startSession":
      return facts.session
        ? facts
        : { ...facts, finishing: false, session: { energyTransfer: "idle" } };
    case "endSession":
      return facts.session
        ? { ...facts, finishing: true, session: null }
        : facts;
    case "setEnergyTransfer":
      return facts.session
        ? { ...facts, session: { energyTransfer: input.to } }
        : facts;
    case "raiseFault":
      return { ...facts, faulted: true };
    case "clearFault":
      return { ...facts, faulted: false };
    case "reserve":
      return { ...facts, reserved: true };
    case "endReservation":
      return { ...facts, reserved: false };
  }
}

const left = (facts: ConnectorFacts): ConnectorFacts => ({
  ...facts,
  occupied: false,
  finishing: false,
});

/** The facts of a connector plus what its surroundings impose on it. */
export interface ConnectorView extends ConnectorFacts {
  /** Station, EVSE and connector are all operative. */
  readonly operative: boolean;
}

export type ConnectorPhase =
  | "faulted"
  | "inSession"
  | "unavailable"
  | "reserved"
  | "finishing"
  | "occupied"
  | "free";

/** The first that applies, in the order of the type above. */
export function connectorPhaseOf(view: ConnectorView): ConnectorPhase {
  if (view.faulted) return "faulted";
  if (view.session) return "inSession";
  if (!view.operative) return "unavailable";
  if (view.reserved) return "reserved";
  if (view.finishing) return "finishing";
  if (view.occupied || view.cable === "plugged") return "occupied";
  return "free";
}
