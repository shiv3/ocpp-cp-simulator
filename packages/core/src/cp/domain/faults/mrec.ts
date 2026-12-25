import type { ChargePointErrorCode } from "../types/OcppTypes";

/**
 * Minimum Required Error Codes (MREC, ChargeX consortium, published at
 * https://inl.gov/chargex/mrec/): the error codes a charging station is
 * expected to report with a stable meaning.
 *
 * The table below is taken from the built-in MREC mapping of EVerest
 * (everest-core `lib/everest/ocpp_module_common/src/error_mapping.cpp`,
 * Apache-2.0, the implementation the issue links through its OCPPmulti
 * reference page). The ChargeX page itself answered HTTP 403 when this was
 * written, so codes that table does not list are NOT guessed: MREC 7, 9, 12,
 * 13, 16, 21 and everything from 27 up are left out until someone confirms
 * them from the ChargeX document.
 *
 * Mapping, as in that table: OCPP 1.6 reports `errorCode` (the closest
 * 1.6 ChargePointErrorCode, `OtherError` when none fits) with
 * `vendorErrorCode` set to the tech code; OCPP 2.x reports the tech code as
 * `techCode` of a NotifyEvent eventData.
 */
export interface MrecEntry {
  /** The MREC number (MREC 1 ... ). */
  readonly id: number;
  /** The code's name without the `MREC<n>` prefix. */
  readonly name: string;
  /** `CX` plus the number zero-padded to three digits. */
  readonly techCode: string;
  /** The OCPP 1.6 `errorCode` it is reported with. */
  readonly errorCode: ChargePointErrorCode;
}

/** `vendorId` EVerest sets on the 1.6 StatusNotification of an MREC error. */
export const MREC_VENDOR_ID = "https://chargex.inl.gov";

function mrec(
  id: number,
  name: string,
  errorCode: ChargePointErrorCode = "OtherError",
): MrecEntry {
  return {
    id,
    name,
    techCode: `CX${String(id).padStart(3, "0")}`,
    errorCode,
  };
}

export const MREC_TABLE: readonly MrecEntry[] = [
  mrec(1, "ConnectorLockFailure", "ConnectorLockFailure"),
  mrec(2, "GroundFailure", "GroundFailure"),
  mrec(3, "HighTemperature", "HighTemperature"),
  mrec(4, "OverCurrentFailure", "OverCurrentFailure"),
  mrec(5, "OverVoltage", "OverVoltage"),
  mrec(6, "UnderVoltage", "UnderVoltage"),
  mrec(8, "EmergencyStop"),
  mrec(10, "InvalidVehicleMode"),
  mrec(11, "CableCheckFault"),
  mrec(14, "PilotFault"),
  mrec(15, "PowerLoss"),
  mrec(17, "EVSEContactorFault"),
  mrec(18, "CableOverTempDerate"),
  mrec(19, "CableOverTempStop"),
  mrec(20, "PartialInsertion"),
  mrec(22, "ResistanceFault"),
  mrec(23, "ProximityFault"),
  mrec(24, "ConnectorVoltageHigh"),
  mrec(25, "BrokenLatch"),
  mrec(26, "CutCable"),
];

const BY_ID = new Map(MREC_TABLE.map((entry) => [entry.id, entry]));

export function mrecById(id: number): MrecEntry | undefined {
  return BY_ID.get(id);
}
