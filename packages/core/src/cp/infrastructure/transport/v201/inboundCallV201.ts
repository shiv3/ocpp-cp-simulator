// Inbound CALL handling of OCPPMessageHandlerV201 (#877): the gate, the
// registry lookup, validation and the answer through the exchange.
import type { Logger } from "../../../shared/Logger";
import { LogType } from "../../../shared/Logger";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import type { OCPPErrorCode } from "../../../domain/types/OcppTypes";
import {
  DefaultCallError,
  type DefaultResult,
} from "../../../domain/engine/ChargePointEngine";
import type { OCPPWebSocket } from "../OCPPWebSocket";
import { behaviorTapOf } from "../behaviorTap";
import { inboundV2xViolation } from "../codec/validateV2x";
import { CallExchange } from "../inbound/CallExchange";
import type { InboundCallGate } from "../inbound/InboundCallGate";
import type { GenerationToken, ResponseEffectQueue } from "../network-sim";
import type { CertificateSigningV201 } from "./certificateSigningV201";
import type { BootGateV201 } from "./bootGateV201";
import type {
  V201Action,
  V201HandlerResult,
  V201InboundContext,
  V201InboundRegistry,
  V201RequestPayload,
} from "./inboundRegistryV201";
import { recordInvalidMessage } from "../codec/invalidMessageEvent";

/** True for a promise or any other thenable a handler may return. */
function isThenable<T>(value: T | PromiseLike<T>): value is PromiseLike<T> {
  return typeof (value as { then?: unknown } | null)?.then === "function";
}

/** B02.FR.02: CSMS requests whose follow-up CALLs pass a Pending boot. */
const TRIGGERING_ACTIONS: ReadonlySet<string> = new Set([
  "TriggerMessage",
  "GetBaseReport",
  "GetReport",
]);

/** What the handler itself keeps for the inbound CALLs. */
export interface InboundCallsV201Host {
  send(
    action: V201Action,
    messageId: string,
    payload: V201RequestPayload,
  ): void;
  generateMessageId(): string;
  hasTransactionEventsToDeliver(transactionId?: string): boolean;
  /** The answer to the last BootNotification (#1338). */
  readonly bootGate: Pick<BootGateV201, "status" | "runTriggered">;
}

export interface InboundCallsV201Context {
  readonly chargePoint: ChargePoint;
  readonly webSocket: OCPPWebSocket;
  readonly logger: Logger;
  readonly inbound: V201InboundRegistry;
  readonly gate: InboundCallGate;
  readonly responseEffectQueue: ResponseEffectQueue;
  readonly certificates: CertificateSigningV201;
  readonly host: InboundCallsV201Host;
}

export class InboundCallsV201 {
  private readonly _chargePoint: ChargePoint;
  private readonly _webSocket: OCPPWebSocket;
  private readonly _logger: Logger;
  private readonly _inbound: V201InboundRegistry;
  private readonly _gate: InboundCallGate;
  private readonly _responseEffectQueue: ResponseEffectQueue;
  private readonly _certificates: CertificateSigningV201;
  private readonly _host: InboundCallsV201Host;

  constructor(context: InboundCallsV201Context) {
    this._chargePoint = context.chargePoint;
    this._webSocket = context.webSocket;
    this._logger = context.logger;
    this._inbound = context.inbound;
    this._gate = context.gate;
    this._responseEffectQueue = context.responseEffectQueue;
    this._certificates = context.certificates;
    this._host = context.host;
    this._chargePoint.engine?.setStationHandlers?.({
      run: (action, payload) => this.runForBehavior(action, payload),
    });
  }

  private contextFor(): V201InboundContext {
    return {
      chargePoint: this._chargePoint,
      logger: this._logger,
      sendCall: (a, p) => this._host.send(a, this._host.generateMessageId(), p),
      hasTransactionEventsToDeliver: (id) =>
        this._host.hasTransactionEventsToDeliver(id),
      certificateSigning: this._certificates.certificateSigning,
      bootAccepted: () => this._host.bootGate.status.status === "Accepted",
    };
  }

  /** The handler of `action` as the engine's `ctx.defaultBehavior` runs it. */
  private runForBehavior(
    action: string,
    payload: unknown,
  ): DefaultResult | PromiseLike<DefaultResult> {
    const entry = this._inbound.get(action);
    if (!entry) throw new Error(`The station has no handler for ${action}`);
    const wrap = ({
      response,
      afterResult,
      callError,
    }: V201HandlerResult): DefaultResult => {
      if (callError) {
        throw new DefaultCallError(callError.code, callError.description);
      }
      const effect =
        afterResult && TRIGGERING_ACTIONS.has(action)
          ? () => this._host.bootGate.runTriggered(afterResult)
          : afterResult;
      return { response, ...(effect ? { effect } : {}) };
    };
    const handled = entry.handle(payload, this.contextFor());
    return isThenable(handled)
      ? Promise.resolve(handled).then(wrap)
      : wrap(handled);
  }

  /** `refusal`: the codec's reply to a CALL it refused, the default answer. */
  public handleCall(
    messageId: string,
    action: string,
    payload: unknown,
    refusal?: string,
  ): void {
    // #349: the scenario mechanisms the 1.6 handler consults at this point —
    // the csmsCallTrigger event, inbound policies and one-shot response
    // overrides — apply on 2.0.1 too, through the one gate both handlers
    // share. Scenarios spell actions in either version's vocabulary; a
    // 2.0.1 CALL is looked up under its own name and its 1.6 alias
    // (RequestStartTransaction ← RemoteStartTransaction, …).
    // #396: the control plane announces the CALL under its wire name;
    // every answer below reports itself through the exchange.
    behaviorTapOf(this._chargePoint).observe({
      type: "callReceived",
      action,
      messageId,
      payload,
    });
    const gen = this._webSocket.currentGeneration();
    const exchange = this.openExchange(messageId, action, gen);
    // Once the exchange is open it owns the answer: a throw on the way (the
    // gate, validation, a handler's synchronous answer) fails it here rather
    // than leave the CALL open with nobody to answer it.
    try {
      this.answer(exchange, action, payload, refusal);
    } catch (error) {
      this.failed(exchange, action, error);
    }
  }

  /** A handler or the code around it threw: InternalError while still open. */
  private failed(exchange: CallExchange, action: string, error: unknown): void {
    // The exchange refuses an answer on a connection that changed (and runs
    // no afterResult); that case needs no CALLERROR.
    if (exchange.state !== "open") return;
    // Same answer as the 1.6J handler: a failing handler is the station's
    // fault, so the CSMS gets InternalError instead of waiting for its
    // timeout (#399).
    this._logger.error(
      `[v2.0.1] Error handling ${action}: ${error}`,
      LogType.OCPP,
    );
    exchange.fail(error);
  }

  private answer(
    exchange: CallExchange,
    action: string,
    payload: unknown,
    refusal: string | undefined,
  ): void {
    if (this._gate.admit(exchange, payload).kind === "settled") return;
    if (refusal !== undefined) {
      exchange.replyRaw(refusal);
      return;
    }

    const entry = this._inbound.get(action);
    if (entry) {
      if (!entry.validate(payload)) {
        // Part 4 §4.3 Table 8: the code names the kind of violation.
        const violation = inboundV2xViolation(
          action,
          payload,
          this._chargePoint.ocppVersion,
        );
        recordInvalidMessage(this._chargePoint, action, violation.errorCode);
        exchange.replyError(violation.errorCode, violation.description);
        return;
      }

      const ctx = this.contextFor();
      const fail = (error: unknown): void =>
        this.failed(exchange, action, error);
      const finish = ({
        response,
        afterResult,
        callError,
      }: V201HandlerResult): void => {
        if (callError) {
          exchange.replyError(callError.code, callError.description);
          return;
        }
        // B02.FR.02: what these requests ask for may be sent while the boot
        // is Pending.
        const effect =
          afterResult && TRIGGERING_ACTIONS.has(action)
            ? () => this._host.bootGate.runTriggered(afterResult)
            : afterResult;
        exchange.reply(response, {
          ...(effect ? { effect } : {}),
        });
      };
      const handled = entry.handle(payload, ctx);
      // #456: await only a real thenable. An unconditional await would
      // defer every CALLRESULT by a microtask and reorder it against the
      // follow-up CALLs other code sends meanwhile. `Promise.resolve`
      // adopts any thenable, including one whose `then` returns nothing.
      if (isThenable(handled)) {
        Promise.resolve(handled)
          .then(finish, fail)
          .catch((error: unknown) =>
            this._logger.error(
              `[v2.0.1] Error answering ${action}: ${error}`,
              LogType.OCPP,
            ),
          );
        return;
      }
      finish(handled);
      return;
    }

    this._logger.warn(
      `[v2.0.1] Unsupported CSMS action ${action}`,
      LogType.OCPP,
    );
    exchange.replyError("NotImplemented", "This action is not supported");
  }

  /** The exchange of one inbound CALL, bound to this socket's generation. */
  private openExchange(
    messageId: string,
    action: string,
    generation: GenerationToken,
  ): CallExchange {
    const exchange = new CallExchange({
      action,
      messageId,
      generation,
      isGenerationCurrent: (g) =>
        g.gen === this._webSocket.currentGeneration().gen,
      announce: (completion) =>
        this._chargePoint.notifyIncomingCallCompleted(completion),
      writeResult: (payload, gen, onSettled) =>
        this._webSocket.sendResult(messageId, payload, gen, onSettled),
      writeError: (
        errorCode,
        errorDescription,
        gen,
        onSettled,
        details,
        encoding,
      ) =>
        this._webSocket.sendError(
          messageId,
          {
            errorCode: errorCode as OCPPErrorCode,
            errorDescription,
            errorDetails: details ?? {},
          },
          gen,
          onSettled,
          encoding,
        ),
      writeRaw: (frame, gen, onSettled) =>
        this._webSocket.sendRaw(frame, gen, onSettled),
      schedule: (delayMs, callback) => {
        this._chargePoint.clock.setTimeout(callback, delayMs);
      },
      effects: this._responseEffectQueue,
      warn: (message) =>
        this._logger.warn(
          message.startsWith("[v2.0.1]") ? message : `[v2.0.1] ${message}`,
          LogType.OCPP,
        ),
    });
    this._gate.track(exchange);
    // Lot 8: the session holds the CALL until the exchange is done. A test
    // double of the socket may have no session tracker.
    this._webSocket.sessionInbound?.opened(messageId, exchange);
    return exchange;
  }
}
