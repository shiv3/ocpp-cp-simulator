import {
  OCPPStatus,
  type ChargePointErrorCode,
  type OCPPAvailability,
} from "../types/OcppTypes";
import type { TransactionPatch, TransactionRecord } from "./TransactionRecord";
import {
  initialConnectorFacts,
  type ConnectorFacts,
} from "../../../station-kernel/document";
import {
  patchSession,
  reduceSessionWire,
  splitTransaction,
  type SessionRecord,
  type SessionWire,
  type SessionWireChange,
} from "./sessionWire";
import type { PendingStart } from "../../../station-kernel/session";
import { reduceFactsOfWrite, shownStatusOf } from "./connectorFacts";
import type { StoredConnectorFacts } from "./storedConnectorFacts";

/**
 * What the charger engine owns about one connector
 * (docs/concepts/charger-engine.md, "Charger engine"): availability (with the
 * change that waits for the running transaction), the error fields a
 * StatusNotification carries, the transaction and the facts. The status is not
 * here: {@link shownStatusOf} computes it. Plain JSON, no behavior.
 */
export interface ConnectorRecord {
  readonly availability: OCPPAvailability;
  /** §5.2: a ChangeAvailability answered `Scheduled`, applied when the transaction ends. */
  readonly scheduledAvailability: OCPPAvailability | null;
  /** OCPP 1.6 §7.6 ChargePointErrorCode of the next StatusNotification. */
  readonly errorCode: ChargePointErrorCode;
  readonly errorInfo: string | null;
  readonly vendorErrorCode: string | null;
  /**
   * The transaction on this connector, running or closed-but-not-detached
   * (`cleanTransaction` stamps `stopTime` without detaching). Plain JSON.
   * Its ids on the wire are in {@link sessionWire}.
   */
  readonly transaction: SessionRecord | null;
  /** What the protocol adapter keeps about that transaction; `null` without
   *  one. */
  readonly sessionWire: SessionWire | null;
  /** The start that waits for an answer here. Not stored: a restart forgets
   *  the wait, and with it the start. */
  readonly pendingStart: PendingStart | null;
  /** Another connector of the EVSE is in use and this one shows it
   *  (`blockSiblings`). Not stored: it follows from the other's facts. */
  readonly blocked: boolean;
  /** What is true at the connector, version-neutral
   *  (docs/analyses/station-core.md). */
  readonly facts: ConnectorFacts;
}

export function initialConnectorRecord(): ConnectorRecord {
  return {
    availability: "Operative",
    scheduledAvailability: null,
    errorCode: "NoError",
    errorInfo: null,
    vendorErrorCode: null,
    transaction: null,
    sessionWire: null,
    pendingStart: null,
    blocked: false,
    facts: initialConnectorFacts(),
  };
}

/** One change to a {@link ConnectorRecord}. */
export type ConnectorChange =
  /** Whatever makes the connector show this status (`connectorFacts.ts`).
   *  `report`: tell the CSMS, not only the listeners. */
  | {
      readonly kind: "status";
      readonly status: OCPPStatus;
      readonly report: boolean;
      /** Send the StatusNotification even when the station enforces the OCPP
       *  1.6 §4.9 transition table and this change is not in it (#618). */
      readonly allowInvalidTransition?: boolean;
    }
  /** Nothing changes: the status the connector has is reported once more, to
   *  the CSMS and to every listener. */
  | { readonly kind: "report" }
  /** The station takes the connector out of offer, or gives it back. What goes
   *  on at the connector stays, and shows again with the `offer`. */
  | { readonly kind: "withdraw"; readonly report: boolean }
  | { readonly kind: "offer"; readonly report: boolean }
  | { readonly kind: "availability"; readonly availability: OCPPAvailability }
  | {
      readonly kind: "scheduledAvailability";
      readonly value: OCPPAvailability | null;
    }
  | { readonly kind: "errorCode"; readonly errorCode: ChargePointErrorCode }
  | { readonly kind: "errorInfo"; readonly errorInfo: string | null }
  | {
      readonly kind: "vendorErrorCode";
      readonly vendorErrorCode: string | null;
    }
  /** A transaction begins, or the connector's transaction is replaced or removed. */
  | {
      readonly kind: "transaction.set";
      readonly transaction: TransactionRecord | null;
    }
  /** Fields of the connector's transaction change; no-op without one. */
  | { readonly kind: "transaction.patch"; readonly patch: TransactionPatch }
  /** The protocol adapter's side of the transaction changes; no-op without a
   *  transaction. */
  | { readonly kind: "session.wire"; readonly change: SessionWireChange }
  /** A start begins to wait for an answer (`null`: the wait is over). */
  | {
      readonly kind: "start.pending";
      readonly pendingStart: PendingStart | null;
    }
  /** Another connector of the EVSE is in use, or no longer. `silent`: nobody
   *  hears of it, as of the `restore` it comes from. */
  | {
      readonly kind: "blocked";
      readonly on: boolean;
      readonly silent: boolean;
    }
  /** The cable goes in or out at the EV side. */
  | {
      readonly kind: "cable";
      readonly plugged: boolean;
      /** The connector does not show the cable yet: what follows does. */
      readonly unshown?: true;
    }
  /** The EV asks for energy, or stops asking. */
  | { readonly kind: "evReady"; readonly ready: boolean }
  /** The energy offer of the transaction stops, or may start again (#488). */
  | { readonly kind: "energyOffer"; readonly suspended: boolean }
  /** The energy is held because the CSMS refused the id (2.0.1 E05.FR.02). */
  | { readonly kind: "energyHold"; readonly held: boolean }
  /** A snapshot taken before a restart: no listener hears of it. */
  | {
      readonly kind: "restore";
      /** The stored facts, or the status of a snapshot that has none. */
      readonly shown: StoredConnectorFacts | OCPPStatus;
      readonly availability: OCPPAvailability;
      readonly scheduledAvailability: OCPPAvailability | null;
      /** Absent: the transaction is left as it is. */
      readonly transaction?: TransactionRecord | null;
      /** Absent: the cable and the EV are left as they are. */
      readonly ev?: { readonly plugged: boolean; readonly ready: boolean };
    };

/**
 * A write: one change, or a `step` of several that belong together (the cable
 * goes in and the connector is `Preparing`). Nobody sees the record between
 * the changes of a step; their listeners run after it, in order.
 */
export type ConnectorWrite =
  | ConnectorChange
  | { readonly kind: "step"; readonly changes: readonly ConnectorChange[] };

export const changesOf = (write: ConnectorWrite): readonly ConnectorChange[] =>
  write.kind === "step" ? write.changes : [write];

export function reduceConnectorRecord(
  record: ConnectorRecord,
  write: ConnectorWrite,
): ConnectorRecord {
  const changes = changesOf(write);
  const next = changes.reduce(reduceChange, record);
  return clearErrorOnRecovery(record, next, changes);
}

/**
 * A connector that leaves Faulted has no error to report any more: the code,
 * info and vendor code of the fault go with the same write (OCPP 1.6 §7.6,
 * NoError). An error field the step itself sets stays.
 */
function clearErrorOnRecovery(
  before: ConnectorRecord,
  after: ConnectorRecord,
  changes: readonly ConnectorChange[],
): ConnectorRecord {
  // What the connector shows follows from these three (`connectorViewOf`).
  if (
    before.facts === after.facts &&
    before.availability === after.availability &&
    before.blocked === after.blocked
  ) {
    return after;
  }
  if (
    shownStatusOf(before) !== OCPPStatus.Faulted ||
    shownStatusOf(after) === OCPPStatus.Faulted
  ) {
    return after;
  }
  const sets = (kind: ConnectorChange["kind"]) =>
    changes.some((change) => change.kind === kind);
  return {
    ...after,
    errorCode: sets("errorCode") ? after.errorCode : "NoError",
    errorInfo: sets("errorInfo") ? after.errorInfo : null,
    vendorErrorCode: sets("vendorErrorCode") ? after.vendorErrorCode : null,
  };
}

function reduceChange(
  record: ConnectorRecord,
  write: ConnectorChange,
): ConnectorRecord {
  const next = reduceStored(record, write);
  const facts = reduceFactsOfWrite(record, write, next);
  return facts === next.facts ? next : { ...next, facts };
}

const splitOrNone = (
  transaction: TransactionRecord | null,
): Pick<ConnectorRecord, "transaction" | "sessionWire"> =>
  transaction
    ? splitTransaction(transaction)
    : { transaction: null, sessionWire: null };

function reduceStored(
  record: ConnectorRecord,
  write: ConnectorChange,
): ConnectorRecord {
  switch (write.kind) {
    case "availability":
      return { ...record, availability: write.availability };
    case "scheduledAvailability":
      return { ...record, scheduledAvailability: write.value };
    case "errorCode":
      return { ...record, errorCode: write.errorCode };
    case "errorInfo":
      return { ...record, errorInfo: write.errorInfo };
    case "vendorErrorCode":
      return { ...record, vendorErrorCode: write.vendorErrorCode };
    case "transaction.set":
      return { ...record, ...splitOrNone(write.transaction) };
    case "transaction.patch": {
      const patched = patchSession(record, write.patch);
      return patched ? { ...record, ...patched } : record;
    }
    case "start.pending":
      return { ...record, pendingStart: write.pendingStart };
    case "blocked":
      return { ...record, blocked: write.on };
    case "session.wire":
      return record.sessionWire
        ? {
            ...record,
            sessionWire: reduceSessionWire(record.sessionWire, write.change),
          }
        : record;
    case "restore":
      return {
        ...record,
        availability: write.availability,
        scheduledAvailability: write.scheduledAvailability,
        ...(write.transaction !== undefined && splitOrNone(write.transaction)),
      };
    case "report":
      return record;
    // The facts are the whole of these (`reduceFactsOfWrite`).
    case "status":
    case "withdraw":
    case "offer":
    case "cable":
    case "evReady":
    case "energyOffer":
    case "energyHold":
      return record;
  }
}

/**
 * Where a connector's record lives. A connector of a charge point reads and
 * writes the charger engine's state through this port; a connector on its own
 * (a unit test) keeps the record in a private cell that applies the same
 * reducer.
 */
export interface ConnectorStateStore {
  read(): ConnectorRecord;
  write(write: ConnectorWrite): void;
}
