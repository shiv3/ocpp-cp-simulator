import type {
  CallResultHandler,
  HandlerContext,
} from "../MessageHandlerRegistry";
import type {
  AuthorizeResponse as AuthorizeResponseV16,
  StartTransactionResponse as StartTransactionResponseV16,
  StopTransactionResponse as StopTransactionResponseV16,
} from "@open-ocpp-stack/ocpp-ts/model/v16";
import type { AuthorizeRequest as AuthorizeRequestV16 } from "@open-ocpp-stack/ocpp-ts/model/v16";
import { OCPPStatus } from "../../../../domain/types/OcppTypes";
import { LogType } from "../../../../shared/Logger";
import type { CsmsAuthorizationResult } from "../../../../domain/auth/StationAuthorization";
import { isRunningTransactionStartedBy } from "../../../../domain/connector/Transaction";

/** OCPP 1.6 idTagInfo → the domain's CSMS verdict (#452). A missing or
 *  unparseable expiryDate means no end date (§7.24). */
export function authorizationResultFromIdTagInfo(idTagInfo: {
  status: string;
  expiryDate?: string;
  parentIdTag?: string;
}): CsmsAuthorizationResult {
  const expiresAt =
    idTagInfo.expiryDate !== undefined ? Date.parse(idTagInfo.expiryDate) : NaN;
  return {
    status: idTagInfo.status,
    ...(Number.isFinite(expiresAt) ? { expiresAt } : {}),
    ...(idTagInfo.parentIdTag !== undefined
      ? { parentId: idTagInfo.parentIdTag }
      : {}),
  };
}

export class StartTransactionResultHandler implements CallResultHandler<StartTransactionResponseV16> {
  /** `idTag` is the one of the StartTransaction.req this conf answers; it
   *  feeds the Authorization Cache (#452, §3.5.1). `startedAt` is that
   *  request's `timestamp`: with `idTag`, it identifies the transaction the
   *  conf belongs to (#527). */
  constructor(
    private connectorId: number,
    private idTag?: string,
    private startedAt?: string,
  ) {}

  handle(payload: StartTransactionResponseV16, context: HandlerContext): void {
    const { transactionId, idTagInfo } = payload;
    if (this.idTag !== undefined) {
      context.chargePoint.recordAuthorizationResult(
        this.idTag,
        authorizationResultFromIdTagInfo(idTagInfo),
      );
    }
    const connector = context.chargePoint.getConnector(this.connectorId);
    // #527: a StartTransaction.req resent after a CALLERROR can be answered
    // after its transaction stopped (StopTransaction.req went out with the
    // `0` placeholder) or after another one began on the connector. The
    // conf belongs to the request's transaction only: the cache update
    // above stands, nothing else here applies to what runs now.
    if (
      this.idTag !== undefined &&
      this.startedAt !== undefined &&
      !isRunningTransactionStartedBy(connector?.transaction, {
        idTag: this.idTag,
        timestamp: this.startedAt,
      })
    ) {
      context.logger.warn(
        `StartTransaction.conf (transactionId ${transactionId}) answers a transaction no longer running on connector ${this.connectorId}; ignoring it`,
        LogType.TRANSACTION,
      );
      return;
    }

    if (idTagInfo.status === "Accepted") {
      if (connector) {
        connector.assignTransactionId(transactionId);
        // #175: a scenario's own explicit `statusChange` node typically
        // drives Preparing -> Charging itself right after StartTransaction
        // is sent (scenario continuation is synchronous; this CALLRESULT
        // is a genuine round trip and consistently arrives after). Only
        // re-drive here — and emit a second StatusNotification.req — if
        // that hasn't already happened.
        // An EV that already said it is not ready (#453, or a vehicle
        // behavior, #835) stays SuspendedEV: the CSMS accepting the
        // transaction does not make the vehicle ask for energy.
        const evHoldsOffer =
          connector.status === OCPPStatus.SuspendedEV &&
          connector.energyOfferSuspended;
        // #1693: a transaction that charged before this conf (it started
        // offline) may be paused by a charging limit of 0 by now.
        const evseHoldsOffer =
          connector.status === OCPPStatus.SuspendedEVSE &&
          connector.currentScheduleLimitWatts() === 0;
        // #871, §4.9 B4: an EV not ready when the transaction starts goes
        // to SuspendedEV directly, its offer held until it is ready.
        if (
          connector.status !== OCPPStatus.Charging &&
          !evHoldsOffer &&
          !evseHoldsOffer &&
          connector.evConnection === "connected-not-ready"
        ) {
          connector.suspendEnergyOffer();
          if (connector.status !== OCPPStatus.SuspendedEV) {
            context.chargePoint.updateConnectorStatus(
              this.connectorId,
              OCPPStatus.SuspendedEV,
            );
          }
        } else if (
          connector.status !== OCPPStatus.Charging &&
          !evHoldsOffer &&
          !evseHoldsOffer
        ) {
          context.logger.info(
            `StartTransaction accepted for connector ${this.connectorId}, transitioning to Charging`,
            LogType.TRANSACTION,
          );
          context.chargePoint.updateConnectorStatus(
            this.connectorId,
            OCPPStatus.Charging,
          );
        } else {
          context.logger.info(
            `StartTransaction accepted for connector ${this.connectorId}; already Charging, skipping redundant StatusNotification`,
            LogType.TRANSACTION,
          );
        }
      }
    } else {
      // Issue #181: §4.8 StopTransactionOnInvalidId — a non-Accepted
      // idTagInfo on StartTransaction.conf either administratively stops
      // the transaction (DeAuthorized, default) or keeps it open and stops
      // only the energy delivery (SuspendedEVSE), per the key's value.
      const status = idTagInfo.status;
      const stopOnInvalid =
        context.chargePoint.configuration.stopTransactionOnInvalidId();
      context.logger.warn(
        `StartTransaction not accepted (${status}) for connector ${this.connectorId}; StopTransactionOnInvalidId=${stopOnInvalid}`,
        LogType.TRANSACTION,
      );
      if (connector) {
        // Record the CSMS-assigned transactionId regardless of outcome —
        // §4.8 guarantees it's present even on rejection, and the
        // DeAuthorized StopTransaction.req below needs it to correlate.
        connector.assignTransactionId(transactionId);
        // #447: the verdict rides on the transaction, so whoever reads the
        // stop below already sees why it happened.
        if (connector.transaction) {
          connector.patchTransaction({ authorizationStatus: status });
        }
        if (stopOnInvalid) {
          context.chargePoint.stopTransaction(connector, "DeAuthorized");
        } else {
          // StopTransactionOnInvalidId=false (errata 3.17, §4.8): the
          // transaction stays open and only the energy delivery stops. With
          // a MaxEnergyOnInvalidId allowance the vehicle charges until it is
          // used up (Charging first), then SuspendedEVSE.
          if (
            context.chargePoint.configuration.maxEnergyOnInvalidId() > 0 &&
            connector.status !== OCPPStatus.Charging
          ) {
            context.chargePoint.updateConnectorStatus(
              this.connectorId,
              OCPPStatus.Charging,
            );
          }
          context.chargePoint.holdEnergyOnInvalidId(connector);
        }
      }
      context.chargePoint.notifyStartTransactionNotAccepted(
        this.connectorId,
        status,
        stopOnInvalid,
      );
    }
  }
}

export class StopTransactionResultHandler implements CallResultHandler<StopTransactionResponseV16> {
  /** `idTag` is the optional one of the StopTransaction.req this conf
   *  answers; with the conf's optional idTagInfo it feeds the
   *  Authorization Cache (#452, §3.5.1). */
  constructor(
    private connectorId: number,
    private idTag?: string,
  ) {}

  handle(payload: StopTransactionResponseV16, context: HandlerContext): void {
    // Before the #367 early return: the cache update concerns the idTag of
    // the request, whatever now runs on the connector.
    if (this.idTag !== undefined && payload.idTagInfo) {
      context.chargePoint.recordAuthorizationResult(
        this.idTag,
        authorizationResultFromIdTagInfo(payload.idTagInfo),
      );
    }
    context.logger.info(
      `Transaction stopped successfully: ${JSON.stringify(payload)}`,
      LogType.TRANSACTION,
    );
    const connector = context.chargePoint.getConnector(this.connectorId);
    // #367: ChargePoint.stopTransaction sets stopTime, stops the meter and
    // clears the connector before StopTransaction.req goes out, so the
    // transaction this CALLRESULT answers is never a live one. A live
    // transaction here began after the request was sent (a late or replayed
    // conf) — clearing it stopped that new session's auto-meter and ended
    // its scenario's Meter Value node early. Leave it alone.
    if (connector?.transaction && connector.transaction.stopTime === null) {
      context.logger.info(
        `StopTransaction.conf arrived after a new transaction began on connector ${this.connectorId}; leaving the new transaction untouched`,
        LogType.TRANSACTION,
      );
      return;
    }
    if (connector) {
      connector.stopTransaction();
      // #175: ChargePoint.stopTransaction() already drove Finishing ->
      // Available (when autoResetToAvailable) synchronously at
      // StopTransaction.req send time, and/or a scenario's own explicit
      // `statusChange` node may have done so since — both happen before
      // this CALLRESULT can possibly arrive. Only re-drive (and re-notify)
      // if the connector genuinely hasn't reached Available yet. A connector
      // the stop left Inoperative (a Scheduled ChangeAvailability applied at
      // the stop, §5.2) stays Unavailable: its StatusNotification must match
      // the availability the Central System set (§4.9). Nor does the answer
      // end a fault that stopped the transaction.
      if (
        connector.autoResetToAvailable &&
        connector.availability === "Operative" &&
        !connector.record.facts.faulted &&
        connector.status !== OCPPStatus.Available
      ) {
        context.chargePoint.updateConnectorStatus(
          this.connectorId,
          OCPPStatus.Available,
        );
      }
    }
  }
}

export class AuthorizeResultHandler implements CallResultHandler<AuthorizeResponseV16> {
  /** `requestPayload` is the original Authorize.req this CALLRESULT answers
   *  — AuthorizeResponseV16 itself carries no idTag, so the handler needs
   *  it from the request to correlate the `authorizeResult` event
   *  (issue #181). Constructed dynamically per-request by
   *  OCPPMessageHandler.handleCallResult, mirroring MeterValuesResultHandler. */
  constructor(private requestPayload?: AuthorizeRequestV16) {}

  handle(payload: AuthorizeResponseV16, context: HandlerContext): void {
    const { idTagInfo } = payload;
    if (idTagInfo.status === "Accepted") {
      context.logger.info("Authorization successful", LogType.TRANSACTION);
    } else {
      context.logger.warn("Authorization failed", LogType.TRANSACTION);
    }
    if (this.requestPayload) {
      // §4.1: update the cache before waking the waiting start.
      context.chargePoint.recordAuthorizationResult(
        this.requestPayload.idTag,
        authorizationResultFromIdTagInfo(idTagInfo),
      );
      context.chargePoint.notifyAuthorizeResult(
        this.requestPayload.idTag,
        idTagInfo.status,
      );
    }
  }
}
