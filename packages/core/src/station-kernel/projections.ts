import { connectorPhaseOf, type ConnectorView } from "./connectorMachine";
import type { EnergyTransfer } from "./document";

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

const SESSION_STATUS_16: Readonly<Record<EnergyTransfer, Status16>> = {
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
    case "inSession":
      return SESSION_STATUS_16[view.session?.energyTransfer ?? "idle"];
    case "unavailable":
      return "Unavailable";
    case "reserved":
      return "Reserved";
    case "finishing":
      return "Finishing";
    case "occupied":
      return "Preparing";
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
    case "inSession":
    case "finishing":
    case "occupied":
      return "Occupied";
    case "free":
      return "Available";
  }
}
