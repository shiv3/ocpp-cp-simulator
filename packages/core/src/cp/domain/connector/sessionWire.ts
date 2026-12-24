import type { Transaction, TransactionChargingState } from "./Transaction";
import type { TransactionPatch, TransactionRecord } from "./TransactionRecord";

/**
 * What the protocol adapter keeps about the session of a connector: the ids
 * and counters only its OCPP version has (docs/analyses/station-core.md, M6).
 * It is part of the connector's record, so it is stored with the session.
 * `Transaction` shows it under the names it always had ({@link WireField}).
 */
export interface SessionWire {
  readonly sessionId: string;
  /** OCPP 1.x; absent while the transaction has no id and none is awaited. */
  readonly v1?: {
    /** CSMS-assigned; `0` until then. */
    readonly transactionId: number;
    /** What became of the StartTransaction.req; absent: answered. */
    readonly start?: StartState;
  };
  /** OCPP 2.x; absent until a TransactionEvent goes out. */
  readonly v2?: {
    /** The id the CSMS was told: the session's. */
    readonly transactionId?: string;
    readonly nextSeqNo?: number;
    /** As the last TransactionEvent that named one. */
    readonly chargingState?: TransactionChargingState;
  };
}

/**
 * - `unanswered`: no StartTransaction.conf yet (#727).
 * - `failed`: a CALLERROR was the last answer (#491, #527); a resend may still
 *   be answered.
 * - `failedBeforeUnanswered`: as `failed`, stored before `unanswered` was
 *   recorded: the messages of such a transaction go on carrying `0`, not `-1`.
 */
type StartState = "unanswered" | "failed" | "failedBeforeUnanswered";

/** What the adapter learns or does; each is one write, stored at once. */
export type SessionWireChange =
  /** StartTransaction.conf assigned the id. */
  | { readonly type: "startAnswered"; readonly transactionId: number }
  /** A CALLERROR answered the StartTransaction.req. */
  | { readonly type: "startFailed" }
  | TransactionEventSent;

/** A TransactionEvent takes the next `seqNo`. */
export interface TransactionEventSent {
  readonly type: "eventSent";
  readonly transactionId?: string;
  readonly chargingState?: TransactionChargingState;
}

/** The fields of a `Transaction` that are kept in the {@link SessionWire}. */
export type WireField =
  | "id"
  | "startCallError"
  | "startUnanswered"
  | "cpTransactionId"
  | "cpNextSeqNo"
  | "cpLastTransactionEventChargingState";

/** The fields of a `Transaction` a patch may change. */
export type SessionField = Exclude<keyof Transaction, WireField | "sessionId">;

/** A connector's session: a transaction record without the wire fields. */
export type SessionRecord = Omit<TransactionRecord, WireField>;

/** The two parts of a transaction as `Transaction` shows it. */
export function splitTransaction(record: TransactionRecord): {
  transaction: SessionRecord;
  sessionWire: SessionWire;
} {
  const {
    id,
    startCallError,
    startUnanswered,
    cpTransactionId,
    cpNextSeqNo,
    cpLastTransactionEventChargingState: chargingState,
    ...transaction
  } = record;
  const start: StartState | undefined = startCallError
    ? startUnanswered
      ? "failed"
      : "failedBeforeUnanswered"
    : startUnanswered
      ? "unanswered"
      : undefined;
  const v2 = {
    ...(cpTransactionId !== undefined && { transactionId: cpTransactionId }),
    ...(cpNextSeqNo !== undefined && { nextSeqNo: cpNextSeqNo }),
    ...(chargingState !== undefined && { chargingState }),
  };
  return {
    transaction,
    sessionWire: {
      sessionId: transaction.sessionId,
      ...((id !== 0 || start) && {
        v1: { transactionId: id, ...(start && { start }) },
      }),
      ...(Object.keys(v2).length > 0 && { v2 }),
    },
  };
}

/** The wire fields as `Transaction` shows them; `undefined`: not there. */
export function wireFieldsOf(wire: SessionWire | null): TransactionPatch {
  const start = wire?.v1?.start;
  return {
    id: wire?.v1?.transactionId ?? 0,
    startCallError:
      start === "failed" || start === "failedBeforeUnanswered"
        ? true
        : undefined,
    startUnanswered:
      start === "unanswered" || start === "failed" ? true : undefined,
    cpTransactionId: wire?.v2?.transactionId,
    cpNextSeqNo: wire?.v2?.nextSeqNo,
    cpLastTransactionEventChargingState: wire?.v2?.chargingState,
  };
}

/** The transaction of a connector's record as `Transaction` shows it. */
export function joinedTransactionOf(record: {
  readonly transaction: SessionRecord | null;
  readonly sessionWire: SessionWire | null;
}): TransactionRecord | null {
  if (!record.transaction) return null;
  const fields = Object.entries(wireFieldsOf(record.sessionWire)).filter(
    ([, value]) => value !== undefined,
  );
  return {
    ...Object.fromEntries(fields),
    ...record.transaction,
  } as TransactionRecord;
}

export function reduceSessionWire(
  wire: SessionWire,
  change: SessionWireChange,
): SessionWire {
  switch (change.type) {
    case "startAnswered":
      return { ...wire, v1: { transactionId: change.transactionId } };
    case "startFailed":
      return {
        ...wire,
        v1: {
          transactionId: wire.v1?.transactionId ?? 0,
          start:
            wire.v1?.start === "unanswered"
              ? "failed"
              : "failedBeforeUnanswered",
        },
      };
    case "eventSent":
      return {
        ...wire,
        v2: {
          ...wire.v2,
          ...(change.transactionId !== undefined && {
            transactionId: change.transactionId,
          }),
          ...(change.chargingState !== undefined && {
            chargingState: change.chargingState,
          }),
          nextSeqNo: (wire.v2?.nextSeqNo ?? 0) + 1,
        },
      };
  }
}
