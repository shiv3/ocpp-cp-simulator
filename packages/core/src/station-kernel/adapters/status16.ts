import { connectorPhaseOf, type ConnectorView } from "../connectorMachine";

export type Status16 =
  | "Available"
  | "Preparing"
  | "Charging"
  | "SuspendedEV"
  | "SuspendedEVSE"
  | "Finishing"
  | "Reserved"
  | "Unavailable"
  | "Faulted";

/** OCPP 1.6 ChargePointStatus of a connector, from the neutral view. */
export function project16Status(view: ConnectorView): Status16 {
  switch (connectorPhaseOf(view)) {
    case "faulted":
      return "Faulted";
    case "inSession":
      switch (view.session?.energyTransfer) {
        case "charging":
          return "Charging";
        case "suspendedEV":
          return "SuspendedEV";
        case "suspendedEVSE":
          return "SuspendedEVSE";
        default:
          // A session whose StartTransaction is not answered yet.
          return "Preparing";
      }
    // 1.6 has no EVSE: a connector that cannot be used because its sibling
    // is in use (`blocked`) is reported as not available, like an
    // inoperative one.
    case "unavailable":
    case "blocked":
      return "Unavailable";
    case "finishing":
      return "Finishing";
    case "occupied":
      return "Preparing";
    case "free":
      return "Available";
  }
}
