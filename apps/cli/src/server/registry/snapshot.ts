import type { Database } from "@ocpp-cp-simulator/core/cp/domain/persistence/Database";
import {
  exportChargePointSnapshot,
  restoreChargePointSnapshot,
  SnapshotError,
  type RestoreCredentials,
  type ChargePointSnapshot,
} from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/chargePointSnapshot";
import type { CLIChargePointService } from "../../service";
import { appVersion } from "../../appVersion";
import { persistRemove } from "./persistence";

/** What snapshot export / restore need from the registry that owns them. */
export interface SnapshotContext {
  readonly database: Database | null;
  readonly services: Map<string, CLIChargePointService>;
  /** Rebuild the stored charge points not yet live, without dialling. */
  rebuildStored(): string[];
}

/** The daemon has no state database: a snapshot has nothing to read or write. */
export class SnapshotUnavailableError extends Error {
  constructor() {
    super("charge point snapshots need the daemon to run with --state-db");
    this.name = "SnapshotUnavailableError";
  }
}

/** #1085: the quiescent stored state of `cpId`. */
export function exportSnapshot(
  ctx: SnapshotContext,
  cpId: string,
): ChargePointSnapshot {
  if (!ctx.database) throw new SnapshotUnavailableError();
  const svc = ctx.services.get(cpId);
  if (!svc) throw new Error(`cpId not found: ${cpId}`);
  if (svc.chargePoint.isWebSocketConnected) {
    throw new SnapshotError(
      "unsafe_state",
      `charge point ${cpId} is connected; disconnect it first so the snapshot is one coherent state`,
    );
  }
  return exportChargePointSnapshot(ctx.database, cpId, appVersion());
}

/**
 * #1085: restore `snapshot` as a new, disconnected charge point. Validated
 * before any write; when the station cannot be rebuilt from the rows they are
 * removed again, so a failed restore leaves nothing behind.
 */
export function restoreSnapshot(
  ctx: SnapshotContext,
  snapshot: unknown,
  targetCpId?: string,
  credentials?: RestoreCredentials,
): { cpId: string; rows: number } {
  if (!ctx.database) throw new SnapshotUnavailableError();
  const id =
    targetCpId ??
    (typeof (snapshot as { cpId?: unknown } | null)?.cpId === "string"
      ? (snapshot as { cpId: string }).cpId
      : undefined);
  if (id && ctx.services.has(id)) {
    throw new SnapshotError(
      "conflict",
      `charge point ${id} already exists; restore into an unused id`,
    );
  }
  const result = restoreChargePointSnapshot(
    ctx.database,
    snapshot,
    targetCpId,
    credentials,
  );
  let restored: string[] = [];
  try {
    restored = ctx.rebuildStored();
  } finally {
    if (!restored.includes(result.cpId)) {
      persistRemove(ctx.database, result.cpId);
    }
  }
  if (!restored.includes(result.cpId)) {
    throw new SnapshotError(
      "incompatible",
      `the snapshot restored as rows but charge point ${result.cpId} could not be rebuilt; nothing was kept`,
    );
  }
  return result;
}
