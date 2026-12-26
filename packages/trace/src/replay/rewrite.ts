/**
 * What the replay changes in a recorded frame before it goes to the live
 * CSMS. The list is short on purpose (docs/entities/trace-replay.md):
 *
 * 1. message ids: a CALL gets a fresh id, a reply carries the id of the live
 *    CALL it answers (`--raw` keeps the recorded id of a CALL);
 * 2. OCPP 1.6 `transactionId`: the id the live StartTransaction.conf assigned
 *    replaces the recorded one in later MeterValues and StopTransaction;
 * 3. timestamps: every ISO 8601 date-time string in a station frame moves by
 *    "send time - recorded time of that frame" (`--keep-timestamps` off).
 *
 * `--raw` does none of 2 and 3 and sends the recorded text.
 */
import type { PlannedCall, RecordedReply } from "./types";

export interface RewriteOptions {
  /** Send frames as recorded: no transactionId or timestamp rewrite. */
  readonly raw: boolean;
  /** Leave timestamps as recorded. */
  readonly keepTimestamps: boolean;
}

const ISO_DATE_TIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

/** Moves every ISO 8601 date-time string in `value` by `deltaMs`. */
export function shiftTimestamps(value: unknown, deltaMs: number): unknown {
  if (typeof value === "string") {
    if (!ISO_DATE_TIME.test(value)) return value;
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? value : new Date(ms + deltaMs).toISOString();
  }
  if (Array.isArray(value))
    return value.map((v) => shiftTimestamps(v, deltaMs));
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, shiftTimestamps(v, deltaMs)]),
    );
  }
  return value;
}

/** Actions of OCPP 1.6 that carry the transaction id at the top of the payload. */
const TRANSACTION_ID_ACTIONS: ReadonlySet<string> = new Set([
  "MeterValues",
  "StopTransaction",
]);

const asRecord = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;

/** Recorded -> live `transactionId` of OCPP 1.6 StartTransaction.conf pairs. */
export class TransactionIdMap {
  private readonly map = new Map<unknown, unknown>();

  /** Learns the pair from a recorded and a live StartTransaction.conf payload. */
  learn(recorded: unknown, live: unknown): void {
    const was = asRecord(recorded)?.transactionId;
    const now = asRecord(live)?.transactionId;
    if (was !== undefined && now !== undefined) this.map.set(was, now);
  }

  /** The payload with its top-level `transactionId` replaced, when known. */
  apply(action: string, payload: unknown): unknown {
    if (!TRANSACTION_ID_ACTIONS.has(action)) return payload;
    const obj = asRecord(payload);
    if (!obj || !this.map.has(obj.transactionId)) return payload;
    return { ...obj, transactionId: this.map.get(obj.transactionId) };
  }
}

/** The payload to send for a station frame recorded at `recordedMs`. */
export function rewritePayload(
  payload: unknown,
  recordedMs: number | undefined,
  nowMs: number,
  options: RewriteOptions,
): unknown {
  if (options.raw || options.keepTimestamps || recordedMs === undefined)
    return payload;
  return shiftTimestamps(payload, nowMs - recordedMs);
}

/** The text of the CALL frame to send. */
export function callFrame(
  call: PlannedCall,
  messageId: string,
  payload: unknown,
  raw: boolean,
): string {
  if (raw && call.raw !== undefined) return call.raw;
  return JSON.stringify([2, messageId, call.action, payload]);
}

/** The text of the reply to a live CSMS CALL `liveId`, from the recorded reply. */
export function replyFrame(
  reply: RecordedReply,
  liveId: string,
  nowMs: number,
  options: RewriteOptions,
): string {
  if (options.raw && reply.raw !== undefined) {
    try {
      const frame: unknown = JSON.parse(reply.raw);
      if (Array.isArray(frame) && frame.length >= 3) {
        frame[1] = liveId;
        return JSON.stringify(frame);
      }
    } catch {
      // fall through: rebuild from the record
    }
  }
  const payload = rewritePayload(
    reply.payload,
    reply.timestampMs,
    nowMs,
    options,
  );
  if (reply.kind === "CALLERROR")
    return JSON.stringify([
      4,
      liveId,
      reply.errorCode ?? "GenericError",
      reply.errorDescription ?? "",
      reply.errorDetails ?? {},
    ]);
  return JSON.stringify([3, liveId, payload ?? {}]);
}

/** The reply sent to a CSMS CALL the recording does not have. */
export function notImplementedFrame(liveId: string): string {
  return JSON.stringify([4, liveId, "NotImplemented", "", {}]);
}
