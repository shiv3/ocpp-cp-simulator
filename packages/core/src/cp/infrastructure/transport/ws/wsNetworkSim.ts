import { WS_READY_STATE } from "./readyState";
import type { Logger } from "../../../shared/Logger";
import { LogType } from "../../../shared/Logger";
import {
  OCPPAction,
  type OCPPErrorCode,
  type OCPPMessageType,
} from "../../../domain/types/OcppTypes";
import type { OcppSocket } from "../wsUrlWithBasic";
import type { OcppMessagePayload } from "../OCPPWebSocket";
import { decodeIncoming, encodeCallError } from "../codec/ocppWire";

/**
 * Physical send (the actual websocket.send call).
 * This is what the ControllerHost.writeUpstream calls.
 */
export function writeUpstreamPhysical(
  ws: OcppSocket | null,
  raw: string,
  logger: Logger,
): void {
  if (!ws || ws.readyState !== WS_READY_STATE.OPEN) {
    // A delayed frame can reach its release after the socket dropped. Throw
    // so the pipeline settles it `write_failed` instead of `written` — a
    // frame that never hit the wire must stay in its sender's custody
    // (transaction CALLs are salvaged into PendingMessageQueue from there).
    // The send methods gate on isConnected(), so the immediate paths never
    // land here.
    logger.warn("WebSocket is not connected", LogType.WEBSOCKET);
    throw new Error("WebSocket is not connected");
  }
  ws.send(raw);
  logger.info(`Sent: ${raw}`, LogType.WEBSOCKET);
}

/** Receives every frame the station handles. `refusal`: the codec's reply to
 *  a CALL it refused, the CALL's default answer. */
export type MessageHandler = (
  messageType: OCPPMessageType,
  messageId: string,
  action: OCPPAction,
  payload: OcppMessagePayload,
  refusal?: string,
) => void;

/** What `dispatchIncomingFrame` needs from the socket. */
export interface IncomingDispatchContext {
  readonly logger: Logger;
  /** The connection's OCPP version: its error codes and message types. */
  readonly ocppVersion: string;
  /** Returns true when the frame was consumed (#393). */
  intercept(frame: unknown[]): boolean;
  /** The current message handler, or null. */
  handler(): MessageHandler | null;
  /** Writes the CALLERROR answering a malformed frame (#1060). */
  reply(frame: string): void;
  /**
   * Lot 8: the caller answers a frame whose handler threw (the ocpp-ts
   * session, for a CALL it admitted): the throw is passed on once logged,
   * rather than read as a CALL the station chose to leave unanswered.
   */
  readonly rethrow?: boolean;
}

/**
 * The station's policy for a signed CALL (OCPP 2.0.1 and 2.1 Part 4 §7): it
 * supports no signed message, so it cannot extract the encapsulated one
 * (§7.2) and answers it as it always did (#1060), as a CALL of the wrong
 * length. A decision of the station, not of the codec: the SDK decodes a
 * signed CALL as valid OCPP-J, and its own sessions drop one, unanswered,
 * until signed messages land (open-ocpp-stack/ocpp-ts#54).
 */
export const SIGNED_CALL_POLICY = Object.freeze({
  errorCode: "RpcFrameworkError",
  errorDescription: "CALL does not have 4 elements",
});

/** A refused frame shaped as a CALL whose id and action can be read. */
function isReadableCall(
  value: unknown,
): value is [OCPPMessageType, string, OCPPAction, OcppMessagePayload] {
  return (
    Array.isArray(value) &&
    value.length === 4 &&
    value[0] === 2 &&
    typeof value[1] === "string" &&
    typeof value[2] === "string"
  );
}

/**
 * Dispatch incoming message through the normal parse/validate path.
 * This is what the ControllerHost.dispatchDownstream calls after any delay.
 *
 * In order:
 *
 * 1. The SDK decodes the frame (open-ocpp-stack/ocpp-ts#34), parsing it once.
 * 2. The #393 interceptor sees every array of 3 to 5 elements, malformed or
 *    not, and a frame it consumes goes no further: neither the SDK's verdict
 *    nor the station's policies apply to it. Decoding comes first only so the
 *    text is parsed once; the interceptor is handed the parsed array.
 * 3. A frame the SDK refused is logged and answered with the CALLERROR (or,
 *    on 2.1, CALLRESULTERROR) the SDK says it is owed, if any
 *    (docs/analyses/ocpp-protocol-stack.md#malformed-frames). A refused CALL
 *    whose id and action can be read goes to the message handler with that
 *    reply as its default answer, so the station's inbound policy and
 *    response override apply first.
 * 4. A signed CALL is answered per {@link SIGNED_CALL_POLICY}.
 * 5. Any other frame reaches the message handler.
 */
/**
 * Logs a frame the CSMS sent and offers it to the interceptor (#393): the
 * decoded frame, or `null` when the interceptor took it (or threw).
 */
export function interceptIncomingFrame(
  raw: string,
  ctx: Pick<IncomingDispatchContext, "logger" | "ocppVersion" | "intercept">,
): ReturnType<typeof decodeIncoming> | null {
  logReceived(raw, ctx.logger);
  const incoming = decodeIncoming(ctx.ocppVersion, raw);
  const parsed = incoming.ok ? incoming.frame : incoming.value;
  return takenByInterceptor(parsed, ctx) ? null : incoming;
}

/** The log line of a frame the CSMS sent. */
export function logReceived(raw: string, logger: Logger): void {
  logger.info(`Received: ${raw}`, LogType.WEBSOCKET);
}

/** Offers a decoded frame to the interceptor: `true` when it took it, or threw. */
export function takenByInterceptor(
  parsed: unknown,
  ctx: Pick<IncomingDispatchContext, "logger" | "intercept">,
): boolean {
  if (!Array.isArray(parsed) || parsed.length < 3 || parsed.length > 5)
    return false;
  try {
    return ctx.intercept(parsed);
  } catch (error) {
    // A throwing interceptor must not escape into the socket's onmessage.
    ctx.logger.error(`Error parsing message: ${error}`, LogType.WEBSOCKET);
    return true;
  }
}

export function dispatchIncomingFrame(
  raw: string,
  ctx: IncomingDispatchContext,
): void {
  const incoming = interceptIncomingFrame(raw, ctx);
  if (incoming === null) return;
  if (!incoming.ok) {
    ctx.logger.error(
      `Invalid message format: ${incoming.reason}`,
      LogType.WEBSOCKET,
    );
    if (incoming.reply === null) return;
    try {
      const handler = ctx.handler();
      const value = incoming.value;
      if (handler && isReadableCall(value)) {
        // A CALL whose id and action can be read is the station's to answer:
        // its policies and overrides come first, as before the SDK, and the
        // SDK's reply is the default answer.
        const [type, messageId, action, payload] = value;
        handler(type, messageId, action, payload, incoming.reply);
        return;
      }
    } catch (error) {
      // As for a valid CALL: a throwing handler is logged and goes no
      // further than the socket's onmessage.
      ctx.logger.error(`Error parsing message: ${error}`, LogType.WEBSOCKET);
      if (ctx.rethrow) throw error;
      return;
    }
    ctx.reply(incoming.reply);
    return;
  }
  const { frame } = incoming;
  if (frame[0] === 2 && frame.length === 5) {
    ctx.logger.error(
      "Invalid message format: signed CALL not supported",
      LogType.WEBSOCKET,
    );
    const reply = encodeCallError(
      ctx.ocppVersion,
      frame[1],
      SIGNED_CALL_POLICY.errorCode,
      SIGNED_CALL_POLICY.errorDescription,
    );
    if (reply.ok) ctx.reply(reply.raw);
    return;
  }

  try {
    const messageHandler = ctx.handler();
    if (messageHandler) {
      if (frame.length === 3) {
        // CALLRESULT: [messageType, messageId, payload]
        const [messageType, messageId, payload] = frame as [
          OCPPMessageType,
          string,
          OcppMessagePayload,
        ];
        messageHandler(messageType, messageId, OCPPAction.CallResult, payload);
      } else if (frame.length === 4) {
        // CALL: [messageType, messageId, action, payload]
        const [messageType, messageId, action, payload] = frame as [
          OCPPMessageType,
          string,
          OCPPAction,
          OcppMessagePayload,
        ];
        messageHandler(messageType, messageId, action, payload);
      } else if (frame.length === 5) {
        // CALLERROR: [messageType, messageId, errorCode, errorDescription, errorDetails]
        const [
          messageType,
          messageId,
          errorCode,
          errorDescription,
          errorDetails,
        ] = frame as [OCPPMessageType, string, OCPPErrorCode, string, object];
        messageHandler(messageType, messageId, OCPPAction.CallResult, {
          errorCode,
          errorDescription,
          errorDetails: errorDetails ?? {},
        });
      }
    } else {
      ctx.logger.warn("No message handler set", LogType.WEBSOCKET);
    }
  } catch (error) {
    ctx.logger.error(`Error parsing message: ${error}`, LogType.WEBSOCKET);
    if (ctx.rethrow) throw error;
  }
}
