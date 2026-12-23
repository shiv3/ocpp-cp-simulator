import type { RuntimeSocketIoDeps } from "../socketServer";
import { RpcFailure, type Params } from "@ocpp-cp-simulator/contracts/index";
import { SnapshotError } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/chargePointSnapshot";
import { SnapshotUnavailableError } from "../registry/snapshot";

/** A refused snapshot is the caller's to fix and nothing changed. */
function asRpcFailure(err: unknown): unknown {
  if (err instanceof SnapshotUnavailableError) {
    return new RpcFailure("unavailable", err.message);
  }
  if (err instanceof SnapshotError) {
    return new RpcFailure("invalid_params", `${err.code}: ${err.message}`);
  }
  if (err instanceof Error && err.message.startsWith("cpId not found")) {
    return new RpcFailure("not_found", err.message);
  }
  return err;
}

/** `cp.snapshot.export` (#1085). */
export function exportCpSnapshot(
  deps: RuntimeSocketIoDeps,
  { cpId }: Params<"cp.snapshot.export">,
): { snapshot: Record<string, unknown> } {
  try {
    return {
      snapshot: deps.registry.exportSnapshot(cpId) as unknown as Record<
        string,
        unknown
      >,
    };
  } catch (err) {
    throw asRpcFailure(err);
  }
}

/** `cp.snapshot.restore` (#1085). */
export function restoreCpSnapshot(
  deps: RuntimeSocketIoDeps,
  { snapshot, cpId, credentials }: Params<"cp.snapshot.restore">,
): { cpId: string; rows: number } {
  try {
    return deps.registry.restoreSnapshot(snapshot, cpId, credentials);
  } catch (err) {
    throw asRpcFailure(err);
  }
}
