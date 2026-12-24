import type {
  DataTransferData,
  DataTransferResponder,
  DataTransferResult,
} from "../types/DataTransfer";
import type {
  OcppCallOutcome,
  ResolvedOcppCallRequest,
} from "../types/OcppCall";
import type {
  DiagnosticsStatus,
  FirmwareStatus,
  UploadLogStatus,
} from "../types/FirmwareLogStatus";
import type {
  BootNotification,
  BootReason,
  ChargePointErrorCode,
  OCPPStatus,
} from "../types/OcppTypes";
import type {
  MeterSampleOverrides,
  ReadingContext,
} from "../connector/MeterValueBuilder";
import type { TransactionLifecycleEvent } from "./TransactionLifecycleEvent";
import type { MonitoringEvent } from "../monitoring/MonitorEvaluation";
import type {
  IdTokenTypeName,
  TransactionUpdateOptions,
} from "../connector/Transaction";

/** Where scenarios register the responders that answer a CSMS-initiated
 *  DataTransfer.req, one per `vendorId` (#574). */
export interface DataTransferVendorRegistry {
  registerVendor(vendorId: string, responder: DataTransferResponder): void;
  unregisterVendor(vendorId: string): void;
}

export interface AuthorizeSendHooks {
  onWritten?: () => void;
  onDropped?: (reason: string) => void;
}

export interface IChargePointMessageHandler {
  sendBootNotification(
    bootPayload: BootNotification,
    reason?: BootReason,
  ): void;
  sendHeartbeat(): void;
  sendStatusNotification(
    connectorId: number,
    status: OCPPStatus,
    opts?: {
      errorCode?: ChargePointErrorCode;
      info?: string;
      vendorErrorCode?: string;
      vendorId?: string;
      timestamp?: Date;
    },
  ): void;
  /**
   * OCPP 2.x: announce what the energy of the connector's transaction does, as
   * a TransactionEvent(Updated), unless the CSMS was told already. Read from
   * the connector's facts, or from `stated` for a status that was only sent,
   * not taken. Absent on 1.x, which says it with the status.
   */
  sendChargingState?(connectorId: number, stated?: OCPPStatus): void;
  /** `idTokenType` is the OCPP 2.x `IdToken.type` (#599); 1.x ignores it.
   *  `hooks` (OCPP 2.x only, #762): `onWritten` fires when the CALL is on the
   *  wire (it may wait behind another CALL, Part 4 §4.1.1), `onDropped` when it
   *  never gets there. Handlers that do not queue CALLs ignore them. */
  authorize(
    tagId: string,
    idTokenType?: IdTokenTypeName,
    hooks?: AuthorizeSendHooks,
  ): void;
  sendTransactionEvent(event: TransactionLifecycleEvent): void;
  /** A driven OCPP 2.x TransactionEvent(Updated) (#335). 1.6 handlers have
   *  no such message and log a warning instead of sending anything. */
  sendTransactionUpdate(
    connectorId: number,
    options: TransactionUpdateOptions,
  ): void;
  sendMeterValue(
    transactionId: number | undefined,
    connectorId: number,
    context?: ReadingContext,
    overrides?: MeterSampleOverrides,
  ): void;
  /**
   * Station-initiated DataTransfer.req (#348). Resolves with the CSMS's
   * answer, rejects on CALLERROR, on a drop (boot gate, socket closed) or
   * after {@link DATA_TRANSFER_RESPONSE_TIMEOUT_MS}. `data` is sent as-is on
   * 2.0.1 and as a string on 1.6 (a non-string is JSON-encoded).
   */
  sendDataTransfer(
    vendorId: string,
    messageId?: string,
    data?: DataTransferData,
  ): Promise<DataTransferResult>;
  /**
   * Expert OCPP call (#389): send `request.action` with the payload as given.
   * The caller (`ChargePoint.sendOcppCall`) has already checked the action
   * against the version's catalog. Resolves with the CALLRESULT or CALLERROR;
   * rejects with `OcppCallRejectedError` before writing anything (invalid
   * payload without `skipValidation`, boot gate, SOAP) and with
   * `OcppCallNoAnswerError` on a drop, a close or after
   * {@link OCPP_CALL_RESPONSE_TIMEOUT_MS}.
   */
  sendOcppCall(request: ResolvedOcppCallRequest): Promise<OcppCallOutcome>;
  /**
   * Security event (#537). On 2.x, resolves once the CALL is written, not
   * answered, and rejects with `OcppCallNoAnswerError` when it is dropped.
   * 1.6 resolves once it is queued or the boot gate suppressed it; SOAP only
   * logs it.
   */
  sendSecurityEventNotification(type: string, techInfo?: string): Promise<void>;
  /**
   * 1.6 (#734): raise a critical security event now and send it after the
   * next Accepted boot (A04.FR.02). Absent on the other handlers.
   */
  queueSecurityEventNotification?(type: string, techInfo?: string): void;
  /** 1.6 (#734): send the queued security events, oldest first. */
  flushQueuedSecurityEvents?(): void;
  sendSignCertificate(csr?: string): Promise<void>;
  sendDiagnosticsStatusNotification(status: DiagnosticsStatus): void;
  /** FirmwareStatusNotification.req. `requestId` is carried on 2.0.1 (from
   *  the UpdateFirmware that was acked when omitted); 1.6's request has no
   *  such field and drops it (#345). */
  sendFirmwareStatusNotification(
    status: FirmwareStatus,
    requestId?: number,
  ): void;
  /** LogStatusNotification.req (1.6 Security Whitepaper / 2.0.1 N01).
   *  `requestId` defaults to the GetLog that was acked on 2.0.1 (#345). */
  sendLogStatusNotification(status: UploadLogStatus, requestId?: number): void;
  sendSignedFirmwareStatusNotification(
    status: FirmwareStatus,
    requestId?: number,
  ): void;
  /** OCPP 2.x ReservationStatusUpdate.req (H04.FR.01, H01.FR.16/17, #712):
   *  a reservation ended without a transaction. 1.6 has no such message. */
  sendReservationStatusUpdate?(
    reservationId: number,
    status: "Expired" | "Removed",
  ): void;
  /** OCPP 2.x NotifyEvent.req for variable-monitor events (N07, #457):
   *  one request, one eventData per event. 1.6 has no such message. */
  sendNotifyEvent(events: readonly MonitoringEvent[]): void;
  /** OCPP 2.x: queue the NotifyEvent of `events` while offline, for
   *  delivery after the next Boot Accepted (N07.FR.04, N08.FR.03, #538). */
  queueNotifyEvent(events: readonly MonitoringEvent[]): void;
  /** OCPP 2.x: the highest `eventId` still queued, 0 when none (#538). */
  highestQueuedNotifyEventId(): number;
  setBootStatus(
    status:
      | { status: "Idle" }
      | { status: "Accepted" }
      | { status: "Pending" }
      | { status: "Rejected"; retryAfter: Date },
  ): void;
  /**
   * OCPP-J 1.6 §4.2: run `fn`, whose CALLs answer an accepted TriggerMessage,
   * so they pass the boot gate while it is Pending. Absent where the transport
   * has no such gate.
   */
  runTriggered?<T>(fn: () => T): T;
  getDataTransferHandler(): DataTransferVendorRegistry;
  /** #537: whether a transaction message awaits its write, its answer or
   *  a resend, which the CSMS may still settle before a close. Implemented
   *  on 2.x, the only version that reconnects for a renewed client
   *  certificate; absent means none. */
  hasTransactionMessagesInFlight?(): boolean;
  /** #924: whether any message is unsettled: awaiting its write, its answer
   *  or a resend, or sitting in the offline queue. A charge point is only
   *  renamed once this is false, so that nothing is replayed under an
   *  identity the CSMS never saw. Absent means none. */
  hasUnsettledMessages?(): boolean;
  /** Queue the transaction-related CALL written but not answered (1.6; the
   *  2.x handler queues it on close anyway). Absent means none. */
  queueUnansweredTransactionCall?(): boolean;
  onWebSocketClosed(): void;
  flushPendingQueue(): void;
}
