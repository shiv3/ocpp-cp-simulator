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

/** The text of a frame the SDK encoded, or why it refused it. */
export type EncodedFrame =
  | { readonly ok: true; readonly raw: string }
  | {
      readonly ok: false;
      readonly reason: EncodeReason;
      readonly message: string;
    };

/** One frozen options object per version, so no frame builds its own. */
const OPTIONS: Readonly<
  Record<WireVersion, { readonly version: WireVersion }>
> = {
  "1.6": Object.freeze({ version: "1.6" }),
  "2.0.1": Object.freeze({ version: "2.0.1" }),
  "2.1": Object.freeze({ version: "2.1" }),
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * The value as `JSON.stringify` writes it, as far as `undefined` goes: an
 * object property whose value is `undefined` is left out. The station builds
 * its payloads with optional members set to `undefined` (a BootNotification's
 * `chargingStation.modem`, a 1.6 `idTag`), which JSON always dropped and the
 * SDK refuses rather than drop silently. Removing them here keeps the bytes on
 * the wire unchanged. Only the branches that hold one are copied, so a payload
 * without `undefined` is returned as it is. An `undefined` array element,
 * which JSON writes `null`, is left for the SDK to refuse.
 */
export function withoutUndefinedMembers(value: unknown): unknown {
  if (Array.isArray(value)) {
    let copy: unknown[] | undefined;
    value.forEach((element, index) => {
      const cleaned = withoutUndefinedMembers(element);
      if (cleaned !== element) (copy ??= value.slice())[index] = cleaned;
    });
    return copy ?? value;
  }
  if (!isPlainObject(value)) return value;
  let copy: Record<string, unknown> | undefined;
  for (const key of Object.keys(value)) {
    const member = value[key];
    const cleaned =
      member === undefined ? undefined : withoutUndefinedMembers(member);
    if (cleaned === member && member !== undefined) continue;
    copy ??= { ...value };
    if (cleaned === undefined) delete copy[key];
    else copy[key] = cleaned;
  }
  return copy ?? value;
}

function encoded(
  frame: readonly unknown[],
  version: WireVersion,
): EncodedFrame {
  const result = encodeFrame(
    withoutUndefinedMembers(frame) as never,
    OPTIONS[version],
  );
  return result.ok
    ? { ok: true, raw: result.raw }
    : { ok: false, reason: result.reason, message: result.message };
}

/** `[2, messageId, action, payload]`, encoded by the SDK. */
export function encodeCall(
  ocppVersion: string,
  messageId: string,
  action: string,
  payload: unknown,
): EncodedFrame {
  return encoded([2, messageId, action, payload], wireVersionOf(ocppVersion));
}

/** `[3, messageId, payload]`, encoded by the SDK. */
export function encodeCallResult(
  ocppVersion: string,
  messageId: string,
  payload: unknown,
): EncodedFrame {
  return encoded([3, messageId, payload], wireVersionOf(ocppVersion));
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
): EncodedFrame {
  const version = wireVersionOf(ocppVersion);
  if (!isRpcErrorCode(version, errorCode)) {
    return {
      ok: true,
      raw: encodeRawCallError(
        messageId,
        errorCode,
        errorDescription,
        errorDetails,
      ),
    };
  }
  return encoded(
    [4, messageId, errorCode, errorDescription, errorDetails ?? {}],
    version,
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
      /** The parsed JSON, when the text was JSON: what the interceptor sees. */
      readonly value?: unknown;
    };

/** Signed CALLs are not supported by the station: 2.x answers them as a CALL
 *  of the wrong length, as the simulator always did. */
const SIGNED_CALL_DESCRIPTION = "CALL does not have 4 elements";

/**
 * Decodes a received text frame with the SDK, for the connection's version,
 * parsing it once. A refused frame carries the answer the SDK says it is owed,
 * encoded, with the SDK's description of the refusal: the verdicts of
 * open-ocpp-stack/ocpp-ts docs/ocpp-j-codec.md, which replace the simulator's
 * #1060 table (docs/analyses/ocpp-protocol-stack.md#malformed-frames).
 */
export function decodeIncoming(
  ocppVersion: string,
  raw: string,
): IncomingFrame {
  const version = wireVersionOf(ocppVersion);
  const decoded = decodeFrame(raw, OPTIONS[version]);
  if (decoded.ok) {
    const { frame } = decoded;
    if (frame[0] !== 2 || frame.length !== 5) return { ok: true, frame };
    const reply = encoded(
      [4, frame[1], "RpcFrameworkError", SIGNED_CALL_DESCRIPTION, {}],
      version,
    );
    return {
      ok: false,
      reason: "wrong-length",
      message: SIGNED_CALL_DESCRIPTION,
      reply: reply.ok ? reply.raw : null,
      value: frame,
    };
  }
  const { reason, message, response } = decoded.diagnostic;
  const value = decoded.value;
  if (response.kind === "ignore")
    return { ok: false, reason, message, reply: null, value };
  const type = response.kind === "call-error" ? 4 : 5;
  const reply = encoded(
    [type, response.messageId, response.code, message, {}],
    version,
  );
  return {
    ok: false,
    reason,
    message,
    reply: reply.ok ? reply.raw : null,
    value,
  };
}
