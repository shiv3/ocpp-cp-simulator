import type { Database } from "@ocpp-cp-simulator/core/cp/domain/persistence/Database";
import type { StoredLogEntry } from "@ocpp-cp-simulator/client/interfaces/ChargePointService";
import {
  clearLogRows,
  readLogGap,
} from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/logGaps";
import { LogLevel } from "@ocpp-cp-simulator/core/cp/shared/Logger";
import { redactSensitiveText } from "@ocpp-cp-simulator/core/cp/shared/redaction";
import type { StoredLogsInfo } from "@ocpp-cp-simulator/contracts/index";
import type { CPRegistry } from "./CPRegistry";

export async function listStoredLogs(
  registry: CPRegistry,
  database: Database | null,
  cpId: string,
): Promise<StoredLogEntry[]> {
  const service = registry.get(cpId);
  service?.flushLogs();

  let entries: StoredLogEntry[] = [];
  if (database) {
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
    entries = rows.map((row) => ({
      timestamp: row.timestamp,
      level: row.level,
      type: row.log_type,
      cpId,
      message: redactSensitiveText(row.message),
    }));
  }

  if (entries.length > 0) return entries;
  return (service?.getInMemoryLogs() ?? []).map((entry) => ({
    timestamp: entry.timestamp.toISOString(),
    level: LogLevel[entry.level] ?? "INFO",
    type: entry.type,
    cpId,
    message: redactSensitiveText(entry.message),
  }));
}

/** What {@link listStoredLogs} cannot tell. Read after it: a line that is
 *  dropped in between is then counted. */
export function storedLogsInfo(
  registry: CPRegistry,
  database: Database | null,
  cpId: string,
): StoredLogsInfo {
  const service = registry.get(cpId);
  service?.flushLogs();
  const memory = service?.chargePoint.logger.storeInfo();
  const gap = database ? readLogGap(database, cpId) : null;
  const cleared = (gap?.cleared || memory?.cleared) ?? false;
  const rows = database?.get<{ kept: number; oldest: string | null }>(
    "SELECT COUNT(*) AS kept, (SELECT timestamp FROM logs WHERE cp_id = ? " +
      "ORDER BY id ASC LIMIT 1) AS oldest FROM logs WHERE cp_id = ?",
    [cpId, cpId],
  );
  if (gap && rows && rows.kept > 0) {
    const { kept, oldest } = rows;
    return { kept, dropped: gap.deleted, cleared, oldestTimestamp: oldest };
  }
  return {
    kept: memory?.kept ?? 0,
    dropped: memory?.dropped ?? 0,
    cleared,
    oldestTimestamp:
      service?.chargePoint.logger.oldestEntry()?.timestamp.toISOString() ??
      null,
  };
}

/** Clears the lines in both places {@link listStoredLogs} reads. What waits to
 *  be stored was written before, so it goes too; the next line stays. */
export function clearStoredLogs(
  registry: CPRegistry,
  database: Database | null,
  cpId: string,
): void {
  const service = registry.get(cpId);
  service?.flushLogs();
  if (database) clearLogRows(database, cpId);
  service?.chargePoint.logger.clearLogs();
}
