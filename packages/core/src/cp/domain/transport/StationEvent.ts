import type {
  MeterSampleOverrides,
  ReadingContext,
} from "../connector/MeterValueBuilder";
import type {
  IdTokenTypeName,
  TransactionUpdateOptions,
} from "../connector/Transaction";
import type { TransactionLifecycleEvent } from "./TransactionLifecycleEvent";
import type {
  BootNotification,
  BootReason,
  ChargePointErrorCode,
  OCPPStatus,
} from "../types/OcppTypes";
import type { MonitoringEvent } from "../monitoring/MonitorEvaluation";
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
export type StationEvent =
  | StatusReport
  | SecurityEventRaised
  | SecurityEventQueued
  | QueuedSecurityEventsReleased
  | NotifyEventReported
  | NotifyEventQueued
  | MeterValuesSampled
  | BootNotificationDue
  | HeartbeatDue
  | AuthorizeRequested
  | ConnectorStatusReported
  | ReservationEnded
  | TransactionReported
  | TransactionUpdated
  | ChargingStateReported;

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

/** A security event (#537): published, it is answered with a promise that
 *  settles as the version defines (see the handlers). */
export interface SecurityEventRaised {
  readonly kind: "securityEvent";
  readonly type: string;
  readonly techInfo?: string;
}

/** 1.6 (#734): a critical security event raised now, sent after the next
 *  Accepted boot (A04.FR.02). Other versions ignore it. */
export interface SecurityEventQueued {
  readonly kind: "securityEventQueued";
  readonly type: string;
  readonly techInfo?: string;
}

/** 1.6 (#734): the boot was Accepted, so the queued security events go out,
 *  oldest first. Other versions ignore it. */
export interface QueuedSecurityEventsReleased {
  readonly kind: "queuedSecurityEventsReleased";
}

/** 2.x NotifyEvent for variable-monitor events (N07, #457): one request,
 *  one eventData per event. 1.6 and SOAP have no such message. */
export interface NotifyEventReported {
  readonly kind: "notifyEvent";
  readonly events: readonly MonitoringEvent[];
}

/** 2.x (N07.FR.04, N08.FR.03, #538): the same events raised while offline,
 *  queued for delivery after the next Boot Accepted. */
export interface NotifyEventQueued {
  readonly kind: "notifyEventQueued";
  readonly events: readonly MonitoringEvent[];
}

/**
 * A MeterValues report for one connector (0 = the station main meter).
 * `transactionId` is the id the caller already holds; a 1.6 sample still in
 * flight before StartTransaction.conf is resolved by the handler.
 */
export interface MeterValuesSampled {
  kind: "meterValues";
  transactionId: number | undefined;
  connectorId: number;
  context?: ReadingContext;
  overrides?: MeterSampleOverrides;
}

/**
 * The station asks the CSMS to accept it: BootNotification.req. `reason` is
 * the 2.x B01 reason; 1.6 and SOAP have no such field and ignore it.
 */
export interface BootNotificationDue {
  kind: "bootNotification";
  payload: BootNotification;
  reason?: BootReason;
}

/** Heartbeat.req, from the heartbeat timer or an asked-for trigger. */
export interface HeartbeatDue {
  kind: "heartbeat";
}

/**
 * How far one Authorize.req got on its way out, reported to the one waiting
 * for the answer: `onWritten` once the CALL is on the wire (it may wait
 * behind another CALL, Part 4 4.1.1), `onDropped` if it never gets there.
 * OCPP 2.x only (#762); handlers that do not queue CALLs ignore it. The
 * answer itself (Authorize.conf) comes back through the inbound result
 * handler, not through this event.
 */
export interface AuthorizeSendOutcome {
  onWritten?: () => void;
  onDropped?: (reason: string) => void;
}

/**
 * The station asks the CSMS whether an id token may charge: Authorize.req.
 * `idTokenType` is the OCPP 2.x `IdToken.type` (#599); 1.x ignores it.
 */
export interface AuthorizeRequested {
  kind: "authorize";
  tagId: string;
  idTokenType?: IdTokenTypeName;
  outcome?: AuthorizeSendOutcome;
}

/**
 * A connector's status goes to the CSMS: StatusNotification.req. Connector 0
 * is the station (1.6 main controller; 2.x has no such message and the 2.x
 * handler drops it). The handler decides the wire form of the status and
 * the error details.
 */
export interface ConnectorStatusReported {
  kind: "connectorStatus";
  connectorId: number;
  status: OCPPStatus;
  details?: {
    errorCode?: ChargePointErrorCode;
    info?: string;
    vendorErrorCode?: string;
    vendorId?: string;
    timestamp?: Date;
  };
}

/**
 * A reservation ended without a transaction: OCPP 2.x ReservationStatusUpdate
 * (H04.FR.01, H01.FR.16/17, #712). 1.6 and SOAP have no such message.
 */
export interface ReservationEnded {
  kind: "reservationEnded";
  reservationId: number;
  status: "Expired" | "Removed";
}

/**
 * A transaction starts or ends: 1.6 StartTransaction.req or
 * StopTransaction.req, 2.x TransactionEvent Started or Ended. What comes
 * back (the start's transaction id, the CSMS's verdict) arrives through the
 * inbound result handlers and is written to the connector's session, not
 * returned here.
 */
export interface TransactionReported {
  kind: "transaction";
  lifecycle: TransactionLifecycleEvent;
}

/**
 * A driven OCPP 2.x TransactionEvent(Updated) (#335): the trigger reason,
 * meter values, authorization or cable state of the options. 1.6 and SOAP
 * have no such message and warn instead of sending anything.
 */
export interface TransactionUpdated {
  kind: "transactionUpdate";
  connectorId: number;
  options: TransactionUpdateOptions;
}

/**
 * OCPP 2.x: what the energy of the connector's transaction does, as a
 * TransactionEvent(Updated), unless the CSMS was told already. Read from the
 * connector's facts, or from `stated` for a status that was only sent, not
 * taken. 1.x says it with the status and ignores this.
 */
export interface ChargingStateReported {
  kind: "chargingState";
  connectorId: number;
  stated?: OCPPStatus;
}
