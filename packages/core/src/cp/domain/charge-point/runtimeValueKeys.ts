import { OCPPStatus } from "../types/OcppTypes";

/**
 * Configuration keys of the runtime values a 2.x station publishes as
 * device-model variables (#538), so GetVariables reads them and variable
 * monitors watch them. Read-only, never persisted, 2.x only. A per-EVSE
 * value's key is {@link evseValueKey} of its prefix and the EVSE id, a
 * connector's {@link connectorValueKey}; `ChargePoint.topology` maps the domain
 * connector to both (#628).
 */
export const RUNTIME_VALUE_KEYS = {
  /** `EVSE.Power`: instantaneous active power in W, prefix of a per-EVSE key. */
  evsePower: "EVSEPower",
  /** `EVSE.AvailabilityState`, prefix of a per-EVSE key. */
  evseState: "EVSEAvailabilityState",
  /** `Connector.AvailabilityState`, prefix of a per-connector key. */
  connectorState: "ConnectorAvailabilityState",
  /** `Connector.ConnectorType`, prefix; only where the topology declares it. */
  connectorType: "ConnectorConnectorType",
  /** `ChargingStation.AvailabilityState`. */
  chargingStationAvailabilityState: "ChargingStationAvailabilityState",
  /** `ClockCtrlr.DateTime`: the station clock, read live (#704). */
  clockDateTime: "ClockDateTime",
  /** `LocalAuthListCtrlr.Entries`: the entries of the local list (#704). */
  localAuthListEntries: "LocalAuthListEntries",
  /** `EVSE.AllowReset`: the EVSE can be reset on its own, prefix. */
  evseAllowReset: "EVSEAllowReset",
} as const;

export function evseValueKey(prefix: string, evseId: number): string {
  return `${prefix}${evseId}`;
}

/** The key of connector `connectorId` of the EVSE. Connector 1 has the EVSE's
 *  own number, as before an EVSE could have others. */
export function connectorValueKey(
  prefix: string,
  evseId: number,
  connectorId: number,
): string {
  const key = evseValueKey(prefix, evseId);
  return connectorId === 1 ? key : `${key}.${connectorId}`;
}

/**
 * `ConnectorStatusEnumType`, the values of an `AvailabilityState` variable:
 * it "replicates ConnectorStatus values reported in StatusNotification
 * messages" (Part 2 appendices, variables).
 */
export const V2_CONNECTOR_STATUSES = [
  "Available",
  "Occupied",
  "Reserved",
  "Unavailable",
  "Faulted",
] as const;

export type V2ConnectorStatus = (typeof V2_CONNECTOR_STATUSES)[number];

/** The 2.x connector status a 1.6-style status is reported as. */
export function toV2ConnectorStatus(status: OCPPStatus): V2ConnectorStatus {
  switch (status) {
    case OCPPStatus.Available:
      return "Available";
    case OCPPStatus.Reserved:
      return "Reserved";
    case OCPPStatus.Unavailable:
      return "Unavailable";
    case OCPPStatus.Faulted:
      return "Faulted";
    default:
      return "Occupied";
  }
}

/** `EVSE.AvailabilityState` of an EVSE whose connectors show `statuses`: the
 *  first of these that one of them shows. An EVSE in use is `Occupied` although
 *  its other connectors stay `Available` (2.0.1 G01.FR.08). */
const EVSE_STATUS_ORDER = [
  "Occupied",
  "Reserved",
  "Available",
  "Faulted",
  "Unavailable",
] as const satisfies readonly V2ConnectorStatus[];

export function evseStatusOf(
  statuses: readonly V2ConnectorStatus[],
): V2ConnectorStatus {
  return (
    EVSE_STATUS_ORDER.find((status) => statuses.includes(status)) ??
    "Unavailable"
  );
}
