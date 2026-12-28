import { OCPPMessageType } from "../types/OcppTypes";

/**
 * The texts of the frames the simulator writes on purpose outside what a
 * version allows (lot 9, #1063): an expert call, a scenario override, a
 * CALLERROR code off the version's table, a CALLRESULT whose payload is not
 * an object. The SDK refuses to encode them, by design (`encodeFrame` only
 * admits the kinds and codes a version defines), and sends what it is
 * handed as raw text (`sendRaw`), so these bytes are the simulator's.
 * Nominal frames are the SDK's (`codec/ocppWire.ts`, the session).
 *
 * The texts are those the simulator wrote before (ocpp-rpc, #978): JSON, the
 * payload's keys in insertion order, error details `{}` when absent.
 */

/** `[2, messageId, action, payload]`. */
export function expertCall(
  messageId: string,
  action: string,
  payload: unknown,
): string {
  return JSON.stringify([OCPPMessageType.CALL, messageId, action, payload]);
}

/** `[3, messageId, payload]`. */
export function expertCallResult(messageId: string, payload: unknown): string {
  return JSON.stringify([OCPPMessageType.CALLRESULT, messageId, payload]);
}

/** `[4, messageId, errorCode, errorDescription, errorDetails]`. */
export function expertCallError(
  messageId: string,
  errorCode: string,
  errorDescription: string,
  errorDetails?: object,
): string {
  return JSON.stringify([
    OCPPMessageType.CALLERROR,
    messageId,
    errorCode,
    errorDescription,
    errorDetails ?? {},
  ]);
}

/** OCPP 2.1 `[5, messageId, errorCode, errorDescription, errorDetails]`. */
export function expertCallResultError(
  messageId: string,
  errorCode: string,
  errorDescription: string,
  errorDetails?: object,
): string {
  return JSON.stringify([
    OCPPMessageType.CALLRESULTERROR,
    messageId,
    errorCode,
    errorDescription,
    errorDetails ?? {},
  ]);
}

/** OCPP 2.1 `[6, messageId, action, payload]`. */
export function expertSend(
  messageId: string,
  action: string,
  payload: unknown,
): string {
  return JSON.stringify([OCPPMessageType.SEND, messageId, action, payload]);
}
