import { RpcFailure, type Params } from "@ocpp-cp-simulator/contracts/index";
import { SnapshotRefusal } from "@ocpp-cp-simulator/core/station-kernel/snapshot";
import type { RuntimeSocketIoDeps } from "../socketServer";
import {
  exportSnapshotFile,
  importSnapshotFile,
  SnapshotStationNotFoundError,
  SnapshotUnavailableError,
} from "../registry/snapshotFile";

/** A refused file is the caller's to fix, and nothing has changed. */
function asRpcFailure(err: unknown): unknown {
  if (err instanceof SnapshotUnavailableError) {
    return new RpcFailure("unavailable", err.message);
  }
  if (err instanceof SnapshotStationNotFoundError) {
    return new RpcFailure(
      "not_found",
      `${err.message} (create the charge point first, with the file's OCPP version and connectors)`,
    );
  }
  if (err instanceof SnapshotRefusal) {
    return new RpcFailure("invalid_params", err.message);
  }
  return err;
}

/** `cp.snapshot.export` (#1085). */
export function exportCpSnapshot(
  deps: RuntimeSocketIoDeps,
  { cpId, includeSecrets }: Params<"cp.snapshot.export">,
): { file: Record<string, unknown> } {
  try {
    const file = exportSnapshotFile(
      deps.registry.restoreContext(),
      cpId,
      includeSecrets === true,
    );
    return { file: file as unknown as Record<string, unknown> };
  } catch (err) {
    throw asRpcFailure(err);
  }
}

/** `cp.snapshot.import` (#1085). */
export function importCpSnapshot(
  deps: RuntimeSocketIoDeps,
  { cpId, file, ...options }: Params<"cp.snapshot.import">,
): {
  cpId: string;
  missingSecrets: string[];
  notRestored: string[];
  droppedOpenSessions: number[];
  appliedAvailability: number[];
  droppedMessages: number;
  lapsedReservations: number;
  droppedProfiles: number;
} {
  try {
    const report = importSnapshotFile(
      deps.registry.restoreContext(),
      cpId,
      file,
      options,
    );
    return {
      cpId,
      missingSecrets: [...report.missingSecrets],
      notRestored: [...report.notRestored],
      droppedOpenSessions: [...report.droppedOpenSessions],
      appliedAvailability: [...report.appliedAvailability],
      droppedMessages: report.droppedMessages,
      lapsedReservations: report.lapsedReservations,
      droppedProfiles: report.droppedProfiles,
    };
  } catch (err) {
    throw asRpcFailure(err);
  }
}
