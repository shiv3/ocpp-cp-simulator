import type {
  DiagnosticsStatus,
  FirmwareStatus,
  UploadLogStatus,
} from "../types/FirmwareLogStatus";

/**
 * Something the station reports that is not about one connector's state or a
 * transaction. The domain publishes it once, version-neutral; each protocol
 * handler turns it into its own wire message (or logs that its version has
 * none). One variant per message family moves onto this port at a time
 * (design M10).
 */
export type StationEvent = StatusReport;

/** The status notifications of an update, a log upload or a diagnostics
 *  upload. */
export type StatusReport =
  | FirmwareStatusReported
  | SignedFirmwareStatusReported
  | LogStatusReported
  | DiagnosticsStatusReported;

/** FirmwareStatusNotification. `requestId` is carried on 2.x (from the
 *  accepted UpdateFirmware when omitted); 1.6 and SOAP drop it (#345). */
export interface FirmwareStatusReported {
  readonly kind: "firmwareStatus";
  readonly status: FirmwareStatus;
  readonly requestId?: number;
}

/** 1.6 Security Whitepaper SignedFirmwareStatusNotification. 2.x sends the
 *  ordinary FirmwareStatusNotification, SOAP nothing. */
export interface SignedFirmwareStatusReported {
  readonly kind: "signedFirmwareStatus";
  readonly status: FirmwareStatus;
  readonly requestId?: number;
}

/** LogStatusNotification (Security Whitepaper / 2.0.1 N01). */
export interface LogStatusReported {
  readonly kind: "logStatus";
  readonly status: UploadLogStatus;
  readonly requestId?: number;
}

/** 1.6 DiagnosticsStatusNotification. 2.x and 1.5 SOAP have none. */
export interface DiagnosticsStatusReported {
  readonly kind: "diagnosticsStatus";
  readonly status: DiagnosticsStatus;
}
