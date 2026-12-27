// The OCPP-J codec of the station's nominal frames is the one of the Open OCPP
// Stack SDK, `@open-ocpp-stack/ocpp-ts/wire` (open-ocpp-stack/ocpp-ts#34).
// Expert frames (#393 raw frames, the expert SEND / CALLRESULTERROR and the
// expert CALLERROR below) stay on the simulator's own codec: they are written
// as the user gave them, valid or not, and only through their own functions.
// See docs/analyses/ocpp-protocol-stack.md#the-sdk-codec.
import {
  decodeFrame,
  encodeFrame,
  isRpcErrorCode,
  type CallErrorFrame,
  type CallFrame,
  type CallResultFrame,
  type EncodeReason,
  type FrameFor,
  type Payload,
  type RpcErrorCode,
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

/** Why a nominal frame was not encoded: the SDK's reason, or a CALLERROR code
 *  the version does not define (sent only by {@link encodeExpertCallError}). */
export type RefusalReason = EncodeReason | "unknown-error-code";

/** The text of a frame the SDK encoded, or why it refused it. */
export type EncodedFrame =
  | { readonly ok: true; readonly raw: string }
  | {
      readonly ok: false;
      readonly reason: RefusalReason;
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

/** The SDK's `Payload`: an object whose prototype is `Object.prototype` or
 *  null, as `encodeFrame` checks it. */
function isPayload(value: unknown): value is Payload {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * How deep {@link withoutUndefinedMembers} looks. No OCPP payload nests
 * anywhere near it; past it, a value is handed to the SDK as it is, which
 * accepts it when it holds no `undefined` and refuses it otherwise.
 */
export const NORMALIZE_DEPTH_LIMIT = 256;

/**
 * The station's payloads with every object member whose value is `undefined`
 * left out, as `JSON.stringify` always wrote them. The station's builders set
 * optional members to `undefined` (a BootNotification's
 * `chargingStation.modem`, a 1.6 `idTag`); the SDK refuses such a member
 * rather than drop it silently. This is the only difference from the SDK's
 * own rules that the station keeps, on purpose, and it changes no byte that
 * JSON wrote. Everything else is left for the SDK to refuse, where
 * `JSON.stringify` would have rewritten it:
 *
 * - an `undefined` array element or a hole (JSON writes `null`);
 * - a `Date`, a class instance or a plain object with a `toJSON` (JSON
 *   writes what `toJSON` returns): only plain objects are walked, and the
 *   SDK refuses a callable `toJSON` wherever it is;
 * - a cycle (JSON throws): at the first object met again on its own path,
 *   the whole payload is returned as it is, unwalked.
 *
 * Total: it never throws, at any depth (beyond
 * {@link NORMALIZE_DEPTH_LIMIT} it stops copying). Only the branches that
 * hold an `undefined` member are copied, so a payload without one is
 * returned as it is.
 */
export function withoutUndefinedMembers<T>(value: T): T {
  try {
    return normalize(value, new Set(), 0) as T;
  } catch (error) {
    if (error === CYCLE) return value;
    throw error;
  }
}

/** Thrown inside {@link normalize} at the first cycle: the payload cannot be
 *  encoded, so it is not walked further (a cycle shared by many siblings
 *  would otherwise be walked once per path to it). */
const CYCLE = Symbol("cycle");

function normalize(value: unknown, path: Set<object>, depth: number): unknown {
  if (value === null || typeof value !== "object") return value;
  if (path.has(value)) throw CYCLE;
  if (depth >= NORMALIZE_DEPTH_LIMIT) return value;
  const isArray = Array.isArray(value);
  if (!isArray && !isPayload(value)) return value;
  path.add(value);
  try {
    if (isArray) {
      let copy: unknown[] | undefined;
      value.forEach((element: unknown, index) => {
        const cleaned = normalize(element, path, depth + 1);
        if (cleaned !== element) (copy ??= value.slice())[index] = cleaned;
      });
      return copy ?? value;
    }
    let copy: Record<string, unknown> | undefined;
    for (const key of Object.keys(value)) {
      const member: unknown = value[key];
      if (member === undefined) {
        copy ??= { ...value };
        delete copy[key];
        continue;
      }
      const cleaned = normalize(member, path, depth + 1);
      if (cleaned !== member) (copy ??= { ...value })[key] = cleaned;
    }
    return copy ?? value;
  } finally {
    path.delete(value);
  }
}

function result(
  frame:
    CallFrame | CallResultFrame | CallErrorFrame<RpcErrorCode<WireVersion>>,
  version: WireVersion,
): EncodedFrame {
  const encoded = encodeFrame(frame, OPTIONS[version]);
  return encoded.ok
    ? { ok: true, raw: encoded.raw }
    : { ok: false, reason: encoded.reason, message: encoded.message };
}

const NOT_A_PAYLOAD: EncodedFrame = Object.freeze({
  ok: false,
  reason: "invalid-payload",
  message: "Payload is not a JSON object or null",
});

/** The payload, normalized, or undefined when it is not an object or null. */
function payloadOf(payload: unknown): Payload | null | undefined {
  const cleaned = withoutUndefinedMembers(payload);
  return cleaned === null || isPayload(cleaned) ? cleaned : undefined;
}

/** `[2, messageId, action, payload]`, encoded by the SDK. */
export function encodeCall(
  ocppVersion: string,
  messageId: string,
  action: string,
  payload: unknown,
): EncodedFrame {
  const body = payloadOf(payload);
  if (body === undefined) return NOT_A_PAYLOAD;
  return result([2, messageId, action, body], wireVersionOf(ocppVersion));
}

/** `[3, messageId, payload]`, encoded by the SDK. */
export function encodeCallResult(
  ocppVersion: string,
  messageId: string,
  payload: unknown,
): EncodedFrame {
  const body = payloadOf(payload);
  if (body === undefined) return NOT_A_PAYLOAD;
  return result([3, messageId, body], wireVersionOf(ocppVersion));
}

/** Whether the station's OCPP version defines `errorCode` (its RPC error
 *  code table: J16 Table 7, P4 §4.3). */
export function isVersionErrorCode(
  ocppVersion: string,
  errorCode: string,
): boolean {
  return isRpcErrorCode(wireVersionOf(ocppVersion), errorCode);
}

/**
 * `[4, messageId, errorCode, errorDescription, errorDetails]`, encoded by the
 * SDK; details default to `{}`. A code the version does not define is refused
 * (`unknown-error-code`), as the SDK refuses any other invalid frame: the
 * station's own answers use only the version's codes. A code a user chose on
 * purpose goes through {@link encodeExpertCallError}.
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
      ok: false,
      reason: "unknown-error-code",
      message: `OCPP ${version} defines no error code "${errorCode}"`,
    };
  }
  const details = payloadOf(errorDetails ?? {});
  if (details === undefined || details === null) return NOT_A_PAYLOAD;
  return result([4, messageId, errorCode, errorDescription, details], version);
}

/**
 * The expert CALLERROR: `[4, messageId, errorCode, errorDescription,
 * errorDetails]` written as given by the simulator's own encoder, with any
 * code, for the answers a user configures (a scenario's `callResponse` or
 * response override, a behavior, an inbound policy) and negative tests (a 2.x
 * `FormatViolation` on a 1.6 station). Never refused, like a #393 raw frame.
 */
export function encodeExpertCallError(
  messageId: string,
  errorCode: string,
  errorDescription: string,
  errorDetails?: object,
): string {
  return encodeRawCallError(
    messageId,
    errorCode,
    errorDescription,
    errorDetails,
  );
}

/** What `decodeIncoming` read from a received text frame. */
export type IncomingFrame =
  | { readonly ok: true; readonly frame: FrameFor<WireVersion> }
  | {
      readonly ok: false;
      readonly reason: string;
      readonly message: string;
      /** The CALLERROR or CALLRESULTERROR the frame is owed, or null. */
      readonly reply: string | null;
      /** The parsed JSON, when the text was JSON: what the interceptor sees. */
      readonly value?: unknown;
    };

/**
 * Decodes a received text frame with the SDK, for the connection's version,
 * parsing it once. A valid frame is returned as the SDK decoded it, a signed
 * 2.x CALL included: what the station does with one is its own policy
 * (`ws/wsNetworkSim.ts`). A refused frame carries the answer the SDK says it
 * is owed, encoded, with the SDK's description of the refusal: the verdicts
 * of open-ocpp-stack/ocpp-ts docs/ocpp-j-codec.md, which replace the
 * simulator's #1060 table
 * (docs/analyses/ocpp-protocol-stack.md#malformed-frames).
 */
export function decodeIncoming(
  ocppVersion: string,
  raw: string,
): IncomingFrame {
  const version = wireVersionOf(ocppVersion);
  const decoded = decodeFrame(raw, OPTIONS[version]);
  if (decoded.ok) return { ok: true, frame: decoded.frame };
  const { reason, message, response } = decoded.diagnostic;
  const value = decoded.value;
  if (response.kind === "ignore")
    return { ok: false, reason, message, reply: null, value };
  const { messageId, code } = response;
  const encoded =
    response.kind === "call-error"
      ? encodeFrame([4, messageId, code, message, {}], OPTIONS[version])
      : encodeFrame([5, messageId, code, message, {}], OPTIONS[version]);
  return {
    ok: false,
    reason,
    message,
    reply: encoded.ok ? encoded.raw : null,
    value,
  };
}
