/**
 * An expert OCPP call (#389): one station-initiated CALL whose action and
 * payload the operator chose, sent through the normal transport, correlation
 * and logging. The console, the control plane and the scenario `ocppCall`
 * node all go through `ChargePoint.sendOcppCall`.
 */
export type OcppCallRequest = {
  readonly action: string;
  /** Left out, the station sends the schema-valid default payload of the
   *  action (the catalog's `defaultPayload`). */
  readonly payload?: Record<string, unknown>;
  /** Send even when the payload fails the outgoing schema check. Applies to
   *  this CALL only; normal traffic keeps its own check. */
  readonly skipValidation?: boolean;
  /** Also run the answer through the station's normal response handling
   *  (boot, transaction, authorize…). Off by default: the answer is only
   *  logged and returned. */
  readonly applyResponse?: boolean;
};

/** An {@link OcppCallRequest} whose payload is settled: what the transport
 *  sends. */
export type ResolvedOcppCallRequest = OcppCallRequest & {
  readonly payload: Record<string, unknown>;
};

/**
 * An OCPP 2.1 SEND (RPC message type 6, Part 2 FR.07): an unconfirmed
 * station-initiated message, e.g. NotifyPeriodicEventStream. The CSMS never
 * answers it, so there is nothing to wait for.
 */
export type OcppSendRequest = {
  readonly action: string;
  /** Left out, the schema-valid default payload of the action. */
  readonly payload?: Record<string, unknown>;
  /** Send even when the payload fails the schema check. */
  readonly skipValidation?: boolean;
};

/** What a SEND went out as. */
export type OcppSendOutcome = {
  readonly messageId: string;
  readonly sentFrame: string;
};

/** The CSMS's answer. A CALLERROR is an answer too, not a failure: provoking
 *  one is often the point of an interoperability test. `sentFrame` is the
 *  OCPP-J frame exactly as written to the socket. */
export type OcppCallOutcome =
  | {
      readonly kind: "callResult";
      readonly messageId: string;
      readonly sentFrame: string;
      readonly payload: unknown;
    }
  | {
      readonly kind: "callError";
      readonly messageId: string;
      readonly sentFrame: string;
      readonly errorCode: string;
      readonly errorDescription: string;
      readonly errorDetails: unknown;
    };

export type OcppCallRejection =
  /** SOAP (1.2, 1.5, 1.6-S) has no arbitrary-action path. */
  | "unsupported_transport"
  /** Not a station-initiated CALL on the station's OCPP version. */
  | "unsupported_action"
  /** Fails the outgoing schema check and `skipValidation` is not set. */
  | "invalid_payload"
  /** OCPP 1.6 §4.2: BootNotification not yet Accepted. */
  | "boot_gate"
  /** #393: a raw frame (or a SEND) needs an open socket. */
  | "not_connected";

/** How long an expert call waits for the answer. Kept under the Socket.IO
 *  client's RPC timeout (`RPC_TIMEOUT_MS`, 30 s), like
 *  `DATA_TRANSFER_RESPONSE_TIMEOUT_MS`, so a remote caller sees this error
 *  rather than the client's generic timeout. */
export const OCPP_CALL_RESPONSE_TIMEOUT_MS = 25_000;

/**
 * #393, level C of #389: one raw text frame written to the station's
 * WebSocket exactly as given, valid OCPP-J or not (a wrong message type, a
 * missing element, a non-string id, invalid JSON, any text). OCPP-J only.
 */
export type RawFrameRequest = {
  readonly frame: string;
  /** How long to wait for a reply, in milliseconds; default
   *  {@link RAW_FRAME_DEFAULT_WAIT_MS}, at most
   *  {@link OCPP_CALL_RESPONSE_TIMEOUT_MS}. */
  readonly waitMs?: number;
  /** After the first reply keep listening this many more milliseconds (within
   *  `waitMs`) so duplicate replies to the same id are returned too (#1094).
   *  Default 0: return at the first reply. */
  readonly collectMs?: number;
};

/**
 * What came back, best effort. `messageId` is index 1 of the frame when it
 * parses as an array holding a string there, else null. `reply` is the first
 * incoming CALLRESULT or CALLERROR with that id, or a CALLERROR with id `""`
 * or `"-1"` (how a CSMS answers a frame it cannot read), within the wait; it
 * never reaches the station's own handlers. `closed` is the close cause when
 * the socket closed during the wait.
 */
export type RawFrameOutcome = {
  readonly sentFrame: string;
  readonly messageId: string | null;
  readonly reply: unknown[] | null;
  /** Every reply matching the frame's id (or an unreadable-frame CALLERROR)
   *  that arrived before the call returned, in order: duplicates show here
   *  when `collectMs` allowed them (#1094). `reply` is the first. */
  readonly replies: unknown[][];
  /** Unique per command on this charge point, so a result can be tied to the
   *  command that produced it (#1094). */
  readonly correlationToken: string;
  readonly closed: string | null;
  /** CALLERRORs that arrived during the wait with another id (they are not
   *  consumed: they may answer a call of the station's own). Present only
   *  when there were some (#1169). */
  readonly unmatched?: ReadonlyArray<{ id: unknown; code: unknown }>;
};

/**
 * An OCPP 2.1 CALLRESULTERROR (RPC framework message type 5, Part 2 §3
 * FR.06): the station's answer to a CALLRESULT it cannot accept, e.g. one that
 * fails the response schema. `messageId` is the id of the CALL the CSMS
 * answered. `errorCode` defaults to `FormatViolation`.
 */
export type CallResultErrorRequest = {
  readonly messageId: string;
  readonly errorCode?: string;
  readonly errorDescription?: string;
  readonly errorDetails?: Record<string, unknown>;
};

/** The frame a CALLRESULTERROR was sent as. */
export type CallResultErrorOutcome = {
  readonly sentFrame: string;
  readonly messageId: string;
};

export const RAW_FRAME_DEFAULT_WAIT_MS = 5_000;

/**
 * The id of a frame that is cut off or otherwise not valid JSON, read from its
 * text: `[2,"id",...`. A CSMS that can read that much may answer with it, so a
 * raw frame's reply is matched by it (#1169). `null` when the text does not
 * start like a frame with a string id.
 */
export function looseMessageIdOf(frame: string): string | null {
  const m = /^\s*\[\s*\d+\s*,\s*("(?:[^"\\]|\\.)*")/.exec(frame);
  if (!m) return null;
  try {
    const id: unknown = JSON.parse(m[1]);
    return typeof id === "string" ? id : null;
  } catch {
    return null;
  }
}
