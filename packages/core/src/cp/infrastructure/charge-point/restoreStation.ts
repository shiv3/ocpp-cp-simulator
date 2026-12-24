import { stationTopologyOf } from "../../domain/topology/stationTopologyConfig";
import { RepositoryStationStore } from "../../domain/persistence/RepositoryStationStore";
import { memoryRepositories } from "../../domain/persistence/memoryRepositories";
import {
  applyRestore,
  planRestore,
  type RestoreOptions,
  type RestoreReport,
} from "../../domain/persistence/restoreSnapshot";
import { createChargePointRepositories } from "../persistence/createChargePointRepositories";
import { writeImport } from "../persistence/importSnapshot";
import {
  StationRuntime,
  type StationDefinition,
  type StationParts,
} from "./StationRuntime";

/**
 * Build the station a snapshot describes. (A function of its own, not a static
 * of the runtime, so that a host that never restores, the k6 bundle, does not
 * carry the snapshot reader and the importer: they cost about 10 KB of source,
 * and a VU pays about 2.7 times that in heap.) Restoring is building: a station
 * that is already running has loaded its local list, cache, modem,
 * configuration, monitors and outbox, and would go on with those (and write
 * them back over what a restore put in the rows), so there is no way to put
 * a snapshot into one. Instead: the snapshot is read and checked whole (a
 * refusal changes nothing), the station's rows are cleared and written in
 * one transaction (rows the snapshot has nothing for do not survive), and
 * only then the station is built over them and read back as after a
 * restart. What a restart loses is lost here too and named in the report.
 *
 * A station without a database restores into repositories held in memory,
 * the same way (the rows it reads back are the ones the restore wrote). Any
 * station that exists under this id must be disposed by the caller first.
 */
export function restoreStation(
  definition: StationDefinition,
  parts: StationParts,
  value: unknown,
  options: RestoreOptions = {},
): { runtime: StationRuntime; report: RestoreReport } {
  const plan = planRestore(
    value,
    definition.ocppVersion ?? "OCPP-1.6J",
    options,
    stationTopologyOf(definition.transport?.topology, definition.connectors),
  );
  const database = parts.database ?? null;
  const repositories =
    parts.repositories ??
    (database
      ? createChargePointRepositories(definition.id, database)
      : memoryRepositories());
  const prepared = {
    cpId: definition.id,
    plan,
    store: new RepositoryStationStore(repositories, definition.id),
  };
  if (database) writeImport(database, prepared);
  else applyRestore(prepared.store, plan);
  const runtime = StationRuntime.build(definition, {
    ...parts,
    repositories,
  });
  runtime.readBackConnectors();
  runtime.readBackEngine();
  return { runtime, report: plan.report };
}
