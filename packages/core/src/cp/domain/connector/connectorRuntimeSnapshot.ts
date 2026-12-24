import type { EventEmitter } from "../../shared/EventEmitter";
import { OCPPStatus, type OCPPAvailability } from "../types/OcppTypes";
import type { Transaction } from "./Transaction";
import { recordOfTransaction, transactionOfRecord } from "./TransactionRecord";
import { joinedTransactionOf } from "./sessionWire";
import type { ConnectorRecord, ConnectorWrite } from "./ConnectorRecord";
import type { ConnectorEvents } from "./Connector";
import { shownStatusOf } from "./connectorFacts";
import {
  storedFactsOf,
  type StoredConnectorFacts,
} from "./storedConnectorFacts";

/** What the runtime snapshot needs from the connector that owns the state. */
export interface ConnectorRuntimeSnapshotHost {
  record(): ConnectorRecord;
  writeRecord(write: ConnectorWrite): void;
  meterValueWh(): number;
  setMeterValueWh(value: number): void;
  socPercent(): number | null;
  setSocPercent(value: number | null): void;
  socAwaitsNextTransaction(): boolean;
  setSocAwaitsNextTransaction(value: boolean): void;
  lastAutoStartedScenarioKey(): string | null;
  setLastAutoStartedScenarioKey(value: string | null): void;
  transaction(): Transaction | null;
  hasRunningTransaction(): boolean;
  emit: EventEmitter<ConnectorEvents>["emit"];
}

/**
 * Capture and restore of the connector's runtime state across a daemon
 * restart. Moved verbatim out of `Connector` (#877).
 */
export class ConnectorRuntimeSnapshot {
  constructor(private readonly host: ConnectorRuntimeSnapshotHost) {}

  /**
   * Capture the runtime state needed to resume this connector after a
   * daemon restart. Paired with {@link restoreRuntimeSnapshot}. The
   * returned shape is a structural copy: callers can persist it and
   * round-trip it through JSON without aliasing live connector state.
   */
  snapshotRuntime(): {
    status: OCPPStatus;
    facts: StoredConnectorFacts;
    availability: OCPPAvailability;
    scheduledAvailability: OCPPAvailability | null;
    transaction: Transaction | null;
    cablePlugged: boolean;
    meterValueWh: number;
    socPercent: number | null;
    socAwaitsNextTransaction: boolean;
    lastAutoStartedScenarioKey: string | null;
  } {
    // The engine-owned part is read from the connector's record, which is
    // the charger engine's state, in one go.
    const record = this.host.record();
    const transaction = joinedTransactionOf(record);
    return {
      status: shownStatusOf(record),
      facts: storedFactsOf(record.facts),
      availability: record.availability,
      scheduledAvailability: record.scheduledAvailability,
      transaction: transaction ? transactionOfRecord(transaction) : null,
      cablePlugged: record.facts.cable === "plugged",
      meterValueWh: this.host.meterValueWh(),
      socPercent: this.host.socPercent(),
      socAwaitsNextTransaction: this.host.socAwaitsNextTransaction(),
      lastAutoStartedScenarioKey: this.host.lastAutoStartedScenarioKey(),
    };
  }

  /**
   * Apply a snapshot captured before a daemon restart. Writes the
   * private fields directly so we do NOT emit `statusChange` /
   * `meterChange` / etc. — emitting on restore would cause the
   * ChargePoint to push a duplicate StatusNotification or MeterValues
   * before the WebSocket is even up, and would cause the auto-start
   * dedup key to be cleared by re-triggering its setter.
   *
   * Restore is idempotent on already-default values: nulls and
   * `meterValueWh = 0` simply rewrite the existing zero state.
   */
  restoreRuntimeSnapshot(snapshot: {
    status: OCPPStatus;
    /** They decide what the connector shows. Absent in snapshots written
     *  before they were stored: the status does. */
    facts?: StoredConnectorFacts;
    availability: OCPPAvailability;
    scheduledAvailability: OCPPAvailability | null;
    transaction: Transaction | null;
    /** Absent in snapshots written before this field existed: inferred. */
    cablePlugged?: boolean;
    meterValueWh: number;
    socPercent: number | null;
    /** Absent in snapshots written before this field existed; `false` there,
     *  which is the behaviour those builds had. */
    /** Absent in snapshots written before this field existed; `false` there,
     *  so a restored value is treated as a leftover rather than inherited by
     *  the next transaction. */
    socAwaitsNextTransaction?: boolean;
    lastAutoStartedScenarioKey: string | null;
  }): void {
    this.host.writeRecord({
      kind: "restore",
      shown: factsToRestore(snapshot) ?? snapshot.status,
      availability: snapshot.availability,
      scheduledAvailability: snapshot.scheduledAvailability,
      transaction: snapshot.transaction
        ? recordOfTransaction({
            ...snapshot.transaction,
            signedBeginOcmf: undefined,
          })
        : null,
      ev: {
        plugged: restoredCable(snapshot),
        // Not stored: only a connector suspended by the EV proves it.
        ready: snapshot.status !== OCPPStatus.SuspendedEV,
      },
    });
    // #315: the signing key is in memory only, so a begin reading signed
    // before the restart no longer matches MeterPublicKey<id>; drop it.
    this.host.setMeterValueWh(snapshot.meterValueWh);
    this.host.setSocPercent(snapshot.socPercent);
    // Carried across the restart with the SoC it describes. Without it a
    // restored meter-derived SoC came back looking explicit, and the next
    // transaction on that connector opened on the previous battery's charge
    // again — the defect this marker exists to prevent, reachable a second
    // time through persistence (#301).
    // Carried across the restart with the SoC it describes, not inferred from
    // it. Reconstructing this from "does the snapshot carry a transaction?"
    // could not see the case that matters: a session that has *ended* leaves a
    // value that is session-owned and transaction-less, indistinguishable from
    // one waiting for the next session (#301).
    this.host.setSocAwaitsNextTransaction(
      snapshot.socAwaitsNextTransaction ?? false,
    );
    this.host.setLastAutoStartedScenarioKey(
      snapshot.lastAutoStartedScenarioKey,
    );
    const restored = this.host.transaction();
    if (restored && this.host.hasRunningTransaction()) {
      this.host.emit("transactionRestored", {
        transaction: restored,
      });
    }
  }
}

/**
 * The stored cable, except where the restored status says there is one
 * (#453): these four statuses only exist with an EV on the cable, but a
 * station can reach them without a plug-in (a 2.x session begun by its id
 * token), and the next session after a restart starts at a plugged-in EV.
 * `Preparing` also exists without a cable. A snapshot written before the cable
 * was stored counts it, and a running transaction, as one.
 */
function restoredCable(snapshot: {
  status: OCPPStatus;
  transaction: Transaction | null;
  cablePlugged?: boolean;
}): boolean {
  return (
    snapshot.status === OCPPStatus.Charging ||
    snapshot.status === OCPPStatus.SuspendedEV ||
    snapshot.status === OCPPStatus.SuspendedEVSE ||
    snapshot.status === OCPPStatus.Finishing ||
    (snapshot.cablePlugged ??
      (snapshot.status === OCPPStatus.Preparing ||
        isOpen(snapshot.transaction)))
  );
}

const isOpen = (transaction: Transaction | null): boolean =>
  transaction !== null && transaction.stopTime === null;

/**
 * The stored facts, unless they and the stored transaction disagree on whether
 * a session is open: a transaction that has stopped leaves the facts with the
 * status write that follows, and after a restart none does. The status then
 * says what the connector shows, and the transaction whether it has a session.
 */
function factsToRestore(snapshot: {
  facts?: StoredConnectorFacts;
  transaction: Transaction | null;
}): StoredConnectorFacts | undefined {
  return snapshot.facts?.inSession === isOpen(snapshot.transaction)
    ? snapshot.facts
    : undefined;
}
