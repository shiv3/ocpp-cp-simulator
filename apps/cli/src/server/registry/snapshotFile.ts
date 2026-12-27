import { SnapshotRefusal } from "@ocpp-cp-simulator/core/station-kernel/snapshot";
import {
  snapshotFileOf,
  type SnapshotFile,
} from "@ocpp-cp-simulator/core/cp/domain/persistence/snapshotFile";
import type { RestoreReport } from "@ocpp-cp-simulator/core/cp/domain/persistence/restoreSnapshot";
import {
  prepareImport,
  writeImport,
  type ImportOptions,
} from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/importSnapshot";
import { continueConnectors } from "@ocpp-cp-simulator/core/cp/domain/persistence/continueConnectors";
import { appVersion } from "../../appVersion";
import { restoreFromDatabase, type RestoreContext } from "./restore";

/** The daemon runs without `--state-db`: there are no stored rows to import
 *  into, and the live station is the only copy. */
export class SnapshotUnavailableError extends Error {
  constructor(what: string) {
    super(`${what} needs the daemon to run with --state-db`);
    this.name = "SnapshotUnavailableError";
  }
}

export class SnapshotStationNotFoundError extends Error {
  constructor(cpId: string) {
    super(`cpId not found: ${cpId}`);
    this.name = "SnapshotStationNotFoundError";
  }
}

/**
 * #1085: the snapshot file of a live station. Taken from the running station,
 * so it is allowed while connected; what is in flight on the wire is not part
 * of it (docs/concepts/state-persistence.md).
 */
export function exportSnapshotFile(
  ctx: RestoreContext,
  cpId: string,
  includeSecrets = false,
): SnapshotFile {
  const svc = ctx.services.get(cpId);
  if (!svc) throw new SnapshotStationNotFoundError(cpId);
  svc.chargePoint.stationStore.checkpoint();
  return snapshotFileOf(svc.chargePoint, appVersion(), includeSecrets);
}

/**
 * #1085: write a snapshot file into the stored state of an existing
 * disconnected station, then bring the station back up from it as a restart
 * would. Everything is checked first; the live station is left as it was when
 * anything refuses. The write is one transaction.
 */
export function importSnapshotFile(
  ctx: RestoreContext,
  cpId: string,
  file: unknown,
  options: ImportOptions = {},
): RestoreReport {
  const database = ctx.database;
  if (!database) throw new SnapshotUnavailableError("importing a snapshot");
  const svc = ctx.services.get(cpId);
  if (!svc) throw new SnapshotStationNotFoundError(cpId);
  const chargePoint = svc.chargePoint;
  // The same "online" the rest of the station asks, and a handshake still
  // under way. A SOAP station has no
  // connection state and counts as online, so it is never imported into.
  if (chargePoint.isOnline() || chargePoint.isWebSocketConnected) {
    throw new SnapshotRefusal(
      "connected",
      `charge point ${cpId} is online (a SOAP charge point always counts as online); disconnect it before importing a snapshot`,
    );
  }
  chargePoint.stationStore.checkpoint();
  const prepared = prepareImport(
    database,
    {
      cpId,
      ocppVersion: chargePoint.ocppVersion,
      connectorIds: [...chargePoint.connectors.keys()],
      topology: chargePoint.topology,
    },
    file,
    options,
  );
  // The old service goes first: closing it writes its last state, which must
  // not land over the import. A failed write still rebuilds from the rows.
  svc.cleanup();
  ctx.unsubscribes.get(cpId)?.();
  ctx.unsubscribes.delete(cpId);
  ctx.services.delete(cpId);
  try {
    writeImport(database, prepared);
  } finally {
    restoreFromDatabase(ctx, { connect: false });
  }
  const restored = ctx.services.get(cpId);
  return restored
    ? continueConnectors(restored.chargePoint, prepared.plan)
    : prepared.plan.report;
}
