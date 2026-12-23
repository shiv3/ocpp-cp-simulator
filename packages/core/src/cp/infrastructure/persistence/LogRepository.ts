import type { Database } from "../../domain/persistence/Database";
import type { LogEntry, LogType } from "../../shared/Logger";
import { LogLevel } from "../../shared/Logger";

/**
 * Persists `LogEntry` records to the `logs` table.
 *
 * Log volume is high — every OCPP message, scenario tick and state
 * transition logs an entry. Naively committing per-entry would tank the
 * browser path (each sql.js write triggers a debounced IndexedDB flush) and
 * grow the DB without bound. To keep both paths cheap:
 *
 *   - `append()` queues into an in-memory buffer.
 *   - We flush either when the buffer hits `FLUSH_BATCH_SIZE` or after
 *     `FLUSH_INTERVAL_MS` of inactivity (whichever comes first).
 *   - After each flush we trim per-CP rows back to the per-CP cap
 *     so the on-disk size stays bounded.
 *
 * `database = null` (remote-mode browser) makes every method a no-op —
 * the daemon owns the durable log; the browser still gets the live event
 * stream through ChargePointService "log" events for its in-memory viewer.
 */
/** Default retention: the latest 10,000 log rows per charge point. */
export const DEFAULT_LOG_MAX_ROWS_PER_CP = 10_000;
/**
 * Smallest retention a caller can ask for. The trim runs only every few
 * hundred rows and the log viewer and history readers need a usable tail, so
 * a smaller value (including 0) is raised to this instead of switching
 * persistence off.
 */
export const MIN_LOG_MAX_ROWS_PER_CP = 100;

let defaultMaxRowsPerCp = DEFAULT_LOG_MAX_ROWS_PER_CP;

/**
 * Process-wide retention for repositories built without an explicit cap (the
 * daemon sets it once at start from `--log-db-max-rows-per-cp`). Values below
 * {@link MIN_LOG_MAX_ROWS_PER_CP} are raised to it. Throws on a non-integer
 * or negative value.
 */
export function setDefaultLogMaxRowsPerCp(rows: number): void {
  defaultMaxRowsPerCp = normalizeMaxRows(rows);
}

function normalizeMaxRows(rows: number): number {
  if (!Number.isInteger(rows) || rows < 0) {
    throw new RangeError(
      `log retention must be a whole number >= 0, got ${rows}`,
    );
  }
  return Math.max(rows, MIN_LOG_MAX_ROWS_PER_CP);
}

export class LogRepository {
  private static readonly FLUSH_BATCH_SIZE = 50;
  private static readonly FLUSH_INTERVAL_MS = 500;
  /** Trim hysteresis: only sweep when a CP exceeds this multiple of the cap. */
  private static readonly TRIM_TRIGGER_RATIO = 1.1;

  private readonly buffer: Array<{ cpId: string; entry: LogEntry }> = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly touchedCps = new Set<string>();
  private rowsSinceLastTrim = 0;
  private closed = false;

  /** Retention cap per CP. Default 10 k rows × ~200 B = ~2 MB per CP; fine
   *  for IndexedDB. */
  private readonly maxPerCp: number;

  /**
   * @param maxRowsPerCp per-CP retention; omitted = the process default
   *   ({@link setDefaultLogMaxRowsPerCp}, 10,000 unless changed).
   */
  constructor(
    private readonly db: Database | null,
    maxRowsPerCp?: number,
  ) {
    this.maxPerCp =
      maxRowsPerCp === undefined
        ? defaultMaxRowsPerCp
        : normalizeMaxRows(maxRowsPerCp);
  }

  /** Buffer a log entry; flushes implicitly when the batch threshold or
   *  the idle window fires. Safe to call frequently. */
  append(cpId: string, entry: LogEntry): void {
    if (!this.db || this.closed) return;
    this.buffer.push({ cpId, entry });
    if (this.buffer.length >= LogRepository.FLUSH_BATCH_SIZE) {
      this.flush();
      return;
    }
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(
      () => this.flush(),
      LogRepository.FLUSH_INTERVAL_MS,
    );
  }

  /** Force-write any buffered entries (e.g. on shutdown / explicit reload). */
  flush(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (!this.db || this.buffer.length === 0) return;
    const batch = this.buffer.splice(0, this.buffer.length);
    // Wrap the batch in a single transaction. Critical on the sql.js
    // path because every db.run triggers the SqlJsDatabase debounce
    // flush schedule (and an eventual IndexedDB write of the whole
    // dump); without BEGIN/COMMIT we'd serialise 50 separate flushes
    // for a single log batch. bun:sqlite also benefits from the lower
    // fsync count.
    let inTx = false;
    try {
      this.db.exec("BEGIN");
      inTx = true;
      for (const { cpId, entry } of batch) {
        this.db.run(
          "INSERT INTO logs (cp_id, timestamp, level, log_type, message) " +
            "VALUES (?, ?, ?, ?, ?)",
          [
            cpId,
            entry.timestamp.toISOString(),
            LogLevel[entry.level] ?? "INFO",
            entry.type,
            entry.message,
          ],
        );
        this.touchedCps.add(cpId);
      }
      this.db.exec("COMMIT");
      inTx = false;
    } catch (err) {
      if (inTx) {
        try {
          this.db.exec("ROLLBACK");
        } catch {
          // best-effort
        }
      }
      // Don't re-throw — losing a log batch is preferable to crashing
      // the calling tick (every OCPP message goes through here).
      console.error("[LogRepository] flush failed:", err);
    }
    this.rowsSinceLastTrim += batch.length;
    // Sweep retention occasionally — once every ~10 batches is plenty,
    // a tight loop would dominate the daemon's CPU on hot CPs.
    if (this.rowsSinceLastTrim >= LogRepository.FLUSH_BATCH_SIZE * 10) {
      this.trimRetention();
      this.rowsSinceLastTrim = 0;
    }
  }

  /** Read most-recent logs for a CP. Newest-first ordering matches the
   *  in-memory log viewer's expectation. */
  list(cpId: string, limit = 500): LogEntry[] {
    if (!this.db) return [];
    this.flush(); // make sure caller sees their own writes
    const rows = this.db.all<{
      timestamp: string;
      level: string;
      log_type: string;
      message: string;
    }>(
      "SELECT timestamp, level, log_type, message FROM logs " +
        "WHERE cp_id = ? ORDER BY id DESC LIMIT ?",
      [cpId, limit],
    );
    // Reverse so consumers can append rather than prepend.
    return rows.reverse().map((row) => ({
      timestamp: new Date(row.timestamp),
      level:
        (LogLevel[row.level as keyof typeof LogLevel] as LogLevel) ??
        LogLevel.INFO,
      type: row.log_type as LogType,
      message: row.message,
    }));
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.flush();
  }

  // Per-CP retention: keep the latest `maxPerCp` rows, drop the rest.
  // Uses a subquery rather than NOT IN to avoid quadratic plans on
  // larger tables.
  private trimRetention(): void {
    if (!this.db) return;
    for (const cpId of this.touchedCps) {
      const row = this.db.get<{ count: number }>(
        "SELECT COUNT(*) AS count FROM logs WHERE cp_id = ?",
        [cpId],
      );
      const count = row?.count ?? 0;
      if (count <= this.maxPerCp * LogRepository.TRIM_TRIGGER_RATIO) {
        continue;
      }
      this.db.run(
        "DELETE FROM logs WHERE cp_id = ? AND id NOT IN (" +
          "  SELECT id FROM logs WHERE cp_id = ? ORDER BY id DESC LIMIT ?" +
          ")",
        [cpId, cpId, this.maxPerCp],
      );
    }
    this.touchedCps.clear();
  }
}
