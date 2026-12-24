import { SnapshotRefusal } from "../../../station-kernel/snapshot";
import { PENDING_IDENTITY_OVERRIDE } from "../../domain/charge-point/chargePointIdentity";
import type { Database } from "../../domain/persistence/Database";
import {
  applyRestore,
  planRestore,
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

/** The tables a snapshot covers, by charge point id; the modem is a `kv` row. */
const STATION_TABLES = [
  "connector_runtime",
  "tx_ended_samples",
  "connector_settings",
  "engine_state",
  "pending_messages",
  "authorization_cache",
  "local_auth_list",
  "variable_monitors",
] as const;

/** Remove everything a snapshot covers from the rows of `cpId`: the stored
 *  state of the station, but not the station itself (its definition, scenarios,
 *  logs, session history, certificates, a pending rename). */
export function clearStationRows(database: Database, cpId: string): void {
  for (const table of STATION_TABLES) {
    database.run(`DELETE FROM ${table} WHERE cp_id = ?`, [cpId]);
  }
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
    store.loadOutbox().length > 0
  );
}

/**
 * Import the snapshot file `value` into the stored state of `target`. Everything
 * is checked before anything changes (the file, its schema, version and
 * topology, the snapshot inside it, and, without `replace`, that the station
 * holds nothing); the clearing and the writes are one database transaction, so
 * a failure in the middle leaves the rows as they were. Returns what the
 * restore left out. `storeOf` is for tests.
 */
export function importSnapshotFile(
  database: Database,
  target: ImportTarget,
  value: unknown,
  options: ImportOptions = {},
  storeOf: (database: Database, cpId: string) => StationStore = (db, cpId) =>
    new RepositoryStationStore(createChargePointRepositories(cpId, db), cpId),
): RestoreReport {
  const file = readSnapshotFile(value, target);
  const plan = planRestore(file.snapshot, target.ocppVersion, options);
  const store = storeOf(database, target.cpId);
  if (!options.replace && stationHoldsState(store, target.connectorIds)) {
    throw new SnapshotRefusal(
      "existingState",
      `charge point ${target.cpId} already holds a stored state; import into a new station, or ask to replace it`,
    );
  }
  withTransaction(database, () => {
    if (options.replace) clearStationRows(database, target.cpId);
    applyRestore(store, plan);
  });
  return plan.report;
}
