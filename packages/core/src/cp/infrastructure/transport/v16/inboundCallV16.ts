// Inbound CALL handling of OCPPMessageHandler (#877): the gate, the registry
// lookup, validation and the answer through the exchange.
import { OCPPErrorCodeV16 } from "@ocpp-cp-simulator/ocpp/index";
import { behaviorTapOf } from "../behaviorTap";
import type { OCPPWebSocket } from "../OCPPWebSocket";
import { normalizeHandlerResult, type HandlerResult } from "../network-sim";
import type { ResponseEffectQueue } from "../network-sim";
import type { GenerationToken } from "../network-sim/NetworkSimController";
import type { HandlerContext, MessageHandlerRegistry } from "../handlers";
import { HandlerCallError } from "../handlers/HandlerCallError";
import { inboundV16Violation } from "../codec/validateV16";
import { recordInvalidMessage } from "../codec/invalidMessageEvent";
import { CallExchange } from "../inbound/CallExchange";
import type { InboundCallGate } from "../inbound/InboundCallGate";
import {
  DefaultCallError,
  type DefaultResult,
} from "../../../domain/engine/ChargePointEngine";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import type { Logger } from "../../../shared/Logger";
import { LogType } from "../../../shared/Logger";
import type {
  OCPPAction,
  OCPPErrorCode,
} from "../../../domain/types/OcppTypes";
import type { OcppMessagePayloadCall } from "./payloadTypesV16";

function isThenable<T>(value: T | PromiseLike<T>): value is PromiseLike<T> {
  return typeof (value as { then?: unknown } | null)?.then === "function";
}

/** What the inbound CALL handling needs from the 1.6 handler. */
export interface InboundCallsV16Context {
  readonly chargePoint: ChargePoint;
  readonly webSocket: OCPPWebSocket;
  readonly logger: Logger;
  /** A function: the handler fills its registry after construction. */
  readonly registry: () => MessageHandlerRegistry;
  readonly gate: InboundCallGate;
  readonly responseEffectQueue: ResponseEffectQueue;
}

export class InboundCallsV16 {
  private readonly _chargePoint: ChargePoint;
  private readonly _webSocket: OCPPWebSocket;
  private readonly _logger: Logger;
  private readonly _registryOf: () => MessageHandlerRegistry;
  private readonly _gate: InboundCallGate;
  private readonly _responseEffectQueue: ResponseEffectQueue;

  constructor(context: InboundCallsV16Context) {
    this._chargePoint = context.chargePoint;
    this._webSocket = context.webSocket;
    this._logger = context.logger;
    this._registryOf = context.registry;
    this._gate = context.gate;
    this._responseEffectQueue = context.responseEffectQueue;
    this._chargePoint.engine?.setStationHandlers?.({
      run: (action, payload) => this.runForBehavior(action, payload),
    });
  }

  /** The handler of `action` as the engine's `ctx.defaultBehavior` runs it. */
  private runForBehavior(
    action: string,
    payload: unknown,
  ): DefaultResult | PromiseLike<DefaultResult> {
    const handler = this._registry.getCallHandler(action as OCPPAction);
    if (!handler) throw new Error(`The station has no handler for ${action}`);
    const context: HandlerContext = {
      chargePoint: this._chargePoint,
      logger: this._logger,
    };
    const wrap = (raw: unknown): DefaultResult => {
      const { payload: response, effect } = normalizeHandlerResult(
        raw as HandlerResult,
      );
      return { response, ...(effect ? { effect } : {}) };
    };
    const asCallError = (error: unknown): never => {
      throw error instanceof HandlerCallError
        ? new DefaultCallError(error.errorCode, error.description)
        : error;
    };
    try {
      const raw = handler.handle(payload, context);
      return isThenable(raw)
        ? Promise.resolve(raw).then(wrap, asCallError)
        : wrap(raw);
    } catch (error) {
      return asCallError(error);
    }
  }

  private get _registry(): MessageHandlerRegistry {
    return this._registryOf();
  }

  /**
   * Synchronous up to the exchange: a throw before it opens reaches the
   * caller (the ocpp-ts session answers it); one after fails the exchange.
   */
  public handleCall(
    messageId: string,
    action: OCPPAction,
    payload: OcppMessagePayloadCall,
    /** The codec's reply to a CALL it refused: the default answer. */
    refusal?: string,
  ): Promise<void> {
    behaviorTapOf(this._chargePoint).observe({
      type: "callReceived",
      action,
      messageId,
      payload,
    });
    // Capture the generation at dispatch time (before the await) so a response
    // produced by an async handler settles against its originating generation.
    const gen = this._webSocket.currentGeneration();
    const exchange = this.openExchange(messageId, action, gen);
    // Once the exchange is open it owns the answer: a throw before the
    // handler's own try (the gate, validation) fails it here rather than
    // leave the CALL open with nobody to answer it.
    return this.answer(exchange, messageId, action, payload, refusal).catch(
      (error: unknown) => {
        if (exchange.state !== "open") return;
        this._logger.error(`Error handling ${action}: ${error}`, LogType.OCPP);
        exchange.fail(error);
      },
    );
  }

  private async answer(
    exchange: CallExchange,
    messageId: string,
    action: OCPPAction,
    payload: OcppMessagePayloadCall,
    refusal: string | undefined,
  ): Promise<void> {
    // The gate announces the CALL (issue #110, #396: csmsCallTrigger nodes and
    // the control plane), then applies the inbound policy (#247, sticky) and a
    // one-shot response override (#110; it replaces the handler entirely, so
    // the legacy remoteStartReceived/remoteStopReceived delegation never fires
    // — scenarios combining an override with a wait must use the generic
    // csmsCallTrigger). Every answer reports itself through the exchange.
    if (this._gate.admit(exchange, payload).kind === "settled") return;
    if (refusal !== undefined) {
      exchange.replyRaw(refusal);
      return;
    }

    // Use registry to get handler
    const handler = this._registry.getCallHandler(action);

    if (!handler) {
      this._logger.error(`Unsupported action: ${action}`, LogType.OCPP);
      exchange.replyError(
        OCPPErrorCodeV16.NotImplemented,
        "This action is not supported",
      );
      return;
    }

    // The gate has run: policies, overrides and behavior rules may own a
    // malformed CALL (docs/concepts/call-precedence.md); validation guards
    // only what reaches the default handler (#593).
    const mode = this._chargePoint.inboundValidation;
    if (mode !== "off") {
      const violation = inboundV16Violation(action, payload);
      if (violation) {
        const message = `Inbound ${action} ${violation.errorCode}: ${violation.description}`;
        recordInvalidMessage(this._chargePoint, action, violation.errorCode);
        // Structured line for the trace (`meta.validation` on the CALL's
        // record, packages/trace). It goes out on the WebSocket channel the
        // trace writer already follows, before the handler or the error reply.
        this._logger.warn(
          `Inbound validation: ${JSON.stringify({
            messageId,
            action,
            mode,
            errorCode: violation.errorCode,
            description: violation.description,
          })}`,
          LogType.WEBSOCKET,
        );
        if (mode === "enforce") {
          this._logger.warn(message, LogType.OCPP);
          exchange.replyError(violation.errorCode, violation.description);
          return;
        }
        this._logger.warn(`${message} (handler still runs)`, LogType.OCPP);
      }
    }

    try {
      const context: HandlerContext = {
        chargePoint: this._chargePoint,
        logger: this._logger,
      };
      // `handle()` may return its response synchronously or as a Promise
      // (see `CallHandler` in MessageHandlerRegistry.ts) — `await` resolves
      // a plain value immediately, so this is a no-op for sync handlers.
      const rawResult = await handler.handle(payload, context);
      const { payload: normalizedPayload, effect } = normalizeHandlerResult(
        rawResult as HandlerResult,
      );
      exchange.reply(normalizedPayload, {
        ...(effect ? { effect } : {}),
      });
    } catch (error) {
      if (error instanceof HandlerCallError) {
        this._logger.warn(
          `${action} answered with CALLERROR ${error.errorCode}: ${error.description}`,
          LogType.OCPP,
        );
        if (exchange.state === "open") {
          exchange.replyError(error.errorCode, error.description);
        }
        return;
      }
      this._logger.error(`Error handling ${action}: ${error}`, LogType.OCPP);
      if (exchange.state === "open") {
        exchange.replyError(OCPPErrorCodeV16.InternalError, String(error));
      }
    }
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
            ...(details === undefined ? {} : { errorDetails: details }),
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
      warn: (message) => this._logger.warn(message, LogType.OCPP),
    });
    this._gate.track(exchange);
    // Lot 8: the session holds the CALL until the exchange is done. A test
    // double of the socket may have no session tracker.
    this._webSocket.sessionInbound?.opened(messageId, exchange);
    return exchange;
  }
}
