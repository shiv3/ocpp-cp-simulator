import { connectorPhaseOf, type ConnectorView } from "./connectorMachine";
import type { ConnectorFacts, EnergyTransfer } from "./document";

/** OCPP 1.6 `ChargePointStatus` of a connector. */
export type Status16 =
  | "Available"
  | "Preparing"
  | "Charging"
  | "SuspendedEVSE"
  | "SuspendedEV"
  | "Finishing"
  | "Reserved"
  | "Unavailable"
  | "Faulted";

/** OCPP 2.x `ConnectorStatusEnumType`. */
export type Status201 =
  "Available" | "Occupied" | "Reserved" | "Unavailable" | "Faulted";

const IN_USE_16: Readonly<Record<EnergyTransfer, Status16>> = {
  // The session is open and no energy has been offered yet.
  idle: "Preparing",
  charging: "Charging",
  suspendedEV: "SuspendedEV",
  suspendedEVSE: "SuspendedEVSE",
};

export function project16Status(view: ConnectorView): Status16 {
  switch (connectorPhaseOf(view)) {
    case "faulted":
      return "Faulted";
    case "inUse":
      return IN_USE_16[view.energyTransfer];
    case "unavailable":
      return "Unavailable";
    case "reserved":
      return "Reserved";
    case "finishing":
      return "Finishing";
    case "occupied":
      return "Preparing";
    case "blocked":
      return "Unavailable";
    case "free":
      return "Available";
  }
}

export function project201Status(view: ConnectorView): Status201 {
  switch (connectorPhaseOf(view)) {
    case "faulted":
      return "Faulted";
    case "unavailable":
      return "Unavailable";
    case "reserved":
      return "Reserved";
    case "inUse":
    case "finishing":
    case "occupied":
      return "Occupied";
    // The CSMS sees at the EVSE that it is in use (2.0.1 G01.FR.08).
    case "blocked":
    case "free":
      return "Available";
  }
}

/** OCPP 2.x `ChargingStateEnumType`. */
export type ChargingState201 =
  "Charging" | "EVConnected" | "SuspendedEV" | "SuspendedEVSE" | "Idle";

const CHARGING_STATE_201: Readonly<
  Record<Exclude<EnergyTransfer, "idle">, ChargingState201>
> = {
  charging: "Charging",
  suspendedEV: "SuspendedEV",
  suspendedEVSE: "SuspendedEVSE",
};

/** The `chargingState` of the session at a connector. */
export function project201ChargingState(
  facts: ConnectorFacts,
): ChargingState201 {
  if (facts.energyTransfer !== "idle") {
    return CHARGING_STATE_201[facts.energyTransfer];
  }
  return facts.cable === "plugged" ? "EVConnected" : "Idle";
}
