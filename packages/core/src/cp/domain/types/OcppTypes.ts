import type { OCPPErrorCodeV16 } from "@ocpp-cp-simulator/ocpp/index";
import type {
  BootNotificationRequest as BootNotificationRequestV16,
  ReserveNowRequest as ReserveNowRequestV16,
  ReserveNowResponse as ReserveNowResponseV16,
  CancelReservationRequest as CancelReservationRequestV16,
  CancelReservationResponse as CancelReservationResponseV16,
} from "@open-ocpp-stack/ocpp-ts/model/v16";
import { LogLevel, LogType } from "../../shared/Logger";
import { OCPPStatus } from "@ocpp-cp-simulator/contracts/connectorStatus";

// Defined in `packages/contracts/src` (#578); re-exported for the existing import sites.
export { OCPPStatus };

/** The message type id, the first element of every OCPP-J frame. 2-4 exist
 *  in every OCPP-J version; 5 and 6 only in OCPP 2.1 (Part 4 §4.1.3). */
export enum OCPPMessageType {
  CALL = 2,
  CALLRESULT = 3,
  CALLERROR = 4,
  /** OCPP 2.1 CALLRESULTERROR: a caller's answer to a CALLRESULT it cannot accept. */
  CALLRESULTERROR = 5,
  /** OCPP 2.1 SEND: an unconfirmed message, never answered. */
  SEND = 6,
}

/**
 * Subset of `OCPPStatus` valid for `connectorId = 0` (the Charge Point main
 * controller), per OCPP 1.6J §7.7:
 *
 * > Status for the Charge Point main controller is a subset of the
 * > enumeration: Available, Unavailable or Faulted.
 *
 * Type-narrowing `ChargePoint._status` to this triplet stops the rest of
 * the code from accidentally driving the CP into `Charging` / `Preparing` /
 * `Reserved` etc. — those belong to individual connectors (id > 0).
 */
export type ChargePointStatus =
  OCPPStatus.Available | OCPPStatus.Unavailable | OCPPStatus.Faulted;

/**
 * Returns `true` if `status` is a valid `ChargePointStatus`. Useful when
 * narrowing untyped input (e.g. a status value coming in via
 * `updateConnectorStatus(0, …)` whose signature still has to accept the
 * wider `OCPPStatus` for back-compat).
 */
export function isChargePointStatus(
  status: OCPPStatus,
): status is ChargePointStatus {
  return (
    status === OCPPStatus.Available ||
    status === OCPPStatus.Unavailable ||
    status === OCPPStatus.Faulted
  );
}

export type OCPPAvailability = "Operative" | "Inoperative";

/**
 * Charge Point error codes — used in StatusNotification.req errorCode field
 * (OCPP 1.6 §7.6). `NoError` is the default when no fault is present;
 * other values are paired with `ChargePointStatus.Faulted` or used as a
 * warning while the connector is in Preparing/SuspendedEV/SuspendedEVSE/
 * Finishing (e.g. `EVCommunicationError`).
 */
export type ChargePointErrorCode =
  | "ConnectorLockFailure"
  | "EVCommunicationError"
  | "GroundFailure"
  | "HighTemperature"
  | "InternalError"
  | "LocalListConflict"
  | "NoError"
  | "OtherError"
  | "OverCurrentFailure"
  | "OverVoltage"
  | "PowerMeterFailure"
  | "PowerSwitchFailure"
  | "ReaderFailure"
  | "ResetFailure"
  | "UnderVoltage"
  | "WeakSignal";

export interface StatusNotificationOptions {
  errorCode?: string;
  info?: string;
  vendorErrorCode?: string;
  vendorId?: string;
  timestamp?: Date;
  /**
   * Not a StatusNotification field. OCPP 2.x: `false` also sends the
   * TransactionEvent(Updated) for the charging state `status` names, as a
   * change of the connector would; by default a raw message changes nothing
   * and announces nothing.
   */
  suppressChargingStateTransactionEvent?: boolean;
  /**
   * Not a StatusNotification field: the status change is sent even when the
   * capability profile enforces the OCPP 1.6 §4.9 transition table and the
   * change is not in it (#618). It does not count for
   * {@link hasStatusNotificationOptions}: on its own it keeps the normal path
   * (connector updated, then reported), which is the path it applies to.
   */
  allowInvalidTransition?: boolean;
}

export function hasStatusNotificationOptions(
  opts: StatusNotificationOptions | undefined,
): opts is StatusNotificationOptions {
  return (
    opts !== undefined &&
    (opts.errorCode !== undefined ||
      opts.info !== undefined ||
      opts.vendorErrorCode !== undefined ||
      opts.vendorId !== undefined ||
      opts.timestamp !== undefined ||
      opts.suppressChargingStateTransactionEvent !== undefined)
  );
}

export const ALL_CHARGE_POINT_ERROR_CODES: ChargePointErrorCode[] = [
  "ConnectorLockFailure",
  "EVCommunicationError",
  "GroundFailure",
  "HighTemperature",
  "InternalError",
  "LocalListConflict",
  "NoError",
  "OtherError",
  "OverCurrentFailure",
  "OverVoltage",
  "PowerMeterFailure",
  "PowerSwitchFailure",
  "ReaderFailure",
  "ResetFailure",
  "UnderVoltage",
  "WeakSignal",
];

/** Codes a Faulted status can carry: a fault has an error to report (§7.6). */
export const FAULT_ERROR_CODES: ChargePointErrorCode[] =
  ALL_CHARGE_POINT_ERROR_CODES.filter((code) => code !== "NoError");

export enum OCPPAction {
  // Core actions
  Authorize = "Authorize",
  BootNotification = "BootNotification",
  ChangeAvailability = "ChangeAvailability",
  ChangeConfiguration = "ChangeConfiguration",
  ClearCache = "ClearCache",
  DataTransfer = "DataTransfer",
  GetConfiguration = "GetConfiguration",
  Heartbeat = "Heartbeat",
  MeterValues = "MeterValues",
  RemoteStartTransaction = "RemoteStartTransaction",
  RemoteStopTransaction = "RemoteStopTransaction",
  Reset = "Reset",
  StartTransaction = "StartTransaction",
  StatusNotification = "StatusNotification",
  StopTransaction = "StopTransaction",
  UnlockConnector = "UnlockConnector",
  // FirmwareManagement actions
  GetDiagnostics = "GetDiagnostics",
  DiagnosticsStatusNotification = "DiagnosticsStatusNotification",
  FirmwareStatusNotification = "FirmwareStatusNotification",
  UpdateFirmware = "UpdateFirmware",
  // LocalAuthListManagement actions
  GetLocalListVersion = "GetLocalListVersion",
  SendLocalList = "SendLocalList",
  // Reservation actions
  CancelReservation = "CancelReservation",
  ReserveNow = "ReserveNow",
  // SmartCharging actions
  ClearChargingProfile = "ClearChargingProfile",
  GetCompositeSchedule = "GetCompositeSchedule",
  SetChargingProfile = "SetChargingProfile",
  // RemoteTrigger actions
  TriggerMessage = "TriggerMessage",
  // Security extension (1.6 Security Whitepaper)
  SecurityEventNotification = "SecurityEventNotification",
  SignCertificate = "SignCertificate",
  CertificateSigned = "CertificateSigned",
  DeleteCertificate = "DeleteCertificate",
  GetInstalledCertificateIds = "GetInstalledCertificateIds",
  InstallCertificate = "InstallCertificate",
  ExtendedTriggerMessage = "ExtendedTriggerMessage",
  SignedUpdateFirmware = "SignedUpdateFirmware",
  SignedFirmwareStatusNotification = "SignedFirmwareStatusNotification",
  LogStatusNotification = "LogStatusNotification",
  GetLog = "GetLog",
  // Fake actions
  CallResult = "CallResult",
}

export enum OcppFeatureProfile {
  // Basic Charge Point functionality comparable with OCPP 1.5 [OCPP1.5]
  // without support for firmware updates, local authorization list management and reservations.
  Core = "Core",
  // Support for firmware update management and diagnostic log file download.
  FirmwareManagement = "FirmwareManagement",
  // Features to manage the local authorization list in Charge Points.
  LocalAuthListManagement = "LocalAuthListManagement",
  // Support for reservation of a Charge Point.
  Reservation = "Reservation",
  // Support for basic Smart Charging, for instance using control pilot.
  SmartCharging = "SmartCharging",
  // Support for remote triggering of Charge Point initiated messages
  RemoteTrigger = "RemoteTrigger",
}

export type OcppConfigurationKey = {
  key: string;
  readonly: boolean;
  value?: string;
};

export type OCPPErrorCode = OCPPErrorCodeV16;

export type BootNotification = BootNotificationRequestV16;

/**
 * Why a 2.x station sends a BootNotification (BootReasonEnumType, 2.0.1 ed4
 * Part 2 section 3.5, B01.FR.09). OCPP 1.6 has no such field and ignores it.
 */
export type BootReason =
  | "PowerUp"
  | "RemoteReset"
  | "ScheduledReset"
  | "LocalReset"
  | "Triggered"
  | "FirmwareUpdate";

export const DefaultBootNotification: BootNotification = {
  chargeBoxSerialNumber: "123456",
  chargePointModel: "Model",
  chargePointSerialNumber: "123456",
  chargePointVendor: "Vendor",
  firmwareVersion: "1.0",
  iccid: "",
  imsi: "",
  meterSerialNumber: "123456",
  meterType: "",
};

// Re-export Logger types for convenience
export { LogLevel, LogType };

// ============================================
// Reservation Profile Types (OCPP 1.6)
// ============================================

/**
 * ReserveNow response status values
 */
export enum ReservationStatus {
  Accepted = "Accepted",
  Faulted = "Faulted",
  Occupied = "Occupied",
  Rejected = "Rejected",
  Unavailable = "Unavailable",
}

/**
 * CancelReservation response status values
 */
export enum CancelReservationStatus {
  Accepted = "Accepted",
  Rejected = "Rejected",
}

export type ReserveNow = ReserveNowRequestV16;
export type ReserveNowResponseType = ReserveNowResponseV16;
export type CancelReservation = CancelReservationRequestV16;
export type CancelReservationResponseType = CancelReservationResponseV16;

// ============================================
// Smart Charging Profile Types (OCPP 1.6)
// ============================================

/**
 * Charging profile purpose types
 */
export enum ChargingProfilePurposeType {
  ChargePointMaxProfile = "ChargePointMaxProfile",
  TxDefaultProfile = "TxDefaultProfile",
  TxProfile = "TxProfile",
}

/**
 * Charging profile kind types
 */
export enum ChargingProfileKindType {
  Absolute = "Absolute",
  Recurring = "Recurring",
  Relative = "Relative",
}

/**
 * Charging rate unit types
 */
export enum ChargingRateUnitType {
  W = "W", // Watts
  A = "A", // Amperes
}

/**
 * Recurrency kind types (for Recurring profiles)
 */
export enum RecurrencyKindType {
  Daily = "Daily",
  Weekly = "Weekly",
}
