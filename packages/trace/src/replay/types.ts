/**
 * Types of the trace replay (#1618, docs/entities/trace-replay.md): a
 * wire-level player of the station side of one recorded station.
 *
 * Like the invariant checker it declares the few record fields it reads
 * itself, so it runs without the optional `@open-ocpp-trace/*` packages.
 */
import type { InvariantRecord } from "../invariants/types";

/** The fields of a trace record the replay reads; `raw` is the original frame. */
export interface ReplayRecord extends InvariantRecord {
  readonly raw?: string;
  /** Present on a CALLERROR record (trace format v1.1). */
  readonly error?: {
    readonly code?: string;
    readonly description?: string;
    readonly details?: unknown;
  };
}

export type ReplyKind = "CALLRESULT" | "CALLERROR";

/** One reply frame as recorded (the CSMS's to a station CALL, or the station's to a CSMS CALL). */
export interface RecordedReply {
  readonly kind: ReplyKind;
  readonly payload: unknown;
  readonly errorCode?: string;
  readonly errorDescription?: string;
  readonly errorDetails?: unknown;
  readonly raw?: string;
  readonly timestampMs?: number;
}

/** A station CALL to send. */
export interface PlannedCall {
  /** Position among the station's CALLs, 0-based. */
  readonly index: number;
  /** Position of the record in the selected station's records, 0-based. */
  readonly recordIndex: number;
  readonly messageId: string;
  readonly action: string;
  readonly payload: unknown;
  readonly raw?: string;
  readonly timestampMs?: number;
  /** Recorded time between the record before this CALL and the CALL. */
  readonly gapMs: number;
  /** Earlier CALLs whose recorded reply came before this CALL: wait for them. */
  readonly awaits: readonly number[];
  /** Recorded CSMS CALLs (indices in `csmsCalls`) that came before this CALL: wait for them. */
  readonly awaitsCsms: readonly number[];
  /** Recorded time since the previous station CALL: the idle time the timeline keeps. */
  readonly sincePreviousCallMs: number;
  /** What the CSMS answered, if the recording has it. */
  readonly recordedReply?: RecordedReply;
}

/** A CSMS-initiated CALL in the recording, with the station's recorded reply. */
export interface RecordedCsmsCall {
  /** Position among the CSMS's CALLs, 0-based. */
  readonly index: number;
  readonly messageId: string;
  readonly action: string;
  readonly payload: unknown;
  readonly reply?: RecordedReply;
}

export interface ReplayPlan {
  readonly chargePointId: string;
  /** Protocol number from the records, e.g. "1.6" or "2.0.1". */
  readonly ocppVersion: string;
  readonly calls: readonly PlannedCall[];
  readonly csmsCalls: readonly RecordedCsmsCall[];
}

export type PlanResult =
  | { readonly ok: true; readonly plan: ReplayPlan }
  | { readonly ok: false; readonly message: string };
