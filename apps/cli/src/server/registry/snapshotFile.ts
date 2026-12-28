import { SnapshotRefusal } from "@ocpp-cp-simulator/core/station-kernel/snapshot";
import {
  snapshotFileOf,
  type SnapshotFile,
} from "@ocpp-cp-simulator/core/cp/domain/persistence/snapshotFile";
import type { RestoreReport } from "@ocpp-cp-simulator/core/cp/domain/persistence/restoreSnapshot";
import {
  checkImport,
  prepareImport,
  writeImport,
  type ImportOptions,
} from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/importSnapshot";
import { continueConnectors } from "@ocpp-cp-simulator/core/cp/domain/persistence/continueConnectors";
import {
  importIntoScratch,
  liveStationHoldsState,
} from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/importWithoutDatabase";
import { parsePersistedEngineState } from "@ocpp-cp-simulator/core/cp/application/engine/ChargerState";
import type { Database } from "@ocpp-cp-simulator/core/cp/domain/persistence/Database";
import type { RestorePlan } from "@ocpp-cp-simulator/core/cp/domain/persistence/restoreSnapshot";
import { BunSqliteDatabase } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/BunSqliteDatabase";
import { NodeSqliteDatabase } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/NodeSqliteDatabase";
import type { CLIChargePointService } from "../../service";
import { processSteppedTime } from "../../timeScale";
import { reattachScenarios } from "./reattachScenarios";
import { appVersion } from "../../appVersion";
import { restoreFromDatabase, type RestoreContext } from "./restore";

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
 * anything refuses. The write is one transaction. Without a state database see
 * {@link importInMemory}.
 */
export function importSnapshotFile(
  ctx: RestoreContext,
  cpId: string,
  file: unknown,
  options: ImportOptions = {},
): RestoreReport {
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
  const target = {
    cpId,
    ocppVersion: chargePoint.ocppVersion,
    connectorIds: [...chargePoint.connectors.keys()],
    topology: chargePoint.topology,
  };
  const database = ctx.database;
  if (!database) {
    return importInMemory(
      ctx,
      svc,
      checkImport(target, file, options, () =>
        liveStationHoldsState(chargePoint),
      ),
    );
  }
  chargePoint.stationStore.checkpoint();
  const prepared = prepareImport(database, target, file, options);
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

/** Where an import without a state database is written while the station is
 *  built: empty between two imports, so one serves the process. */
let scratch: Database | undefined;
const scratchDatabase = (): Database =>
  (scratch ??= (
    typeof Bun === "undefined" ? NodeSqliteDatabase : BunSqliteDatabase
  ).open(":memory:"));

/**
 * The import of a daemon without `--state-db`: the live station is the only
 * copy, so the new one is built, over rows written by the same code as with a
 * database, before the old one goes. A failure leaves the old one as it was.
 * What the file does not cover comes over from it: scenarios, certificates,
 * automatic traffic.
 */
function importInMemory(
  ctx: RestoreContext,
  old: CLIChargePointService,
  plan: RestorePlan,
): RestoreReport {
  const { cpId } = old.getInit();
  const unsubscribeOld = ctx.unsubscribes.get(cpId);
  const imported = importIntoScratch(scratchDatabase(), old.chargePoint, plan);
  let report: RestoreReport;
  let svc: CLIChargePointService;
  try {
    svc = ctx.instantiate(old.getInit(), {
      readBack: true,
      engineState: parsePersistedEngineState(plan.engine) ?? undefined,
      repositories: imported.repositories,
    });
    svc.chargePoint.stationStore.noteRun();
    report = continueConnectors(svc.chargePoint, plan);
  } catch (error) {
    const partial = ctx.services.get(cpId);
    if (partial && partial !== old) {
      ctx.unsubscribes.get(cpId)?.();
      partial.cleanup(true);
    }
    ctx.services.set(cpId, old);
    // The new station took the id over on a stepped clock.
    const detach = processSteppedTime()?.attach(old.chargePoint);
    ctx.unsubscribes.set(cpId, () => {
      detach?.();
      unsubscribeOld?.();
    });
    throw error;
  } finally {
    imported.release();
  }
  const scenarios = old.snapshotScenarios();
  const traffic = [...old.chargePoint.connectors.keys()].map(
    (id) => [id, old.getAutoTrafficConfig(id)] as const,
  );
  unsubscribeOld?.();
  old.cleanup();
  for (const [id, config] of traffic) svc.setAutoTrafficConfig(id, config);
  ctx.networkSimManager?.onCpCreated(cpId);
  reattachScenarios(svc, scenarios, cpId);
  return report;
}
