import type {
  DataTransferData,
  DataTransferResponder,
  DataTransferResult,
} from "../types/DataTransfer";
import type {
  OcppCallOutcome,
  ResolvedOcppCallRequest,
} from "../types/OcppCall";
import type { SecurityEventRaised, StationEvent } from "./StationEvent";
import type { StoredPendingMessage } from "../persistence/PendingMessageRepository";

/** Where scenarios register the responders that answer a CSMS-initiated
 *  DataTransfer.req, one per `vendorId` (#574). */
export interface DataTransferVendorRegistry {
  registerVendor(vendorId: string, responder: DataTransferResponder): void;
  unregisterVendor(vendorId: string): void;
}

export interface IChargePointMessageHandler {
  /** The messages waiting for delivery, as stored rows in replay order; absent
   *  on a handler without a queue (SOAP). */
  pendingRows?(): StoredPendingMessage[];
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
  sendSignCertificate(csr?: string): Promise<void>;
  /**
   * Report a station-level event (firmware, log, diagnostics status and
   * security events); the handler encodes it for its version. A security
   * event is answered with a promise: on 2.x it resolves once the CALL is
   * written, not answered, and rejects with `OcppCallNoAnswerError` when it
   * is dropped; 1.6 resolves once it is queued or the boot gate suppressed
   * it; SOAP only logs it.
   */
  publish(event: SecurityEventRaised): Promise<void>;
  publish(event: StationEvent): void;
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
  /** The ids of the CALLs written to the socket and not answered, timed out or
   *  dropped yet (the wire-quiet wait starts from them). Absent means none. */
  callsAwaitingAnswer?(): readonly string[];
  /** Queue the transaction-related CALL written but not answered (1.6; the
   *  2.x handler queues it on close anyway). Absent means none. */
  queueUnansweredTransactionCall?(): boolean;
  /**
   * #1692: call `done` once the transaction-related CALL now awaiting its
   * answer was answered or timed out (`settled`, before the next CALL goes
   * out), or lost its connection (`closed`). A later call replaces `done`.
   * Returns false, and never calls it, when no such CALL awaits an answer.
   * Implemented on OCPP-J 1.6; absent means none.
   */
  onTransactionCallSettled?(done: (how: "settled" | "closed") => void): boolean;
  onWebSocketClosed(): void;
  flushPendingQueue(): void;
}
