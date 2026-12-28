import { SnapshotRefusal } from "../../../station-kernel/snapshot";
import { PENDING_IDENTITY_OVERRIDE } from "../../domain/charge-point/chargePointIdentity";
import type { Database } from "../../domain/persistence/Database";
import {
  applyRestore,
  planRestore,
  type RestorePlan,
  type RestoreOptions,
  type RestoreReport,
} from "../../domain/persistence/restoreSnapshot";
import { RepositoryStationStore } from "../../domain/persistence/RepositoryStationStore";
import {
  readSnapshotFile,
  type SnapshotTarget,
} from "../../domain/persistence/snapshotFile";
import type { StationStore } from "../../domain/persistence/StationStore";
import { createChargePointRepositories } from "./createChargePointRepositories";
import { withTransaction } from "./transaction";

export interface ImportOptions extends RestoreOptions {
  /** Replace what the station holds: everything the snapshot covers, the rows
   *  it has nothing for included. Off: the station must hold nothing. */
  readonly replace?: boolean;
}

export interface ImportTarget extends SnapshotTarget {
  readonly cpId: string;
}

/** The tables a snapshot covers, by charge point id; the modem is a `kv` row
 *  and the availability is a part of `connector_settings`. */
const STATION_TABLES = [
  "connector_runtime",
  "tx_ended_samples",
  "engine_state",
  "pending_messages",
  "authorization_cache",
  "local_auth_list",
  "variable_monitors",
  "display_messages",
] as const;

/** Remove everything a snapshot covers from the rows of `cpId`: the stored
 *  state of the station, but not the station itself (its definition, scenarios,
 *  logs, session history, certificates, automatic traffic, a pending rename). */
export function clearStationRows(database: Database, cpId: string): void {
  for (const table of STATION_TABLES) {
    database.run(`DELETE FROM ${table} WHERE cp_id = ?`, [cpId]);
  }
  database.run(
    "UPDATE connector_settings SET availability = NULL, " +
      "evse_availability = NULL, availability_in_force = NULL WHERE cp_id = ?",
    [cpId],
  );
  database.run("DELETE FROM configuration WHERE cp_id = ? AND key <> ?", [
    cpId,
    PENDING_IDENTITY_OVERRIDE,
  ]);
  database.run("DELETE FROM kv WHERE key = ?", [`modem:${cpId}`]);
}

/** Whether the station has run: it holds a stored state that an import would
 *  mix with. The preconfigured monitors a 2.x station stores when it is made do
 *  not count. */
export function stationHoldsState(
  store: StationStore,
  connectorIds: readonly number[],
): boolean {
  const stored = store.load();
  return (
    stored.localAuthList !== null ||
    stored.authorizationCache.length > 0 ||
    stored.modem !== null ||
    stored.configuration.some((row) => row.key !== PENDING_IDENTITY_OVERRIDE) ||
    connectorIds.some((id) => store.loadConnector(id) !== null) ||
    store.loadEngine() !== null ||
    store.loadOutbox().length > 0 ||
    store.loadDisplayMessages().length > 0
  );
}

/** A snapshot file that passed every check and is ready to be written. */
export interface PreparedImport {
  readonly cpId: string;
  readonly plan: RestorePlan;
  readonly store: StationStore;
}

type StoreOf = (database: Database, cpId: string) => StationStore;

const defaultStoreOf: StoreOf = (db, cpId) =>
  new RepositoryStationStore(createChargePointRepositories(cpId, db), cpId);

/**
 * Everything an import checks, without changing anything: the file, its
 * schema, version and topology, the snapshot inside it, and, without
 * `replace`, that the station holds no stored state yet.
 */
export function prepareImport(
  database: Database,
  target: ImportTarget,
  value: unknown,
  options: ImportOptions = {},
  storeOf: StoreOf = defaultStoreOf,
): PreparedImport {
  const store = storeOf(database, target.cpId);
  const plan = checkImport(target, value, options, () =>
    stationHoldsState(store, target.connectorIds),
  );
  return { cpId: target.cpId, plan, store };
}

/** The checks of {@link prepareImport}, whatever tells whether the station
 *  `holdsState` (its rows, or the station itself without a database). */
export function checkImport(
  target: ImportTarget,
  value: unknown,
  options: ImportOptions,
  holdsState: () => boolean,
): RestorePlan {
  const file = readSnapshotFile(value, target);
  const plan = planRestore(
    file.snapshot,
    target.ocppVersion,
    options,
    target.topology,
  );
  if (!options.replace && holdsState()) {
    throw new SnapshotRefusal(
      "existingState",
      `charge point ${target.cpId} already holds a stored state; import into a new station, or ask to replace it`,
    );
  }
  return plan;
}

/**
 * Replace everything the snapshot covers with the prepared snapshot, rows it
 * has nothing for included. One database transaction: a failure in the middle
 * leaves the rows as they were. Returns what the restore left out.
 */
export function writeImport(
  database: Database,
  prepared: PreparedImport,
): RestoreReport {
  withTransaction(database, () => {
    clearStationRows(database, prepared.cpId);
    applyRestore(prepared.store, prepared.plan);
  });
  return prepared.plan.report;
}

/** {@link prepareImport} then {@link writeImport}; `storeOf` is for tests. */
export function importSnapshotFile(
  database: Database,
  target: ImportTarget,
  value: unknown,
  options: ImportOptions = {},
  storeOf: StoreOf = defaultStoreOf,
): RestoreReport {
  return writeImport(
    database,
    prepareImport(database, target, value, options, storeOf),
  );
}
