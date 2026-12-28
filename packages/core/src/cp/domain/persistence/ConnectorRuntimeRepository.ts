import type { StoredConnectorFacts } from "../connector/storedConnectorFacts";
import type { Transaction } from "../connector/Transaction";
import type { OCPPAvailability, OCPPStatus } from "../types/OcppTypes";

/**
 * The slice of {@link Connector} runtime state we persist between daemon
 * restarts. Kept deliberately small to avoid coupling persistence to the
 * full Connector implementation: only fields that are needed to resume
 * an in-flight transaction or hold a non-Available status across a
 * restart are included.
 *
 * Notable exclusions, documented so a future expansion is a conscious
 * choice rather than an oversight:
 *
 *   - Error code / error info / vendor error code: meaningful only while
 *     the connector is in a non-Operative state mid-conversation with
 *     the CSMS; resyncing them after a restart loses no information of
 *     value to the operator.
 *   - Auto-meter scheduler state: the schedule itself is reproducible
 *     from {@link ConnectorSettingsRepository}'s `auto_meter` row and
 *     the restored `meterValueWh`, so we don't store the scheduler's
 *     internal cursor. That includes the two cursors #301 added: the
 *     sub-watt-hour carry, worth at most half a watt-hour and reset when a
 *     scheduler starts, and the curve baseline, which is re-captured from
 *     the restored register the moment the strategy restarts — persisting
 *     that one would be worse than recomputing it, since a stale baseline
 *     would offset the trajectory from a register that has since moved.
 */
export interface ConnectorRuntimeSnapshot {
  /** The status the connector shows. */
  status: OCPPStatus;
  /** What makes it show that status. Absent in rows written before schema
   *  v36, and in one this build cannot read: the restore goes by the status. */
  facts?: StoredConnectorFacts;
  availability: OCPPAvailability;
  scheduledAvailability: OCPPAvailability | null;
  /** Active OCPP transaction, or `null` when the connector is idle.
   *  Stored verbatim — `startTime` / `stopTime` round-trip as ISO 8601
   *  strings via `Transaction.toJSON()` semantics. */
  transaction: Transaction | null;
  /** Whether a cable is plugged in at the EV side. Absent in rows written
   *  before schema v34: the restore infers it from the status and the
   *  transaction. */
  cablePlugged?: boolean;
  meterValueWh: number;
  socPercent: number | null;
  /** Whether `socPercent` is waiting for the transaction that starts next,
   *  rather than describing one that has already run. Carried rather than
   *  inferred: a session that has ended leaves a value that is session-owned
   *  and transaction-less, which no rule reading the rest of this snapshot can
   *  tell from one set while the connector was idle (#301).
   *
   *  Optional for the same reason as `scenarioPosition`: rows written by older
   *  daemon builds do not carry it, and absence means `false` — the restored
   *  value is treated as a leftover rather than inherited by the next
   *  transaction. */
  socAwaitsNextTransaction?: boolean;
  /** Mirror of {@link Connector.lastAutoStartedScenarioKey}: prevents
   *  the auto-start path from re-firing the same scenario after a
   *  restart, which would otherwise reset the connector to the
   *  scenario's first node. */
  lastAutoStartedScenarioKey: string | null;
  /** Position of the in-flight scenario on this connector, persisted so
   *  a daemon restart mid-transaction can resume the scenario at the saved
   *  node rather than replaying from `start`. Null when no scenario is
   *  running, or when the scenario has finished. See
   *  {@link ScenarioPositionSnapshot} for the contract on resume semantics.
   *
   *  Optional for backward compatibility: snapshots written by older
   *  daemon builds (pre-v3 schema) won't carry this field, and load
   *  callers should treat its absence as "no resume info; start from top".
   */
  scenarioPosition?: ScenarioPositionSnapshot | null;
}

/**
 * Per-connector scenario execution checkpoint. Persisted on every node
 * completion so a daemon restart mid-flow can resume the scenario at the
 * node *after* the last completed one.
 *
 * Why `lastCompletedNodeId` and not `currentNodeId`?
 *   - Many scenario nodes have side effects (Plug In, Start Transaction).
 *     Re-running a side-effecting node on resume would double-send
 *     OCPP messages or contradict the restored connector state.
 *   - Saving "the node we finished" means resume walks the outgoing edge
 *     from that node, picking up at the next node — every node already
 *     in `executedNodes` is treated as "do not re-execute".
 *
 * `scenarioKey` identifies the executor instance the position belongs to
 * (the same key used by `Connector.lastAutoStartedScenarioKey`). The
 * resume path verifies the key matches the scenario the executor is
 * being re-armed with; a mismatch means the scenario tree changed and
 * we fall back to a fresh start (logged as a warning).
 */
export interface ScenarioPositionSnapshot {
  /** Stable identifier of the scenario instance, e.g.
   *  `essential-cp-behavior-shiv3-cp7-c1-1780480212898-z3cggj`. */
  scenarioKey: string;
  /** ID of the last node that finished executing. The resume path walks
   *  the outgoing edge from this node. Null when execution hasn't reached
   *  the first node yet — equivalent to "no resume info" and falls back
   *  to a fresh start. */
  lastCompletedNodeId: string | null;
  /** Full list of nodes that have been visited so far. Used by the resume
   *  path to skip nodes (so a parallel branch that already executed half
   *  its nodes doesn't re-execute them) and as the seed for the executor
   *  context's `executedNodes` after restore. */
  executedNodes: string[];
}

/** A store with rows that may be behind memory. */
export interface CheckpointedStore {
  /** Write them now; a row that fails is reported and stays behind. Returns
   *  what marks them all behind again, for a commit that failed. */
  writeBehind(): () => void;
}

/** Bounds how long a row stays behind memory. */
export interface CheckpointSchedule {
  /** `store` has something unsaved: have it written before long. */
  note(store: CheckpointedStore): void;
  /** `store` has nothing unsaved any more. */
  settled(store: CheckpointedStore): void;
}

/**
 * Storage for {@link ConnectorRuntimeSnapshot}s, keyed on
 * `(cp_id, connector_id)`. Writes are idempotent: callers send the
 * full snapshot every time a connector field changes, and the
 * repository upserts the row.
 */
export interface ConnectorRuntimeRepository {
  /** When rows that may wait are written; `null`: saving keeps nothing. */
  readonly checkpoints: CheckpointSchedule | null;

  /** Read the last-saved runtime snapshot for `(cpId, connectorId)`, or
   *  `null` if nothing is stored. Called during restore. */
  load(cpId: string, connectorId: number): ConnectorRuntimeSnapshot | null;

  /** Upsert the full snapshot. Intended to be called from a connector
   *  event listener that fires on every OCPP-visible state change. */
  save(
    cpId: string,
    connectorId: number,
    snapshot: ConnectorRuntimeSnapshot,
  ): void;

  /** Drop the row for one connector — called when a CP is being torn
   *  down via `DELETE /v1/cp/:cpId`. */
  delete(cpId: string, connectorId: number): void;

  /** Drop every row for a CP. Convenience for the cp-delete path so
   *  callers don't have to enumerate connector ids. */
  deleteByCpId(cpId: string): void;
}

/**
 * No-op implementation for environments without a SQL database (browser
 * local mode, daemon started without `--state-db`). Lets the rest of the
 * code stay unconditional without sprinkling `if (repo)` everywhere.
 */
export class NoopConnectorRuntimeRepository implements ConnectorRuntimeRepository {
  readonly checkpoints = null;
  load(): ConnectorRuntimeSnapshot | null {
    return null;
  }
  save(): void {
    /* no-op */
  }
  delete(): void {
    /* no-op */
  }
  deleteByCpId(): void {
    /* no-op */
  }
}
