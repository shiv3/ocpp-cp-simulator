import type { Database } from "@ocpp-cp-simulator/core/cp/domain/persistence/Database";
import type { StoredLogEntry } from "@ocpp-cp-simulator/client/interfaces/ChargePointService";

/** The stored log rows of one charge point, oldest first. */
export function readStoredLogs(
  database: Database,
  cpId: string,
): StoredLogEntry[] {
  const rows = database.all<{
    timestamp: string;
    level: string;
    log_type: string;
    message: string;
  }>(
    "SELECT timestamp, level, log_type, message FROM logs " +
      "WHERE cp_id = ? ORDER BY id ASC",
    [cpId],
  );
  return rows.map((r) => ({
    timestamp: r.timestamp,
    level: r.level,
    type: r.log_type,
    cpId,
    message: r.message,
  }));
}
