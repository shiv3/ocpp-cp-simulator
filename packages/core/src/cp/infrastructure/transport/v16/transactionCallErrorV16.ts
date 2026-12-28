// The OCPP 1.6 §3.7.1 resend of a transaction-related message after a
// CALLERROR (#527) and its discard limits, split out of SerialCallQueueV16
// (#877). The queue state stays in SerialCallQueueV16; this reaches it only
// through the context below.
import type { StartTransactionRequest as StartTransactionRequestV16 } from "@open-ocpp-stack/ocpp-ts/model/v16";
import type { OcppMessageRequestPayload } from "../OCPPWebSocket";
import type { Transaction } from "../../../domain/connector/Transaction";
import { isRunningTransactionStartedBy } from "../../../domain/connector/Transaction";
import type { TransactionMessageFailure } from "../../../domain/charge-point/ChargePointEvents";
import { MAX_TIMER_MS } from "../../../shared/timers";
import type { SimClock } from "../../../shared/clock";
import { ResendDeadlines } from "../../../domain/services/ResendDeadlines";
import { timersOf } from "../../../domain/services/StationTimers";
import { LogType } from "../../../shared/Logger";
import { OCPPAction, OCPPStatus } from "../../../domain/types/OcppTypes";
import {
  UNKNOWN_TRANSACTION_ID,
  isRetriedOnCallError,
  requestConnectorId,
  type OCPPRequest,
  type SerialEntry,
  type StartRef,
} from "./outboundRequestsV16";
import type { SerialCallQueueV16Context } from "./serialCallQueueV16";

/** What the resend needs from the serial queue; every member reads the
 *  queue's current state (the arrays are reassigned there). */
export interface TransactionCallErrorContextV16 {
  readonly chargePoint: SerialCallQueueV16Context["chargePoint"];
  readonly webSocket: SerialCallQueueV16Context["webSocket"];
  readonly logger: SerialCallQueueV16Context["logger"];
  readonly clock: () => SimClock;
  readonly serialQueue: () => SerialEntry[];
  readonly setSerialQueue: (queue: SerialEntry[]) => void;
  /** `_held ??= []` of the queue: the held list, created when absent. */
  readonly ensureHeld: () => SerialEntry[];
  readonly isCallAllowed: (action: OCPPAction) => boolean;
  readonly salvageOrDiscard: (entry: SerialEntry, reason: string) => void;
  readonly holdToOfflineQueue: (reason: string) => void;
  readonly interceptOutgoing: (
    action: OCPPAction,
    payload: OcppMessageRequestPayload,
    onDropped?: (reason: string) => void,
  ) => OcppMessageRequestPayload | undefined | "dropped";
  readonly pumpSerialQueue: () => void;
  readonly generateMessageId: () => string;
  readonly releaseHold: () => void;
  readonly hasMessageWaitingOn: (ref: StartRef) => boolean;
  readonly recordStartOutcome: (
    start: StartTransactionRequestV16,
    connectorId: number,
    transactionId: number,
  ) => void;
}

/** Why a transmission failed: a CALLERROR, or no answer in time (#1692). */
export interface TransactionMessageFailureV16 {
  readonly reason: TransactionMessageFailure;
  readonly errorCode?: string;
}

export class TransactionCallErrorV16 {
  /** The resends waiting out their retry interval, as deadlines of the
   *  station's timers. */
  readonly resends: ResendDeadlines<SerialEntry>;
  /** #1692: the message whose resend the hold was made for. */
  private heldFor: object | undefined;

  constructor(private readonly ctx: TransactionCallErrorContextV16) {
    this.resends = new ResendDeadlines(
      timersOf(ctx.chargePoint),
      "transactionResendV16",
      (resend) => this.resendDue(resend),
    );
  }

  /**
   * #527, OCPP 1.6 Part 2 §3.7.1: a CALLERROR answering StartTransaction.req,
   * StopTransaction.req or a MeterValues.req of a transaction is a failure to
   * process it. No answer within the CALL timeout is a failure to deliver it
   * and is handled the same way (#1692, as on 2.x since #529; OCPP-J errata
   * 3.1 names that retry). The station sends the same message again under a new message
   * id, through the serial queue, waiting `TransactionMessageRetryInterval`
   * seconds times the number of transmissions so far, until
   * `TransactionMessageAttempts` transmissions failed; then it discards the
   * message and carries on. The transaction stays as it is either way,
   * running or ended, as on 2.x (#490).
   *
   * A discarded StartTransaction.req leaves the transaction without a CSMS
   * id: its MeterValues.req and StopTransaction.req then carry `-1` (1.6
   * errata 3.18), and a connector still in Preparing goes
   * to Charging, as when StopTransactionOnInvalidId=false keeps a rejected
   * start running.
   *
   * §3.7 asks for chronological delivery ("The delivery of new
   * transaction-related messages SHALL wait until the queue has been
   * emptied"), so the transaction-related messages that follow a failed one
   * wait for it (#565): `_held`, released when the resend is answered,
   * discarded, dropped or timed out (`releaseHold`), moved behind it to the
   * offline queue when it leaves for there (`holdToOfflineQueue`). A
   * StartTransaction.req resend is sent even if its transaction stopped
   * meanwhile: the StopTransaction.req follows it, with the id its conf
   * assigns or `-1` once it is discarded (1.6 errata 3.18,
   * `applyStartOutcome`). Both settings are read here, so a
   * ChangeConfiguration applies to the next failure; `discardResendPastLimit`
   * applies the limit to a resend already waiting too.
   */
  public onTransactionMessageFailure(
    request: OCPPRequest,
    failure: TransactionMessageFailureV16,
  ): void {
    const attempt = request.attempt ?? 1;
    const payload = request.payload as { transactionId?: number };
    const connectorId = requestConnectorId(request);
    const report = {
      connectorId,
      // StartTransaction.req has no id yet: the 1.6 placeholder stands in.
      transactionId: String(payload.transactionId ?? 0),
      action: request.action as
        "StartTransaction" | "StopTransaction" | "MeterValues",
      ...failure,
    };
    const why =
      failure.reason === "timeout"
        ? "no answer"
        : `CALLERROR ${failure.errorCode}`;
    // The transaction this StartTransaction.req started, if it still runs:
    // its `0` placeholder is now one the CSMS failed to process (#491).
    let startedTransaction: Transaction | null = null;
    if (request.action === OCPPAction.StartTransaction) {
      const connector = this.ctx.chargePoint.getConnector(connectorId);
      const current = connector?.transaction;
      const start = request.payload as StartTransactionRequestV16;
      if (connector && isRunningTransactionStartedBy(current, start)) {
        startedTransaction = current;
        if (failure.reason === "callError") connector.markStartCallError();
      }
    }
    const config = this.ctx.chargePoint.configuration;
    const attempts = Math.max(1, config.transactionMessageAttempts());
    if (attempt >= attempts) {
      this.ctx.chargePoint.notifyTransactionMessageRejected({
        ...report,
        attempt,
      });
      this.ctx.logger.warn(
        `${request.action} of transaction ${report.transactionId} discarded after ${attempt} attempt(s): ${why}`,
        LogType.TRANSACTION,
      );
      this.ctx.chargePoint.notifyTransactionMessageDiscarded({
        ...report,
        attempts: attempt,
      });
      if (request.action === OCPPAction.StartTransaction) {
        this.discardedStart(
          request.payload as StartTransactionRequestV16,
          connectorId,
        );
      }
      if (startedTransaction) {
        this.proceedWithoutStartConf(
          connectorId,
          request.payload as StartTransactionRequestV16,
        );
      }
      // The last attempt failed: what waited behind it goes on (§3.7.1: "the
      // Charge Point SHOULD discard the message and continue with the next
      // transaction-related message").
      this.ctx.releaseHold();
      return;
    }
    const delayMs = Math.min(
      Math.max(0, config.transactionMessageRetryInterval()) * attempt * 1000,
      MAX_TIMER_MS,
    );
    this.ctx.logger.warn(
      `${request.action} of transaction ${report.transactionId} failed (${why}); attempt ${attempt + 1}/${attempts} in ${delayMs / 1000}s`,
      LogType.TRANSACTION,
    );
    const resend: SerialEntry = {
      action: request.action,
      id: request.id,
      payload: request.payload as OcppMessageRequestPayload,
      ...(request.connectorId != null && { connectorId: request.connectorId }),
      attempt: attempt + 1,
      lastFailure: failure.reason,
      ...(failure.errorCode !== undefined && {
        lastErrorCode: failure.errorCode,
      }),
      ...(request.message && { message: request.message }),
      ...(request.startRef && { startRef: request.startRef }),
    };
    // #565, §3.7: the messages after this one wait for it. Those already
    // queued behind it in the serial queue join them, in order.
    const held = this.ctx.ensureHeld();
    this.heldFor = request.message;
    const queued = this.ctx.serialQueue().filter(isRetriedOnCallError);
    if (queued.length > 0) {
      this.ctx.setSerialQueue(
        this.ctx.serialQueue().filter((entry) => !isRetriedOnCallError(entry)),
      );
      held.push(...queued);
    }
    this.resends.arm(resend, delayMs);
    // After the deadline is armed: a listener closing the link must find it
    // in `resends`, or it would fire after the close.
    this.ctx.chargePoint.notifyTransactionMessageRejected({
      ...report,
      attempt,
    });
    // Nobody refused it: the transaction goes on, as when the station is
    // offline, and the answer to the resend decides.
    if (startedTransaction && failure.reason === "timeout") {
      this.proceedWithoutStartConf(
        connectorId,
        request.payload as StartTransactionRequestV16,
      );
    }
  }

  /**
   * #1692: a transmission of `message` got its CALLRESULT, maybe after its
   * timeout: the message is delivered. A resend that is not on the wire yet is
   * not needed any more, and what waited behind it goes on. The hold of
   * another message stays (#839).
   */
  public messageDelivered(message: object): void {
    for (const [key, resend] of this.resends.entries())
      if (resend.message === message) this.resends.cancel(key);
    this.ctx.setSerialQueue(
      this.ctx.serialQueue().filter((entry) => entry.message !== message),
    );
    if (this.heldFor !== message) return;
    this.heldFor = undefined;
    this.ctx.releaseHold();
  }

  /** A resend falls due. */
  private resendDue(resend: SerialEntry): void {
    // The boot gate closed meanwhile (a BootNotification answered
    // Pending): sendRequest would drop the resend. It waits in the
    // offline queue for the next Accepted instead, as on a close.
    if (!this.ctx.isCallAllowed(resend.action)) {
      this.ctx.salvageOrDiscard(resend, "boot gate");
      this.ctx.holdToOfflineQueue("boot gate");
      return;
    }
    // A resend is a new transmission: the behaviors see it again, starting
    // from the payload as built (the same rule as a replay from the offline
    // queue, and as on 2.x).
    let wire: OcppMessageRequestPayload | undefined;
    if (this.ctx.webSocket.isConnected()) {
      const decision = this.ctx.interceptOutgoing(
        resend.action,
        resend.payload,
      );
      if (decision === "dropped") {
        this.ctx.logger.warn(
          `${resend.action} resend dropped by a behavior's beforeSend; the message is not sent again`,
          LogType.TRANSACTION,
        );
        this.ctx.releaseHold();
        return;
      }
      wire = decision;
    }
    this.ctx.serialQueue().push({
      ...resend,
      ...(wire !== undefined && { wire }),
      id: this.ctx.generateMessageId(),
      intercepted: this.ctx.webSocket.isConnected(),
    });
    this.ctx.pumpSerialQueue();
  }

  /** #565: a StartTransaction.req was discarded: the messages of its
   *  transaction that follow carry `-1` (1.6 errata 3.18: "SHALL send any
   *  Transaction related messages for this transaction ... with a
   *  transactionId = -1"). */
  public discardedStart(
    start: StartTransactionRequestV16,
    connectorId: number,
  ): void {
    // Recorded only for a queued, held or waiting message that takes its id
    // from this Start (#847): a message built after the discard already
    // carries `-1` (`wireTransactionId`) and has no `startRef`, so nothing
    // would ever consume the entry.
    if (
      !this.ctx.hasMessageWaitingOn({
        connectorId,
        idTag: start.idTag,
        startedAt: start.timestamp,
      })
    ) {
      return;
    }
    this.ctx.recordStartOutcome(start, connectorId, UNKNOWN_TRANSACTION_ID);
  }

  /**
   * #527, §3.7.1 resends a message only until it "encountered as many
   * failures" as `TransactionMessageAttempts`. This resend already did, the
   * limit having been lowered while it waited: on its interval, in the serial
   * queue or in the offline queue. It ends as after a last attempt, and a
   * replay carries no last error, which is not persisted. A first
   * transmission (no `attempt` above 1) always goes out.
   */
  public discardResendPastLimit(entry: SerialEntry): boolean {
    const attempt = entry.attempt ?? 1;
    if (attempt <= 1) return false;
    const limit = Math.max(
      1,
      this.ctx.chargePoint.configuration.transactionMessageAttempts(),
    );
    if (attempt <= limit) return false;
    const attempts = attempt - 1;
    const connectorId = requestConnectorId(entry);
    const { transactionId } = entry.payload as { transactionId?: number };
    const report = {
      connectorId,
      // StartTransaction.req has no id yet: the 1.6 placeholder stands in.
      transactionId: String(transactionId ?? 0),
      action: entry.action as
        "StartTransaction" | "StopTransaction" | "MeterValues",
      reason: entry.lastFailure ?? ("callError" as const),
    };
    this.ctx.logger.warn(
      `${entry.action} of transaction ${report.transactionId} discarded after ${attempts} attempt(s): TransactionMessageAttempts is now ${limit}`,
      LogType.TRANSACTION,
    );
    this.ctx.chargePoint.notifyTransactionMessageDiscarded({
      ...report,
      ...(entry.lastErrorCode !== undefined && {
        errorCode: entry.lastErrorCode,
      }),
      attempts,
    });
    if (entry.action === OCPPAction.StartTransaction) {
      this.discardedStart(
        entry.payload as StartTransactionRequestV16,
        connectorId,
      );
      this.proceedWithoutStartConf(
        connectorId,
        entry.payload as StartTransactionRequestV16,
      );
    }
    this.ctx.releaseHold();
    return true;
  }

  /** #527: the StartTransaction.req was discarded; the transaction it
   *  started, still running on the connector, goes on without a
   *  StartTransaction.conf. Checked here, after the discard's listeners ran:
   *  one may have stopped that transaction or started another, which waits
   *  for its own conf. */
  public proceedWithoutStartConf(
    connectorId: number,
    start: StartTransactionRequestV16,
  ): void {
    const connector = this.ctx.chargePoint.getConnector(connectorId);
    if (
      connector?.status === OCPPStatus.Preparing &&
      isRunningTransactionStartedBy(connector.transaction, start)
    ) {
      this.ctx.chargePoint.updateConnectorStatus(
        connectorId,
        OCPPStatus.Charging,
      );
    }
  }
}
