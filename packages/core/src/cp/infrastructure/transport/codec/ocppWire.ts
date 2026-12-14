// The OCPP-J codec of the station's nominal frames is the one of the Open OCPP
// Stack SDK, `@open-ocpp-stack/ocpp-ts/wire` (open-ocpp-stack/ocpp-ts#34).
// Expert raw frames (#393) and the expert SEND / CALLRESULTERROR stay on the
// simulator's own codec: they are written as the user gave them, valid or not.
// See docs/analyses/ocpp-protocol-stack.md#the-sdk-codec.
import {
  decodeFrame,
  encodeFrame,
  isRpcErrorCode,
  type EncodeReason,
} from "@open-ocpp-stack/ocpp-ts/wire";
import { encodeCallError as encodeRawCallError } from "@ocpp-cp-simulator/ocpp-rpc/index";
import { OCPP_2_1, isOcpp2Version } from "../../../domain/types/OcppVersion";

/** The OCPP-J versions the SDK codec reads and writes for the simulator. */
export type WireVersion = "1.6" | "2.0.1" | "2.1";

/**
 * The SDK version of a station's OCPP version string. SOAP versions never
 * reach the OCPP-J path; anything that is not 2.x is 1.6, as the simulator's
 * own `rpcDialectOf` reads it.
 */
export function wireVersionOf(ocppVersion: string): WireVersion {
  if (ocppVersion === OCPP_2_1) return "2.1";
  if (isOcpp2Version(ocppVersion)) return "2.0.1";
  return "1.6";
}

/** A nominal frame the SDK refused to encode: it is not sent. */
export class WireEncodeError extends Error {
  constructor(
    readonly reason: EncodeReason,
    message: string,
  ) {
    super(message);
    this.name = "WireEncodeError";
  }
}

/**
 * The payload as `JSON.stringify` writes it, as far as `undefined` goes: an
 * object property whose value is `undefined` is left out. The station builds
 * its payloads with optional members set to `undefined` (a BootNotification's
 * `chargingStation.modem`, a 1.6 `idTag`), which JSON always dropped and the
 * SDK refuses rather than drop silently. Removing them here keeps the bytes on
 * the wire unchanged. Arrays are copied element for element: an `undefined`
 * element, which JSON writes `null`, is left for the SDK to refuse.
 */
export function withoutUndefinedMembers(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutUndefinedMembers);
  if (value === null || typeof value !== "object") return value;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return value;
  const copy: Record<string, unknown> = {};
  for (const [key, member] of Object.entries(value)) {
    if (member !== undefined) copy[key] = withoutUndefinedMembers(member);
  }
  return copy;
}

function encoded(frame: readonly unknown[], ocppVersion: string): string {
  const result = encodeFrame(frame as never, {
    version: wireVersionOf(ocppVersion),
  });
  if (!result.ok) throw new WireEncodeError(result.reason, result.message);
  return result.raw;
}

/** `[2, messageId, action, payload]`, encoded by the SDK. */
export function encodeCall(
  ocppVersion: string,
  messageId: string,
  action: string,
  payload: unknown,
): string {
  return encoded(
    [2, messageId, action, withoutUndefinedMembers(payload)],
    ocppVersion,
  );
}

/** `[3, messageId, payload]`, encoded by the SDK. */
export function encodeCallResult(
  ocppVersion: string,
  messageId: string,
  payload: unknown,
): string {
  return encoded([3, messageId, withoutUndefinedMembers(payload)], ocppVersion);
}

/**
 * `[4, messageId, errorCode, errorDescription, errorDetails]`; details default
 * to `{}`. A code of the version's table is encoded by the SDK. Any other code
 * is one a scenario or a behavior chose on purpose (a 2.x `FormatViolation` on
 * a 1.6 station): the simulator is a test tool, so it is written as given, on
 * its own codec, like an expert raw frame.
 */
export function encodeCallError(
  ocppVersion: string,
  messageId: string,
  errorCode: string,
  errorDescription: string,
  errorDetails?: object,
): string {
  const version = wireVersionOf(ocppVersion);
  if (!isRpcErrorCode(version, errorCode)) {
    return encodeRawCallError(
      messageId,
      errorCode,
      errorDescription,
      errorDetails,
    );
  }
  return encoded(
    [
      4,
      messageId,
      errorCode,
      errorDescription,
      withoutUndefinedMembers(errorDetails ?? {}),
    ],
    ocppVersion,
  );
}

/** What `decodeIncoming` read from a received text frame. */
export type IncomingFrame =
  | { readonly ok: true; readonly frame: readonly unknown[] }
  | {
      readonly ok: false;
      readonly reason: string;
      readonly message: string;
      /** The CALLERROR or CALLRESULTERROR the frame is owed, or null. */
      readonly reply: string | null;
    };

/**
 * Decodes a received text frame with the SDK, for the connection's version.
 * A refused frame carries the answer the SDK says it is owed, encoded, with
 * the SDK's description of the refusal: the verdicts of
 * open-ocpp-stack/ocpp-ts docs/ocpp-j-codec.md, which replace the simulator's
 * #1060 table (docs/analyses/ocpp-protocol-stack.md#malformed-frames).
 */
export function decodeIncoming(
  ocppVersion: string,
  raw: string,
): IncomingFrame {
  const version = wireVersionOf(ocppVersion);
  const decoded = decodeFrame(raw, { version });
  if (decoded.ok) return { ok: true, frame: decoded.frame };
  const { reason, message, response } = decoded.diagnostic;
  if (response.kind === "ignore")
    return { ok: false, reason, message, reply: null };
  const type = response.kind === "call-error" ? 4 : 5;
  const reply = encodeFrame(
    [type, response.messageId, response.code, message, {}] as never,
    { version },
  );
  return { ok: false, reason, message, reply: reply.ok ? reply.raw : null };
}
